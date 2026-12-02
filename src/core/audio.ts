// MOTHERLODE's sound: a WebAudio engine whose every sound is synthesised (no files needed), optionally
// layered with a few CC0 recordings from public/audio/ (see public/audio/CREDITS.md).
//
// Graph:  one-shots / loops ──► [HRTF panner] ──► sfx bus ─┐
//                     └──► reverb send ─► convolver (mine | outdoor IR, crossfaded) ─┤► muffle LP ─► master ─► glue
//         ambience beds + spatial drips/birds ──► amb bus ─┘                            compressor ─► soft clip ─► out
//         UI sounds (no position) ──────────────────────────────────────────► master (never muffled)
//
// Synthesis runs in `dspLibrary()`: a self-contained function (no outer references) that renders Float32Arrays.
// The engine runs it in a Web Worker built from its own source text (so rendering never janks a frame) and falls
// back to rendering inline. One-shots get several seeded variants each; loops are seamless circular buffers
// (events placed modulo the length, filters run twice so the end flows into the start) plus live event layers
// and duty cycles scheduled on the audio clock, so machines never audibly repeat.
//
//   const audio = createAudio();          // AudioEngine (src/core/types.ts)
//   audio.unlock();                        // from the first click / key
//   audio.play("pick_hit_ore", { pos });   // spatial one-shot
//   const gen = audio.loop("generator", { pos }); gen.setRate(0.6); gen.stop(1.5);
//   audio.ambience("mine");
import type * as THREE from "three";
import type { AudioBus, AudioEngine, LoopHandle, LoopName, SfxName } from "./types";

// =====================================================================================================
// The synthesiser. Everything below up to the engine is ONE function so it can be shipped to a Worker as
// source text: it must not reference anything outside itself (only globals like Math / Float32Array).
// =====================================================================================================

export interface Rendered {
  ch: Float32Array[];
  sr: number;
}

export function dspLibrary() {
  const TAU = Math.PI * 2;

  // ------------------------------------------------------------------ randomness
  class Rng {
    s: number;
    constructor(seed: number) {
      this.s = seed >>> 0 || 0x9e3779b9;
    }
    next(): number {
      let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    range(a: number, b: number): number {
      return a + (b - a) * this.next();
    }
    int(a: number, b: number): number {
      return Math.floor(a + (b - a + 1) * this.next());
    }
    log(a: number, b: number): number {
      return a * Math.pow(b / a, this.next());
    }
    chance(p: number): boolean {
      return this.next() < p;
    }
    sign(): number {
      return this.next() < 0.5 ? -1 : 1;
    }
    pick<T>(a: T[]): T {
      return a[Math.floor(this.next() * a.length) % a.length];
    }
    exp(mean: number): number {
      return -Math.log(1 - this.next() * 0.999999) * mean;
    }
    bi(): number {
      return this.next() * 2 - 1;
    }
  }

  function hash(s: string): number {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // ------------------------------------------------------------------ buffers
  /** A mono track. `wrap` = circular (seamless loops): writes past the end land at the start. */
  class Track {
    d: Float32Array;
    n: number;
    sr: number;
    wrap: boolean;
    constructor(sec: number, sr: number, wrap = false) {
      this.sr = sr;
      this.n = Math.max(1, Math.round(sec * sr));
      this.d = new Float32Array(this.n);
      this.wrap = wrap;
    }
    add(i: number, v: number) {
      if (this.wrap) {
        i %= this.n;
        if (i < 0) i += this.n;
        this.d[i] += v;
      } else if (i >= 0 && i < this.n) this.d[i] += v;
    }
    get dur(): number {
      return this.n / this.sr;
    }
  }

  /** RBJ biquad, coefficients settable per block */
  class Biquad {
    b0 = 1;
    b1 = 0;
    b2 = 0;
    a1 = 0;
    a2 = 0;
    x1 = 0;
    x2 = 0;
    y1 = 0;
    y2 = 0;
    set(type: string, f: number, q: number, sr: number, gainDb = 0): this {
      f = Math.min(Math.max(f, 8), sr * 0.48);
      const w = (TAU * f) / sr, cw = Math.cos(w), sw = Math.sin(w), al = sw / (2 * Math.max(q, 0.05));
      let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
      if (type === "lp") {
        b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;
      } else if (type === "hp") {
        b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;
      } else if (type === "bp") {
        b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;
      } else if (type === "peak") {
        const A = Math.pow(10, gainDb / 40);
        b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A;
      } else if (type === "notch") {
        b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;
      }
      this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
      return this;
    }
    run(x: number): number {
      const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
      return y;
    }
  }

  const fq = (f: number, L: number) => Math.max(1, Math.round(f * L)) / L;
  const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
  const smooth = (u: number) => { const x = clamp(u, 0, 1); return x * x * (3 - 2 * x); };

  // ------------------------------------------------------------------ building blocks
  type Mode = [number, number, number, number?];

  /** Damped sinusoids (modal synthesis): [freq Hz, amplitude, decay time-constant s, phase]. */
  function modes(tr: Track, t0: number, list: Mode[], attack = 0.0004) {
    const sr = tr.sr, nyq = sr * 0.46, i0 = Math.round(t0 * sr), atk = Math.max(1, attack * sr);
    for (const m of list) {
      const f = m[0], a = m[1], dec = m[2];
      if (!(f > 0) || f >= nyq || !a || !(dec > 0)) continue;
      const w = (TAU * f) / sr, cw = Math.cos(w), sw = Math.sin(w), r = Math.exp(-1 / (dec * sr));
      const ph = m[3] ?? 0;
      let re = Math.cos(ph), im = Math.sin(ph), amp = a;
      const len = Math.min(Math.ceil(dec * sr * 7), sr * 20);
      for (let k = 0; k < len; k++) {
        tr.add(i0 + k, im * amp * (k < atk ? k / atk : 1));
        const nre = re * cw - im * sw;
        im = re * sw + im * cw;
        re = nre;
        amp *= r;
      }
    }
  }

  interface BurstOpts {
    type?: string;
    f?: number;
    f1?: number;
    q?: number;
    atk?: number;
    tau?: number;
    gain?: number;
    env?: (t: number) => number;
    color?: "white" | "pink" | "brown";
  }

  /** Filtered noise burst: attack then exponential decay (or a custom envelope), optional cutoff sweep. */
  function burst(tr: Track, rng: Rng, t0: number, dur: number, o: BurstOpts) {
    const sr = tr.sr, n = Math.round(dur * sr), i0 = Math.round(t0 * sr);
    const type = o.type ?? "bp", f0 = o.f ?? 1000, f1 = o.f1 ?? f0, q = o.q ?? 0.8, g = o.gain ?? 0.5;
    const atk = Math.max(1, (o.atk ?? 0.002) * sr), tau = Math.max(1, (o.tau ?? dur / 4) * sr);
    const bq = new Biquad(), bq2 = new Biquad();
    let br = 0, p0 = 0, p1 = 0, p2 = 0;
    for (let k = 0; k < n; k++) {
      if ((k & 31) === 0 && type !== "none") {
        const f = f0 * Math.pow(f1 / f0, k / n);
        bq.set(type, f, q, sr);
        if (type === "lp" || type === "hp") bq2.set(type, f, 0.707, sr);
      }
      let x = rng.bi();
      if (o.color === "brown") { br = (br + 0.06 * x) * 0.985; x = br * 3; }
      else if (o.color === "pink") { p0 = 0.99765 * p0 + x * 0.099046; p1 = 0.963 * p1 + x * 0.2965164; p2 = 0.57 * p2 + x * 1.0526913; x = (p0 + p1 + p2 + x * 0.1848) * 0.25; }
      let y = x;
      if (type !== "none") { y = bq.run(x); if (type === "lp" || type === "hp") y = bq2.run(y); }
      const env = o.env ? o.env(k / sr) : k < atk ? k / atk : Math.exp(-(k - atk) / tau);
      tr.add(i0 + k, y * env * g);
    }
  }

  /** A tiny sharp tick (contact transient). */
  function click(tr: Track, rng: Rng, t0: number, g: number, f = 4000, tau = 0.0005) {
    burst(tr, rng, t0, tau * 10, { type: "hp", f, q: 0.7, atk: 0.00008, tau, gain: g });
  }

  /** A sine whose pitch glides f0 → f1 (time constant `glide`), decaying with `tau`: body thumps, booms. */
  function thump(tr: Track, t0: number, f0: number, f1: number, glide: number, tau: number, g: number, atk = 0.0012) {
    const sr = tr.sr, n = Math.round(Math.min(tau * 8, 8) * sr), i0 = Math.round(t0 * sr);
    let ph = 0;
    for (let k = 0; k < n; k++) {
      const t = k / sr;
      ph += (TAU * (f1 + (f0 - f1) * Math.exp(-t / glide))) / sr;
      tr.add(i0 + k, Math.sin(ph) * (t < atk ? t / atk : 1) * Math.exp(-t / tau) * g);
    }
  }

  /** Additive oscillator: harmonic amplitudes `harm` (1-based), pitch + amplitude functions of time. */
  function tone(tr: Track, t0: number, dur: number, freq: (t: number) => number, amp: (t: number) => number, harm: number[] = [1]) {
    const sr = tr.sr, n = Math.round(dur * sr), i0 = Math.round(t0 * sr), nyq = sr * 0.45;
    let ph = 0;
    for (let k = 0; k < n; k++) {
      const t = k / sr, f = freq(t);
      ph += (TAU * f) / sr;
      if (ph > TAU) ph -= TAU;
      const a = amp(t);
      if (a === 0) continue;
      const s1 = Math.sin(ph), c2 = 2 * Math.cos(ph);
      let v = harm[0] * s1, sp = 0, sc = s1;
      const kmax = Math.min(harm.length, Math.floor(nyq / Math.max(f, 1)));
      for (let h = 2; h <= kmax; h++) {
        const sn = c2 * sc - sp;
        sp = sc;
        sc = sn;
        v += harm[h - 1] * sc;
      }
      tr.add(i0 + k, v * a);
    }
  }

  /** Dense crackle: Poisson impulses (heavy-tailed sizes) through a band-pass: rock crunch, coal shatter. */
  function crunch(tr: Track, rng: Rng, t0: number, dur: number, o: { f: number; q?: number; density: number; gain: number; tau?: number; env?: (t: number) => number; lp?: number }) {
    const sr = tr.sr, n = Math.round(dur * sr), i0 = Math.round(t0 * sr);
    const bq = new Biquad().set("bp", o.f, o.q ?? 0.7, sr);
    const lp = o.lp ? new Biquad().set("lp", o.lp, 0.7, sr) : null;
    const p = o.density / sr, tau = (o.tau ?? dur / 3) * sr;
    // on a circular track the filter tail runs on past the end (and lands at the start), with no new impulses
    const total = tr.wrap ? n + Math.round(0.06 * sr) : n;
    for (let k = 0; k < total; k++) {
      let x = 0;
      if (k < n && rng.next() < p) x = rng.sign() * Math.pow(rng.next(), 2.2) * 4;
      let y = bq.run(x);
      if (lp) y = lp.run(y);
      const env = o.env ? o.env(Math.min(k, n - 1) / sr) : Math.exp(-k / tau);
      tr.add(i0 + k, y * env * o.gain);
    }
  }

  interface Res {
    f: number;
    jit?: number;
    bw: number;
    g: number;
  }

  /**
   * Perry Cook's PhISEM: a shaken system of objects colliding at random. Each collision kicks a bank of
   * resonators whose centres jitter; `energy(t)` is how hard it is shaken. Gravel, rattles, tumbling ore.
   */
  function phisem(tr: Track, rng: Rng, t0: number, dur: number, o: { rate: number; energy: (t: number) => number; res: Res[]; tau: number; gain: number }) {
    const sr = tr.sr, n = Math.round(dur * sr), i0 = Math.round(t0 * sr);
    const R = o.res.map((r) => ({ f: r.f, jit: r.jit ?? 0, bw: r.bw, g: r.g, c1: 0, c2: 0, y1: 0, y2: 0, norm: 1 }));
    const setF = (r: (typeof R)[number], f: number) => {
      const rad = Math.exp((-Math.PI * r.bw) / sr);
      r.c1 = 2 * rad * Math.cos((TAU * Math.min(f, sr * 0.45)) / sr);
      r.c2 = -rad * rad;
      r.norm = 1 - rad;
    };
    for (const r of R) setF(r, r.f);
    let lvl = 0;
    const dec = Math.exp(-1 / (o.tau * sr)), p = o.rate / sr;
    const total = tr.wrap ? n + Math.round(0.08 * sr) : n;
    for (let k = 0; k < total; k++) {
      const e = k < n ? o.energy(k / sr) : 0;
      if (e > 0 && rng.next() < p * e) {
        lvl += e * (0.3 + 0.7 * rng.next());
        for (const r of R) if (r.jit) setF(r, r.f * (1 + r.jit * rng.bi()));
      }
      const x = lvl * rng.bi();
      lvl *= dec;
      let out = 0;
      for (const r of R) {
        const y = x + r.c1 * r.y1 + r.c2 * r.y2;
        out += (y - r.y2) * r.g * r.norm;
        r.y2 = r.y1;
        r.y1 = y;
      }
      tr.add(i0 + k, out * o.gain);
    }
  }

  /** Small stones / chips falling and bouncing after an impact. */
  function debris(tr: Track, rng: Rng, t0: number, dur: number, o: { count: number; fLo: number; fHi: number; gLo: number; gHi: number; shape?: number; tauLo?: number; tauHi?: number; ring?: number }) {
    for (let i = 0; i < o.count; i++) {
      const u = Math.pow(rng.next(), o.shape ?? 1.6);
      const t = t0 + u * dur;
      const g = rng.range(o.gLo, o.gHi) * (1 - 0.65 * u);
      const f = rng.log(o.fLo, o.fHi);
      const tau = rng.range(o.tauLo ?? 0.0018, o.tauHi ?? 0.007) * (o.ring ?? 1);
      modes(tr, t, [[f, g, tau, rng.range(0, 6)], [f * rng.range(1.45, 2.2), g * 0.5, tau * 0.6, rng.range(0, 6)], [f * rng.range(2.6, 3.7), g * 0.22, tau * 0.4]], 0.0001);
      click(tr, rng, t, g * 0.5, rng.range(2500, 6500));
      if (rng.chance(0.3)) {
        const t2 = t + rng.range(0.025, 0.09), g2 = g * rng.range(0.2, 0.5);
        modes(tr, t2, [[f * rng.range(0.97, 1.03), g2, tau * 0.8]], 0.0001);
      }
    }
  }

  /** Rock-on-rock clack (a lump, a pebble). */
  function stone(tr: Track, rng: Rng, t: number, g: number, fLo = 1600, fHi = 3400) {
    const f = rng.range(fLo, fHi);
    modes(tr, t, [[f, g, rng.range(0.005, 0.011)], [f * rng.range(1.5, 1.8), g * 0.5, 0.005], [f * rng.range(2.5, 3), g * 0.22, 0.0035], [rng.range(380, 650), g * 0.3, 0.006]], 0.0001);
    click(tr, rng, t, g * 0.55, 5000);
  }

  /** A chunk of rock landing on a rock floor. */
  function chunk(tr: Track, rng: Rng, t: number, g: number) {
    thump(tr, t, rng.range(160, 260), rng.range(70, 105), 0.01, rng.range(0.025, 0.045), g);
    modes(tr, t, [[rng.range(380, 900), g * 0.35, 0.02], [rng.range(1000, 1900), g * 0.18, 0.01]]);
    crunch(tr, rng, t, 0.05, { f: rng.range(1100, 1900), density: 5000, gain: g * 0.45, tau: 0.012 });
  }

  /** Stick-slip friction (wood creaks, hinges, chairs, steel groans): an impulse train through resonators. */
  function creak(tr: Track, rng: Rng, t0: number, dur: number, o: { f: (u: number) => number; jitter?: number; res: Array<[number, number, number]>; gain: number; env?: (u: number) => number }) {
    const sr = tr.sr, n = Math.round(dur * sr), i0 = Math.round(t0 * sr);
    const bank = o.res.map(([f, q, g]) => ({ b: new Biquad().set("bp", f, q, sr), g }));
    let next = 0;
    for (let k = 0; k < n; k++) {
      const u = k / n;
      let x = 0;
      if (k >= next) {
        const f = Math.max(20, o.f(u));
        next = k + Math.max(2, Math.round((sr / f) * (1 + (o.jitter ?? 0.05) * rng.bi())));
        x = (0.6 + 0.4 * rng.next()) * (o.env ? o.env(u) : Math.sin(Math.PI * u));
      }
      let y = 0;
      for (const r of bank) y += r.b.run(x) * r.g;
      tr.add(i0 + k, y * o.gain);
    }
  }

  /** A water drop into a puddle: a bubble whose pitch rises as it closes (+ the impact tick). */
  function bubble(tr: Track, t0: number, f0: number, rise: number, tau: number, g: number) {
    tone(tr, t0, tau * 7, (t) => f0 * (1 + (rise - 1) * (1 - Math.exp(-t / (tau * 2.2)))), (t) => (t < 0.0006 ? t / 0.0006 : 1) * Math.exp(-t / tau) * g, [1, 0.06]);
  }

  /** Band-limited brass voice (sawtooth harmonics, filter envelope "blat", pitch scoop + vibrato). */
  function brass(tr: Track, t0: number, dur: number, f: number, g: number, rel = 0.4) {
    const sr = tr.sr, n = Math.round((dur + rel) * sr), i0 = Math.round(t0 * sr);
    const K = Math.max(1, Math.min(28, Math.floor((sr * 0.42) / f)));
    let ph = 0;
    for (let k = 0; k < n; k++) {
      const t = k / sr;
      const scoop = 1 - 0.018 * Math.exp(-t / 0.035);
      const vib = 1 + 0.0035 * Math.sin(TAU * 5.4 * t) * smooth((t - 0.25) / 0.3);
      ph += (TAU * f * scoop * vib) / sr;
      if (ph > TAU) ph -= TAU;
      const atk = smooth(t / 0.035);
      const amp = t < dur ? atk * (0.78 + 0.22 * Math.exp(-t / 0.18)) : (0.78 + 0.22 * Math.exp(-dur / 0.18)) * Math.exp(-(t - dur) / (rel / 4));
      const bright = 0.42 + 0.4 * Math.exp(-t / 0.09) * atk + 0.12 * atk;
      const s1 = Math.sin(ph), c2 = 2 * Math.cos(ph);
      let v = s1, sp = 0, sc = s1, w = 1;
      for (let h = 2; h <= K; h++) {
        const sn = c2 * sc - sp;
        sp = sc;
        sc = sn;
        w *= bright;
        v += (sc * w) / h;
      }
      tr.add(i0 + k, v * amp * g);
    }
  }

  /** marimba-like bar: modes 1 : 3.93 : 9.2 with a soft mallet */
  function bar(tr: Track, rng: Rng, t: number, f: number, g: number) {
    modes(tr, t, [[f, g, 0.42], [f * 3.93, g * 0.32, 0.1], [f * 9.2, g * 0.08, 0.035], [f * 1.003, g * 0.25, 0.38, 1.7]], 0.0015);
    burst(tr, rng, t, 0.01, { type: "lp", f: 900, atk: 0.0004, tau: 0.002, gain: g * 0.15 });
  }

  /** small bell (hand-bell / signal bell partials) */
  function bell(tr: Track, t: number, f: number, g: number, len = 1) {
    const P: Array<[number, number, number]> = [[1, 1, 1.2], [2.32, 0.55, 0.7], [4.25, 0.32, 0.38], [6.63, 0.16, 0.2], [9.38, 0.07, 0.11]];
    const out: Mode[] = [];
    for (const [r, a, d] of P) out.push([f * r, a * g, d * len, 0], [f * r * 1.0028, a * g * 0.5, d * len * 0.9, 2.1]);
    modes(tr, t, out, 0.0003);
  }

  /** coin / small disk partials */
  function coinHit(tr: Track, rng: Rng, t: number, f0: number, g: number) {
    const R: Array<[number, number, number]> = [[1, 1, 0.2], [1.66, 0.6, 0.14], [2.29, 0.45, 0.11], [2.98, 0.3, 0.08], [3.67, 0.2, 0.06], [4.3, 0.12, 0.045]];
    modes(tr, t, R.map(([r, a, d]) => [f0 * r * rng.range(0.995, 1.005), a * g, d * rng.range(0.8, 1.2), rng.range(0, 6)] as Mode), 0.0002);
    click(tr, rng, t, g * 0.35, 6500);
  }

  /** Steel plate / beam clang (inharmonic). */
  function clang(tr: Track, rng: Rng, t: number, f0: number, g: number, len = 1) {
    const R: Array<[number, number, number]> = [[1, 0.5, 0.8], [2.56, 0.36, 0.55], [4.3, 0.3, 0.4], [7.06, 0.22, 0.27], [10.7, 0.15, 0.18], [16.2, 0.09, 0.11], [24, 0.05, 0.07]];
    modes(tr, t, R.map(([r, a, d]) => [f0 * r * rng.range(0.97, 1.03), a * g, d * len * rng.range(0.85, 1.15), rng.range(0, 6)] as Mode), 0.0002);
    click(tr, rng, t, g * 0.4, 3500);
  }

  /** A diesel: crank angle integrated from rpm(t); each firing = exhaust pulse + combustion clatter. */
  function diesel(tr: Track, rng: Rng, t0: number, t1: number, o: { rpm: (t: number) => number; cyl: number; gain: number; fire?: (t: number) => number; pipe?: number; knock?: number; strength?: (t: number) => number }) {
    const step = 0.0004;
    let theta = 0, nextFire = 0, c = 0;
    const per = (4 * Math.PI) / o.cyl;
    let scale = 1, maxFires = Infinity;
    if (tr.wrap) {
      // a loop must hold a whole number of firings or the seam stutters
      let ang = 0;
      for (let t = t0; t < t1; t += step) ang += ((o.rpm(t) / 60) * TAU) * step;
      const fires = ang / per;
      maxFires = Math.max(1, Math.round(fires));
      scale = maxFires / fires;
    }
    const cylTone = Array.from({ length: o.cyl }, () => ({ a: rng.range(0.85, 1.15), k: rng.range(0.92, 1.08) }));
    const pipe = o.pipe ?? 78, knock = o.knock ?? 1;
    for (let t = t0; t < t1; t += step) {
      theta += ((o.rpm(t) / 60) * TAU) * step * scale;
      while (theta >= nextFire && c < maxFires) {
        nextFire += per;
        const ct = cylTone[c++ % o.cyl];
        const s = (o.strength ? o.strength(t) : 1) * ct.a * rng.range(0.9, 1.1);
        const fired = !o.fire || rng.next() < o.fire(t);
        if (fired) {
          thump(tr, t, pipe * 1.5 * ct.k, pipe * ct.k, 0.004, 0.011, 0.55 * s * o.gain);
          modes(tr, t + 0.0005, [[1250 * ct.k, 0.14 * s * knock, 0.0035], [2500 * ct.k * rng.range(0.97, 1.03), 0.1 * s * knock, 0.0025], [4300 * ct.k, 0.05 * s * knock, 0.0016]].map((m) => [m[0], m[1] * o.gain, m[2]] as Mode), 0.0002);
          burst(tr, rng, t, 0.03, { type: "lp", f: 520, atk: 0.0008, tau: 0.008, gain: 0.3 * s * o.gain });
        } else {
          // compression only (coasting / misfire): a soft chuff
          burst(tr, rng, t, 0.05, { type: "lp", f: 300, atk: 0.003, tau: 0.014, gain: 0.22 * s * o.gain });
        }
      }
    }
  }

  /** A whine/hum whose frequency follows fn(t) and is rescaled to whole cycles over a loop of length L. */
  function sweptTone(tr: Track, fn: (t: number) => number, amp: (t: number) => number, harm: number[]) {
    const L = tr.dur, steps = 2000;
    let cyc = 0;
    for (let i = 0; i < steps; i++) cyc += fn((i + 0.5) * (L / steps)) * (L / steps);
    const k = Math.max(1, Math.round(cyc)) / cyc;
    tone(tr, 0, L, (t) => fn(t) * k, amp, harm);
  }

  /** Seamless noise bed for loops: filters run over the buffer twice so the end flows into the start. */
  function noiseBed(tr: Track, rng: Rng, o: { color?: "white" | "pink" | "brown"; filt: Array<[string, number | ((t: number) => number), number]>; gain: number; am?: (t: number) => number }) {
    const n = tr.n, sr = tr.sr;
    const src = new Float32Array(n);
    for (let i = 0; i < n; i++) src[i] = rng.bi();
    const fs = o.filt.map(() => new Biquad());
    let br = 0, p0 = 0, p1 = 0, p2 = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        if ((i & 31) === 0) for (let j = 0; j < fs.length; j++) { const [ty, f, q] = o.filt[j]; fs[j].set(ty, typeof f === "function" ? f(t) : f, q, sr); }
        let x = src[i];
        if (o.color === "brown") { br = (br + 0.05 * x) * 0.992; x = br * 4; }
        else if (o.color === "pink") { p0 = 0.99765 * p0 + x * 0.099046; p1 = 0.963 * p1 + x * 0.2965164; p2 = 0.57 * p2 + x * 1.0526913; x = (p0 + p1 + p2 + x * 0.1848) * 0.25; }
        for (const b of fs) x = b.run(x);
        if (pass === 1) tr.d[i] += x * o.gain * (o.am ? o.am(t) : 1);
      }
    }
  }

  /** Filter a whole track in place (twice over for circular tracks). */
  function filt(tr: Track, type: string, f: number, q = 0.707, gainDb = 0) {
    const b = new Biquad().set(type, f, q, tr.sr, gainDb);
    if (tr.wrap) for (let i = 0; i < tr.n; i++) b.run(tr.d[i]);
    for (let i = 0; i < tr.n; i++) tr.d[i] = b.run(tr.d[i]);
  }

  /** one-pole DC blocker (~12 Hz); twice over for circular buffers so the seam stays continuous */
  function dcBlock(d: Float32Array, sr: number, wrap = false) {
    const R = Math.exp((-2 * Math.PI * 12) / sr);
    let x1 = 0, y1 = 0;
    if (wrap) for (let i = 0; i < d.length; i++) { const y = d[i] - x1 + R * y1; x1 = d[i]; y1 = y; }
    for (let i = 0; i < d.length; i++) { const x = d[i], y = x - x1 + R * y1; x1 = x; y1 = y; d[i] = y; }
  }

  function softclip(d: Float32Array, drive: number) {
    const k = Math.tanh(drive);
    for (let i = 0; i < d.length; i++) d[i] = Math.tanh(d[i] * drive) / k;
  }

  /** one-shot: trim the silent tail, fade the last 6 ms, normalise the peak */
  function finish(tr: Track, peak = 0.89): Float32Array {
    const d = tr.d;
    dcBlock(d, tr.sr);
    let mx = 0;
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > mx) mx = a; if (a !== a) d[i] = 0; }
    if (mx <= 0) return d;
    const g = peak / mx;
    let end = d.length;
    const th = mx * 0.0004;
    while (end > 1 && Math.abs(d[end - 1]) < th) end--;
    end = Math.min(d.length, end + Math.round(0.01 * tr.sr));
    const out = d.slice(0, end);
    const fade = Math.min(out.length, Math.round(0.006 * tr.sr));
    for (let i = 0; i < out.length; i++) out[i] *= g;
    for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
    return out;
  }

  function finishStereo(L: Track, R: Track, peak = 0.89): Float32Array[] {
    dcBlock(L.d, L.sr);
    dcBlock(R.d, R.sr);
    let mx = 0;
    for (let i = 0; i < L.n; i++) mx = Math.max(mx, Math.abs(L.d[i]), Math.abs(R.d[i]));
    const g = mx > 0 ? peak / mx : 1;
    const fade = Math.round(0.006 * L.sr);
    for (const t of [L, R]) {
      for (let i = 0; i < t.n; i++) t.d[i] *= g;
      for (let i = 0; i < fade; i++) t.d[t.n - 1 - i] *= i / fade;
    }
    return [L.d, R.d];
  }

  /** loops: normalise loudness (RMS), keep peaks under `peakMax` with a soft knee */
  function finishLoop(tr: Track, rms = 0.16, peakMax = 0.95): Float32Array {
    const d = tr.d;
    dcBlock(d, tr.sr, tr.wrap);
    let s = 0;
    for (let i = 0; i < d.length; i++) { if (d[i] !== d[i]) d[i] = 0; s += d[i] * d[i]; }
    const cur = Math.sqrt(s / d.length);
    if (cur > 0) { const g = rms / cur; for (let i = 0; i < d.length; i++) d[i] *= g; }
    let mx = 0;
    for (let i = 0; i < d.length; i++) mx = Math.max(mx, Math.abs(d[i]));
    if (mx > peakMax) {
      const knee = peakMax * 0.7;
      for (let i = 0; i < d.length; i++) {
        const a = Math.abs(d[i]);
        if (a > knee) d[i] = Math.sign(d[i]) * (knee + (peakMax - knee) * Math.tanh((a - knee) / (peakMax - knee)));
      }
    }
    return d;
  }

  // =================================================================== one-shot recipes
  type Out = Float32Array | Float32Array[];
  const SFX: Record<string, (rng: Rng, sr: number) => Out> = {};

  function pickHit(rng: Rng, sr: number, ore: boolean): Float32Array {
    const tr = new Track(ore ? 1.5 : 1.15, sr);
    // contact transient
    burst(tr, rng, 0, 0.012, { type: "hp", f: ore ? 2600 : 1500, q: 0.7, atk: 0.0001, tau: 0.0011, gain: 0.95 });
    // the steel head rings: free-free bar modes, each doubled slightly sharp so it beats
    const f1 = ore ? rng.range(1250, 1650) : rng.range(960, 1320);
    const ratios = [1, 2.756, 5.404, 8.933], amps = [0.32, 0.2, 0.11, 0.05], decs = [0.2, 0.11, 0.06, 0.034];
    const ring: Mode[] = [];
    for (let i = 0; i < 4; i++) {
      const f = f1 * ratios[i] * rng.range(0.985, 1.015);
      const a = amps[i] * (ore ? 1.1 : 1), d = decs[i] * (ore ? 1.5 : 1) * rng.range(0.8, 1.2);
      ring.push([f, a, d, rng.range(0, 6)], [f * rng.range(1.002, 1.006), a * 0.45, d * 0.9, rng.range(0, 6)]);
    }
    modes(tr, 0.0005, ring, 0.0003);
    // hickory handle thunk
    modes(tr, 0, [[rng.range(170, 240), 0.18, 0.025], [rng.range(420, 560), 0.08, 0.012]]);
    // the rock: body thump + crunch
    thump(tr, 0, rng.range(150, 210), rng.range(80, 110), 0.01, ore ? 0.018 : 0.03, ore ? 0.32 : 0.55);
    crunch(tr, rng, 0.001, ore ? 0.035 : 0.055, { f: ore ? 2600 : rng.range(1200, 1800), q: 0.9, density: 6500, gain: ore ? 0.32 : 0.5, tau: ore ? 0.008 : 0.014 });
    if (ore) {
      // glassy crystal partials + crystals cracking
      const g: Mode[] = [];
      for (let i = 0; i < 7; i++) g.push([rng.range(3200, 9800), rng.range(0.03, 0.085), rng.range(0.08, 0.34), rng.range(0, 6)]);
      modes(tr, 0.002, g, 0.0004);
      const nt = rng.int(4, 8);
      for (let i = 0; i < nt; i++) modes(tr, rng.range(0.01, 0.3), [[rng.range(5200, 10500), rng.range(0.015, 0.05), rng.range(0.012, 0.05)]]);
    }
    debris(tr, rng, 0.06, ore ? 0.75 : 0.6, { count: rng.int(5, 12), fLo: ore ? 2600 : 1800, fHi: ore ? 7800 : 6000, gLo: 0.03, gHi: 0.13, shape: 1.8, ring: ore ? 2.5 : 1 });
    if (rng.chance(0.45)) modes(tr, rng.range(0.02, 0.05), [[rng.range(3000, 5200), 0.06, 0.004]]);
    return finish(tr);
  }
  SFX.pick_hit_rock = (r, sr) => pickHit(r, sr, false);
  SFX.pick_hit_ore = (r, sr) => pickHit(r, sr, true);

  SFX.pick_whoosh = (rng, sr) => {
    const tr = new Track(0.36, sr);
    const D = rng.range(0.22, 0.29);
    const v = (t: number) => (t < D ? Math.pow(Math.sin((Math.PI * t) / D), 2) : 0);
    burst(tr, rng, 0, D, { type: "bp", f: 380, q: 1.1, gain: 0.7, env: (t) => Math.pow(v(t), 1.5) });
    // follow the swing speed with the band centre (sweep up then down)
    const n = Math.round(D * sr), bq = new Biquad(), wh = new Biquad();
    for (let k = 0; k < n; k++) {
      const t = k / sr, s = v(t);
      if ((k & 15) === 0) { bq.set("bp", 380 + 1300 * s, 1.1, sr); wh.set("bp", 650 + 950 * s, 9, sr); }
      const x = rng.bi();
      tr.add(k, bq.run(x) * Math.pow(s, 1.5) * 0.8 + wh.run(x) * s * s * 0.5);
    }
    burst(tr, rng, 0, D, { type: "lp", f: 260, q: 0.7, gain: 0.5, env: (t) => v(t) });
    return finish(tr, 0.8);
  };

  SFX.vein_break = (rng, sr) => {
    const tr = new Track(2.0, sr);
    burst(tr, rng, 0, 0.02, { type: "hp", f: 1200, atk: 0.0001, tau: 0.002, gain: 1 });
    thump(tr, 0, 125, 52, 0.04, 0.09, 0.95);
    crunch(tr, rng, 0.002, 0.5, { f: 1100, q: 0.6, density: 9000, gain: 0.7, tau: 0.12 });
    crunch(tr, rng, 0, 0.28, { f: 2600, q: 0.8, density: 5000, gain: 0.35, tau: 0.06 });
    const nc = rng.int(4, 7);
    for (let i = 0; i < nc; i++) {
      const t = rng.range(0.08, 0.75), g = rng.range(0.25, 0.6) * (1 - t * 0.6);
      chunk(tr, rng, t, g);
      if (rng.chance(0.5)) chunk(tr, rng, t + rng.range(0.07, 0.16), g * 0.35);
    }
    debris(tr, rng, 0.12, 1.35, { count: rng.int(30, 55), fLo: 1500, fHi: 6500, gLo: 0.03, gHi: 0.15, shape: 1.5 });
    burst(tr, rng, 0.05, 1.3, { type: "bp", f: 3000, f1: 1800, q: 0.5, atk: 0.06, tau: 0.35, gain: 0.07 });
    return finish(tr);
  };

  SFX.lump_pickup = (rng, sr) => {
    const tr = new Track(0.45, sr);
    stone(tr, rng, 0, 0.55);
    stone(tr, rng, rng.range(0.045, 0.085), 0.35);
    burst(tr, rng, 0.11, 0.14, { type: "lp", f: 420, q: 0.7, atk: 0.004, tau: 0.03, gain: 0.5 });
    burst(tr, rng, 0.1, 0.24, { type: "bp", f: 3200, q: 0.6, atk: 0.02, tau: 0.06, gain: 0.12 });
    return finish(tr, 0.85);
  };

  SFX.ore_dump = (rng, sr) => {
    const tr = new Track(2.8, sr);
    const hz = rng.range(185, 270);
    const hr = [1, 1.59, 2.14, 2.83, 3.61, 4.47, 5.6], ha = [0.5, 0.35, 0.3, 0.22, 0.16, 0.12, 0.08], hd = [0.75, 0.58, 0.44, 0.32, 0.23, 0.16, 0.1];
    const n = rng.int(16, 26);
    for (let i = 0; i < n; i++) {
      const t = 1.35 * Math.pow(i / n, 1.7) + rng.range(0, 0.04);
      const onPile = t > 0.55 && rng.chance(0.6);
      const g = rng.range(0.25, 0.65) * (1 - t * 0.35);
      if (!onPile) {
        modes(tr, t, hr.map((r, j) => [hz * r * rng.range(0.99, 1.01), g * ha[j] * rng.range(0.5, 1.2), hd[j] * rng.range(0.8, 1.1), rng.range(0, 6)] as Mode), 0.0004);
        modes(tr, t, [[rng.range(1200, 2400), g * 0.25, 0.04], [rng.range(2600, 4200), g * 0.15, 0.02]]);
      }
      stone(tr, rng, t, g * (onPile ? 0.7 : 0.4));
      thump(tr, t, rng.range(140, 200), 90, 0.01, 0.02, g * 0.3);
    }
    phisem(tr, rng, 0.05, 1.7, { rate: 900, energy: (t) => Math.exp(-t / 0.45), res: [{ f: 2200, jit: 0.4, bw: 900, g: 1 }, { f: 4200, jit: 0.3, bw: 1500, g: 0.6 }], tau: 0.004, gain: 0.5 });
    return finish(tr);
  };

  function coins(tr: Track, rng: Rng, t0: number, dur: number, n: number, g = 0.12) {
    for (let i = 0; i < n; i++) coinHit(tr, rng, t0 + rng.next() * dur, rng.range(2600, 4600), g * rng.range(0.5, 1));
  }

  SFX.cash = (rng, sr) => {
    const tr = new Track(1.9, sr);
    const gap = rng.range(0.011, 0.015);
    for (let i = 0; i < 6; i++) {
      modes(tr, i * gap, [[rng.range(2600, 3400), 0.16, 0.004], [rng.range(5200, 6400), 0.07, 0.002]]);
      click(tr, rng, i * gap, 0.12, 4500);
    }
    thump(tr, 0.085, 180, 95, 0.01, 0.03, 0.45);
    modes(tr, 0.085, [[620, 0.18, 0.03], [1350, 0.1, 0.02]]);
    const b0 = rng.range(2050, 2250);
    const P: Array<[number, number, number]> = [[1, 0.5, 1.3], [1.53, 0.28, 0.9], [2, 0.22, 0.7], [2.66, 0.18, 0.45], [3.24, 0.12, 0.3], [4.1, 0.09, 0.22], [5.2, 0.05, 0.12]];
    const bm: Mode[] = [];
    for (const [r, a, d] of P) bm.push([b0 * r, a, d, 0], [b0 * r * 1.0025, a * 0.6, d * 0.95, 1.3]);
    modes(tr, 0.12, bm, 0.0003);
    burst(tr, rng, 0.14, 0.25, { type: "bp", f: 900, q: 0.6, atk: 0.02, tau: 0.08, gain: 0.12 });
    coins(tr, rng, 0.2, 0.45, 7);
    return finish(tr);
  };

  SFX.coin = (rng, sr) => {
    const tr = new Track(0.75, sr);
    coinHit(tr, rng, 0, rng.range(2700, 3300), 0.6);
    coinHit(tr, rng, rng.range(0.055, 0.085), rng.range(3300, 4100), 0.42);
    return finish(tr, 0.85);
  };

  SFX.purchase = (rng, sr) => {
    const tr = new Track(1.3, sr);
    thump(tr, 0, 140, 70, 0.015, 0.035, 0.55);
    burst(tr, rng, 0, 0.03, { type: "bp", f: 1800, q: 0.7, atk: 0.0004, tau: 0.006, gain: 0.35 });
    modes(tr, 0, [[780, 0.12, 0.025], [1640, 0.07, 0.015]]);
    bar(tr, rng, 0.06, 1318.5, 0.32);
    bar(tr, rng, 0.17, 1975.5, 0.36);
    coins(tr, rng, 0.1, 0.3, 3, 0.08);
    return finish(tr, 0.85);
  };

  SFX.levelup = (rng, sr) => {
    const L = new Track(3.0, sr), R = new Track(3.0, sr);
    const notes = [261.63, 329.63, 392.0, 523.25];
    const hold = 1.75;
    notes.forEach((f, i) => {
      const t = i * 0.11, d = hold - t;
      brass(L, t, d, f * 1.0035, 0.22);
      brass(R, t, d, f * 0.9965, 0.22);
    });
    brass(L, 0.33, hold - 0.33, 130.81, 0.2);
    brass(R, 0.33, hold - 0.33, 130.81, 0.2);
    brass(L, 0.45, hold - 0.45, 1046.5 * 1.002, 0.06);
    brass(R, 0.45, hold - 0.45, 1046.5 * 0.998, 0.06);
    // sparkle
    for (let i = 0; i < 46; i++) {
      const t = 0.28 + Math.pow(rng.next(), 0.8) * 1.9, f = rng.log(3000, 9500), pan = rng.next();
      const g = rng.range(0.012, 0.045), d = rng.range(0.04, 0.16);
      modes(L, t, [[f, g * Math.sqrt(1 - pan), d], [f * 2.01, g * 0.3 * Math.sqrt(1 - pan), d * 0.6]], 0.0002);
      modes(R, t, [[f, g * Math.sqrt(pan), d], [f * 2.01, g * 0.3 * Math.sqrt(pan), d * 0.6]], 0.0002);
    }
    for (const tr of [L, R]) burst(tr, rng, 0.25, 1.6, { type: "bp", f: 3500, f1: 8000, q: 0.8, gain: 0.03, env: (t) => Math.sin((Math.PI * t) / 1.6) });
    return finishStereo(L, R, 0.85);
  };

  SFX.notify = (rng, sr) => {
    const tr = new Track(1.1, sr);
    bar(tr, rng, 0, 783.99, 0.4);
    bar(tr, rng, 0.11, 1046.5, 0.45);
    return finish(tr, 0.8);
  };

  SFX.error = (rng, sr) => {
    const tr = new Track(0.4, sr);
    const sq = [1, 0, 0.33, 0, 0.2, 0, 0.14, 0, 0.11, 0, 0.09];
    const env = (t: number) => (t < 0.004 ? t / 0.004 : 1) * (t > 0.09 ? Math.exp(-(t - 0.09) / 0.012) : 1);
    tone(tr, 0, 0.13, () => 196, env, sq);
    tone(tr, 0.15, 0.13, () => 174.6, env, sq);
    thump(tr, 0, 120, 80, 0.01, 0.02, 0.25);
    thump(tr, 0.15, 110, 75, 0.01, 0.02, 0.25);
    filt(tr, "lp", 1700, 0.7);
    void rng;
    return finish(tr, 0.75);
  };

  SFX.ui_click = (rng, sr) => {
    const tr = new Track(0.06, sr);
    burst(tr, rng, 0, 0.004, { type: "bp", f: rng.range(3200, 4200), q: 1.5, atk: 0.0001, tau: 0.0006, gain: 0.8 });
    modes(tr, 0.0005, [[rng.range(1700, 2300), 0.25, 0.006], [rng.range(4500, 5500), 0.1, 0.003]]);
    thump(tr, 0, 600, 300, 0.003, 0.006, 0.15);
    return finish(tr, 0.8);
  };

  SFX.ui_open = (rng, sr) => {
    const tr = new Track(0.24, sr);
    click(tr, rng, 0, 0.5, 3500);
    tone(tr, 0.004, 0.085, (t) => 520 + (980 - 520) * smooth(t / 0.07), (t) => Math.sin((Math.PI * t) / 0.085) * 0.32, [1, 0.25, 0.08]);
    burst(tr, rng, 0, 0.14, { type: "bp", f: 1500, f1: 4200, q: 0.9, gain: 0.08, env: (t) => Math.sin((Math.PI * t) / 0.14) });
    return finish(tr, 0.75);
  };

  SFX.ui_close = (rng, sr) => {
    const tr = new Track(0.22, sr);
    tone(tr, 0, 0.08, (t) => 900 - (900 - 430) * smooth(t / 0.07), (t) => Math.sin((Math.PI * t) / 0.08) * 0.32, [1, 0.25, 0.08]);
    burst(tr, rng, 0, 0.1, { type: "bp", f: 3800, f1: 1400, q: 0.9, gain: 0.07, env: (t) => Math.sin((Math.PI * t) / 0.1) });
    click(tr, rng, 0.075, 0.45, 3000);
    return finish(tr, 0.75);
  };

  SFX.ui_type = (rng, sr) => {
    const tr = new Track(0.08, sr);
    burst(tr, rng, 0, 0.004, { type: "bp", f: rng.range(2800, 4500), q: 1.2, atk: 0.0001, tau: 0.0005, gain: 0.7 });
    modes(tr, 0.0004, [[rng.range(280, 420), 0.3, 0.012], [rng.range(1000, 1500), 0.15, 0.006], [rng.range(2200, 2900), 0.06, 0.003]]);
    click(tr, rng, rng.range(0.006, 0.01), 0.25, 3000);
    modes(tr, 0.002, [[rng.range(4500, 6000), 0.03, 0.01]]);
    return finish(tr, 0.8);
  };

  // --- machines + mechanisms
  function starter(tr: Track, rng: Rng, t0: number, dur: number) {
    // electric starter whine loaded down by each compression stroke
    const comp = (t: number) => 0.5 + 0.5 * Math.cos(TAU * 7.5 * t);
    tone(tr, t0, dur, (t) => 150 + 25 * (t / dur) - 18 * comp(t), (t) => smooth(t / 0.05) * (1 - smooth((t - dur + 0.05) / 0.05)) * (0.12 + 0.05 * comp(t)), [1, 0.6, 0.45, 0.3, 0.22, 0.15, 0.1, 0.07]);
    burst(tr, rng, t0, dur, { type: "bp", f: 3200, q: 0.5, gain: 0.05, env: (t) => smooth(t / 0.05) * (1 - smooth((t - dur + 0.05) / 0.05)) });
    modes(tr, t0, [[rng.range(900, 1300), 0.2, 0.02], [rng.range(2200, 2800), 0.1, 0.01]]); // pinion engages
  }

  SFX.generator_start = (rng, sr) => {
    const tr = new Track(3.9, sr);
    const crankEnd = rng.range(1.0, 1.35);
    starter(tr, rng, 0, crankEnd + 0.05);
    let t = 0.06, rpm = 210;
    while (t < crankEnd) {
      burst(tr, rng, t, 0.09, { type: "lp", f: 260, atk: 0.006, tau: 0.03, gain: 0.32 });
      thump(tr, t, 70, 55, 0.01, 0.03, 0.18);
      t += 60 / rpm / 2;
      rpm += 12;
    }
    const rpmF = (tt: number) => {
      const x = Math.max(0, tt - crankEnd);
      return 1500 - 1200 * Math.exp(-x / 0.3) + 180 * (x / 0.4) * Math.exp(1 - x / 0.4);
    };
    diesel(tr, rng, crankEnd, 3.9, { rpm: rpmF, cyl: 4, gain: 1, fire: (tt) => (tt - crankEnd < 0.35 ? 0.6 : 0.985), strength: (tt) => (tt - crankEnd < 0.25 ? 1.35 : 1) });
    // fan + alternator coming up
    burst(tr, rng, crankEnd, 3.9 - crankEnd, { type: "bp", f: 900, q: 0.4, gain: 0.06, env: (tt) => smooth(tt / 1.2) });
    tone(tr, crankEnd, 3.9 - crankEnd, (tt) => (rpmF(tt + crankEnd) / 1500) * 100, (tt) => smooth(tt / 1.0) * 0.06, [1, 0.4, 0.25, 0.1]);
    return finish(tr);
  };

  SFX.generator_stop = (rng, sr) => {
    const tr = new Track(3.4, sr);
    const cut = 0.25;
    const rpm = (t: number) => (t < cut ? 1500 : 1500 * Math.exp(-(t - cut) / 0.55));
    const firing = (t: number) => (t < cut ? 1 : t < 0.9 ? 0.45 : t < 1.3 ? 0.12 : 0);
    diesel(tr, rng, 0, 2.6, { rpm, cyl: 4, gain: 1, fire: firing, strength: (t) => (t < cut ? 1 : Math.max(0.15, Math.exp(-(t - cut) / 0.9))) });
    // a couple of coughs
    for (let i = 0; i < rng.int(1, 3); i++) {
      const t = rng.range(0.35, 1.0);
      thump(tr, t, 110, 60, 0.01, 0.04, 0.6);
      burst(tr, rng, t, 0.12, { type: "bp", f: 700, q: 0.6, atk: 0.001, tau: 0.03, gain: 0.35 });
    }
    // the last shudder on the mounts + a cooling tick
    thump(tr, 2.15, 48, 34, 0.05, 0.12, 0.55);
    clang(tr, rng, 2.17, 210, 0.08, 0.5);
    modes(tr, 3.05, [[rng.range(4200, 5200), 0.03, 0.01]]);
    burst(tr, rng, 0, 2.2, { type: "bp", f: 900, q: 0.4, gain: 0.06, env: (t) => (t < cut ? 1 : Math.exp(-(t - cut) / 0.6)) });
    return finish(tr);
  };

  SFX.elevator_start = (rng, sr) => {
    const tr = new Track(2.6, sr);
    bell(tr, 0, 1180, 0.32);
    bell(tr, 0.32, 1180, 0.3);
    burst(tr, rng, 0.75, 0.4, { type: "hp", f: 2500, atk: 0.003, tau: 0.12, gain: 0.25 });
    thump(tr, 0.76, 95, 60, 0.02, 0.05, 0.6);
    modes(tr, 0.76, [[410, 0.15, 0.05], [905, 0.1, 0.03]]);
    tone(tr, 0.85, 1.75, (t) => 30 + 80 * smooth(t / 1.2), (t) => smooth(t / 0.4) * 0.13, [1, 0.5, 0.3, 0.2]);
    tone(tr, 0.85, 1.75, (t) => 360 + 960 * smooth(t / 1.2), (t) => smooth(t / 0.6) * 0.025, [1, 0.3]);
    clang(tr, rng, 0.95, 260, 0.3, 0.6);
    phisem(tr, rng, 0.95, 0.6, { rate: 400, energy: (t) => Math.exp(-t / 0.2), res: [{ f: 1700, jit: 0.4, bw: 600, g: 1 }, { f: 3300, jit: 0.3, bw: 900, g: 0.6 }], tau: 0.004, gain: 0.6 });
    creak(tr, rng, 1.0, 0.7, { f: (u) => 70 + 40 * u, res: [[220, 8, 1], [480, 8, 0.6], [900, 6, 0.3]], gain: 0.3 });
    return finish(tr);
  };

  SFX.elevator_stop = (rng, sr) => {
    const tr = new Track(2.4, sr);
    tone(tr, 0, 1.0, (t) => 110 - 85 * smooth(t / 1.0), (t) => (1 - smooth(t / 1.0)) * 0.13, [1, 0.5, 0.3, 0.2]);
    tone(tr, 0, 1.0, (t) => 1320 - 1100 * smooth(t / 1.0), (t) => (1 - smooth(t / 0.9)) * 0.025, [1, 0.3]);
    thump(tr, 0.9, 72, 45, 0.03, 0.08, 0.8);
    clang(tr, rng, 0.9, 180, 0.35, 0.7);
    tone(tr, 0.9, 0.16, (t) => 2100 + 120 * Math.sin(t * 90), (t) => Math.sin((Math.PI * t) / 0.16) * 0.05, [1, 0.3]);
    thump(tr, 1.02, 60, 40, 0.03, 0.06, 0.35);
    thump(tr, 1.27, 55, 40, 0.03, 0.06, 0.18);
    phisem(tr, rng, 1.0, 0.6, { rate: 400, energy: (t) => Math.exp(-t / 0.18), res: [{ f: 1700, jit: 0.4, bw: 600, g: 1 }, { f: 3300, jit: 0.3, bw: 900, g: 0.6 }], tau: 0.004, gain: 0.6 });
    bell(tr, 1.6, 1180, 0.28);
    return finish(tr);
  };

  SFX.gate = (rng, sr) => {
    const tr = new Track(1.9, sr);
    modes(tr, 0, [[rng.range(2200, 2800), 0.15, 0.006], [rng.range(4000, 4800), 0.08, 0.003]]);
    burst(tr, rng, 0.05, 0.62, { type: "lp", f: 700, q: 0.7, gain: 0.3, env: (t) => smooth(t / 0.08) * (1 - smooth((t - 0.5) / 0.12)) });
    phisem(tr, rng, 0.05, 0.62, { rate: 300, energy: () => 0.8, res: [{ f: 1800, jit: 0.3, bw: 700, g: 1 }, { f: 3600, jit: 0.3, bw: 1100, g: 0.6 }], tau: 0.005, gain: 0.5 });
    tone(tr, 0.1, 0.45, (t) => 2400 + 180 * Math.sin(TAU * 13 * t), (t) => Math.sin((Math.PI * t) / 0.45) * 0.015, [1]);
    clang(tr, rng, 0.68, rng.range(150, 175), 0.6, 1.1);
    thump(tr, 0.68, 120, 70, 0.01, 0.04, 0.45);
    modes(tr, 0.745, [[rng.range(2500, 3200), 0.18, 0.008], [rng.range(3900, 4600), 0.1, 0.005]]);
    click(tr, rng, 0.745, 0.2, 4000);
    phisem(tr, rng, 0.7, 0.6, { rate: 500, energy: (t) => Math.exp(-t / 0.15), res: [{ f: 1800, jit: 0.3, bw: 700, g: 1 }, { f: 3600, jit: 0.3, bw: 1100, g: 0.6 }], tau: 0.004, gain: 0.5 });
    return finish(tr);
  };

  SFX.blast = (rng, sr) => {
    const tr = new Track(6.8, sr);
    burst(tr, rng, 0, 0.012, { type: "none", atk: 0.00005, tau: 0.0012, gain: 1.2 });
    // the boom: two falling sines + a sweeping low noise, saturated
    thump(tr, 0, 62, 27, 0.35, 0.7, 1.0, 0.004);
    thump(tr, 0, 95, 40, 0.2, 0.45, 0.55, 0.003);
    burst(tr, rng, 0, 2.6, { type: "lp", f: 1100, f1: 110, q: 0.6, atk: 0.003, tau: 0.5, gain: 1.1 });
    burst(tr, rng, 0, 1.4, { type: "bp", f: 400, f1: 150, q: 0.5, atk: 0.002, tau: 0.25, gain: 0.6 });
    // the pressure wave comes back off the tunnel walls
    thump(tr, rng.range(0.13, 0.2), 48, 30, 0.2, 0.35, 0.45, 0.01);
    burst(tr, rng, 0.16, 1.2, { type: "lp", f: 500, f1: 120, atk: 0.02, tau: 0.3, gain: 0.35 });
    const boom = tr.d.slice(0, Math.round(2.8 * sr));
    softclip(boom, 1.8);
    tr.d.set(boom);
    // the rock rain
    for (let i = 0; i < 16; i++) chunk(tr, rng, 0.25 + Math.pow(rng.next(), 1.4) * 1.6, rng.range(0.2, 0.55));
    for (let i = 0; i < 70; i++) stone(tr, rng, 0.3 + Math.pow(rng.next(), 1.3) * 2.8, rng.range(0.05, 0.22), 600, 2200);
    debris(tr, rng, 0.35, 4.2, { count: 420, fLo: 1400, fHi: 7000, gLo: 0.02, gHi: 0.09, shape: 1.7 });
    burst(tr, rng, 0.25, 4.5, { type: "bp", f: 2400, q: 0.5, gain: 0.08, env: (t) => smooth(t / 0.3) * Math.exp(-t / 1.4) });
    burst(tr, rng, 0.5, 6.0, { type: "lp", f: 90, q: 0.7, gain: 0.55, color: "brown", env: (t) => smooth(t / 0.6) * Math.exp(-t / 1.6) });
    return finish(tr, 0.92);
  };

  SFX.rumble = (rng, sr) => {
    const tr = new Track(3.8, sr);
    burst(tr, rng, 0, 3.8, { type: "lp", f: 95, q: 0.7, gain: 1.0, color: "brown", env: (t) => smooth(t / 0.7) * (1 - smooth((t - 2.2) / 1.5)) });
    tone(tr, 0, 3.8, (t) => 34 + 4 * Math.sin(TAU * 0.7 * t), (t) => smooth(t / 0.8) * (1 - smooth((t - 2.0) / 1.6)) * 0.25 * (0.7 + 0.3 * Math.sin(TAU * 1.3 * t)), [1, 0.3]);
    crunch(tr, rng, 0.2, 3.0, { f: 420, q: 0.5, density: 260, gain: 0.5, env: (t) => Math.sin((Math.PI * t) / 3.0) });
    debris(tr, rng, 1.2, 2.2, { count: rng.int(8, 14), fLo: 1200, fHi: 4500, gLo: 0.02, gHi: 0.07, shape: 1 });
    return finish(tr, 0.85);
  };

  SFX.install = (rng, sr) => {
    const tr = new Track(3.1, sr);
    thump(tr, 0, 75, 42, 0.03, 0.18, 1.0, 0.002);
    thump(tr, 0, 140, 80, 0.01, 0.05, 0.5);
    clang(tr, rng, 0, rng.range(150, 200), 0.32, 0.5);
    phisem(tr, rng, 0, 0.3, { rate: 3000, energy: (t) => Math.exp(-t / 0.06), res: [{ f: 1800, jit: 0.5, bw: 1500, g: 1 }], tau: 0.003, gain: 0.5 });
    phisem(tr, rng, 0.35, 0.3, { rate: 250, energy: () => 0.8, res: [{ f: 2400, jit: 0.4, bw: 600, g: 1 }, { f: 4100, jit: 0.3, bw: 900, g: 0.5 }], tau: 0.005, gain: 0.4 });
    // hydraulic pump building pressure
    tone(tr, 0.7, 1.05, (t) => 380 + 140 * smooth(t / 1.0), (t) => smooth(t / 0.08) * (1 - smooth((t - 0.95) / 0.1)) * 0.12, [1, 0.55, 0.4, 0.25, 0.15, 0.1]);
    burst(tr, rng, 0.7, 1.05, { type: "bp", f: 1200, q: 0.8, gain: 0.06, env: (t) => smooth(t / 0.08) * (1 - smooth((t - 0.95) / 0.1)) });
    burst(tr, rng, 1.76, 0.8, { type: "hp", f: 3000, atk: 0.002, tau: 0.22, gain: 0.35 });
    thump(tr, 1.76, 90, 60, 0.02, 0.04, 0.4);
    // impact wrench on the anchor bolts
    for (const t0 of [2.1, 2.45]) {
      for (let t = 0; t < 0.22; t += 1 / 28) modes(tr, t0 + t, [[rng.range(1500, 1900), 0.12, 0.006], [rng.range(2800, 3300), 0.07, 0.004]]);
      tone(tr, t0, 0.24, () => 820, (t) => Math.sin((Math.PI * t) / 0.24) * 0.03, [1, 0.4, 0.2]);
    }
    return finish(tr);
  };

  SFX.door = (rng, sr) => {
    const tr = new Track(1.7, sr);
    modes(tr, 0, [[rng.range(2000, 2500), 0.2, 0.008], [rng.range(3800, 4400), 0.1, 0.004]]);
    click(tr, rng, 0, 0.25, 3500);
    const f0 = rng.range(330, 420), f1 = rng.range(560, 680);
    creak(tr, rng, 0.08, 0.55, { f: (u) => f0 + (f1 - f0) * Math.sin(Math.PI * u * 0.8), jitter: 0.04, res: [[rng.range(480, 560), 9, 1], [rng.range(1050, 1250), 8, 0.6], [rng.range(1900, 2300), 7, 0.35], [rng.range(3100, 3500), 6, 0.15]], gain: 2.2 });
    burst(tr, rng, 0.1, 0.4, { type: "bp", f: 400, q: 0.5, gain: 0.06, env: (t) => Math.sin((Math.PI * t) / 0.4) });
    const tc = rng.range(1.0, 1.1);
    modes(tr, tc, [[rng.range(88, 100), 0.5, 0.09], [rng.range(170, 190), 0.35, 0.07], [rng.range(250, 275), 0.25, 0.05], [rng.range(395, 430), 0.15, 0.035]]);
    thump(tr, tc, 120, 75, 0.01, 0.04, 0.4);
    modes(tr, tc + 0.015, [[rng.range(2400, 2900), 0.18, 0.006], [rng.range(4200, 4700), 0.08, 0.003]]);
    click(tr, rng, tc + 0.015, 0.2, 3500);
    return finish(tr);
  };

  SFX.train_whistle = (rng, sr) => {
    const tr = new Track(3.7, sr);
    const chord = [369.99, 440, 554.37, 659.26].map((f) => f * rng.range(0.995, 1.005));
    const blast = (t0: number, d: number) => {
      for (const f of chord) {
        const pitch = (t: number) => f * (1 - 0.06 * Math.exp(-t / 0.12)) * (1 + 0.0035 * Math.sin(TAU * 5.2 * t + f)) * (t > d ? 1 - 0.03 * smooth((t - d) / 0.18) : 1);
        const amp = (t: number) => smooth(t / 0.09) * (t > d ? Math.exp(-(t - d) / 0.06) : 1) * 0.16;
        tone(tr, t0, d + 0.3, pitch, amp, [1, 0.35, 0.12, 0.05]);
        burst(tr, rng, t0, d + 0.3, { type: "bp", f, q: 8, gain: 0.25, env: amp });
      }
      burst(tr, rng, t0, 0.25, { type: "hp", f: 2500, atk: 0.01, tau: 0.08, gain: 0.08 });
      burst(tr, rng, t0 + d, 0.3, { type: "hp", f: 2500, atk: 0.01, tau: 0.08, gain: 0.06 });
    };
    blast(0, 1.5);
    blast(1.95, 0.75);
    filt(tr, "lp", 6500, 0.7);
    softclip(tr.d, 1.3);
    return finish(tr);
  };

  SFX.sit = (rng, sr) => {
    const tr = new Track(0.8, sr);
    burst(tr, rng, 0, 0.32, { type: "bp", f: 2600, q: 0.7, gain: 0.05, env: (t) => Math.sin((Math.PI * t) / 0.32) * (0.6 + 0.4 * Math.sin(t * 160)) });
    creak(tr, rng, 0.05, 0.3, { f: (u) => 250 + 170 * u, res: [[rng.range(560, 650), 10, 1], [rng.range(1300, 1500), 9, 0.5], [rng.range(2500, 2800), 7, 0.25]], gain: 1.4 });
    burst(tr, rng, 0.12, 0.2, { type: "lp", f: 160, atk: 0.004, tau: 0.04, gain: 1.2 });
    thump(tr, 0.12, 110, 70, 0.01, 0.03, 0.25);
    burst(tr, rng, 0.14, 0.25, { type: "hp", f: 4000, atk: 0.01, tau: 0.06, gain: 0.02 });
    return finish(tr, 0.8);
  };

  SFX.stand = (rng, sr) => {
    const tr = new Track(0.85, sr);
    creak(tr, rng, 0, 0.26, { f: (u) => 420 - 120 * u, res: [[rng.range(560, 650), 10, 1], [rng.range(1300, 1500), 9, 0.5], [rng.range(2500, 2800), 7, 0.25]], gain: 0.35 });
    burst(tr, rng, 0.02, 0.3, { type: "bp", f: 1200, q: 0.6, gain: 0.1, env: (t) => Math.sin((Math.PI * t) / 0.3) });
    burst(tr, rng, 0.22, 0.4, { type: "lp", f: 500, q: 0.8, gain: 0.25, env: (t) => Math.sin((Math.PI * t) / 0.4) * (0.7 + 0.3 * Math.sin(t * 220)) });
    for (let i = 0; i < 4; i++) modes(tr, 0.24 + i * rng.range(0.06, 0.09), [[rng.range(1800, 2600), 0.03, 0.004]]);
    modes(tr, 0.05, [[rng.range(3000, 3600), 0.04, 0.012]]);
    return finish(tr, 0.8);
  };

  // --- footsteps (synthesised; CC0 recordings replace some of these when present)
  SFX.step_gravel = (rng, sr) => {
    const tr = new Track(0.34, sr);
    const heel = rng.range(0.06, 0.09), toe = rng.range(0.07, 0.11);
    const energy = (t: number) => Math.exp(-Math.pow((t - 0.012) / heel, 2) * 2) + 0.6 * Math.exp(-Math.pow((t - toe - 0.04) / 0.05, 2) * 2);
    phisem(tr, rng, 0, 0.32, { rate: 2600, energy, res: [{ f: 2200, jit: 0.5, bw: 1500, g: 1 }, { f: 4600, jit: 0.4, bw: 2500, g: 0.7 }, { f: 900, jit: 0.3, bw: 600, g: 0.5 }], tau: 0.0025, gain: 1 });
    thump(tr, 0, rng.range(80, 100), 55, 0.01, 0.025, 0.35);
    burst(tr, rng, 0, 0.18, { type: "lp", f: 600, q: 0.7, gain: 0.25, env: energy });
    return finish(tr, 0.85);
  };

  SFX.step_wood = (rng, sr) => {
    const tr = new Track(0.38, sr);
    click(tr, rng, 0, 0.35, 2000, 0.0008);
    modes(tr, 0, [[rng.range(140, 190), 0.5, 0.05], [rng.range(290, 360), 0.35, 0.035], [rng.range(520, 650), 0.2, 0.02], [rng.range(900, 1200), 0.1, 0.012]], 0.0008);
    const t2 = rng.range(0.07, 0.1);
    modes(tr, t2, [[rng.range(150, 200), 0.18, 0.04], [rng.range(300, 380), 0.12, 0.025]], 0.001);
    click(tr, rng, t2, 0.12, 2400, 0.0006);
    burst(tr, rng, 0, 0.12, { type: "bp", f: 1800, q: 0.6, atk: 0.001, tau: 0.02, gain: 0.08 });
    if (rng.chance(0.3)) creak(tr, rng, 0.04, 0.2, { f: (u) => 300 + 200 * u, res: [[rng.range(500, 700), 10, 1], [rng.range(1200, 1500), 8, 0.4]], gain: 0.15 });
    return finish(tr, 0.85);
  };

  SFX.step_rock = (rng, sr) => {
    const tr = new Track(0.28, sr);
    click(tr, rng, 0, 0.6, rng.range(2600, 3400), 0.0006);
    thump(tr, 0, rng.range(90, 110), 60, 0.01, 0.02, 0.5);
    phisem(tr, rng, 0, 0.1, { rate: 1200, energy: (t) => Math.exp(-t / 0.035), res: [{ f: 3000, jit: 0.4, bw: 1500, g: 1 }, { f: 5200, jit: 0.4, bw: 2500, g: 0.6 }], tau: 0.002, gain: 0.6 });
    const t2 = rng.range(0.06, 0.09);
    click(tr, rng, t2, 0.3, 3000, 0.0005);
    thump(tr, t2, 100, 65, 0.01, 0.015, 0.2);
    phisem(tr, rng, t2, 0.08, { rate: 900, energy: (t) => Math.exp(-t / 0.03), res: [{ f: 3400, jit: 0.4, bw: 1500, g: 1 }], tau: 0.002, gain: 0.4 });
    return finish(tr, 0.85);
  };

  SFX.step_metal = (rng, sr) => {
    const tr = new Track(0.5, sr);
    const plate = (t: number, g: number) => {
      modes(tr, t, [[rng.range(320, 420), 0.35 * g, 0.09], [rng.range(760, 900), 0.3 * g, 0.07], [rng.range(1350, 1600), 0.22 * g, 0.05], [rng.range(2300, 2800), 0.15 * g, 0.035], [rng.range(3500, 4200), 0.08 * g, 0.02]].map((m) => [m[0], m[1], m[2], rng.range(0, 6)] as Mode), 0.0004);
      click(tr, rng, t, 0.4 * g, 3000, 0.0006);
      thump(tr, t, 110, 70, 0.01, 0.02, 0.3 * g);
    };
    plate(0, 1);
    plate(rng.range(0.065, 0.09), 0.45);
    phisem(tr, rng, 0, 0.15, { rate: 500, energy: (t) => Math.exp(-t / 0.05), res: [{ f: 2600, jit: 0.3, bw: 800, g: 1 }, { f: 4400, jit: 0.3, bw: 1200, g: 0.5 }], tau: 0.004, gain: 0.35 });
    return finish(tr, 0.85);
  };

  // =================================================================== loops: layers + events
  // A layer renders one seamless circular buffer; events are one-shots the engine schedules live.
  /** a layer is one seamless circular track, or a stereo pair of them */
  const LAYERS: Record<string, (rng: Rng) => Track | Track[]> = {};
  const EVENTS: Record<string, (rng: Rng, sr: number) => Float32Array> = {};
  const SR_LO = 24000;
  const SR_MID = 32000;

  /** percussive drill / breaker: `rate` blows per second, baked into a circular track */
  function blows(tr: Track, rng: Rng, rate: number, o: { metal: number[]; metalG: number; tau: number; crunchF: number; crunchG: number; air?: number; airF?: number; jitter?: number; ring?: Array<[number, number]> }) {
    const n = Math.max(1, Math.round(rate * tr.dur)), per = tr.dur / n;
    for (let i = 0; i < n; i++) {
      const t = i * per + rng.bi() * per * (o.jitter ?? 0.06);
      const g = rng.range(0.8, 1.2);
      modes(tr, t, o.metal.map((f, j) => [f * rng.range(0.97, 1.03), (o.metalG * g) / (j + 1), o.tau / (1 + j * 0.3), rng.range(0, 6)] as Mode), 0.0002);
      crunch(tr, rng, t, 0.02, { f: o.crunchF, density: 5000, gain: o.crunchG * g, tau: 0.006 });
      if (o.air) burst(tr, rng, t + per * 0.45, per * 0.8, { type: "bp", f: o.airF ?? 2800, q: 0.6, atk: 0.002, tau: per * 0.25, gain: o.air * g });
      if (o.ring) modes(tr, t, o.ring.map(([f, a]) => [f * rng.range(0.995, 1.005), a * g, 0.03, rng.range(0, 6)] as Mode));
    }
  }

  function motorLayer(rng: Rng, L: number, hum: number, whine: number): Track {
    const tr = new Track(L, SR_LO, true);
    tone(tr, 0, L, () => fq(hum, L), () => 0.08, [1, 0.45, 0.3, 0.15]);
    tone(tr, 0, L, () => fq(whine, L), () => 0.012, [1, 0.3]);
    noiseBed(tr, rng, { filt: [["bp", 1100, 0.5]], gain: 0.25 });
    return tr;
  }

  function conveyorLayer(rng: Rng, L: number, rate: number): Track {
    const tr = new Track(L, SR_LO, true);
    const n = Math.round(rate * L);
    for (let i = 0; i < n; i++) {
      const t = i * (L / n) + rng.bi() * 0.004;
      modes(tr, t, [[rng.range(480, 560), 0.12, 0.02], [rng.range(1150, 1350), 0.08, 0.012], [rng.range(2400, 2800), 0.04, 0.006]]);
    }
    phisem(tr, rng, 0, L, { rate: 400, energy: () => 0.7, res: [{ f: 1000, jit: 0.5, bw: 700, g: 1 }, { f: 2500, jit: 0.5, bw: 1200, g: 0.5 }], tau: 0.004, gain: 0.5 });
    tone(tr, 0, L, () => fq(1900, L), (t) => 0.006 * (0.5 + 0.5 * Math.sin(TAU * fq(0.5, L) * t)), [1]);
    noiseBed(tr, rng, { filt: [["lp", 300, 0.7]], gain: 0.25 });
    return tr;
  }

  function hydDrill(rng: Rng, rate: number, metal: number[], rot: number): Track {
    const L = 4, tr = new Track(L, SR_MID, true);
    blows(tr, rng, rate, { metal, metalG: 0.3, tau: 0.007, crunchF: 900, crunchG: 0.35 });
    tone(tr, 0, L, () => fq(rot, L), () => 0.02, [1, 0.4]);
    noiseBed(tr, rng, { filt: [["bp", 3500, 0.6]], gain: 0.15 });
    noiseBed(tr, rng, { filt: [["lp", 150, 0.7]], gain: 0.4, am: (t) => 0.6 + 0.4 * Math.abs(Math.sin(Math.PI * rate * t)) });
    return tr;
  }

  function hydraulicHiss(rng: Rng, sr: number): Float32Array {
    const tr = new Track(1.3, sr);
    tone(tr, 0, 0.7, (t) => 300 + 120 * smooth(t / 0.6), (t) => Math.sin((Math.PI * t) / 0.7) * 0.08, [1, 0.5, 0.3, 0.2]);
    burst(tr, rng, 0.55, 0.6, { type: "hp", f: 2000, atk: 0.004, tau: 0.15, gain: 0.3 });
    thump(tr, 0.6, 85, 55, 0.02, 0.05, 0.4);
    clang(tr, rng, 0.6, rng.range(200, 260), 0.15, 0.4);
    return finish(tr, 0.85);
  }

  function rodChange(rng: Rng, sr: number): Float32Array {
    const tr = new Track(1.6, sr);
    clang(tr, rng, 0, rng.range(480, 560), 0.4, 0.8);
    const n = rng.int(3, 5);
    for (let i = 0; i < n; i++) modes(tr, 0.35 + i * 0.09, [[rng.range(2200, 2800), 0.12, 0.008], [rng.range(4000, 4500), 0.06, 0.004]]);
    tone(tr, 0.3, 0.8, (t) => 260 + 60 * t, (t) => Math.sin((Math.PI * t) / 0.8) * 0.06, [1, 0.5, 0.3]);
    return finish(tr, 0.85);
  }

  function chunkEvent(rng: Rng, sr: number): Float32Array {
    const tr = new Track(1.0, sr);
    chunk(tr, rng, 0, 0.7);
    debris(tr, rng, 0.03, 0.55, { count: 8, fLo: 1400, fHi: 5000, gLo: 0.03, gHi: 0.12 });
    return finish(tr, 0.85);
  }

  function crusherLayer(rng: Rng): Track {
    const L = 6, tr = new Track(L, SR_LO, true);
    tone(tr, 0, L, () => fq(42, L), (t) => 0.08 * (0.8 + 0.2 * Math.sin(TAU * fq(5, L) * t)), [1, 0.5, 0.3]);
    for (let i = 0; i < 10; i++) {
      const t = i * 0.6 + rng.bi() * 0.03, g = rng.range(0.5, 1);
      crunch(tr, rng, t, 0.2, { f: 900, density: 9000, gain: 0.5 * g, tau: 0.06 });
      thump(tr, t, 95, 55, 0.01, 0.05, 0.4 * g);
      if (rng.chance(0.4)) chunk(tr, rng, t + 0.05, 0.3 * g);
    }
    noiseBed(tr, rng, { color: "brown", filt: [["lp", 160, 0.7]], gain: 0.6 });
    return tr;
  }

  function waterLayer(rng: Rng): Track {
    const L = 8, tr = new Track(L, SR_MID, true);
    noiseBed(tr, rng, { color: "pink", filt: [["lp", 1200, 0.7]], gain: 0.6, am: (t) => 0.85 + 0.15 * Math.sin(TAU * fq(0.6, L) * t) });
    noiseBed(tr, rng, { filt: [["hp", 4000, 0.7]], gain: 0.1 });
    const n = Math.round(80 * L);
    for (let i = 0; i < n; i++) bubble(tr, rng.range(0, L), rng.log(300, 1400), rng.range(1.2, 1.8), rng.range(0.008, 0.03), rng.range(0.01, 0.05));
    return tr;
  }

  // --- player tools
  LAYERS["hammer:bed"] = (rng) => {
    const tr = new Track(4, SR_MID, true);
    blows(tr, rng, 25, { metal: [1000, 2100, 3400], metalG: 0.35, tau: 0.008, crunchF: 1500, crunchG: 0.35, air: 0.22, airF: 2800 });
    noiseBed(tr, rng, { filt: [["lp", 140, 0.7]], gain: 0.9, am: (t) => 0.5 + 0.5 * Math.abs(Math.sin(Math.PI * 25 * t)) });
    noiseBed(tr, rng, { filt: [["hp", 3500, 0.7]], gain: 0.05 });
    return tr;
  };

  LAYERS["drill:bed"] = (rng) => {
    const L = 4, tr = new Track(L, SR_MID, true);
    tone(tr, 0, L, () => fq(355, L), (t) => 0.1 * (1 + 0.08 * Math.sin(TAU * fq(3, L) * t)), [1, 0.5, 0.35, 0.25, 0.18, 0.12, 0.08]);
    tone(tr, 0, L, () => fq(1240, L), (t) => 0.035 * (1 + 0.5 * Math.sin(TAU * fq(14, L) * t)), [1, 0.3]);
    noiseBed(tr, rng, { filt: [["bp", 2200, 0.5]], gain: 0.5, am: (t) => 0.55 + 0.2 * Math.sin(TAU * fq(23, L) * t) + 0.15 * Math.sin(TAU * fq(37, L) * t + 1) + 0.1 * Math.sin(TAU * fq(61, L) * t + 2) });
    noiseBed(tr, rng, { filt: [["hp", 5000, 0.7]], gain: 0.04 });
    for (let i = 0; i < 5; i++) {
      const t = rng.range(0, L), d = rng.range(0.04, 0.12), f = rng.range(2100, 2600);
      tone(tr, t, d, () => f, (u) => Math.sin((Math.PI * u) / d) * 0.04, [1, 0.2]);
    }
    for (let i = 0; i < 24; i++) bubble(tr, rng.range(0, L), rng.range(400, 900), 1.6, rng.range(0.006, 0.014), 0.025);
    return tr;
  };

  // --- infrastructure
  LAYERS["generator:bed"] = (rng) => {
    const L = 6, tr = new Track(L, SR_MID, true);
    diesel(tr, rng, 0, L, { rpm: () => 1500, cyl: 4, gain: 1 });
    tone(tr, 0, L, () => fq(100, L), () => 0.05, [1, 0.4, 0.25, 0.1]);
    tone(tr, 0, L, () => fq(1180, L), () => 0.006, [1]);
    noiseBed(tr, rng, { filt: [["bp", 900, 0.4]], gain: 0.25 });
    tone(tr, 0, L, () => fq(225, L), () => 0.012, [1, 0.3]);
    for (let i = 0; i < 40; i++) modes(tr, rng.range(0, L), [[rng.range(1800, 3200), rng.range(0.01, 0.03), 0.006]]);
    return tr;
  };

  LAYERS["alarm:bed"] = (rng) => {
    const L = 2.4, tr = new Track(L, SR_MID, true);
    const saw = Array.from({ length: 32 }, (_, k) => 1 / (k + 1));
    for (let c = 0; c < 2; c++) {
      tone(tr, c * 1.2, 0.8, (t) => 410 * (0.8 + 0.2 * smooth(t / 0.12)) * (1 + 0.004 * Math.sin(TAU * 130 * t)), (t) => smooth(t / 0.025) * (t > 0.72 ? Math.exp(-(t - 0.72) / 0.02) : 1) * 0.25, saw);
    }
    filt(tr, "peak", 900, 2, 9);
    filt(tr, "peak", 2600, 3, 6);
    filt(tr, "hp", 250, 0.7);
    softclip(tr.d, 2.2);
    void rng;
    return tr;
  };

  LAYERS["elevator:bed"] = (rng) => {
    const L = 8, tr = new Track(L, SR_MID, true);
    tone(tr, 0, L, () => fq(98, L), (t) => 0.08 * (1 + 0.15 * Math.sin(TAU * fq(0.5, L) * t)), [1, 0.5, 0.3, 0.2]);
    tone(tr, 0, L, (t) => fq(73, L) * (1 + 0.012 * Math.sin(TAU * fq(0.25, L) * t)), () => 0.06, [1, 0.6, 0.45, 0.3, 0.2]);
    noiseBed(tr, rng, { filt: [["lp", 500, 0.7]], gain: 0.5, am: (t) => 0.8 + 0.2 * Math.sin(TAU * fq(0.375, L) * t) });
    phisem(tr, rng, 0, L, { rate: 40, energy: (t) => 0.6 + 0.4 * Math.sin(TAU * fq(0.5, L) * t), res: [{ f: 1600, jit: 0.4, bw: 600, g: 1 }, { f: 3200, jit: 0.3, bw: 900, g: 0.6 }], tau: 0.004, gain: 0.4 });
    return tr;
  };
  EVENTS["elevator:clank"] = (rng, sr) => {
    const tr = new Track(1.0, sr);
    clang(tr, rng, 0, rng.range(280, 380), 0.5, 0.35);
    thump(tr, 0, 110, 70, 0.01, 0.03, 0.35);
    if (rng.chance(0.4)) clang(tr, rng, rng.range(0.08, 0.16), rng.range(300, 420), 0.25, 0.3);
    return finish(tr, 0.85);
  };
  EVENTS["elevator:creak"] = (rng, sr) => {
    const tr = new Track(1.4, sr);
    creak(tr, rng, 0, rng.range(0.6, 1.1), { f: (u) => 70 + 50 * Math.sin(Math.PI * u), res: [[230, 8, 1], [500, 8, 0.6], [940, 6, 0.3]], gain: 0.5 });
    return finish(tr, 0.8);
  };

  LAYERS["train:bed"] = (rng) => {
    const L = 8, tr = new Track(L, SR_MID, true);
    const pat = [1, 0.62, 0.88, 0.55];
    for (let i = 0; i < 24; i++) {
      const t = i * (L / 24) + rng.bi() * 0.012, s = pat[i % 4] * rng.range(0.9, 1.1);
      burst(tr, rng, t, 0.32, { type: "bp", f: 950, f1: 600, q: 0.5, atk: 0.006, tau: 0.085, gain: 0.55 * s });
      burst(tr, rng, t, 0.2, { type: "lp", f: 140, atk: 0.005, tau: 0.06, gain: 0.5 * s });
    }
    noiseBed(tr, rng, { color: "pink", filt: [["lp", 220, 0.7]], gain: 0.6 });
    for (let k = 0; k < 4; k++) {
      for (const dt of [0, 0.12]) {
        const t = k * 2 + 0.3 + dt;
        modes(tr, t, [[rng.range(600, 800), 0.25, 0.02], [rng.range(1200, 1500), 0.15, 0.012]]);
        thump(tr, t, 110, 70, 0.01, 0.02, 0.35);
      }
    }
    for (let k = 0; k < 6; k++) burst(tr, rng, k * (L / 6) + 0.7, 0.25, { type: "lp", f: 180, atk: 0.02, tau: 0.06, gain: 0.25 });
    return tr;
  };
  EVENTS["train:hiss"] = (rng, sr) => {
    const tr = new Track(1.8, sr);
    burst(tr, rng, 0, 1.7, { type: "hp", f: 2200, q: 0.7, gain: 0.5, env: (t) => smooth(t / 0.15) * (1 - smooth((t - 1.2) / 0.5)) });
    return finish(tr, 0.8);
  };
  EVENTS["train:bell"] = (rng, sr) => {
    const tr = new Track(2.6, sr);
    const f = rng.range(700, 760);
    bell(tr, 0, f, 0.4, 1.4);
    bell(tr, 0.9, f, 0.36, 1.4);
    return finish(tr, 0.8);
  };

  LAYERS["wind:bed"] = (rng) => {
    const L = 12, tr = new Track(L, SR_MID, true);
    const p1 = rng.range(0, 6), p2 = rng.range(0, 6), p3 = rng.range(0, 6);
    const g = (t: number) => clamp(0.55 + 0.25 * Math.sin((TAU * t) / L + p1) + 0.15 * Math.sin((TAU * 2 * t) / L + p2) + 0.08 * Math.sin((TAU * 5 * t) / L + p3), 0.1, 1);
    noiseBed(tr, rng, { color: "pink", filt: [["bp", (t) => 300 + 500 * g(t), 0.6]], gain: 1.0, am: (t) => Math.pow(g(t), 1.5) });
    noiseBed(tr, rng, { filt: [["bp", (t) => 1800 + 1200 * g(t), 3]], gain: 0.25, am: (t) => Math.pow(g(t), 3) });
    noiseBed(tr, rng, { filt: [["hp", 3500, 0.7]], gain: 0.15, am: (t) => g(t) * g(t) });
    return tr;
  };

  LAYERS["fire:bed"] = (rng) => {
    const L = 12, tr = new Track(L, SR_MID, true);
    const fl = (t: number) => 0.65 + 0.15 * Math.sin(TAU * fq(0.7, L) * t) + 0.12 * Math.sin(TAU * fq(1.3, L) * t + 1) + 0.08 * Math.sin(TAU * fq(2.9, L) * t + 2);
    noiseBed(tr, rng, { color: "brown", filt: [["lp", 350, 0.7]], gain: 1.2, am: fl });
    noiseBed(tr, rng, { filt: [["bp", 900, 0.7]], gain: 0.15, am: fl });
    noiseBed(tr, rng, { filt: [["hp", 4500, 0.7]], gain: 0.05, am: (t) => fl(t) * fl(t) });
    for (let i = 0; i < 9 * L; i++) {
      burst(tr, rng, rng.range(0, L), 0.02, { type: "bp", f: rng.range(1500, 5000), q: 1.2, atk: 0.0001, tau: rng.range(0.0015, 0.004), gain: Math.min(1, rng.exp(0.25)) * 0.9 });
    }
    for (let i = 0; i < Math.round(0.4 * L); i++) {
      const t = rng.range(0, L), k = rng.int(2, 3);
      for (let j = 0; j < k; j++) burst(tr, rng, t + j * rng.range(0.008, 0.02), 0.02, { type: "bp", f: rng.range(1200, 3500), q: 1, atk: 0.0001, tau: 0.003, gain: rng.range(0.8, 1.4) });
    }
    for (let i = 0; i < L; i++) modes(tr, rng.range(0, L), [[rng.range(300, 600), rng.range(0.1, 0.3), 0.01]]);
    return tr;
  };

  // --- the twelve machines
  LAYERS["machine_pick_crew:bed"] = (rng) => {
    const L = 10, tr = new Track(L, SR_LO, true);
    noiseBed(tr, rng, { color: "pink", filt: [["lp", 320, 0.7]], gain: 0.4, am: (t) => 0.7 + 0.3 * Math.sin(TAU * fq(0.3, L) * t) });
    phisem(tr, rng, 0, L, { rate: 12, energy: () => 0.5, res: [{ f: 1800, jit: 0.5, bw: 900, g: 1 }], tau: 0.003, gain: 0.5 });
    return tr;
  };
  EVENTS["machine_pick_crew:strike"] = (rng, sr) => pickHit(rng, sr, false);
  EVENTS["machine_pick_crew:shovel"] = (rng, sr) => {
    const tr = new Track(1.7, sr);
    const d = rng.range(0.35, 0.55);
    phisem(tr, rng, 0, d, { rate: 2500, energy: (t) => Math.sin((Math.PI * t) / d), res: [{ f: 1400, jit: 0.4, bw: 900, g: 1 }, { f: 3200, jit: 0.4, bw: 1500, g: 0.6 }], tau: 0.003, gain: 0.9 });
    burst(tr, rng, 0, d, { type: "bp", f: 2400, q: 1.5, gain: 0.12, env: (t) => Math.sin((Math.PI * t) / d) });
    modes(tr, 0, [[rng.range(700, 900), 0.2, 0.05], [rng.range(1900, 2300), 0.12, 0.03]]);
    const tt = d + rng.range(0.35, 0.55), n = rng.int(5, 9);
    for (let i = 0; i < n; i++) stone(tr, rng, tt + rng.range(0, 0.18), rng.range(0.15, 0.4), 900, 2600);
    clang(tr, rng, tt + 0.01, rng.range(240, 320), 0.25, 0.35);
    return finish(tr, 0.85);
  };
  EVENTS["machine_pick_crew:squeak"] = (rng, sr) => {
    const tr = new Track(1.9, sr);
    const n = rng.int(3, 5), per = rng.range(0.32, 0.42);
    for (let i = 0; i < n; i++) {
      const f = rng.range(1700, 2400), d = rng.range(0.08, 0.14);
      creak(tr, rng, i * per, d, { f: (u) => f * (0.96 + 0.08 * u), jitter: 0.02, res: [[f, 14, 1], [f * 2.05, 10, 0.3]], gain: 0.4 });
    }
    phisem(tr, rng, 0, n * per, { rate: 60, energy: () => 0.6, res: [{ f: 1200, jit: 0.4, bw: 500, g: 1 }], tau: 0.004, gain: 0.3 });
    return finish(tr, 0.8);
  };
  EVENTS["machine_pick_crew:rocks"] = (rng, sr) => {
    const tr = new Track(1.2, sr);
    const n = rng.int(6, 12);
    for (let i = 0; i < n; i++) stone(tr, rng, Math.pow(rng.next(), 1.5) * 0.6, rng.range(0.15, 0.45), 800, 2600);
    clang(tr, rng, 0, rng.range(240, 320), 0.3, 0.4);
    debris(tr, rng, 0.1, 0.7, { count: 10, fLo: 1500, fHi: 5000, gLo: 0.03, gHi: 0.1 });
    return finish(tr, 0.85);
  };

  LAYERS["machine_jackleg:comp"] = (rng) => {
    const L = 6, tr = new Track(L, SR_LO, true);
    diesel(tr, rng, 0, L, { rpm: () => 1800, cyl: 3, gain: 0.8, pipe: 70, knock: 0.6 });
    for (let i = 0; i < 360; i++) modes(tr, i * (L / 360), [[rng.range(500, 600), 0.04, 0.01]]);
    noiseBed(tr, rng, { filt: [["bp", 1200, 0.5]], gain: 0.15 });
    filt(tr, "lp", 1400, 0.7);
    return tr;
  };
  LAYERS["machine_jackleg:drill"] = (rng) => {
    const L = 4, tr = new Track(L, SR_MID, true);
    blows(tr, rng, 38, { metal: [2100, 3400, 5200], metalG: 0.3, tau: 0.006, crunchF: 1400, crunchG: 0.4, air: 0.3, airF: 3000 });
    noiseBed(tr, rng, { filt: [["lp", 120, 0.7]], gain: 0.7, am: (t) => 0.6 + 0.4 * Math.abs(Math.sin(Math.PI * 38 * t)) });
    noiseBed(tr, rng, { filt: [["hp", 2500, 0.7]], gain: 0.12 });
    return tr;
  };
  EVENTS["machine_jackleg:steel"] = (rng, sr) => {
    const tr = new Track(1.4, sr);
    clang(tr, rng, 0, rng.range(420, 520), 0.45, 0.9);
    clang(tr, rng, rng.range(0.25, 0.4), rng.range(600, 700), 0.25, 0.7);
    burst(tr, rng, 0.5, 0.5, { type: "hp", f: 2500, atk: 0.005, tau: 0.12, gain: 0.2 });
    return finish(tr, 0.85);
  };

  LAYERS["machine_cm12:motor"] = (rng) => motorLayer(rng, 8, 120, 740);
  LAYERS["machine_cm12:cut"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    const load = (t: number) => 0.75 + 0.25 * Math.sin(TAU * fq(0.25, L) * t);
    const n = Math.round(33 * L);
    for (let i = 0; i < n; i++) {
      const t = (i + rng.bi() * 0.2) * (L / n), g = load(t) * rng.range(0.6, 1.2);
      crunch(tr, rng, t, 0.03, { f: rng.range(700, 1600), density: 4000, gain: 0.35 * g, tau: 0.008 });
      thump(tr, t, 120, 80, 0.005, 0.012, 0.12 * g);
    }
    noiseBed(tr, rng, { color: "pink", filt: [["bp", 450, 0.6]], gain: 0.9, am: (t) => load(t) * (0.85 + 0.15 * Math.sin(TAU * fq(0.8, L) * t)) });
    crunch(tr, rng, 0, L, { f: 1800, density: 3000, gain: 0.15, env: load });
    return tr;
  };
  LAYERS["machine_cm12:conveyor"] = (rng) => conveyorLayer(rng, 8, 5);
  EVENTS["machine_cm12:chunk"] = chunkEvent;
  EVENTS["machine_cm12:hiss"] = hydraulicHiss;

  LAYERS["machine_lhd:engine"] = (rng) => {
    const L = 12, tr = new Track(L, SR_LO, true);
    const rpm = (t: number) => {
      const u = t / L;
      return 850 + 1050 * smooth((u - 0.15) / 0.08) * (1 - smooth((u - 0.38) / 0.06)) + 550 * smooth((u - 0.4) / 0.05) * (1 - smooth((u - 0.62) / 0.08));
    };
    diesel(tr, rng, 0, L, { rpm, cyl: 6, gain: 0.9, pipe: 62 });
    sweptTone(tr, (t) => (rpm(t) / 60) * 9, (t) => 0.02 + 0.03 * smooth((rpm(t) - 900) / 900), [1, 0.4, 0.2]);
    const dig = 0.18 * L;
    phisem(tr, rng, 0.17 * L, dig, { rate: 1800, energy: (t) => Math.sin((Math.PI * t) / dig), res: [{ f: 900, jit: 0.4, bw: 600, g: 1 }, { f: 2200, jit: 0.4, bw: 1200, g: 0.6 }], tau: 0.004, gain: 0.8 });
    burst(tr, rng, 0.17 * L, dig, { type: "bp", f: 600, q: 0.6, gain: 0.25, env: (t) => Math.sin((Math.PI * t) / dig) });
    const dumpT = 0.7 * L;
    for (let i = 0; i < 14; i++) chunk(tr, rng, dumpT + Math.pow(rng.next(), 1.5) * 1.0, rng.range(0.2, 0.5));
    debris(tr, rng, dumpT, 1.6, { count: 40, fLo: 1200, fHi: 5000, gLo: 0.03, gHi: 0.12 });
    clang(tr, rng, dumpT + 1.3, rng.range(160, 210), 0.3, 0.6);
    return tr;
  };
  EVENTS["machine_lhd:beeper"] = (rng, sr) => {
    const tr = new Track(2.6, sr);
    for (let i = 0; i < 5; i++) tone(tr, i * 0.5, 0.26, () => 1040, (t) => smooth(t / 0.01) * (t > 0.24 ? Math.exp(-(t - 0.24) / 0.005) : 1) * 0.3, [1, 0, 0.2, 0, 0.1]);
    void rng;
    return finish(tr, 0.8);
  };
  EVENTS["machine_lhd:airbrake"] = (rng, sr) => {
    const tr = new Track(1.0, sr);
    burst(tr, rng, 0, 0.9, { type: "hp", f: 1800, atk: 0.003, tau: 0.2, gain: 0.6 });
    thump(tr, 0, 90, 60, 0.01, 0.03, 0.3);
    return finish(tr, 0.8);
  };

  LAYERS["machine_roadheader:motor"] = (rng) => motorLayer(rng, 8, 100, 820);
  LAYERS["machine_roadheader:cut"] = (rng) => {
    const L = 8, tr = new Track(L, SR_MID, true);
    const sweep = (t: number) => 0.5 + 0.5 * Math.sin(TAU * fq(0.25, L) * t);
    noiseBed(tr, rng, { filt: [["bp", (t) => 2000 + 1200 * sweep(t), 2.5]], gain: 0.7, am: (t) => 0.6 + 0.4 * sweep(t) });
    tone(tr, 0, L, () => fq(2630, L), (t) => 0.025 * (0.5 + 0.5 * sweep(t)), [1, 0.2]);
    tone(tr, 0, L, () => fq(3910, L), (t) => 0.015 * (0.5 + 0.5 * sweep(t)), [1]);
    crunch(tr, rng, 0, L, { f: 1500, density: 4000, gain: 0.5, env: (t) => 0.6 + 0.4 * sweep(t) });
    noiseBed(tr, rng, { color: "brown", filt: [["lp", 200, 0.7]], gain: 0.8 });
    return tr;
  };
  LAYERS["machine_roadheader:arms"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    for (let i = 0; i < 10; i++) {
      const t = i * 0.8;
      clang(tr, rng, t, i % 2 ? 310 : 260, 0.25, 0.35);
      thump(tr, t, 100, 70, 0.01, 0.03, 0.2);
    }
    phisem(tr, rng, 0, L, { rate: 300, energy: () => 0.7, res: [{ f: 1100, jit: 0.5, bw: 700, g: 1 }, { f: 2600, jit: 0.4, bw: 1300, g: 0.5 }], tau: 0.004, gain: 0.5 });
    return tr;
  };
  EVENTS["machine_roadheader:chunk"] = chunkEvent;
  EVENTS["machine_roadheader:hiss"] = hydraulicHiss;

  LAYERS["machine_jumbo:pack"] = (rng) => {
    const L = 6, tr = new Track(L, SR_LO, true);
    tone(tr, 0, L, () => fq(100, L), () => 0.07, [1, 0.45, 0.3, 0.15]);
    tone(tr, 0, L, () => fq(225, L), () => 0.03, [1, 0.5, 0.3, 0.2, 0.1]);
    noiseBed(tr, rng, { filt: [["bp", 1000, 0.5]], gain: 0.25 });
    return tr;
  };
  LAYERS["machine_jumbo:drillA"] = (rng) => hydDrill(rng, 55, [1700, 2900, 4600], 330);
  LAYERS["machine_jumbo:drillB"] = (rng) => hydDrill(rng, 61, [1500, 2600, 4100], 300);
  EVENTS["machine_jumbo:boom"] = (rng, sr) => {
    const tr = new Track(1.5, sr);
    tone(tr, 0, 1.0, (t) => 300 + 120 * smooth(t), (t) => Math.sin(Math.PI * t) * 0.1, [1, 0.5, 0.3, 0.2]);
    thump(tr, 1.0, 85, 55, 0.02, 0.05, 0.45);
    clang(tr, rng, 1.0, rng.range(180, 240), 0.2, 0.5);
    return finish(tr, 0.85);
  };
  EVENTS["machine_jumbo:rod"] = rodChange;

  LAYERS["machine_raiseborer:drive"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    tone(tr, 0, L, () => fq(48, L), () => 0.12, [1, 0.6, 0.3]);
    tone(tr, 0, L, () => fq(225, L), () => 0.025, [1, 0.3]);
    noiseBed(tr, rng, { filt: [["bp", 700, 0.5]], gain: 0.15 });
    return tr;
  };
  LAYERS["machine_raiseborer:grind"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    const rot = (t: number) => 0.55 + 0.45 * Math.pow(0.5 + 0.5 * Math.sin(TAU * fq(0.25, L) * t), 2);
    noiseBed(tr, rng, { color: "brown", filt: [["lp", 180, 0.7]], gain: 1.6, am: rot });
    crunch(tr, rng, 0, L, { f: 700, q: 0.5, density: 600, gain: 0.6, env: rot });
    for (let i = 0; i < 8; i++) {
      const t = i + rng.bi() * 0.05;
      thump(tr, t, 70, 45, 0.02, 0.06, 0.5);
      crunch(tr, rng, t, 0.08, { f: 900, density: 5000, gain: 0.4, tau: 0.02 });
    }
    return tr;
  };
  EVENTS["machine_raiseborer:groan"] = (rng, sr) => {
    const tr = new Track(2.3, sr);
    const d = rng.range(1.2, 2), f0 = rng.range(55, 70);
    creak(tr, rng, 0, d, { f: (u) => f0 + 25 * Math.sin(Math.PI * u), jitter: 0.08, res: [[rng.range(200, 240), 6, 1], [rng.range(460, 520), 6, 0.6], [rng.range(880, 960), 5, 0.3]], gain: 0.6 });
    return finish(tr, 0.85);
  };
  EVENTS["machine_raiseborer:rockfall"] = (rng, sr) => {
    const tr = new Track(2.8, sr);
    for (let i = 0; i < 10; i++) chunk(tr, rng, Math.pow(rng.next(), 1.3) * 1.6, rng.range(0.2, 0.5));
    debris(tr, rng, 0, 2.3, { count: 60, fLo: 1000, fHi: 4500, gLo: 0.03, gHi: 0.12 });
    filt(tr, "lp", 2500, 0.7);
    return finish(tr, 0.85);
  };

  LAYERS["machine_longwall:shearer"] = (rng) => {
    const L = 8, tr = new Track(L, SR_MID, true);
    for (const rate of [fq(26, L), fq(29.5, L)]) {
      const n = Math.round(rate * L);
      for (let i = 0; i < n; i++) {
        const t = (i + rng.bi() * 0.15) * (L / n);
        crunch(tr, rng, t, 0.03, { f: rng.range(600, 1400), density: 4000, gain: rng.range(0.2, 0.35), tau: 0.008 });
        thump(tr, t, 110, 75, 0.005, 0.012, 0.08);
      }
    }
    noiseBed(tr, rng, { color: "pink", filt: [["bp", 600, 0.5]], gain: 0.8, am: (t) => 0.8 + 0.2 * Math.sin(TAU * fq(0.5, L) * t) });
    tone(tr, 0, L, () => fq(910, L), () => 0.02, [1, 0.4, 0.2]);
    tone(tr, 0, L, () => fq(100, L), () => 0.05, [1, 0.4, 0.2]);
    return tr;
  };
  LAYERS["machine_longwall:afc"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    for (let i = 0; i < 20; i++) {
      const t = i * 0.4, s = i % 2 ? 0.55 : 1;
      clang(tr, rng, t, rng.range(210, 240), 0.3 * s, 0.4);
      thump(tr, t, 95, 65, 0.01, 0.03, 0.35 * s);
      clang(tr, rng, t + 0.11, rng.range(330, 380), 0.12 * s, 0.3);
    }
    phisem(tr, rng, 0, L, { rate: 600, energy: () => 0.7, res: [{ f: 1800, jit: 0.4, bw: 800, g: 1 }, { f: 3500, jit: 0.4, bw: 1400, g: 0.5 }], tau: 0.004, gain: 0.5 });
    phisem(tr, rng, 0, L, { rate: 300, energy: () => 0.8, res: [{ f: 900, jit: 0.5, bw: 600, g: 1 }], tau: 0.005, gain: 0.5 });
    return tr;
  };
  EVENTS["machine_longwall:shield"] = (rng, sr) => {
    const tr = new Track(1.8, sr);
    burst(tr, rng, 0, 0.55, { type: "hp", f: 1500, atk: 0.01, tau: 0.2, gain: 0.45 });
    tone(tr, 0.05, 0.6, (t) => 260 + 80 * t, (t) => Math.sin((Math.PI * t) / 0.6) * 0.06, [1, 0.5, 0.3]);
    thump(tr, 0.6, 60, 40, 0.03, 0.09, 0.8);
    clang(tr, rng, 0.6, rng.range(150, 190), 0.35, 0.7);
    debris(tr, rng, 0.65, 0.9, { count: 18, fLo: 1500, fHi: 5000, gLo: 0.03, gHi: 0.1 });
    return finish(tr, 0.85);
  };

  LAYERS["machine_longhole:pack"] = (rng) => {
    const L = 6, tr = new Track(L, SR_LO, true);
    diesel(tr, rng, 0, L, { rpm: () => 1800, cyl: 4, gain: 0.8, pipe: 74, knock: 0.7 });
    tone(tr, 0, L, () => fq(240, L), () => 0.02, [1, 0.4, 0.2]);
    filt(tr, "lp", 1600, 0.7);
    return tr;
  };
  LAYERS["machine_longhole:hammer"] = (rng) => {
    const L = 4, tr = new Track(L, SR_MID, true);
    blows(tr, rng, 48, { metal: [3200, 4700], metalG: 0.2, tau: 0.004, crunchF: 600, crunchG: 0.2, ring: [[1960, 0.12], [3920, 0.06], [5880, 0.03]] });
    tone(tr, 0, L, () => fq(140, L), () => 0.03, [1, 0.5, 0.25]);
    noiseBed(tr, rng, { filt: [["bp", 3000, 0.3]], gain: 0.35 });
    phisem(tr, rng, 0, L, { rate: 300, energy: () => 0.8, res: [{ f: 2600, jit: 0.5, bw: 1200, g: 1 }], tau: 0.003, gain: 0.4 });
    return tr;
  };
  EVENTS["machine_longhole:rod"] = rodChange;

  LAYERS["machine_tbm:head"] = (rng) => {
    const L = 12, tr = new Track(L, SR_LO, true);
    const und = (t: number) => 0.7 + 0.18 * Math.sin((TAU * 2 * t) / L) + 0.12 * Math.sin((TAU * 3 * t) / L + 1);
    noiseBed(tr, rng, { color: "brown", filt: [["lp", 90, 0.7]], gain: 2.0, am: und });
    crunch(tr, rng, 0, L, { f: 650, q: 0.6, density: 2500, gain: 0.35, lp: 1200, env: und });
    tone(tr, 0, L, () => fq(31, L), (t) => 0.12 * und(t), [1, 0.4]);
    return tr;
  };
  LAYERS["machine_tbm:motors"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    for (const f of [296, 298.5, 301, 303.25]) tone(tr, 0, L, () => fq(f, L), () => 0.025, [1, 0.35, 0.15]);
    tone(tr, 0, L, () => fq(120, L), () => 0.05, [1, 0.5, 0.3]);
    noiseBed(tr, rng, { filt: [["bp", 1300, 0.5]], gain: 0.2 });
    return tr;
  };
  LAYERS["machine_tbm:belt"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    noiseBed(tr, rng, { filt: [["bp", 350, 0.7]], gain: 0.5 });
    for (let i = 0; i < 56; i++) modes(tr, i * (L / 56) + rng.bi() * 0.01, [[rng.range(900, 1300), 0.04, 0.008]]);
    phisem(tr, rng, 0, L, { rate: 200, energy: () => 0.7, res: [{ f: 800, jit: 0.5, bw: 500, g: 1 }, { f: 2000, jit: 0.4, bw: 1000, g: 0.5 }], tau: 0.005, gain: 0.5 });
    return tr;
  };
  EVENTS["machine_tbm:thrust"] = (rng, sr) => {
    const tr = new Track(2.2, sr);
    thump(tr, 0, 45, 30, 0.08, 0.25, 1.0, 0.004);
    modes(tr, 0, [[rng.range(65, 75), 0.3, 0.4], [rng.range(125, 140), 0.2, 0.3], [rng.range(200, 220), 0.12, 0.2]]);
    clang(tr, rng, 0.01, rng.range(110, 140), 0.15, 0.8);
    burst(tr, rng, 0.2, 1.4, { type: "hp", f: 1800, atk: 0.05, tau: 0.35, gain: 0.25 });
    return finish(tr, 0.88);
  };
  EVENTS["machine_tbm:erector"] = (rng, sr) => {
    const tr = new Track(2.0, sr);
    tone(tr, 0, 1.2, (t) => 280 + 60 * Math.sin((Math.PI * t) / 1.2), (t) => Math.sin((Math.PI * t) / 1.2) * 0.08, [1, 0.5, 0.3, 0.2]);
    clang(tr, rng, 1.25, rng.range(170, 210), 0.45, 0.9);
    thump(tr, 1.25, 80, 50, 0.02, 0.06, 0.5);
    return finish(tr, 0.85);
  };

  LAYERS["machine_washplant:crusher"] = (rng) => crusherLayer(rng);
  LAYERS["machine_washplant:trommel"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    const rot = (t: number) => 0.6 + 0.4 * Math.sin(TAU * fq(0.375, L) * t);
    phisem(tr, rng, 0, L, { rate: 1500, energy: rot, res: [{ f: 400, jit: 0.3, bw: 300, g: 1 }, { f: 1300, jit: 0.5, bw: 800, g: 0.8 }, { f: 3200, jit: 0.5, bw: 1500, g: 0.4 }], tau: 0.005, gain: 1 });
    tone(tr, 0, L, () => fq(150, L), (t) => 0.03 * rot(t), [1, 0.5, 0.25]);
    return tr;
  };
  LAYERS["machine_washplant:water"] = (rng) => waterLayer(rng);
  LAYERS["machine_washplant:shaker"] = (rng) => {
    const L = 4, tr = new Track(L, SR_LO, true);
    noiseBed(tr, rng, { filt: [["bp", 180, 2]], gain: 0.8, am: (t) => 0.5 + 0.5 * Math.abs(Math.sin(Math.PI * 24 * t)) });
    for (let i = 0; i < 96; i++) modes(tr, i / 24, [[rng.range(1500, 2500), 0.03, 0.005]]);
    return tr;
  };
  EVENTS["machine_washplant:rock"] = (rng, sr) => {
    const tr = new Track(1.6, sr);
    clang(tr, rng, 0, rng.range(150, 200), 0.5, 1.0);
    chunk(tr, rng, 0, 0.6);
    phisem(tr, rng, 0.05, 1.0, { rate: 800, energy: (t) => Math.exp(-t / 0.3), res: [{ f: 1500, jit: 0.5, bw: 800, g: 1 }], tau: 0.004, gain: 0.5 });
    return finish(tr, 0.88);
  };

  LAYERS["machine_motherlode:furnace"] = (rng) => {
    const L = 8, tr = new Track(L, SR_LO, true);
    const fl = (t: number) => 0.7 + 0.12 * Math.sin(TAU * fq(0.75, L) * t) + 0.1 * Math.sin(TAU * fq(1.5, L) * t + 1) + 0.08 * Math.sin(TAU * fq(3.25, L) * t + 2);
    noiseBed(tr, rng, { filt: [["lp", 220, 0.8]], gain: 1.2, am: fl });
    noiseBed(tr, rng, { color: "brown", filt: [["lp", 70, 0.7]], gain: 1.0 });
    noiseBed(tr, rng, { filt: [["bp", 2500, 0.5]], gain: 0.15, am: fl });
    for (let i = 0; i < 30; i++) burst(tr, rng, rng.range(0, L), 0.02, { type: "bp", f: rng.range(1500, 4000), q: 1, atk: 0.0001, tau: 0.002, gain: rng.range(0.2, 0.6) });
    return tr;
  };
  EVENTS["machine_motherlode:pour"] = (rng, sr) => {
    const tr = new Track(3.4, sr);
    burst(tr, rng, 0, 3.2, { type: "hp", f: 3000, q: 0.7, gain: 0.35, env: (t) => smooth(t / 0.3) * Math.exp(-t / 1.2) });
    crunch(tr, rng, 0, 2.5, { f: 3500, q: 1, density: 400, gain: 0.6, env: (t) => Math.exp(-t / 0.8) });
    burst(tr, rng, 0, 2.5, { type: "lp", f: 300, gain: 0.3, env: (t) => smooth(t / 0.2) * Math.exp(-t / 1.0) });
    return finish(tr, 0.85);
  };

  // --- sluice box: little 4-stroke pump putter, sheet water over the riffles, gravel on the rocker screen
  LAYERS["machine_sluice:pump"] = (rng) => {
    // air-cooled single at ~3400 rpm fires every second turn: a quick putter, impeller whine, intake hiss
    const L = 4, tr = new Track(L, SR_MID, true);
    diesel(tr, rng, 0, L, { rpm: (t) => 3400 + 80 * Math.sin(TAU * fq(0.5, L) * t), cyl: 1, gain: 0.55, pipe: 120, knock: 0.45 });
    tone(tr, 0, L, () => fq(1130, L), () => 0.01, [1, 0.4]);
    noiseBed(tr, rng, { filt: [["bp", 2400, 0.7]], gain: 0.05 });
    filt(tr, "lp", 3200, 0.7);
    return tr;
  };
  LAYERS["machine_sluice:water"] = (rng) => {
    // sheet flow: a bright hiss plus burbles where the water tumbles off each riffle and the lip
    const L = 8, tr = new Track(L, SR_MID, true);
    noiseBed(tr, rng, { color: "pink", filt: [["bp", 1800, 0.5]], gain: 0.5, am: (t) => 0.85 + 0.15 * Math.sin(TAU * fq(0.4, L) * t) });
    noiseBed(tr, rng, { filt: [["hp", 5000, 0.7]], gain: 0.12 });
    for (let i = 0; i < Math.round(120 * L); i++) bubble(tr, rng.range(0, L), rng.log(500, 2200), rng.range(1.3, 1.9), rng.range(0.005, 0.02), rng.range(0.008, 0.03));
    return tr;
  };
  LAYERS["machine_sluice:gravel"] = (rng) => {
    // gravel rattling across the classifier screen and down the riffles; the model rocks the screen once a second,
    // so the rattle swells twice a second (fastest through the middle of each stroke)
    const L = 6, tr = new Track(L, SR_MID, true);
    const stroke = (t: number) => 0.55 + 0.45 * Math.abs(Math.cos(TAU * fq(1, L) * t));
    phisem(tr, rng, 0, L, { rate: 260, energy: stroke, res: [{ f: 1600, jit: 0.5, bw: 900, g: 1 }, { f: 3600, jit: 0.4, bw: 1600, g: 0.5 }], tau: 0.004, gain: 0.7 });
    return tr;
  };
  EVENTS["machine_sluice:dump"] = (rng, sr) => {
    // a shovel of gravel landing on the steel screen
    const tr = new Track(1.4, sr);
    const n = rng.int(10, 18);
    for (let i = 0; i < n; i++) stone(tr, rng, Math.pow(rng.next(), 1.6) * 0.35, rng.range(0.1, 0.35), 1200, 3800);
    clang(tr, rng, 0, rng.range(420, 520), 0.18, 0.4);
    phisem(tr, rng, 0.05, 0.9, { rate: 900, energy: (t) => Math.exp(-t / 0.25), res: [{ f: 2000, jit: 0.5, bw: 1200, g: 1 }], tau: 0.004, gain: 0.5 });
    return finish(tr, 0.85);
  };

  // --- powder crew: quiet between blasts (the blast itself is the "blast" sfx): stoper chatter + compressor
  LAYERS["machine_powder:drill"] = (rng) => {
    // pneumatic stoper drilling a lifter: lighter and faster than the jackleg
    const L = 4, tr = new Track(L, SR_MID, true);
    blows(tr, rng, 42, { metal: [2300, 3700, 5600], metalG: 0.22, tau: 0.005, crunchF: 1500, crunchG: 0.3, air: 0.25, airF: 3200 });
    noiseBed(tr, rng, { filt: [["lp", 130, 0.7]], gain: 0.5, am: (t) => 0.6 + 0.4 * Math.abs(Math.sin(Math.PI * 42 * t)) });
    noiseBed(tr, rng, { filt: [["hp", 2600, 0.7]], gain: 0.1 });
    return tr;
  };
  EVENTS["machine_powder:tamp"] = (rng, sr) => {
    // a wooden tamping stick pushing a stick home: dull knocks inside the hole + paper rustle
    const tr = new Track(1.6, sr);
    const n = rng.int(3, 5);
    for (let i = 0; i < n; i++) {
      const t = i * rng.range(0.22, 0.32);
      thump(tr, t, 260, 180, 0.004, 0.02, 0.35);
      modes(tr, t, [[rng.range(520, 640), 0.08, 0.03], [rng.range(1300, 1500), 0.04, 0.015]]);
    }
    burst(tr, rng, 0, n * 0.3, { type: "bp", f: 3200, q: 1.2, gain: 0.05, env: (t) => 0.5 + 0.5 * Math.sin(t * 40) });
    return finish(tr, 0.8);
  };
  EVENTS["machine_powder:wire"] = (rng, sr) => {
    // the reel paying out lead wire: ratchet ticks and a slithering hiss
    const tr = new Track(1.4, sr);
    const n = rng.int(5, 9);
    for (let i = 0; i < n; i++) modes(tr, i * rng.range(0.09, 0.13), [[rng.range(2600, 3200), 0.06, 0.006], [rng.range(5200, 6000), 0.03, 0.003]]);
    burst(tr, rng, 0.05, 1.1, { type: "hp", f: 4000, q: 0.7, gain: 0.04, env: (t) => Math.sin((Math.PI * t) / 1.1) });
    return finish(tr, 0.8);
  };

  // --- five-stamp mill: the drop schedule matches stampmill.glb's Work clip exactly. Each stamp drops 1.2x/s
  // (P = 1/1.2 s) in firing order 1-3-5-2-4, so one stamp lands every P/5; impact at phase 0.8 of each stamp's
  // cycle, the cam picks the tappet up at phase 0; the 5 s loop holds 6 cycles, like the clip.
  LAYERS["machine_stampmill:stamps"] = (rng) => {
    const L = 5, tr = new Track(L, SR_LO, true);
    const P = 1 / 1.2, ORDER = [1, 3, 5, 2, 4];
    const ring = [0, 312, 287, 341, 298, 326];
    for (let k = 1; k <= 5; k++) {
      const phi = ORDER.indexOf(k) / 5;
      for (let n = 0; n < 6; n++) {
        const t = ((n + 0.8 + phi) * P) % L, g = rng.range(0.85, 1.1);
        thump(tr, t, 70, 38, 0.012, 0.09, 0.9 * g);
        crunch(tr, rng, t, 0.12, { f: 650, density: 7000, gain: 0.55 * g, tau: 0.03 });
        modes(tr, t + 0.001, [[ring[k] * rng.range(0.995, 1.005), 0.16 * g, 0.22], [ring[k] * 2.76, 0.07 * g, 0.12], [ring[k] * 5.4, 0.03 * g, 0.05]]);
        const tl = ((n + phi) * P) % L;
        modes(tr, tl, [[rng.range(1700, 1900), 0.05, 0.01], [rng.range(3100, 3400), 0.025, 0.006]]);
      }
    }
    noiseBed(tr, rng, { color: "brown", filt: [["lp", 110, 0.7]], gain: 0.5, am: (t) => 0.8 + 0.2 * Math.sin(TAU * fq(6, L) * t) });
    return tr;
  };
  LAYERS["machine_stampmill:engine"] = (rng) => {
    // hit-and-miss single cylinder on the belt: 192 rpm (16 turns per loop), fires on about half its cycles
    const L = 5, tr = new Track(L, SR_LO, true);
    diesel(tr, rng, 0, L, { rpm: () => 192, cyl: 1, gain: 1.0, fire: () => 0.55, pipe: 52, knock: 0.25 });
    for (let i = 0; i < 16; i++) modes(tr, i * (L / 16), [[rng.range(140, 170), 0.03, 0.05]]);
    noiseBed(tr, rng, { filt: [["bp", 900, 0.6]], gain: 0.06 });
    filt(tr, "lp", 1600, 0.7);
    return tr;
  };
  LAYERS["machine_stampmill:shaft"] = (rng) => {
    // cam shaft rumble (3 turns per loop) + the belt lacing slapping each pulley 8 times per loop
    const L = 5, tr = new Track(L, SR_LO, true);
    for (let i = 0; i < 8; i++) burst(tr, rng, i * (L / 8) + rng.bi() * 0.01, 0.06, { type: "bp", f: 420, q: 1.2, atk: 0.002, tau: 0.02, gain: 0.25 });
    tone(tr, 0, L, () => fq(36, L), () => 0.04, [1, 0.6, 0.3]);
    noiseBed(tr, rng, { color: "pink", filt: [["bp", 300, 0.8]], gain: 0.15 });
    return tr;
  };
  EVENTS["machine_stampmill:clank"] = (rng, sr) => {
    // a tappet riding a cam edge / a shoe ringing loose
    const tr = new Track(1.2, sr);
    clang(tr, rng, 0, rng.range(260, 340), 0.45, 0.8);
    modes(tr, 0.003, [[rng.range(900, 1100), 0.08, 0.1]]);
    return finish(tr, 0.85);
  };

  // =================================================================== GoldRush Downs, the town, the duel
  /** mix a mono track into a stereo pair, equal power: pan 0 = left … 1 = right */
  function panInto(L: Track, R: Track, src: Track, pan: number, g = 1) {
    const gl = Math.cos((pan * Math.PI) / 2) * g, gr = Math.sin((pan * Math.PI) / 2) * g;
    const d = src.d;
    for (let i = 0; i < src.n; i++) {
      const v = d[i];
      if (v !== 0) {
        L.add(i, v * gl);
        R.add(i, v * gr);
      }
    }
  }

  /** filter a track whose cutoff follows fn(t) (a plunger mute, a sweep) */
  function sweepFilt(tr: Track, type: string, fn: (t: number) => number, q = 0.707) {
    const b = new Biquad();
    for (let i = 0; i < tr.n; i++) {
      if ((i & 31) === 0) b.set(type, fn(i / tr.sr), q, tr.sr);
      tr.d[i] = b.run(tr.d[i]);
    }
  }

  /**
   * An excitation run through a bank of decaying two-pole resonators ([f Hz, gain, decay s]): a bell hammered
   * over and over rings on between the blows instead of restarting.
   */
  function resonate(dst: Track, ex: Float32Array, list: Array<[number, number, number]>) {
    const sr = dst.sr;
    for (const [f, g, dec] of list) {
      if (f >= sr * 0.46) continue;
      const w = (TAU * f) / sr, r = Math.exp(-1 / (dec * sr)), c = 2 * r * Math.cos(w), r2 = r * r, sw = Math.sin(w);
      let y1 = 0, y2 = 0;
      for (let i = 0; i < ex.length && i < dst.n; i++) {
        const y = ex[i] * sw + c * y1 - r2 * y2;
        y2 = y1;
        y1 = y;
        dst.d[i] += y * g;
      }
    }
  }

  // ------------------------------------------------------------------ hooves
  /** a shod hoof landing on a dirt track: a dull body thump, the dirt giving, a hollow knock of the hoof wall */
  function hoof(tr: Track, rng: Rng, t: number, g: number, knock = 0.5) {
    thump(tr, t, rng.range(120, 160), rng.range(72, 92), 0.008, rng.range(0.018, 0.028), g * 0.45);
    burst(tr, rng, t, 0.07, { type: "bp", f: rng.range(280, 460), q: 0.9, atk: 0.0012, tau: 0.014, gain: g * 1.1 });
    burst(tr, rng, t, 0.04, { type: "lp", f: rng.range(1300, 1900), atk: 0.0008, tau: 0.007, gain: g * 0.45 });
    modes(tr, t, [[rng.range(270, 380), g * 0.14 * knock, 0.012], [rng.range(600, 850), g * 0.07 * knock, 0.007]], 0.0004);
    // clods thrown up behind
    if (rng.chance(0.6)) crunch(tr, rng, t + 0.006, 0.06, { f: rng.range(1700, 2600), q: 0.6, density: 2200, gain: g * 0.16, tau: 0.018 });
  }

  /** one horse at full gallop: four beats a stride (hind, hind, fore, fore) then the float, a blow per stride */
  function gallopHorse(tr: Track, rng: Rng, strides: number, g: number) {
    const P = tr.dur / strides, ph0 = rng.next();
    const beats = [0, 0.1 + rng.range(-0.01, 0.01), 0.27 + rng.range(-0.015, 0.015), 0.37 + rng.range(-0.015, 0.015)];
    const acc = [0.75, 0.85, 1.0, 0.85];
    for (let k = 0; k < strides; k++) {
      const t0 = (ph0 + k) * P;
      beats.forEach((b, j) => hoof(tr, rng, t0 + b * P + rng.bi() * 0.004, g * acc[j] * rng.range(0.85, 1.1), j >= 2 ? 0.7 : 0.4));
      // the gut swings forward and drives the air out: one snort-blow every stride
      burst(tr, rng, t0 + 0.5 * P, 0.16, { type: "bp", f: rng.range(380, 520), q: 1.3, atk: 0.02, tau: 0.04, gain: g * 0.2 });
      if (rng.chance(0.3)) modes(tr, t0 + rng.range(0.1, 0.6) * P, [[rng.range(3800, 5200), g * 0.025, 0.03], [rng.range(6000, 7500), g * 0.012, 0.02]]);
    }
  }

  LAYERS["race_gallop:field"] = (rng) => {
    // five runners, each its own stride rate (whole strides per loop so the seam never stutters)
    const L = 6, sr = SR_MID, Lt = new Track(L, sr, true), Rt = new Track(L, sr, true);
    [13, 14, 13, 14, 13].forEach((n, h) => {
      const m = new Track(L, sr, true);
      gallopHorse(m, rng, n, rng.range(0.7, 1));
      panInto(Lt, Rt, m, 0.2 + 0.15 * h + rng.range(-0.05, 0.05));
    });
    for (const t of [Lt, Rt]) {
      noiseBed(t, rng, { color: "brown", filt: [["lp", 140, 0.7]], gain: 0.12, am: (x) => 0.75 + 0.25 * Math.sin(TAU * fq(2.2, L) * x) });
      filt(t, "hp", 55, 0.7);
    }
    return [Lt, Rt];
  };

  LAYERS["race_walk:field"] = (rng) => {
    // the post parade: five horses walking (four even beats a stride), a creak of saddle leather, a bit jingling
    const L = 8, sr = SR_MID, Lt = new Track(L, sr, true), Rt = new Track(L, sr, true);
    [7, 7, 8, 7, 8].forEach((n, h) => {
      const m = new Track(L, sr, true), P = L / n, ph0 = rng.next(), g = [1, 0.8, 0.65, 0.5, 0.42][h];
      for (let k = 0; k < n; k++) {
        for (let j = 0; j < 4; j++) hoof(m, rng, (ph0 + k + j * 0.25 + rng.bi() * 0.02) * P, g * 0.45 * rng.range(0.8, 1.1), 1.2);
        if (rng.chance(0.35)) creak(m, rng, (ph0 + k + rng.next()) * P, 0.25, { f: (u) => 60 + 50 * u, res: [[rng.range(500, 700), 6, 1], [rng.range(1200, 1500), 6, 0.4]], gain: 0.15 * g });
        if (rng.chance(0.4)) modes(m, (ph0 + k + rng.next()) * P, [[rng.range(3600, 5000), 0.03 * g, 0.05], [rng.range(5800, 7200), 0.015 * g, 0.03]]);
      }
      panInto(Lt, Rt, m, 0.15 + 0.17 * h);
    });
    return [Lt, Rt];
  };

  // ------------------------------------------------------------------ voices + crowds
  // vowel formants (F1, F2, F3), a man's
  const VOWELS: Array<[number, number, number]> = [[730, 1090, 2440], [270, 2290, 3010], [300, 870, 2240], [530, 1840, 2480], [570, 840, 2410], [440, 1020, 2240], [660, 1720, 2410], [490, 1350, 1690], [390, 1990, 2550]];

  interface TalkOpts {
    f0: number;
    gain: number;
    /** syllable length range (s) */
    syl?: [number, number];
    /** gap between syllables (s) */
    gap?: [number, number];
    /** chance of a longer pause after a syllable */
    pause?: number;
    /** 0 talking … 1 shouting (breathier, rougher, higher, more open vowels) */
    shout?: number;
    vib?: number;
  }

  /** One voice in a crowd: a glottal buzz + breath through three vowel formants that glide syllable to syllable. */
  function talker(tr: Track, rng: Rng, t0: number, dur: number, o: TalkOpts) {
    const sr = tr.sr, n = Math.round(dur * sr), i0 = Math.round(t0 * sr);
    const sh = o.shout ?? 0;
    const syl: Array<{ a: number; b: number; v: [number, number, number]; g: number; bend: number }> = [];
    const [s0, s1] = o.syl ?? [0.08, 0.22], [g0, g1] = o.gap ?? [0.01, 0.06];
    let t = rng.range(0.03, 0.3);
    while (t < dur - 0.2) {
      const len = rng.range(s0, s1);
      if (t + len > dur - 0.12) break;
      syl.push({ a: t, b: t + len, v: rng.pick(VOWELS), g: rng.range(0.5, 1), bend: rng.range(-0.12, 0.15) * (1 + sh) });
      t += len + (rng.chance(o.pause ?? 0.18) ? rng.range(0.25, 0.9) : rng.range(g0, g1));
    }
    if (!syl.length) return;
    const bq = [new Biquad(), new Biquad(), new Biquad()], amp = [1, 0.6, 0.25];
    const F = [...syl[0].v];
    const breath = 0.16 + 0.32 * sh, vib = o.vib ?? 0, vr = rng.range(4.5, 6.5);
    let ph = 0, si = 0;
    const end = Math.min(n, Math.round((syl[syl.length - 1].b + 0.12) * sr));
    for (let k = 0; k < end; k++) {
      const tt = k / sr;
      while (si < syl.length - 1 && tt > syl[si].b + 0.02) si++;
      const s = syl[si];
      let env = 0;
      if (tt >= s.a && tt <= s.b) env = Math.pow(Math.sin((Math.PI * (tt - s.a)) / (s.b - s.a)), 0.7) * s.g;
      if ((k & 31) === 0) {
        for (let j = 0; j < 3; j++) {
          const want = s.v[j] * (j === 0 ? 1 + 0.3 * sh : 1);
          F[j] += (want - F[j]) * 0.08;
          bq[j].set("bp", F[j], F[j] / (70 + 45 * j), sr);
        }
      }
      const u = clamp((tt - s.a) / (s.b - s.a), 0, 1);
      const f = o.f0 * (1 + s.bend * u) * (1 - (0.1 * tt) / dur) * (1 + vib * Math.sin(TAU * vr * tt));
      ph += (f * (1 + 0.012 * (1 + 3 * sh) * rng.bi())) / sr;
      if (ph >= 1) ph -= 1;
      const x = ((2 * ph - 1) * (1 - breath) + rng.bi() * breath) * env;
      let y = 0;
      for (let j = 0; j < 3; j++) y += bq[j].run(x) * amp[j];
      tr.add(i0 + k, y * o.gain);
    }
  }

  /** one person clapping at `rate` per second from t0 for dur, fading by `fade` (s, 0 = steady) */
  function clapper(tr: Track, rng: Rng, t0: number, dur: number, g: number, rate: number, fade = 0) {
    const f = rng.range(900, 2100), q = rng.range(0.8, 1.6);
    for (let t = t0; t < t0 + dur; t += (1 / rate) * rng.range(0.92, 1.08)) {
      const gg = g * rng.range(0.7, 1) * (fade ? Math.exp(-(t - t0) / fade) : 1);
      burst(tr, rng, t, 0.025, { type: "bp", f: f * rng.range(0.95, 1.05), q, atk: 0.0004, tau: 0.004, gain: gg });
      burst(tr, rng, t, 0.02, { type: "lp", f: 500, atk: 0.0006, tau: 0.004, gain: gg * 0.4 });
    }
  }

  /** a two-finger whistle: a pure high note that jumps up and sags at the end */
  function whistle(tr: Track, rng: Rng, t: number, g: number) {
    const d = rng.range(0.5, 1.1), f0 = rng.range(2200, 2900), up = rng.range(1.05, 1.25);
    const env = (x: number) => smooth(x / 0.04) * (1 - smooth((x - d + 0.08) / 0.08));
    tone(tr, t, d, (x) => f0 * (1 + (up - 1) * smooth(x / 0.15)) * (1 - 0.06 * smooth((x - d * 0.7) / (d * 0.3))), (x) => env(x) * g, [1, 0.05]);
    burst(tr, rng, t, d, { type: "bp", f: f0 * up, q: 3, gain: g * 0.12, env });
  }

  /** a stereo crowd loop: talkers or shouters spread across the stand, near ones brighter */
  function crowdLoop(rng: Rng, L: number, o: { voices: number; shout: number; syl: [number, number]; gap: [number, number]; pause: number; f0: [number, number]; vib?: number; lp: number; claps?: number; whistles?: number }): Track[] {
    const sr = SR_LO, Lt = new Track(L, sr, true), Rt = new Track(L, sr, true);
    for (let v = 0; v < o.voices; v++) {
      const m = new Track(L, sr, true);
      const near = Math.pow(rng.next(), 1.6);
      const man = rng.chance(0.62);
      const f0 = man ? rng.range(o.f0[0], o.f0[0] * 1.5) : rng.range(o.f0[1] * 0.72, o.f0[1]);
      // starts anywhere in the loop and wraps: every voice is silent at its own seam, so the loop never dips
      talker(m, rng, rng.next() * L, L - 0.05, { f0, gain: 0.25 + 0.75 * near, shout: o.shout, syl: o.syl, gap: o.gap, pause: o.pause, vib: o.vib });
      filt(m, "lp", o.lp * (0.45 + 0.55 * near));
      panInto(Lt, Rt, m, rng.range(0.08, 0.92));
    }
    for (let c = 0; c < (o.claps ?? 0); c++) {
      const m = new Track(L, sr, true);
      clapper(m, rng, rng.next() * L, L * rng.range(0.4, 0.9), rng.range(0.15, 0.45), rng.range(3.5, 5.5));
      panInto(Lt, Rt, m, rng.range(0.1, 0.9));
    }
    for (let w = 0; w < (o.whistles ?? 0); w++) {
      const m = new Track(L, sr, true);
      whistle(m, rng, rng.next() * L, rng.range(0.05, 0.12));
      panInto(Lt, Rt, m, rng.range(0.15, 0.85));
    }
    for (const t of [Lt, Rt]) {
      filt(t, "hp", 110);
      noiseBed(t, rng, { color: "pink", filt: [["bp", 650, 0.5]], gain: 0.03 + 0.04 * o.shout });
    }
    return [Lt, Rt];
  }

  LAYERS["race_crowd:murmur"] = (rng) => crowdLoop(rng, 12, { voices: 26, shout: 0, syl: [0.08, 0.22], gap: [0.01, 0.06], pause: 0.25, f0: [95, 240], lp: 3400 });
  LAYERS["race_roar:roar"] = (rng) => crowdLoop(rng, 10, { voices: 34, shout: 1, syl: [0.3, 1.0], gap: [0.02, 0.15], pause: 0.08, f0: [150, 380], vib: 0.02, lp: 5200, claps: 12, whistles: 3 });

  SFX.race_cheer = (rng, sr) => {
    // the stand erupts at the line: a wall of shouts, then applause and a few whistles that die away
    const D = 6.5, Lt = new Track(D, sr), Rt = new Track(D, sr);
    for (let v = 0; v < 28; v++) {
      const m = new Track(D, sr), near = Math.pow(rng.next(), 1.4), man = rng.chance(0.6);
      talker(m, rng, Math.pow(rng.next(), 2) * 0.45, rng.range(1.6, 4.2), { f0: man ? rng.range(160, 260) : rng.range(280, 420), gain: 0.3 + 0.7 * near, shout: 1, syl: [0.45, 1.5], gap: [0.05, 0.2], pause: 0.05, vib: 0.025 });
      filt(m, "lp", 2200 + 3000 * near);
      panInto(Lt, Rt, m, rng.range(0.05, 0.95));
    }
    for (let c = 0; c < 40; c++) {
      const m = new Track(D, sr);
      clapper(m, rng, rng.range(0.4, 1.3), rng.range(2.5, 4.8), rng.range(0.12, 0.4), rng.range(3.8, 6), 2.6);
      panInto(Lt, Rt, m, rng.range(0.05, 0.95));
    }
    for (let w = 0; w < 4; w++) {
      const m = new Track(D, sr);
      whistle(m, rng, rng.range(0.6, 2.5), rng.range(0.05, 0.1));
      panInto(Lt, Rt, m, rng.range(0.15, 0.85));
    }
    for (const t of [Lt, Rt]) {
      burst(t, rng, 0, D, { type: "bp", f: 700, q: 0.4, color: "pink", gain: 0.12, env: (x) => smooth(x / 0.25) * Math.exp(-x / 2.2) });
      for (let i = 0; i < t.n; i++) t.d[i] *= 1 - smooth((i / sr - (D - 1.8)) / 1.8);
      filt(t, "hp", 120);
    }
    return finishStereo(Lt, Rt, 0.85);
  };

  // ------------------------------------------------------------------ the race calls
  SFX.race_bugle = (rng, sr) => {
    // "call to the post" on a C bugle (only the open notes G4 C5 E5 G5), tongued triplets and held calls
    const G4 = 392, C5 = 523.25, E5 = 659.25, G5 = 783.99;
    const s = 0.135;
    const notes: Array<[number, number]> = [
      [G4, s], [C5, s], [E5, s], [G5, s * 3.2],
      [E5, s], [G5, s], [E5, s], [C5, s * 3.2],
      [G4, s], [C5, s], [E5, s], [G5, s * 2], [G5, s], [G5, s * 2.4],
      [E5, s], [C5, s], [E5, s], [G5, s], [E5, s], [C5, s], [G4, s * 1.4], [C5, s * 5],
    ];
    const total = notes.reduce((a, [, d]) => a + d, 0) + 0.8;
    const tr = new Track(total, sr);
    let t = 0.02;
    for (const [f, d] of notes) {
      const held = d > s * 1.5;
      brass(tr, t, d * (held ? 0.9 : 0.72), f * rng.range(0.997, 1.003), held ? 0.2 : 0.17, held ? 0.35 : 0.12);
      // the tongue + breath at each attack
      burst(tr, rng, t, 0.05, { type: "bp", f: 1600, q: 0.9, atk: 0.003, tau: 0.012, gain: 0.05 });
      t += d;
    }
    filt(tr, "peak", 1300, 1.2, 4);
    filt(tr, "lp", 6500, 0.7);
    return finish(tr, 0.85);
  };

  SFX.race_gate = (rng, sr) => {
    const tr = new Track(3.2, sr);
    // the starter's bell: an electric hammer on a gong bell, held for a second and a half
    const ex = new Float32Array(tr.n);
    const rate = rng.range(16, 19), held = rng.range(1.4, 1.8);
    for (let t = 0; t < held; t += 1 / rate) {
      const i = Math.round((t + rng.bi() * 0.002) * sr);
      for (let k = 0; k < 24 && i + k < ex.length; k++) ex[i + k] += (1 - k / 24) * rng.range(0.7, 1) * (k % 2 ? -1 : 1);
    }
    const fb = rng.range(1050, 1250);
    resonate(tr, ex, [[fb, 0.05, 0.5], [fb * 2.32, 0.03, 0.3], [fb * 4.25, 0.02, 0.15], [fb * 1.006, 0.03, 0.45], [fb * 6.6, 0.008, 0.08]]);
    // the doors bang open (five stalls, a few ms apart), springs + latches, the frame shudders
    const t0 = 0.03;
    for (let h = 0; h < 5; h++) {
      const t = t0 + h * rng.range(0.004, 0.012) + rng.range(0, 0.008);
      clang(tr, rng, t, rng.range(210, 330), 0.22, 0.45);
      click(tr, rng, t - 0.004, 0.3, 3000, 0.0006);
      thump(tr, t, rng.range(110, 150), 60, 0.01, 0.035, 0.35);
      burst(tr, rng, t + 0.01, 0.08, { type: "bp", f: rng.range(2500, 3500), q: 4, atk: 0.001, tau: 0.02, gain: 0.05 });
    }
    thump(tr, t0, 80, 50, 0.03, 0.08, 0.3);
    phisem(tr, rng, t0, 0.5, { rate: 900, energy: (x) => Math.exp(-x / 0.12), res: [{ f: 1600, jit: 0.4, bw: 900, g: 1 }, { f: 3400, jit: 0.3, bw: 1400, g: 0.5 }], tau: 0.004, gain: 0.35 });
    // and they jump: the first strides out of the stalls
    for (let h = 0; h < 5; h++) for (let k = 0; k < 3; k++) hoof(tr, rng, t0 + 0.12 + k * 0.32 + h * 0.03 + rng.range(0, 0.04), 0.5 + 0.15 * k, 0.5);
    return finish(tr, 0.9);
  };

  SFX.race_stall = (rng, sr) => {
    // a horse shifting in the gate: a hoof knocks the stall door, the frame rattles
    const tr = new Track(0.8, sr);
    thump(tr, 0, rng.range(150, 200), 80, 0.008, 0.03, 0.6);
    modes(tr, 0, [[rng.range(180, 260), 0.25, 0.04], [rng.range(420, 600), 0.15, 0.025], [rng.range(900, 1200), 0.06, 0.012]]);
    clang(tr, rng, 0.003, rng.range(250, 340), 0.1, 0.35);
    phisem(tr, rng, 0.01, 0.3, { rate: 500, energy: (x) => Math.exp(-x / 0.08), res: [{ f: 1800, jit: 0.4, bw: 800, g: 1 }], tau: 0.004, gain: 0.3 });
    if (rng.chance(0.5)) hoof(tr, rng, rng.range(0.2, 0.35), 0.4, 0.8);
    return finish(tr, 0.8);
  };

  SFX.race_shutter = (rng, sr) => {
    const tr = new Track(1.3, sr);
    // the photo-finish camera: the curtain trips open, snaps shut …
    click(tr, rng, 0, 0.6, 2500, 0.0008);
    modes(tr, 0, [[rng.range(1800, 2200), 0.2, 0.01], [rng.range(3600, 4200), 0.12, 0.006], [rng.range(650, 800), 0.15, 0.02]], 0.0002);
    burst(tr, rng, 0.004, 0.05, { type: "bp", f: 3200, f1: 1500, q: 1.5, tau: 0.01, gain: 0.22 });
    click(tr, rng, 0.06, 0.5, 2200, 0.0008);
    modes(tr, 0.06, [[rng.range(1500, 1800), 0.18, 0.012], [rng.range(3000, 3500), 0.1, 0.006], [rng.range(500, 650), 0.18, 0.025]], 0.0002);
    // … under the flash powder's soft whump and sizzle
    thump(tr, 0.03, 95, 50, 0.02, 0.06, 0.3);
    burst(tr, rng, 0.03, 0.6, { type: "lp", f: 2600, f1: 350, atk: 0.003, tau: 0.08, gain: 0.45 });
    burst(tr, rng, 0.04, 0.9, { type: "hp", f: 3800, atk: 0.01, tau: 0.22, gain: 0.07 });
    // the plate is wound on
    for (let i = 0; i < 5; i++) modes(tr, 0.62 + i * 0.05 + rng.bi() * 0.005, [[rng.range(2400, 3100), 0.05, 0.005], [rng.range(5000, 6000), 0.02, 0.003]]);
    return finish(tr, 0.85);
  };

  SFX.race_bell = (rng, sr) => {
    // the judges' bell: the result is official
    const tr = new Track(2.8, sr);
    const f = rng.range(860, 900);
    bell(tr, 0, f, 0.4, 1.3);
    bell(tr, 0.42, f, 0.36, 1.3);
    click(tr, rng, 0, 0.1, 3000);
    click(tr, rng, 0.42, 0.09, 3000);
    return finish(tr, 0.82);
  };

  /** cymbal crash: a dense inharmonic ring + a hissing wash */
  function cymbal(tr: Track, rng: Rng, t: number, g: number) {
    const m: Mode[] = [];
    for (let i = 0; i < 26; i++) m.push([rng.log(3000, 11000), g * rng.range(0.01, 0.03), rng.range(0.3, 1.2), rng.range(0, 6)]);
    modes(tr, t, m, 0.0005);
    burst(tr, rng, t, 2.2, { type: "hp", f: 4500, atk: 0.002, tau: 0.5, gain: g * 0.35 });
    burst(tr, rng, t, 0.6, { type: "bp", f: 1800, q: 0.6, atk: 0.001, tau: 0.08, gain: g * 0.25 });
  }

  SFX.race_fanfare = (rng, sr) => {
    // the winner: three brass (melody, a third under, the bass), a drum and a cymbal on the last note
    const D = 3.4, Lt = new Track(D, sr), Rt = new Track(D, sr);
    const N = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
    const mel: Array<[number, number, number]> = [[67, 0, 0.1], [72, 0.11, 0.1], [76, 0.22, 0.1], [79, 0.33, 0.42], [76, 0.78, 0.14], [79, 0.94, 1.25]];
    const har: Array<[number, number, number]> = [[64, 0, 0.1], [67, 0.11, 0.1], [72, 0.22, 0.1], [76, 0.33, 0.42], [72, 0.78, 0.14], [76, 0.94, 1.25]];
    const bas: Array<[number, number, number]> = [[48, 0.33, 0.42], [43, 0.78, 0.14], [48, 0.94, 1.25]];
    for (const [m, t, d] of mel) {
      brass(Lt, t, d, N(m) * 1.002, 0.2, 0.3);
      brass(Rt, t, d, N(m) * 0.998, 0.17, 0.3);
    }
    for (const [m, t, d] of har) {
      brass(Lt, t, d, N(m) * 0.998, 0.1, 0.3);
      brass(Rt, t, d, N(m) * 1.002, 0.13, 0.3);
    }
    for (const [m, t, d] of bas) for (const tr of [Lt, Rt]) brass(tr, t, d, N(m), 0.14, 0.3);
    for (const tr of [Lt, Rt]) {
      thump(tr, 0.33, 110, 55, 0.02, 0.12, 0.4);
      thump(tr, 0.94, 110, 50, 0.02, 0.18, 0.55);
      cymbal(tr, rng, 0.94, 0.5);
      filt(tr, "lp", 7000, 0.7);
    }
    return finishStereo(Lt, Rt, 0.85);
  };

  SFX.sting_win = (rng, sr) => {
    // you won: a quick bell arpeggio up, a brass "ta-da" and a spill of coins
    const tr = new Track(2.4, sr);
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => bar(tr, rng, i * 0.065, f, 0.28));
    brass(tr, 0.3, 0.1, 783.99, 0.14, 0.1);
    brass(tr, 0.42, 0.75, 1046.5, 0.16, 0.45);
    brass(tr, 0.42, 0.75, 659.25, 0.11, 0.45);
    brass(tr, 0.42, 0.75, 523.25, 0.1, 0.45);
    coins(tr, rng, 0.45, 0.9, 10, 0.1);
    for (let i = 0; i < 18; i++) modes(tr, 0.45 + rng.next() * 1.2, [[rng.log(3500, 9000), rng.range(0.01, 0.03), rng.range(0.05, 0.15)]], 0.0002);
    return finish(tr, 0.85);
  };

  SFX.sting_lose = (rng, sr) => {
    // you lost: a muted trombone sighing down a half step at a time, the last note wobbling
    const tr = new Track(2.8, sr);
    const notes = [233.08, 220, 207.65, 196];
    notes.forEach((f, i) => brass(tr, 0.02 + i * 0.36, i === 3 ? 1.1 : 0.3, f, i === 3 ? 0.2 : 0.17, i === 3 ? 0.4 : 0.08));
    // the plunger: closed at each attack, opening into the note ("wah"), shaking on the last
    sweepFilt(tr, "lp", (t) => {
      const i = Math.min(3, Math.floor((t - 0.02) / 0.36)), u = t - 0.02 - i * 0.36;
      if (i < 3) return 450 + 1500 * smooth(u / 0.18);
      return 500 + 1300 * smooth(u / 0.2) * (0.6 + 0.4 * Math.sin(TAU * 5 * u));
    }, 1.4);
    filt(tr, "hp", 90);
    void rng;
    return finish(tr, 0.8);
  };

  // ------------------------------------------------------------------ horses
  SFX.race_snort = (rng, sr) => {
    // a horse blowing hard through its nose: a broadband rush, the nostrils fluttering
    const tr = new Track(1.2, sr);
    const shot = (t0: number, d: number, g: number) => {
      const fl = rng.range(24, 40);
      const env = (t: number) => smooth(t / 0.025) * Math.exp(-t / (d * 0.45)) * (0.5 + 0.5 * Math.sin(TAU * fl * t));
      burst(tr, rng, t0, d, { type: "bp", f: rng.range(700, 1000), f1: rng.range(380, 560), q: 0.8, gain: 0.8 * g, env });
      burst(tr, rng, t0, d, { type: "lp", f: 260, gain: 0.6 * g, env });
      burst(tr, rng, t0, d, { type: "hp", f: 2600, gain: 0.12 * g, env: (t) => smooth(t / 0.02) * Math.exp(-t / (d * 0.3)) });
    };
    const d = rng.range(0.35, 0.6);
    shot(0, d, 1);
    if (rng.chance(0.4)) shot(d + rng.range(0.06, 0.12), d * 0.6, 0.5);
    return finish(tr, 0.8);
  };

  SFX.race_whinny = (rng, sr) => {
    // the neigh: a high voice that shudders as it falls, through a long head; a blow at the end
    const d = rng.range(1.0, 1.4), tr = new Track(d + 0.7, sr), v = new Track(d + 0.1, sr);
    const f0 = rng.range(560, 720), tr8 = rng.range(7.5, 10);
    tone(v, 0, d, (t) => f0 * (1 + 0.28 * Math.exp(-t / 0.1) - 0.42 * smooth(t / d)) * (1 + 0.05 * Math.sin(TAU * tr8 * t)),
      (t) => smooth(t / 0.04) * (1 - smooth((t - d * 0.7) / (d * 0.3))) * (0.55 + 0.45 * Math.abs(Math.sin(Math.PI * tr8 * t))),
      [1, 0.85, 0.65, 0.5, 0.4, 0.3, 0.22, 0.16, 0.12, 0.08, 0.05]);
    filt(v, "peak", 1250, 2.2, 9);
    filt(v, "peak", 2500, 2.5, 6);
    filt(v, "hp", 400, 0.7);
    for (let i = 0; i < v.n; i++) tr.d[i] += v.d[i] * 0.4;
    burst(tr, rng, 0, d, { type: "bp", f: 1800, q: 0.8, gain: 0.06, env: (t) => smooth(t / 0.05) * (1 - smooth((t - d * 0.7) / (d * 0.3))) });
    const tb = d + 0.02;
    burst(tr, rng, tb, 0.45, { type: "bp", f: 800, f1: 450, q: 0.8, gain: 0.35, env: (t) => smooth(t / 0.02) * Math.exp(-t / 0.15) * (0.5 + 0.5 * Math.sin(TAU * 30 * t)) });
    return finish(tr, 0.8);
  };

  // ------------------------------------------------------------------ the duel
  SFX.gunshot = (rng, sr) => {
    const tr = new Track(2.4, sr);
    // the crack and the muzzle blast (black powder: a big low whump)
    burst(tr, rng, 0, 0.004, { type: "none", atk: 0.00003, tau: 0.0006, gain: 1.3 });
    burst(tr, rng, 0, 0.014, { type: "hp", f: 1800, atk: 0.0001, tau: 0.0028, gain: 1.0 });
    thump(tr, 0, 150, 52, 0.015, 0.05, 0.6, 0.0006);
    burst(tr, rng, 0.0004, 0.3, { type: "lp", f: 4200, f1: 500, atk: 0.0004, tau: 0.045, gain: 1.3 });
    burst(tr, rng, 0.0004, 0.12, { type: "bp", f: 1300, f1: 700, q: 0.8, atk: 0.0003, tau: 0.02, gain: 0.8 });
    softclip(tr.d, 1.7);
    // the valley answers: a slap off the false fronts, then the hills, darker each time
    const echoes: Array<[number, number, number]> = [[rng.range(0.09, 0.13), 0.22, 2600], [rng.range(0.34, 0.45), 0.14, 1500], [rng.range(0.8, 0.95), 0.08, 950], [rng.range(1.25, 1.45), 0.045, 700]];
    for (const [t, g, f] of echoes) {
      burst(tr, rng, t, 0.4, { type: "lp", f, atk: 0.004, tau: 0.06, gain: g });
      thump(tr, t, 90, 45, 0.03, 0.08, g * 0.9, 0.004);
    }
    return finish(tr, 0.95);
  };

  SFX.bell_toll = (rng, sr) => {
    // the church bell on Main Street: one big strike, the hum note underneath
    const tr = new Track(4.5, sr);
    const f = rng.range(300, 330);
    bell(tr, 0, f, 0.5, 2.6);
    modes(tr, 0, [[f * 0.5, 0.25, 3.5], [f * 0.501, 0.12, 3.2, 1.3]], 0.002);
    thump(tr, 0, 220, 130, 0.006, 0.02, 0.25);
    click(tr, rng, 0, 0.2, 2200, 0.0007);
    return finish(tr, 0.85);
  };

  SFX.spurs = (rng, sr) => {
    // the rowels jingle as the heel comes down
    const tr = new Track(0.35, sr);
    for (const [t, g] of [[0, 1], [rng.range(0.04, 0.07), 0.6]] as Array<[number, number]>) {
      const m: Mode[] = [];
      for (let i = 0; i < 5; i++) m.push([rng.range(3400, 7800), g * rng.range(0.05, 0.12), rng.range(0.03, 0.1), rng.range(0, 6)]);
      modes(tr, t, m, 0.0002);
      click(tr, rng, t, 0.12 * g, 6000);
    }
    return finish(tr, 0.8);
  };

  // ------------------------------------------------------------------ UI, the claim, the gas pump, the trip
  SFX.ui_toast = (rng, sr) => {
    // a note slides in: a soft wooden tick and a little round pop
    const tr = new Track(0.16, sr);
    modes(tr, 0, [[rng.range(1300, 1600), 0.2, 0.012], [rng.range(2900, 3300), 0.06, 0.006]], 0.0006);
    tone(tr, 0.008, 0.06, (t) => 880 + 400 * smooth(t / 0.04), (t) => Math.sin((Math.PI * t) / 0.06) * 0.12, [1, 0.15]);
    return finish(tr, 0.7);
  };

  SFX.ui_warn = (rng, sr) => {
    // two dull knocks on wood: heads up
    const tr = new Track(0.32, sr);
    for (const [t, f] of [[0, rng.range(470, 500)], [0.11, rng.range(400, 430)]] as Array<[number, number]>) {
      modes(tr, t, [[f, 0.35, 0.03], [f * 2.7, 0.1, 0.015], [f * 5.1, 0.04, 0.008]], 0.0008);
      burst(tr, rng, t, 0.02, { type: "lp", f: 900, atk: 0.0005, tau: 0.004, gain: 0.15 });
    }
    return finish(tr, 0.7);
  };

  SFX.tutorial_step = (rng, sr) => {
    // a step done: three small bells, gently up
    const tr = new Track(1.3, sr);
    bell(tr, 0, 783.99, 0.22, 0.35);
    bell(tr, 0.09, 987.77, 0.22, 0.35);
    bell(tr, 0.18, 1174.66, 0.26, 0.45);
    void rng;
    return finish(tr, 0.75);
  };

  SFX.portal = (rng, sr) => {
    // on your way: a long breath of air through the adit, a timber door settling behind you
    const tr = new Track(1.5, sr);
    const D = 1.1;
    burst(tr, rng, 0, D, { type: "bp", f: 260, f1: 1400, q: 0.9, gain: 0.5, env: (t) => Math.pow(Math.sin((Math.PI * t) / D), 2) });
    burst(tr, rng, 0, D, { type: "lp", f: 220, color: "brown", gain: 0.22, env: (t) => Math.sin((Math.PI * t) / D) });
    thump(tr, D * 0.7, 80, 48, 0.03, 0.12, 0.35);
    modes(tr, D * 0.7, [[rng.range(140, 180), 0.12, 0.06], [rng.range(300, 380), 0.06, 0.04]]);
    return finish(tr, 0.75);
  };

  SFX.stamp = (rng, sr) => {
    // the clerk inks the stamp and brings it down on the deed
    const tr = new Track(0.7, sr);
    const hit = (t: number, g: number) => {
      thump(tr, t, rng.range(160, 190), 90, 0.008, 0.03, 0.55 * g);
      modes(tr, t, [[rng.range(170, 210), 0.3 * g, 0.04], [rng.range(420, 480), 0.15 * g, 0.025], [rng.range(950, 1100), 0.05 * g, 0.012]], 0.0005);
      burst(tr, rng, t, 0.03, { type: "lp", f: 1200, atk: 0.0006, tau: 0.006, gain: 0.3 * g });
    };
    hit(0, 0.45);
    hit(0.24, 1);
    burst(tr, rng, 0.27, 0.12, { type: "bp", f: 3200, q: 0.6, atk: 0.005, tau: 0.03, gain: 0.06 });
    return finish(tr, 0.8);
  };

  SFX.gas_fill = (rng, sr) => {
    // the hand-cranked pump creaks round, gas glugs into the can, the nozzle clanks back on its hook
    const tr = new Track(2.6, sr);
    for (let i = 0; i < 3; i++) {
      const t = i * 0.55;
      creak(tr, rng, t, 0.4, { f: (u) => 90 + 70 * Math.sin(Math.PI * u), res: [[rng.range(400, 520), 9, 1], [rng.range(900, 1100), 8, 0.5], [rng.range(1800, 2100), 6, 0.2]], gain: 0.5 });
      thump(tr, t + 0.38, 110, 70, 0.01, 0.03, 0.2);
    }
    for (let i = 0; i < 42; i++) {
      const t = 0.15 + rng.next() * 1.6;
      bubble(tr, t, rng.log(160, 520), rng.range(1.3, 1.9), rng.range(0.01, 0.03), rng.range(0.08, 0.25));
    }
    burst(tr, rng, 0.15, 1.6, { type: "bp", f: 600, q: 0.6, gain: 0.08, env: (t) => Math.sin((Math.PI * t) / 1.6) * (0.6 + 0.4 * Math.sin(t * 22)) });
    clang(tr, rng, 2.0, rng.range(380, 460), 0.18, 0.5);
    thump(tr, 2.0, 120, 70, 0.01, 0.03, 0.25);
    return finish(tr, 0.8);
  };

  SFX.wagon = (rng, sr) => {
    // a buckboard rolling past: iron tyres crunching gravel, the box creaking, a slow walk, the traces jingling
    const D = 5.5, tr = new Track(D, sr);
    const env = (t: number) => Math.pow(Math.sin((Math.PI * t) / D), 1.5);
    phisem(tr, rng, 0, D, { rate: 1600, energy: env, res: [{ f: 900, jit: 0.5, bw: 700, g: 1 }, { f: 1900, jit: 0.4, bw: 1100, g: 0.45 }], tau: 0.004, gain: 0.5 });
    burst(tr, rng, 0, D, { type: "lp", f: 200, color: "brown", gain: 0.5, env: (t) => env(t) * (0.7 + 0.3 * Math.sin(TAU * 1.3 * t)) });
    for (let i = 0; i < 5; i++) {
      const t = rng.range(0.6, D - 1);
      creak(tr, rng, t, rng.range(0.3, 0.6), { f: (u) => 70 + 60 * u, jitter: 0.08, res: [[rng.range(300, 420), 9, 1], [rng.range(700, 900), 8, 0.5], [rng.range(1500, 1800), 6, 0.2]], gain: 0.35 * env(t) });
    }
    for (let k = 0; k < 18; k++) {
      const t = 0.3 + k * 0.27 + rng.bi() * 0.02;
      if (t < D - 0.3) hoof(tr, rng, t, 0.3 * env(t), 1.3);
    }
    for (let i = 0; i < 10; i++) {
      const t = rng.range(0.4, D - 0.5);
      modes(tr, t, [[rng.range(2400, 4200), 0.04 * env(t), 0.06], [rng.range(5000, 6500), 0.02 * env(t), 0.04]]);
    }
    filt(tr, "lp", 4200, 0.7);
    return finish(tr, 0.8);
  };

  // ------------------------------------------------------------------ the saloon
  const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

  /** an upright piano note, honky-tonk tuned (the two strings of a unison sit apart) */
  function pianoNote(tr: Track, rng: Rng, t: number, m: number, g: number, dur: number) {
    const f = midiHz(m), dec = 0.25 + 90 / f;
    const amp = (x: number) => (x < 0.003 ? x / 0.003 : 1) * Math.exp(-x / dec) * (x > dur ? Math.exp(-(x - dur) / 0.06) : 1) * g;
    const bright = (x: number) => (x < 0.002 ? x / 0.002 : 1) * Math.exp(-x / 0.05) * g;
    for (const det of [0.9962, 1.0042]) {
      tone(tr, t, dur + 0.3, () => f * det, amp, [1, 0.5, 0.36, 0.22, 0.14, 0.09, 0.05, 0.03]);
      tone(tr, t, 0.25, () => f * det * 1.001, bright, [0, 0, 0.2, 0.25, 0.22, 0.18, 0.14, 0.1, 0.07, 0.05]);
    }
    burst(tr, rng, t, 0.03, { type: "bp", f: Math.min(4000, f * 3), q: 0.8, atk: 0.0005, tau: 0.006, gain: g * 0.12 });
  }

  LAYERS["saloon:piano"] = (rng) => {
    // a rag, 16 bars of 2/4 at 100 bpm: stride left hand (bass, chord, bass, chord), syncopated right hand
    const BAR = 1.2, L = 16 * BAR, tr = new Track(L, SR_LO, true);
    const CH: Record<string, { b: [number, number]; c: number[] }> = {
      C: { b: [36, 43], c: [52, 55, 60] }, A7: { b: [45, 40], c: [49, 55, 57] }, D7: { b: [38, 45], c: [54, 57, 60] },
      G7: { b: [43, 38], c: [53, 55, 59] }, F: { b: [41, 36], c: [53, 57, 60] },
    };
    const PROG = ["C", "A7", "D7", "G7", "C", "F", "G7", "C", "F", "F", "C", "A7", "D7", "G7", "C", "G7"];
    // [16th within the bar, midi, length in 16ths]
    const MEL: Array<Array<[number, number, number]>> = [
      [[0, 76, 1], [1, 79, 2], [3, 76, 1], [4, 84, 2], [6, 79, 2]],
      [[0, 81, 1], [1, 79, 2], [3, 76, 1], [4, 73, 2], [6, 76, 2]],
      [[0, 78, 1], [1, 81, 2], [3, 78, 1], [4, 84, 2], [6, 81, 2]],
      [[0, 79, 1], [1, 77, 1], [2, 74, 1], [3, 71, 1], [4, 74, 2], [6, 77, 2]],
      [[0, 76, 1], [1, 79, 2], [3, 76, 1], [4, 84, 2], [6, 88, 2]],
      [[0, 84, 1], [1, 81, 2], [3, 77, 1], [4, 81, 2], [6, 84, 2]],
      [[0, 83, 1], [1, 81, 1], [2, 79, 1], [3, 77, 1], [4, 74, 2], [6, 71, 2]],
      [[0, 72, 2], [2, 76, 1], [3, 79, 1], [4, 84, 3]],
      [[0, 77, 2], [2, 81, 1], [3, 84, 2], [5, 81, 1], [6, 77, 2]],
      [[0, 81, 1], [1, 84, 1], [2, 89, 2], [4, 84, 1], [5, 81, 1], [6, 77, 2]],
      [[0, 79, 2], [2, 76, 1], [3, 72, 2], [5, 76, 1], [6, 79, 2]],
      [[0, 81, 1], [1, 85, 2], [3, 81, 1], [4, 79, 2], [6, 76, 2]],
      [[0, 74, 1], [1, 78, 1], [2, 81, 1], [3, 84, 1], [4, 86, 2], [6, 84, 2]],
      [[0, 83, 1], [1, 86, 2], [3, 83, 1], [4, 79, 2], [6, 77, 2]],
      [[0, 76, 1], [1, 79, 1], [2, 84, 2], [4, 79, 1], [5, 76, 1], [6, 72, 2]],
      [[0, 74, 1], [1, 77, 1], [2, 79, 1], [3, 83, 1], [4, 86, 2], [6, 79, 2]],
    ];
    const S = BAR / 8, hum = () => rng.bi() * 0.008;
    PROG.forEach((name, bi) => {
      const c = CH[name], t0 = bi * BAR;
      // left hand: octave bass on the beats, the chord on the offbeats
      for (let k = 0; k < 2; k++) {
        const bt = t0 + k * 4 * S + hum(), bass = c.b[k];
        pianoNote(tr, rng, bt, bass, 0.2 * rng.range(0.9, 1.05), 2 * S);
        pianoNote(tr, rng, bt + 0.004, bass + 12, 0.12, 2 * S);
        const ct = t0 + (k * 4 + 2) * S + hum();
        for (const n of c.c) pianoNote(tr, rng, ct + rng.range(0, 0.006), n, 0.085 * rng.range(0.9, 1.05), 1.4 * S);
      }
      // right hand: the tune, the long notes doubled an octave down
      for (const [p, n, len] of MEL[bi]) {
        const t = t0 + p * S + hum(), acc = p % 2 === 1 ? 1.12 : 1;
        pianoNote(tr, rng, t, n, 0.16 * acc * rng.range(0.9, 1.05), len * S * 0.92);
        if (len >= 2) pianoNote(tr, rng, t + 0.003, n - 12, 0.07, len * S * 0.9);
      }
    });
    filt(tr, "lp", 4200, 0.7);
    filt(tr, "hp", 110, 0.7);
    return tr;
  };

  LAYERS["saloon:chatter"] = (rng) => {
    // the room: a dozen men talking over each other, a woman's laugh somewhere, chairs scraping
    const L = 14, tr = new Track(L, SR_LO, true);
    for (let v = 0; v < 11; v++) {
      const m = new Track(L, SR_LO, true), man = rng.chance(0.75);
      talker(m, rng, rng.next() * L, L - 0.05, { f0: man ? rng.range(95, 150) : rng.range(190, 250), gain: rng.range(0.4, 1), syl: [0.09, 0.24], gap: [0.01, 0.07], pause: 0.3 });
      for (let i = 0; i < m.n; i++) tr.d[i] += m.d[i];
    }
    for (let i = 0; i < 3; i++) {
      const t = rng.next() * L;
      creak(tr, rng, t, rng.range(0.15, 0.3), { f: (u) => 140 + 120 * u, res: [[rng.range(500, 700), 8, 1], [rng.range(1200, 1500), 7, 0.4]], gain: 0.2 });
    }
    filt(tr, "lp", 2800, 0.7);
    filt(tr, "hp", 120, 0.7);
    return tr;
  };

  EVENTS["saloon:glass"] = (rng, sr) => {
    // glasses touching / a bottle set down on the bar
    const tr = new Track(0.9, sr);
    const f = rng.range(2400, 3600);
    modes(tr, 0, [[f, 0.12, 0.18], [f * 2.32, 0.06, 0.1], [f * 1.003, 0.06, 0.16, 1.2]], 0.0002);
    if (rng.chance(0.6)) modes(tr, rng.range(0.02, 0.05), [[f * rng.range(1.08, 1.2), 0.1, 0.15], [f * 2.5, 0.04, 0.08]], 0.0002);
    else thump(tr, 0, 300, 180, 0.005, 0.02, 0.25);
    click(tr, rng, 0, 0.15, 5000);
    return finish(tr, 0.8);
  };

  EVENTS["saloon:laugh"] = (rng, sr) => {
    // a man's laugh: "ha-ha-ha-haa", each syllable a little lower
    const n = rng.int(4, 7), rate = rng.range(5, 7), tr = new Track(n / rate + 0.6, sr), v = new Track(n / rate + 0.6, sr);
    const f0 = rng.range(130, 190);
    const env = (t: number) => {
      const k = Math.floor(t * rate);
      if (k >= n) return 0;
      const u = t * rate - k;
      return Math.pow(Math.sin(Math.PI * Math.min(1, u / 0.7)), 1.2) * (1 - (0.5 * k) / n) * (u < 0.7 ? 1 : 0);
    };
    tone(v, 0, n / rate + 0.2, (t) => f0 * (1.25 - (0.35 * t * rate) / n), (t) => env(t) * 0.5, [1, 0.8, 0.65, 0.5, 0.38, 0.3, 0.22, 0.16, 0.12]);
    filt(v, "peak", 750, 2, 10);
    filt(v, "peak", 1250, 2.5, 6);
    filt(v, "lp", 2600, 0.7);
    for (let i = 0; i < v.n; i++) tr.d[i] += v.d[i];
    burst(tr, rng, 0, n / rate + 0.2, { type: "bp", f: 1300, q: 0.7, gain: 0.12, env });
    return finish(tr, 0.8);
  };

  // ------------------------------------------------------------------ the windmill, the creek, the engine at the platform
  LAYERS["windmill:rotor"] = (rng) => {
    // four turns a loop: the pump rod clunks up and knocks down, the tail bearing squeaks once a turn
    const L = 6, rev = 4, P = L / rev, tr = new Track(L, SR_LO, true);
    for (let k = 0; k < rev; k++) {
      const t = k * P + rng.bi() * 0.02;
      thump(tr, t, 120, 70, 0.01, 0.04, 0.35);
      modes(tr, t, [[rng.range(380, 460), 0.12, 0.05], [rng.range(900, 1100), 0.06, 0.03]]);
      clang(tr, rng, t + 0.004, rng.range(300, 360), 0.04, 0.4);
      thump(tr, t + P / 2, 100, 60, 0.01, 0.03, 0.22);
      modes(tr, t + P / 2, [[rng.range(200, 260), 0.1, 0.04]]);
      creak(tr, rng, t + P * 0.6, P * 0.3, { f: (u) => 300 + 220 * u, res: [[rng.range(900, 1100), 12, 1], [rng.range(1900, 2300), 10, 0.5], [rng.range(3000, 3400), 8, 0.25]], gain: 0.22, env: (u) => Math.sin(Math.PI * u) });
    }
    noiseBed(tr, rng, { color: "pink", filt: [["bp", 500, 0.7]], gain: 0.22, am: (t) => 0.65 + 0.35 * Math.sin(TAU * fq(6 * rev / L, L) * t) });
    return tr;
  };

  EVENTS["windmill:creak"] = (rng, sr) => {
    // the head swings round on the tower as the wind shifts
    const d = rng.range(0.6, 1.3), tr = new Track(d + 0.3, sr);
    creak(tr, rng, 0, d, { f: (u) => rng.range(60, 90) * (1 + 0.5 * Math.sin(Math.PI * u)), jitter: 0.06, res: [[rng.range(320, 420), 12, 1], [rng.range(780, 950), 10, 0.6], [rng.range(1500, 1800), 8, 0.3]], gain: 0.6, env: (u) => smooth(u / 0.2) * (1 - smooth((u - 0.7) / 0.3)) });
    return finish(tr, 0.8);
  };

  LAYERS["creek:water"] = (rng) => {
    // water tumbling over stones: a bed of rush, and the babble (hundreds of small bubbles forming and closing)
    const L = 8, tr = new Track(L, SR_MID, true);
    noiseBed(tr, rng, { color: "pink", filt: [["bp", 450, 0.6]], gain: 0.4, am: (t) => 0.8 + 0.2 * Math.sin(TAU * fq(0.4, L) * t) });
    noiseBed(tr, rng, { filt: [["bp", 2400, 0.8]], gain: 0.05 });
    const n = Math.round(L * 75);
    for (let i = 0; i < n; i++) bubble(tr, rng.next() * L, rng.log(320, 1900), rng.range(1.25, 2.2), rng.range(0.006, 0.02), rng.range(0.04, 0.22));
    return tr;
  };

  LAYERS["loco_idle:pump"] = (rng) => {
    // a locomotive standing in steam: the air pump's lazy double beat, the safety valve's simmer, the firebox
    const L = 10, tr = new Track(L, SR_LO, true);
    let t = 0.2;
    while (t < L - 1.2) {
      for (const g of [1, 0.65]) {
        burst(tr, rng, t, 0.45, { type: "bp", f: rng.range(550, 700), f1: 320, q: 0.6, atk: 0.01, tau: 0.11, gain: 0.5 * g });
        thump(tr, t, 90, 60, 0.01, 0.05, 0.3 * g);
        modes(tr, t, [[rng.range(700, 900), 0.04 * g, 0.03]]);
        t += rng.range(0.55, 0.75);
      }
      t += rng.range(0.9, 1.8);
    }
    noiseBed(tr, rng, { filt: [["hp", 3200, 0.7]], gain: 0.03 });
    noiseBed(tr, rng, { color: "brown", filt: [["lp", 150, 0.7]], gain: 0.15 });
    filt(tr, "hp", 70, 0.7);
    return tr;
  };

  // =================================================================== ambience voices
  const AMB: Record<string, (rng: Rng, sr: number) => Out> = {};

  AMB.drip = (rng, sr) => {
    const tr = new Track(0.4, sr);
    bubble(tr, 0.002, rng.log(700, 2600), rng.range(1.5, 2.5), rng.range(0.008, 0.022), 0.6);
    click(tr, rng, 0, 0.12, 3500, 0.0006);
    if (rng.chance(0.35)) bubble(tr, rng.range(0.05, 0.11), rng.log(1100, 3600), rng.range(1.4, 2.2), rng.range(0.005, 0.012), 0.22);
    return finish(tr, 0.8);
  };
  AMB.creak = (rng, sr) => {
    const d = rng.range(0.6, 1.6), tr = new Track(d + 0.3, sr);
    const fb = rng.range(90, 220);
    creak(tr, rng, 0, d, { f: (u) => fb * (1 + 0.35 * Math.sin(Math.PI * u)), jitter: 0.06, res: [[rng.range(260, 380), 12, 1], [rng.range(620, 800), 10, 0.7], [rng.range(1150, 1500), 8, 0.4], [rng.range(2100, 2600), 6, 0.2]], gain: 0.6, env: (u) => smooth(u / 0.3) * (1 - smooth((u - 0.6) / 0.4)) });
    burst(tr, rng, 0, d, { type: "bp", f: 300, q: 2, gain: 0.05, env: (t) => Math.sin((Math.PI * t) / d) });
    return finish(tr, 0.8);
  };
  AMB.rumble = (rng, sr) => {
    const tr = new Track(5.5, sr);
    burst(tr, rng, 0, 5.5, { type: "lp", f: 70, gain: 1, color: "brown", env: (t) => smooth(t / 1.2) * (1 - smooth((t - 2.5) / 2.8)) });
    tone(tr, 0, 5.5, (t) => 30 + 6 * Math.sin(TAU * 0.4 * t), (t) => smooth(t / 1.4) * (1 - smooth((t - 2.2) / 3)) * 0.18, [1, 0.3]);
    crunch(tr, rng, 0.6, 3.5, { f: 350, q: 0.5, density: 120, gain: 0.4, env: (t) => Math.sin((Math.PI * t) / 3.5) });
    if (rng.chance(0.4)) debris(tr, rng, 3.0, 2.2, { count: rng.int(6, 12), fLo: 1200, fHi: 4000, gLo: 0.02, gHi: 0.06, shape: 1 });
    return finish(tr, 0.8);
  };
  AMB.trickle = (rng, sr) => {
    const tr = new Track(2.5, sr);
    debris(tr, rng, 0, 2.2, { count: rng.int(8, 20), fLo: 1500, fHi: 5000, gLo: 0.03, gHi: 0.12, shape: 1.3 });
    burst(tr, rng, 0, 1.5, { type: "bp", f: 3000, q: 0.5, gain: 0.02, env: (t) => Math.exp(-t / 0.6) });
    return finish(tr, 0.8);
  };
  AMB.bird_robin = (rng, sr) => {
    const tr = new Track(2.2, sr);
    let t = 0.02;
    const n = rng.int(3, 6);
    for (let i = 0; i < n; i++) {
      const d = rng.range(0.1, 0.17), fa = rng.range(2200, 3200), fb = fa * rng.range(1.15, 1.45), v = rng.range(45, 65);
      tone(tr, t, d, (x) => (fa + (fb - fa) * Math.sin((Math.PI * x) / d)) * (1 + 0.02 * Math.sin(TAU * v * x)), (x) => Math.pow(Math.sin((Math.PI * x) / d), 2) * 0.5, [1, 0.15, 0.05]);
      t += d + rng.range(0.04, 0.1);
    }
    return finish(tr, 0.8);
  };
  AMB.bird_chickadee = (rng, sr) => {
    const tr = new Track(1.3, sr);
    const f1 = rng.range(3900, 4200), f2 = f1 * rng.range(0.82, 0.86);
    tone(tr, 0.02, 0.32, (x) => f1 * (1 - (0.02 * x) / 0.32), (x) => Math.pow(Math.sin((Math.PI * x) / 0.32), 1.5) * 0.5, [1, 0.05]);
    tone(tr, 0.4, 0.38, (x) => f2 * (1 - (0.03 * x) / 0.38), (x) => Math.pow(Math.sin((Math.PI * x) / 0.38), 1.5) * 0.45, [1, 0.05]);
    if (rng.chance(0.4)) tone(tr, 0.82, 0.3, () => f2 * 0.99, (x) => Math.pow(Math.sin((Math.PI * x) / 0.3), 1.5) * 0.3, [1]);
    return finish(tr, 0.75);
  };
  AMB.bird_sparrow = (rng, sr) => {
    const tr = new Track(2.0, sr);
    const a = rng.range(2800, 3300), b = rng.range(3500, 4000);
    tone(tr, 0.02, 0.15, () => a, (x) => Math.pow(Math.sin((Math.PI * x) / 0.15), 2) * 0.45, [1, 0.08]);
    tone(tr, 0.22, 0.15, () => b, (x) => Math.pow(Math.sin((Math.PI * x) / 0.15), 2) * 0.45, [1, 0.08]);
    const rate = rng.range(13, 18), n = rng.int(10, 18), hi = rng.range(4800, 5600), lo = rng.range(2900, 3400);
    for (let i = 0; i < n; i++) {
      const t = 0.45 + i / rate, d = 0.75 / rate;
      tone(tr, t, d, (x) => hi * Math.pow(lo / hi, x / d), (x) => Math.pow(Math.sin((Math.PI * x) / d), 2) * 0.4 * (1 - (0.4 * i) / n), [1, 0.1]);
    }
    return finish(tr, 0.75);
  };
  AMB.bird_thrush = (rng, sr) => {
    const tr = new Track(2.2, sr);
    const f0 = rng.range(1900, 2400);
    tone(tr, 0.02, 0.36, (x) => f0 * (1 + 0.004 * Math.sin(TAU * 6 * x)), (x) => smooth(x / 0.05) * Math.exp(-Math.max(0, x - 0.25) / 0.05) * 0.45, [1, 0.25, 0.05]);
    let t = 0.45;
    const n = rng.int(4, 7);
    for (let i = 0; i < n; i++) {
      const d = rng.range(0.06, 0.1), f = rng.range(2500, 5500), f2 = f * rng.range(0.92, 1.08);
      tone(tr, t, d, (x) => f + ((f2 - f) * x) / d, (x) => Math.pow(Math.sin((Math.PI * x) / d), 2) * 0.35, [1, 0.3, 0.06]);
      if (rng.chance(0.4)) {
        const fb = f * rng.range(1.18, 1.34);
        tone(tr, t, d, () => fb, (x) => Math.pow(Math.sin((Math.PI * x) / d), 2) * 0.18, [1, 0.2]);
      }
      t += d + rng.range(0.005, 0.03);
    }
    const tf = rng.range(3800, 4800);
    tone(tr, t, 0.35, (x) => tf * (1 + 0.06 * Math.sin(TAU * 38 * x)), (x) => Math.sin((Math.PI * x) / 0.35) * 0.18 * (1 - x / 0.35), [1, 0.3]);
    return finish(tr, 0.75);
  };
  AMB.bird_hawk = (rng, sr) => {
    const tr = new Track(2.4, sr);
    const d = rng.range(1.6, 2.1), f0 = rng.range(3400, 3800), f1 = rng.range(2000, 2400);
    const freq = (x: number) => (f0 + (f1 - f0) * smooth(x / d)) * (1 + 0.012 * Math.sin(TAU * 70 * x));
    const amp = (x: number) => smooth(x / 0.08) * Math.exp(-x / (d * 0.6)) * 0.35;
    tone(tr, 0, d, freq, amp, [1, 0.5, 0.3, 0.2, 0.12, 0.08]);
    const n = Math.round(d * sr), bq = new Biquad();
    for (let k = 0; k < n; k++) {
      const x = k / sr;
      if ((k & 31) === 0) bq.set("bp", freq(x), 6, sr);
      tr.add(k, bq.run(rng.bi()) * amp(x) * 1.2);
    }
    return finish(tr, 0.75);
  };

  /** the mine's room tone: sub drone + far vent fan + moving air (stereo, seamless) */
  function mineBed(rng: Rng): Float32Array[] {
    const L = 10, out: Float32Array[] = [];
    for (let c = 0; c < 2; c++) {
      const tr = new Track(L, SR_LO, true);
      tone(tr, 0, L, () => fq(41.2, L), (t) => 0.12 * (0.8 + 0.2 * Math.sin(TAU * fq(0.1, L) * t + c)), [1, 0.3]);
      tone(tr, 0, L, () => fq(55.1, L), (t) => 0.07 * (0.8 + 0.2 * Math.sin(TAU * fq(0.3, L) * t + c * 2)), [1, 0.2]);
      noiseBed(tr, rng, { color: "brown", filt: [["lp", 110, 0.7]], gain: 1.2, am: (t) => 0.85 + 0.15 * Math.sin(TAU * fq(0.2, L) * t + c * 2) });
      tone(tr, 0, L, () => fq(98, L), () => 0.012, [1, 0.5, 0.25]);
      noiseBed(tr, rng, { filt: [["bp", 900, 0.5]], gain: 0.05 });
      out.push(finishLoop(tr, 0.12));
    }
    return out;
  }

  /** decorrelated stereo pink noise for the live wind layers */
  function windNoise(rng: Rng): Float32Array[] {
    const out: Float32Array[] = [];
    for (let c = 0; c < 2; c++) {
      const tr = new Track(6, SR_MID, true);
      noiseBed(tr, rng, { color: "pink", filt: [["lp", 12000, 0.7]], gain: 1 });
      out.push(finishLoop(tr, 0.25));
    }
    return out;
  }

  // =================================================================== reverb impulse responses
  function normEnergy(chs: Float32Array[], target = 1) {
    let e = 0;
    for (const d of chs) for (let i = 0; i < d.length; i++) e += d[i] * d[i];
    const g = target / Math.sqrt(e / chs.length || 1);
    for (const d of chs) for (let i = 0; i < d.length; i++) d[i] *= g;
  }

  /** long, dark tunnel tail: highs die first, flutter echoes off walls 4.4 m apart */
  function irMine(rng: Rng, sr: number): Float32Array[] {
    const len = Math.round(3.6 * sr), out: Float32Array[] = [];
    for (let c = 0; c < 2; c++) {
      const d = new Float32Array(len);
      const pre = Math.round((0.011 + c * 0.0013) * sr);
      const bands: Array<[string, number, number, number]> = [["lp", 450, 3.4, 1.0], ["bp", 1500, 2.2, 0.55], ["hp", 3500, 0.9, 0.22]];
      for (const [ty, f, rt, g] of bands) {
        const bq = new Biquad().set(ty, f, ty === "bp" ? 0.6 : 0.707, sr);
        const k = 6.9078 / (rt * sr);
        for (let i = pre; i < len; i++) {
          const t = i - pre;
          d[i] += bq.run(rng.bi()) * Math.exp(-k * t) * g * Math.min(1, t / (0.05 * sr));
        }
      }
      for (let j = 0; j < 14; j++) {
        const t = 0.006 + j * rng.range(0.011, 0.016) + c * 0.0015, i = Math.round(t * sr);
        if (i < len) d[i] += (j % 2 ? -1 : 1) * 0.5 * Math.pow(0.8, j) * rng.range(0.7, 1);
      }
      for (let j = 0; j < 24; j++) d[Math.round(rng.range(0.01, 0.09) * sr)] += rng.bi() * 0.22;
      const lp = new Biquad().set("lp", 7000, 0.707, sr);
      for (let i = 0; i < len; i++) d[i] = lp.run(d[i]);
      out.push(d);
    }
    normEnergy(out);
    return out;
  }

  /** open valley: short diffuse tail, slap off the buildings, the mountains answer ~0.45 s later */
  function irOutdoor(rng: Rng, sr: number): Float32Array[] {
    const len = Math.round(1.6 * sr), out: Float32Array[] = [];
    for (let c = 0; c < 2; c++) {
      const d = new Float32Array(len);
      const bq = new Biquad().set("lp", 3000, 0.707, sr), k = 6.9078 / (0.5 * sr), pre = Math.round(0.005 * sr);
      for (let i = pre; i < len; i++) d[i] += bq.run(rng.bi()) * Math.exp(-k * (i - pre)) * 0.5;
      for (let j = 0; j < 3; j++) {
        const i = Math.round(rng.range(0.03, 0.075) * sr);
        for (let s = 0; s < 4; s++) d[i + s] += 0.3 * (1 - s / 4) * rng.range(0.6, 1);
      }
      const ec = new Biquad().set("lp", 1500, 0.707, sr);
      const e0 = Math.round((0.42 + c * 0.01) * sr), e1 = Math.round(0.53 * sr), f0 = Math.round(0.93 * sr), f1 = Math.round(1.05 * sr);
      for (let i = e0; i < len; i++) {
        const w = i < e1 ? Math.sin((Math.PI * (i - e0)) / (e1 - e0)) * 0.1 : i >= f0 && i < f1 ? Math.sin((Math.PI * (i - f0)) / (f1 - f0)) * 0.04 : 0;
        d[i] += ec.run(rng.bi()) * w;
      }
      out.push(d);
    }
    normEnergy(out);
    return out;
  }

  // =================================================================== dispatcher
  /**
   * Render one sound by key:
   *   "sfx:<name>:<variant>" · "layer:<loop>:<layer>" · "ev:<loop>:<event>:<variant>" · "amb:<id>:<variant>" · "ir:<mine|outdoor>"
   */
  function render(key: string, sr: number): Rendered {
    const p = key.split(":");
    const rng = new Rng(hash(key));
    if (p[0] === "sfx") {
      const fn = SFX[p[1]];
      if (!fn) throw new Error(`unknown sfx ${p[1]}`);
      const o = fn(rng, sr);
      return { ch: Array.isArray(o) ? o : [o], sr };
    }
    if (p[0] === "layer") {
      const fn = LAYERS[`${p[1]}:${p[2]}`];
      if (!fn) throw new Error(`unknown loop layer ${p[1]}:${p[2]}`);
      const out = fn(rng);
      const trs = Array.isArray(out) ? out : [out];
      return { ch: trs.map((t) => finishLoop(t)), sr: trs[0].sr };
    }
    if (p[0] === "ev") {
      const fn = EVENTS[`${p[1]}:${p[2]}`];
      if (!fn) throw new Error(`unknown loop event ${p[1]}:${p[2]}`);
      const esr = Math.min(sr, SR_MID);
      return { ch: [fn(rng, esr)], sr: esr };
    }
    if (p[0] === "amb") {
      if (p[1] === "mine") return { ch: mineBed(rng), sr: SR_LO };
      if (p[1] === "noise") return { ch: windNoise(rng), sr: SR_MID };
      const fn = AMB[p[1]];
      if (!fn) throw new Error(`unknown ambience ${p[1]}`);
      const asr = p[1].startsWith("bird") ? Math.min(sr, 44100) : Math.min(sr, SR_MID);
      const o = fn(rng, asr);
      return { ch: Array.isArray(o) ? o : [o], sr: asr };
    }
    if (p[0] === "ir") return { ch: p[1] === "mine" ? irMine(rng, sr) : irOutdoor(rng, sr), sr };
    throw new Error(`unknown sound ${key}`);
  }

  return { render, sfx: Object.keys(SFX), layers: Object.keys(LAYERS), events: Object.keys(EVENTS), amb: Object.keys(AMB) };
}

// =====================================================================================================
// The engine
// =====================================================================================================

type V3 = { x: number; y: number; z: number };
type AmbKind = "surface" | "mine" | "none";

interface SfxDef {
  variants: number;
  /** mix level (buffers are normalised to about -1 dBFS peak) */
  gain: number;
  /** panner reference distance (m): full level inside it */
  ref: number;
  /** not played at all beyond this distance (m) */
  max: number;
  rolloff?: number;
  /** simultaneous voices of this sound */
  voices: number;
  /** ± random playback-rate spread */
  jitter: number;
  /** reverb send */
  send: number;
  /** UI sound: straight to the master, never muffled, never spatial */
  ui?: boolean;
  /** cheap enough to render synchronously on the first play if the worker hasn't delivered yet */
  quick?: boolean;
  /** render rate (bass-heavy sounds don't need 48 kHz) */
  sr?: number;
  /** mixer channel (default: "ui" for UI sounds, else "sfx") */
  bus?: AudioBus;
  /** seconds before the same sound may play again (toasts arriving in a burst) */
  cooldown?: number;
}

export const SFX_DEFS: Record<SfxName, SfxDef> = {
  step_gravel: { variants: 8, gain: 0.5, ref: 1.6, max: 30, voices: 6, jitter: 0.07, send: 0.12, quick: true },
  step_wood: { variants: 8, gain: 0.5, ref: 1.6, max: 30, voices: 6, jitter: 0.07, send: 0.12, quick: true },
  step_rock: { variants: 8, gain: 0.5, ref: 1.6, max: 30, voices: 6, jitter: 0.07, send: 0.2, quick: true },
  step_metal: { variants: 6, gain: 0.45, ref: 1.6, max: 35, voices: 6, jitter: 0.06, send: 0.2, quick: true },
  pick_whoosh: { variants: 4, gain: 0.4, ref: 1.5, max: 20, voices: 3, jitter: 0.06, send: 0.08, quick: true },
  pick_hit_rock: { variants: 6, gain: 0.62, ref: 2, max: 70, voices: 8, jitter: 0.04, send: 0.32, quick: true },
  pick_hit_ore: { variants: 6, gain: 0.62, ref: 2, max: 70, voices: 8, jitter: 0.04, send: 0.32, quick: true },
  vein_break: { variants: 3, gain: 0.8, ref: 3, max: 80, voices: 3, jitter: 0.04, send: 0.4 },
  lump_pickup: { variants: 4, gain: 0.5, ref: 1.5, max: 25, voices: 4, jitter: 0.05, send: 0.12, quick: true },
  ore_dump: { variants: 3, gain: 0.6, ref: 3, max: 60, voices: 2, jitter: 0.04, send: 0.35, sr: 32000 },
  cash: { variants: 2, gain: 0.42, ref: 2, max: 30, voices: 2, jitter: 0.02, send: 0.1, ui: true },
  coin: { variants: 4, gain: 0.36, ref: 2, max: 30, voices: 6, jitter: 0.03, send: 0.1, ui: true, quick: true },
  purchase: { variants: 2, gain: 0.42, ref: 2, max: 30, voices: 2, jitter: 0.01, send: 0.1, ui: true },
  levelup: { variants: 1, gain: 0.5, ref: 2, max: 30, voices: 1, jitter: 0, send: 0.1, ui: true },
  notify: { variants: 2, gain: 0.34, ref: 2, max: 30, voices: 2, jitter: 0.01, send: 0.1, ui: true, quick: true },
  error: { variants: 1, gain: 0.2, ref: 2, max: 30, voices: 2, jitter: 0, send: 0.1, ui: true, quick: true },
  ui_click: { variants: 4, gain: 0.28, ref: 2, max: 30, voices: 4, jitter: 0.04, send: 0, ui: true, quick: true },
  ui_open: { variants: 2, gain: 0.28, ref: 2, max: 30, voices: 2, jitter: 0.02, send: 0, ui: true, quick: true },
  ui_close: { variants: 2, gain: 0.28, ref: 2, max: 30, voices: 2, jitter: 0.02, send: 0, ui: true, quick: true },
  ui_type: { variants: 6, gain: 0.2, ref: 2, max: 30, voices: 6, jitter: 0.08, send: 0, ui: true, quick: true },
  generator_start: { variants: 2, gain: 0.75, ref: 3, max: 70, rolloff: 1.4, voices: 1, jitter: 0.02, send: 0.3, sr: 32000 },
  generator_stop: { variants: 2, gain: 0.75, ref: 3, max: 70, rolloff: 1.4, voices: 1, jitter: 0.02, send: 0.3, sr: 32000 },
  elevator_start: { variants: 1, gain: 0.7, ref: 3, max: 80, voices: 1, jitter: 0.01, send: 0.35, sr: 32000 },
  elevator_stop: { variants: 1, gain: 0.7, ref: 3, max: 80, voices: 1, jitter: 0.01, send: 0.35, sr: 32000 },
  gate: { variants: 2, gain: 0.7, ref: 3, max: 60, voices: 2, jitter: 0.03, send: 0.35, sr: 32000 },
  blast: { variants: 2, gain: 1.0, ref: 20, max: 700, voices: 2, jitter: 0.03, send: 0.6, sr: 24000 },
  rumble: { variants: 3, gain: 0.7, ref: 12, max: 300, voices: 2, jitter: 0.05, send: 0.5, sr: 24000 },
  install: { variants: 2, gain: 0.75, ref: 3, max: 70, voices: 2, jitter: 0.03, send: 0.35, sr: 32000 },
  door: { variants: 2, gain: 0.6, ref: 2, max: 40, voices: 2, jitter: 0.03, send: 0.25, sr: 32000 },
  train_whistle: { variants: 1, gain: 0.8, ref: 60, max: 2000, voices: 1, jitter: 0.01, send: 0.5, sr: 32000 },
  sit: { variants: 2, gain: 0.45, ref: 1.5, max: 20, voices: 2, jitter: 0.04, send: 0.12 },
  stand: { variants: 2, gain: 0.45, ref: 1.5, max: 20, voices: 2, jitter: 0.04, send: 0.12 },
  // the duel + stingers
  gunshot: { variants: 3, gain: 0.85, ref: 8, max: 600, voices: 3, jitter: 0.04, send: 0.45 },
  bell_toll: { variants: 1, gain: 0.5, ref: 12, max: 500, voices: 1, jitter: 0, send: 0.35, sr: 32000 },
  spurs: { variants: 4, gain: 0.22, ref: 1.6, max: 20, voices: 3, jitter: 0.05, send: 0.06, quick: true },
  sting_win: { variants: 1, gain: 0.42, ref: 2, max: 30, voices: 1, jitter: 0, send: 0, ui: true },
  sting_lose: { variants: 1, gain: 0.3, ref: 2, max: 30, voices: 1, jitter: 0, send: 0, ui: true },
  // UI extras
  ui_toast: { variants: 3, gain: 0.13, ref: 2, max: 30, voices: 2, jitter: 0.04, send: 0, ui: true, quick: true, cooldown: 0.35 },
  ui_warn: { variants: 2, gain: 0.2, ref: 2, max: 30, voices: 1, jitter: 0.02, send: 0, ui: true, quick: true, cooldown: 0.5 },
  tutorial_step: { variants: 1, gain: 0.26, ref: 2, max: 30, voices: 1, jitter: 0, send: 0, ui: true },
  portal: { variants: 2, gain: 0.4, ref: 2, max: 30, voices: 1, jitter: 0.03, send: 0, ui: true, sr: 32000 },
  stamp: { variants: 2, gain: 0.45, ref: 2, max: 30, voices: 1, jitter: 0.02, send: 0, ui: true },
  gas_fill: { variants: 2, gain: 0.42, ref: 2, max: 30, voices: 1, jitter: 0.02, send: 0, ui: true, sr: 32000 },
  // the town
  wagon: { variants: 2, gain: 0.5, ref: 8, max: 160, voices: 1, jitter: 0.04, send: 0.35, sr: 32000, bus: "amb" },
  // GoldRush Downs: spatial at the Saloon projector, or flat in the Races app
  race_bugle: { variants: 1, gain: 0.38, ref: 6, max: 90, rolloff: 1.1, voices: 1, jitter: 0, send: 0.25, sr: 32000, bus: "race" },
  race_gate: { variants: 2, gain: 0.62, ref: 6, max: 90, rolloff: 1.1, voices: 1, jitter: 0.02, send: 0.2, bus: "race" },
  race_cheer: { variants: 2, gain: 0.62, ref: 6, max: 90, rolloff: 1.1, voices: 1, jitter: 0.02, send: 0.2, sr: 32000, bus: "race" },
  race_shutter: { variants: 1, gain: 0.5, ref: 6, max: 90, rolloff: 1.1, voices: 1, jitter: 0, send: 0.15, bus: "race" },
  race_bell: { variants: 1, gain: 0.4, ref: 6, max: 90, rolloff: 1.1, voices: 1, jitter: 0, send: 0.2, sr: 32000, bus: "race" },
  race_fanfare: { variants: 1, gain: 0.5, ref: 6, max: 90, rolloff: 1.1, voices: 1, jitter: 0, send: 0.2, sr: 32000, bus: "race" },
  race_snort: { variants: 4, gain: 0.32, ref: 6, max: 90, rolloff: 1.1, voices: 2, jitter: 0.06, send: 0.15, sr: 32000, bus: "race" },
  race_whinny: { variants: 3, gain: 0.32, ref: 6, max: 160, rolloff: 1.1, voices: 1, jitter: 0.05, send: 0.2, sr: 32000, bus: "race" },
  race_stall: { variants: 3, gain: 0.32, ref: 6, max: 90, rolloff: 1.1, voices: 2, jitter: 0.05, send: 0.15, sr: 32000, bus: "race" },
};

/** order the worker renders things in after unlock (most frequent first) */
const PREWARM: SfxName[] = [
  "ui_click", "ui_open", "ui_close", "step_gravel", "step_rock", "step_wood", "step_metal", "pick_whoosh", "pick_hit_rock", "pick_hit_ore",
  "lump_pickup", "coin", "cash", "notify", "error", "ui_type", "purchase", "vein_break", "ore_dump", "sit", "stand", "door", "levelup",
  "generator_start", "generator_stop", "elevator_start", "elevator_stop", "gate", "install", "rumble", "train_whistle", "blast",
  "ui_toast", "ui_warn", "tutorial_step", "portal", "stamp", "gas_fill", "spurs", "gunshot", "bell_toll", "sting_win", "sting_lose",
];

/** GoldRush Downs' one-shots: rendered when the broadcast is first heard (see src/race/sound.ts) */
export const RACE_SFX: SfxName[] = ["race_gate", "race_bugle", "race_snort", "race_stall", "race_cheer", "race_shutter", "race_bell", "race_fanfare", "sting_win", "sting_lose"];

interface DutyDef {
  /** seconds on / off (random in range) */
  on: [number, number];
  off: [number, number];
  fade: number;
  /** event played when the layer switches off (a drill rod change, ...) */
  offEvent?: string;
}

interface LayerDef {
  id: string;
  gain: number;
  /** render another loop's layer ("loop:layer") instead of our own */
  src?: string;
  duty?: DutyDef;
}

interface EventDef {
  id: string;
  /** seconds between plays; omitted = only played by a duty layer */
  every?: [number, number];
  gain: [number, number];
  variants: number;
  /** independent schedulers sharing these buffers (two miners swinging) */
  voices?: number;
  src?: string;
}

interface LoopDef {
  layers: LayerDef[];
  events?: EventDef[];
  gain: number;
  ref: number;
  rolloff: number;
  max: number;
  send: number;
  fadeIn?: number;
  /** mixer channel (default "amb": machines + town sounds; see loopBus) */
  bus?: AudioBus;
}

/** which channel a loop plays on: tools and alarms are effects, the rest is ambience + machines */
export function loopBus(name: LoopName, def: LoopDef): AudioBus {
  return def.bus ?? (name === "alarm" || name === "hammer" || name === "drill" ? "sfx" : "amb");
}

/** which channel a one-shot plays on */
export function sfxBus(def: SfxDef): AudioBus {
  return def.ui ? "ui" : def.bus ?? "sfx";
}

export const LOOP_DEFS: Record<LoopName, LoopDef> = {
  hammer: { layers: [{ id: "bed", gain: 1 }], gain: 0.46, ref: 2, rolloff: 1, max: 60, send: 0.3, fadeIn: 0.04 },
  drill: { layers: [{ id: "bed", gain: 1 }], gain: 0.44, ref: 2, rolloff: 1, max: 60, send: 0.3, fadeIn: 0.08 },
  generator: { layers: [{ id: "bed", gain: 1 }], gain: 0.42, ref: 3, rolloff: 1.4, max: 70, send: 0.3, fadeIn: 0.4 },
  alarm: { layers: [{ id: "bed", gain: 1 }], gain: 0.4, ref: 6, rolloff: 1, max: 160, send: 0.45, fadeIn: 0.02 },
  elevator: {
    layers: [{ id: "bed", gain: 1 }],
    events: [{ id: "clank", every: [1.1, 2.8], gain: [0.35, 0.8], variants: 5 }, { id: "creak", every: [3, 7], gain: [0.2, 0.45], variants: 3 }],
    gain: 0.5, ref: 3, rolloff: 1.2, max: 80, send: 0.35, fadeIn: 0.3,
  },
  train: {
    layers: [{ id: "bed", gain: 1 }],
    events: [{ id: "hiss", every: [6, 14], gain: [0.2, 0.4], variants: 2 }, { id: "bell", every: [10, 25], gain: [0.15, 0.3], variants: 1 }],
    gain: 0.75, ref: 15, rolloff: 1, max: 600, send: 0.4, fadeIn: 0.5,
  },
  wind: { layers: [{ id: "bed", gain: 1 }], gain: 0.45, ref: 6, rolloff: 1, max: 200, send: 0.1, fadeIn: 1.0 },
  fire: { layers: [{ id: "bed", gain: 1 }], gain: 0.5, ref: 2.5, rolloff: 1.2, max: 40, send: 0.2, fadeIn: 0.6 },
  machine_pick_crew: {
    layers: [{ id: "bed", gain: 0.35 }],
    events: [
      { id: "strike", every: [1.55, 2.2], gain: [0.45, 0.85], variants: 6, voices: 2 },
      { id: "shovel", every: [4.5, 9], gain: [0.4, 0.7], variants: 4 },
      { id: "squeak", every: [9, 20], gain: [0.15, 0.3], variants: 3 },
      { id: "rocks", every: [6, 14], gain: [0.3, 0.5], variants: 3 },
    ],
    gain: 0.49, ref: 3, rolloff: 1.5, max: 60, send: 0.4, fadeIn: 0.5,
  },
  machine_jackleg: {
    layers: [{ id: "comp", gain: 0.55 }, { id: "drill", gain: 1, duty: { on: [6, 11], off: [1.8, 3.5], fade: 0.25, offEvent: "steel" } }],
    events: [{ id: "steel", gain: [0.45, 0.7], variants: 3 }],
    gain: 0.45, ref: 4, rolloff: 1.5, max: 70, send: 0.4,
  },
  machine_cm12: {
    layers: [{ id: "motor", gain: 0.5 }, { id: "cut", gain: 1, duty: { on: [8, 14], off: [2.5, 4.5], fade: 0.8 } }, { id: "conveyor", gain: 0.55 }],
    events: [{ id: "chunk", every: [4, 10], gain: [0.3, 0.6], variants: 4 }, { id: "hiss", every: [7, 15], gain: [0.15, 0.3], variants: 3 }],
    gain: 0.45, ref: 4, rolloff: 1.5, max: 70, send: 0.4,
  },
  machine_lhd: {
    layers: [{ id: "engine", gain: 1 }],
    events: [{ id: "beeper", every: [14, 30], gain: [0.2, 0.35], variants: 1 }, { id: "airbrake", every: [9, 18], gain: [0.2, 0.35], variants: 2 }],
    gain: 0.49, ref: 4, rolloff: 1.5, max: 75, send: 0.4,
  },
  machine_roadheader: {
    layers: [{ id: "motor", gain: 0.5 }, { id: "cut", gain: 1, duty: { on: [7, 12], off: [2, 4], fade: 0.6 } }, { id: "arms", gain: 0.55 }],
    events: [{ id: "chunk", every: [4, 9], gain: [0.3, 0.6], variants: 4 }, { id: "hiss", every: [8, 16], gain: [0.15, 0.3], variants: 3 }],
    gain: 0.45, ref: 4, rolloff: 1.5, max: 75, send: 0.4,
  },
  machine_jumbo: {
    layers: [{ id: "pack", gain: 0.55 }, { id: "drillA", gain: 0.9, duty: { on: [6, 10], off: [2, 4], fade: 0.15 } }, { id: "drillB", gain: 0.9, duty: { on: [5, 9], off: [2.5, 5], fade: 0.15 } }],
    events: [{ id: "boom", every: [6, 12], gain: [0.25, 0.45], variants: 4 }, { id: "rod", every: [10, 18], gain: [0.3, 0.5], variants: 3 }],
    gain: 0.45, ref: 4, rolloff: 1.5, max: 75, send: 0.4,
  },
  machine_raiseborer: {
    layers: [{ id: "drive", gain: 0.6 }, { id: "grind", gain: 1 }],
    events: [{ id: "groan", every: [5, 12], gain: [0.25, 0.5], variants: 3 }, { id: "rockfall", every: [8, 20], gain: [0.3, 0.55], variants: 3 }],
    gain: 0.52, ref: 4.5, rolloff: 1.4, max: 80, send: 0.45,
  },
  machine_longwall: {
    layers: [{ id: "shearer", gain: 1 }, { id: "afc", gain: 0.75 }],
    events: [{ id: "shield", every: [5, 9], gain: [0.35, 0.65], variants: 4 }],
    gain: 0.49, ref: 4.5, rolloff: 1.4, max: 80, send: 0.45,
  },
  machine_longhole: {
    layers: [{ id: "pack", gain: 0.55 }, { id: "hammer", gain: 1, duty: { on: [8, 14], off: [2.5, 4], fade: 0.2, offEvent: "rod" } }],
    events: [{ id: "rod", gain: [0.35, 0.6], variants: 3 }],
    gain: 0.45, ref: 4.5, rolloff: 1.4, max: 80, send: 0.45,
  },
  machine_tbm: {
    layers: [{ id: "head", gain: 1 }, { id: "motors", gain: 0.55 }, { id: "belt", gain: 0.5 }],
    events: [{ id: "thrust", every: [3, 7], gain: [0.45, 0.85], variants: 4 }, { id: "erector", every: [12, 25], gain: [0.3, 0.5], variants: 2 }],
    gain: 0.56, ref: 6, rolloff: 1.3, max: 100, send: 0.5,
  },
  machine_washplant: {
    layers: [{ id: "crusher", gain: 0.85 }, { id: "trommel", gain: 0.8 }, { id: "water", gain: 0.7 }, { id: "shaker", gain: 0.4 }],
    events: [{ id: "rock", every: [5, 12], gain: [0.35, 0.6], variants: 3 }],
    gain: 0.49, ref: 5, rolloff: 1.3, max: 90, send: 0.45,
  },
  machine_motherlode: {
    layers: [
      { id: "grind", gain: 0.8, src: "machine_raiseborer:grind" },
      { id: "hammer", gain: 0.6, src: "machine_longhole:hammer", duty: { on: [8, 14], off: [3, 5], fade: 0.3 } },
      { id: "crusher", gain: 0.7, src: "machine_washplant:crusher" },
      { id: "conveyor", gain: 0.5, src: "machine_cm12:conveyor" },
      { id: "water", gain: 0.55, src: "machine_washplant:water" },
      { id: "furnace", gain: 0.9 },
    ],
    events: [
      { id: "pour", every: [15, 30], gain: [0.35, 0.6], variants: 2 },
      { id: "thrust", every: [6, 14], gain: [0.3, 0.6], variants: 4, src: "machine_tbm:thrust" },
      { id: "rock", every: [7, 15], gain: [0.3, 0.5], variants: 3, src: "machine_washplant:rock" },
    ],
    gain: 0.52, ref: 6, rolloff: 1.3, max: 100, send: 0.5,
  },
  machine_sluice: {
    layers: [{ id: "pump", gain: 0.7 }, { id: "water", gain: 0.8 }, { id: "gravel", gain: 0.45 }],
    events: [
      { id: "shovel", every: [3.5, 7], gain: [0.35, 0.6], variants: 4, src: "machine_pick_crew:shovel" },
      { id: "dump", every: [6, 12], gain: [0.3, 0.5], variants: 3 },
    ],
    gain: 0.45, ref: 3, rolloff: 1.5, max: 60, send: 0.4, fadeIn: 0.6,
  },
  machine_powder: {
    layers: [{ id: "comp", gain: 0.35, src: "machine_jackleg:comp" }, { id: "drill", gain: 0.6, duty: { on: [5, 9], off: [4, 8], fade: 0.25 } }],
    events: [{ id: "tamp", every: [6, 13], gain: [0.3, 0.55], variants: 3 }, { id: "wire", every: [9, 18], gain: [0.15, 0.3], variants: 2 }],
    gain: 0.38, ref: 3, rolloff: 1.5, max: 60, send: 0.4, fadeIn: 0.5,
  },
  machine_stampmill: {
    layers: [{ id: "stamps", gain: 1 }, { id: "engine", gain: 0.6 }, { id: "shaft", gain: 0.35 }],
    events: [{ id: "clank", every: [7, 15], gain: [0.25, 0.45], variants: 3 }],
    gain: 0.6, ref: 5, rolloff: 1.2, max: 140, send: 0.5, fadeIn: 0.8,
  },
  // GoldRush Downs (levels driven by src/race/sound.ts)
  race_crowd: { layers: [{ id: "murmur", gain: 1 }], gain: 0.5, ref: 6, rolloff: 1.1, max: 85, send: 0.15, fadeIn: 1.5, bus: "race" },
  race_roar: { layers: [{ id: "roar", gain: 1 }], gain: 0.55, ref: 6, rolloff: 1.1, max: 85, send: 0.15, fadeIn: 0.6, bus: "race" },
  race_gallop: { layers: [{ id: "field", gain: 1 }], gain: 0.62, ref: 6, rolloff: 1.1, max: 85, send: 0.12, fadeIn: 0.15, bus: "race" },
  race_walk: { layers: [{ id: "field", gain: 1 }], gain: 0.4, ref: 6, rolloff: 1.1, max: 85, send: 0.1, fadeIn: 1.0, bus: "race" },
  // the town (src/worlds/surface/soundscape.ts)
  saloon: {
    layers: [{ id: "piano", gain: 1 }, { id: "chatter", gain: 0.5 }],
    events: [{ id: "glass", every: [4, 11], gain: [0.15, 0.35], variants: 4 }, { id: "laugh", every: [8, 20], gain: [0.2, 0.4], variants: 4 }],
    gain: 0.36, ref: 4, rolloff: 1.4, max: 55, send: 0.2, fadeIn: 1.5,
  },
  windmill: {
    layers: [{ id: "rotor", gain: 1 }],
    events: [{ id: "creak", every: [6, 15], gain: [0.2, 0.4], variants: 3 }],
    gain: 0.32, ref: 4, rolloff: 1.4, max: 50, send: 0.2, fadeIn: 1.5,
  },
  creek: { layers: [{ id: "water", gain: 1 }], gain: 0.3, ref: 3, rolloff: 1.3, max: 32, send: 0.08, fadeIn: 2 },
  loco_idle: {
    layers: [{ id: "pump", gain: 1 }],
    events: [{ id: "hiss", every: [9, 22], gain: [0.2, 0.4], variants: 2, src: "train:hiss" }, { id: "bell", every: [45, 110], gain: [0.1, 0.2], variants: 1, src: "train:bell" }],
    gain: 0.36, ref: 5, rolloff: 1.3, max: 90, send: 0.3, fadeIn: 1.5,
  },
};

/** CC0 recordings in public/audio/ (see CREDITS.md): "replace" the synth, or "layer" on top of it */
interface SampleDef {
  files: string[];
  mode: "replace" | "layer";
  gain: number;
}
const files = (stem: string, ids: number[]) => ids.map((i) => `${stem}_${i}.ogg`);
export const SAMPLE_DEFS: Partial<Record<SfxName, SampleDef>> = {
  step_gravel: { files: files("step_gravel", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), mode: "replace", gain: 1 },
  step_wood: { files: files("step_wood", [0, 1, 2, 3, 4]), mode: "replace", gain: 1 },
  step_rock: { files: files("step_rock", [0, 1, 2, 3, 4]), mode: "replace", gain: 1 },
  // a boot heel under the synthesised steel-plate ring
  step_metal: { files: files("step_rock", [0, 1, 2, 3, 4]), mode: "layer", gain: 0.55 },
  // a real pick on rock under the synthesised head ring, chips and debris
  pick_hit_rock: { files: files("pick_strike", [0, 1, 2, 3, 4]), mode: "layer", gain: 0.85 },
  pick_hit_ore: { files: files("pick_strike", [0, 1, 2, 3, 4]), mode: "layer", gain: 0.55 },
  door: { files: files("door", [1, 2]), mode: "replace", gain: 1 },
  sit: { files: files("creak", [1, 2, 3]), mode: "layer", gain: 0.4 },
  stand: { files: files("creak", [1, 2, 3]), mode: "layer", gain: 0.4 },
};

export const SFX_NAMES = Object.keys(SFX_DEFS) as SfxName[];
export const LOOP_NAMES = Object.keys(LOOP_DEFS) as LoopName[];

export interface AudioOptions {
  /** render into this context instead of creating one (tests: an OfflineAudioContext) */
  context?: BaseAudioContext;
  /** synthesise on the main thread (no Worker) */
  inline?: boolean;
  /** don't fetch the CC0 recordings */
  noSamples?: boolean;
  /** where public/audio is served (default `${BASE_URL}audio/`) */
  sampleBase?: string;
}

const rand = (a: number, b: number) => a + (b - a) * Math.random();
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function setParam(p: AudioParam, v: number, t: number, tc: number) {
  if (tc <= 0) p.setValueAtTime(v, t);
  else p.setTargetAtTime(v, t, tc);
}

class LoopVoice implements LoopHandle {
  vol: number;
  rate: number;
  pos: V3 | null;
  stopped = false;
  distance = 0;
  out: GainNode | null = null;
  private mix: GainNode | null = null;
  private panner: PannerNode | null = null;
  private send: GainNode | null = null;
  private layers: Array<{ def: LayerDef; src: AudioBufferSourceNode; gain: GainNode; on: boolean; next: number }> = [];
  private evq: Array<{ def: EventDef; next: number }> = [];
  private started = false;
  private cull = 1;
  /** the world (ambience) this loop was started in: it goes quiet while you're in the other one */
  readonly scope: AmbKind;
  private hidden = false;

  constructor(private eng: WebAudioEngine, readonly name: LoopName, readonly def: LoopDef, opts: { pos?: V3; volume?: number; rate?: number }) {
    this.scope = eng.scope;
    this.vol = opts.volume ?? 1;
    this.rate = opts.rate ?? 1;
    this.pos = opts.pos ? { x: opts.pos.x, y: opts.pos.y, z: opts.pos.z } : null;
  }

  /** build the nodes once the engine has a context, then start when every layer buffer is ready */
  attach(ctx: BaseAudioContext) {
    if (this.out || this.stopped) return;
    const d = this.def;
    this.mix = ctx.createGain();
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.mix.connect(this.out);
    const bus = loopBus(this.name, d);
    if (this.pos) {
      this.panner = this.eng.makePanner(d.ref, d.rolloff, d.max);
      this.eng.placePanner(this.panner, this.pos, 0);
      this.out.connect(this.panner).connect(this.eng.busIn(bus));
    } else this.out.connect(this.eng.busIn(bus));
    if (d.send > 0 && bus !== "ui") {
      this.send = ctx.createGain();
      this.send.gain.value = d.send;
      this.out.connect(this.send).connect(this.eng.busSend(bus));
    }
    void Promise.all(d.layers.map((l) => this.eng.layerBuffer(this.name, l))).then((bufs) => {
      if (this.stopped || !bufs.every(Boolean)) return;
      this.start(ctx, bufs as AudioBuffer[]);
    });
    for (const e of d.events ?? []) void this.eng.eventBuffer(this.name, e, 0);
  }

  private start(ctx: BaseAudioContext, bufs: AudioBuffer[]) {
    const now = ctx.currentTime;
    this.def.layers.forEach((l, i) => {
      const src = ctx.createBufferSource();
      src.buffer = bufs[i];
      src.loop = true;
      src.playbackRate.value = this.rate;
      const gain = ctx.createGain();
      const on = !l.duty || Math.random() < 0.6;
      gain.gain.value = on ? l.gain : 0;
      src.connect(gain).connect(this.mix!);
      src.start(now, Math.random() * bufs[i].duration);
      const span = l.duty ? (on ? l.duty.on : l.duty.off) : [1e9, 1e9];
      this.layers.push({ def: l, src, gain, on, next: now + rand(span[0], span[1]) * rand(0.3, 1) });
    });
    for (const e of this.def.events ?? []) {
      if (!e.every) continue;
      for (let v = 0; v < (e.voices ?? 1); v++) this.evq.push({ def: e, next: now + rand(e.every[0], e.every[1]) * rand(0.15, 1) });
    }
    this.started = true;
    const fade = this.def.fadeIn ?? 0.6;
    this.out!.gain.setValueAtTime(0, now);
    this.out!.gain.linearRampToValueAtTime(this.target(), now + fade);
  }

  private target(): number {
    return this.hidden ? 0 : this.vol * this.def.gain * this.cull;
  }

  /** silence (fading) while the player is in another world than the one this loop belongs to */
  setScope(current: AmbKind) {
    const h = this.scope !== "none" && current !== "none" && this.scope !== current;
    if (h === this.hidden) return;
    this.hidden = h;
    const ctx = this.eng.ctx;
    if (ctx && this.out && this.started) this.out.gain.setTargetAtTime(this.target(), ctx.currentTime, 0.3);
  }

  /** schedule duty switches + events up to `horizon` (audio clock) */
  tick(now: number, horizon: number) {
    if (!this.started || this.stopped) return;
    const r = Math.max(0.05, this.rate);
    for (const l of this.layers) {
      const duty = l.def.duty;
      if (!duty) continue;
      while (l.next < horizon) {
        const t = Math.max(l.next, now);
        l.on = !l.on;
        l.gain.gain.setTargetAtTime(l.on ? l.def.gain : 0, t, duty.fade / 3);
        if (!l.on && duty.offEvent) {
          const e = this.def.events?.find((x) => x.id === duty.offEvent);
          if (e) this.playEvent(e, t + duty.fade);
        }
        const span = l.on ? duty.on : duty.off;
        l.next = t + rand(span[0], span[1]) / r;
      }
    }
    for (const q of this.evq) {
      while (q.next < horizon) {
        const t = Math.max(q.next, now);
        if (this.cull > 0.01 && !this.hidden) this.playEvent(q.def, t);
        q.next = t + rand(q.def.every![0], q.def.every![1]) / r;
      }
    }
  }

  private playEvent(e: EventDef, when: number) {
    const ctx = this.eng.ctx;
    if (!ctx || !this.mix) return;
    const v = Math.floor(Math.random() * e.variants);
    const buf = this.eng.cachedEvent(this.name, e, v) ?? this.eng.cachedEvent(this.name, e, 0);
    void this.eng.eventBuffer(this.name, e, v);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = this.rate * rand(0.97, 1.03);
    const g = ctx.createGain();
    g.gain.value = rand(e.gain[0], e.gain[1]);
    src.connect(g).connect(this.mix);
    src.onended = () => {
      src.disconnect();
      g.disconnect();
    };
    src.start(when);
  }

  /** distance culling + distance-dependent reverb send (far = wetter) */
  updateDistance(l: V3, now: number) {
    if (!this.pos || !this.out) return;
    const dx = this.pos.x - l.x, dy = this.pos.y - l.y, dz = this.pos.z - l.z;
    this.distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const max = this.def.max;
    const c = this.distance >= max ? 0 : this.distance > max * 0.7 ? 1 - (this.distance - max * 0.7) / (max * 0.3) : 1;
    if (Math.abs(c - this.cull) > 0.02 || (c === 0 && this.cull !== 0)) {
      this.cull = c;
      if (this.started) this.out.gain.setTargetAtTime(this.target(), now, 0.25);
    }
    if (this.send) this.send.gain.setTargetAtTime(this.def.send / (1 + this.distance / 18), now, 0.2);
  }

  setVolume(v: number) {
    this.vol = Math.max(0, v);
    const ctx = this.eng.ctx;
    if (ctx && this.out && this.started) this.out.gain.setTargetAtTime(this.target(), ctx.currentTime, 0.08);
  }

  setRate(r: number) {
    this.rate = Math.max(0.05, Math.min(4, r));
    const ctx = this.eng.ctx;
    if (!ctx) return;
    for (const l of this.layers) l.src.playbackRate.setTargetAtTime(this.rate, ctx.currentTime, 0.12);
  }

  setPos(p: THREE.Vector3) {
    if (!this.pos) this.pos = { x: p.x, y: p.y, z: p.z };
    else {
      this.pos.x = p.x;
      this.pos.y = p.y;
      this.pos.z = p.z;
    }
    if (this.panner) this.eng.placePanner(this.panner, this.pos, 0.03);
  }

  stop(fadeS = 0.35) {
    if (this.stopped) return;
    this.stopped = true;
    this.eng.forget(this);
    const ctx = this.eng.ctx;
    if (!ctx || !this.out) return;
    const t = ctx.currentTime, f = Math.max(0.01, fadeS);
    const g = this.out.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(0, t + f);
    for (const l of this.layers) {
      try {
        l.src.stop(t + f + 0.05);
      } catch {
        /* never started */
      }
    }
    setTimeout(() => {
      for (const l of this.layers) {
        l.src.disconnect();
        l.gain.disconnect();
      }
      this.mix?.disconnect();
      this.out?.disconnect();
      this.panner?.disconnect();
      this.send?.disconnect();
    }, (f + 0.3) * 1000);
  }
}

interface AmbEvent {
  next: number;
  every: [number, number];
  fire: (when: number) => void;
}

/** The real AudioEngine (see the top of this file). */
export class WebAudioEngine implements AudioEngine {
  ctx: BaseAudioContext | null = null;
  /** the effects channel's input (= busIn("sfx")) */
  sfxBus: GainNode | null = null;
  revBus: GainNode | null = null;
  readonly listener: V3 & { fx: number; fy: number; fz: number } = { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: -1 };
  /** loops currently playing (or waiting for the first gesture) */
  readonly loops = new Set<LoopVoice>();
  private opts: AudioOptions;
  private master: GainNode | null = null;
  private uiBus: GainNode | null = null;
  private world: GainNode | null = null;
  private muffleLp: BiquadFilterNode | null = null;
  private ambBus: GainNode | null = null;
  private reverbs: Partial<Record<"mine" | "outdoor", { conv: ConvolverNode; ret: GainNode }>> = {};
  private reverbWant: "mine" | "outdoor" | null = null;
  private masterVol = 0.8;
  private muted = false;
  /** per channel: dry input (volume) and its reverb send (same volume), set by setBusVolume */
  private buses: Partial<Record<AudioBus, { dry: GainNode; wet: GainNode | null }>> = {};
  private busVol: Record<AudioBus, number> = { sfx: 1, amb: 1, race: 1, ui: 1 };
  private raceRoute: { world: GainNode; direct: GainNode } | null = null;
  private raceFocus = false;
  private lastPlay = new Map<string, number>();
  private prepQ: SfxName[] = [];
  private lastUi = -1;
  private muffle = 0;
  private cache = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<AudioBuffer | null>>();
  private samples = new Map<SfxName, AudioBuffer[]>();
  private lastVariant = new Map<string, number>();
  private active = new Map<string, number>();
  private voices = 0;
  private worker: Worker | null = null;
  private jobs = new Map<number, { key: string; sr: number; done: (r: Rendered | null) => void }>();
  private jobId = 0;
  private lib: ReturnType<typeof dspLibrary> | null = null;
  private ambWant: AmbKind = "none";
  private ambKind: AmbKind = "none";
  private ambStop: Array<(t: number) => void> = [];
  private ambEvents: AmbEvent[] = [];
  private gust = { v: 0.5, target: 0.5, until: 0, nodes: null as null | { low: GainNode; mid: GainNode; hiss: GainNode; whistle: GainNode; lp: BiquadFilterNode; bp: BiquadFilterNode; pan: StereoPannerNode } };
  private leaks: Array<{ pos: V3; every: [number, number]; next: number }> = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private offline = false;
  private resumeHook = () => this.resume();

  constructor(opts: AudioOptions = {}) {
    this.opts = opts;
    if (opts.context) this.init();
  }

  // ------------------------------------------------------------------ AudioEngine

  unlock(): void {
    if (!this.ctx) this.init();
    this.resume();
  }

  play(name: SfxName, opts: { pos?: THREE.Vector3; volume?: number; rate?: number; bus?: AudioBus } = {}): void {
    this.playAt(name, 0, opts);
  }

  prepare(names: SfxName[]): void {
    if (!this.ctx) {
      // before the first gesture: render them as soon as the engine starts
      this.prepQ.push(...names);
      return;
    }
    for (const n of names) {
      const def = SFX_DEFS[n];
      if (def) for (let i = 0; i < def.variants; i++) void this.request(`sfx:${n}:${i}`, this.sfxRate(n));
    }
  }

  setBusVolume(bus: AudioBus, v: number): void {
    this.busVol[bus] = clamp01(Number.isFinite(v) ? v : 1);
    this.applyBuses(0.05);
  }

  setMuted(muted: boolean): void {
    this.muted = !!muted;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : this.masterVol, this.ctx.currentTime, 0.05);
  }

  focusRaces(on: boolean): void {
    if (this.raceFocus === on) return;
    this.raceFocus = on;
    this.applyBuses(0.15);
  }

  /** a channel's input (one-shots + loops connect here; spatial ones through their panner) */
  busIn(bus: AudioBus): GainNode {
    return this.buses[bus]!.dry;
  }

  /** a channel's reverb send (the UI channel has none: its sends go nowhere) */
  busSend(bus: AudioBus): GainNode {
    return this.buses[bus]?.wet ?? this.buses.sfx!.wet!;
  }

  private applyBuses(tc: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const [k, b] of Object.entries(this.buses) as Array<[AudioBus, { dry: GainNode; wet: GainNode | null }]>) {
      setParam(b.dry.gain, this.busVol[k], t, tc);
      if (b.wet) setParam(b.wet.gain, this.busVol[k], t, tc);
    }
    if (this.raceRoute) {
      setParam(this.raceRoute.world.gain, this.raceFocus ? 0 : 1, t, tc);
      setParam(this.raceRoute.direct.gain, this.raceFocus ? 1 : 0, t, tc);
    }
  }

  loop(name: LoopName, opts: { pos?: THREE.Vector3; volume?: number; rate?: number } = {}): LoopHandle {
    const def = LOOP_DEFS[name];
    if (!def) {
      console.warn(`[audio] unknown loop ${name}`);
      return { setVolume() {}, setRate() {}, setPos() {}, stop() {} };
    }
    const v = new LoopVoice(this, name, def, opts);
    this.loops.add(v);
    if (this.ctx) v.attach(this.ctx);
    return v;
  }

  ambience(kind: AmbKind): void {
    this.ambWant = kind;
    for (const v of this.loops) v.setScope(kind);
    if (this.ctx) this.applyAmbience();
  }

  /** the world new loops belong to */
  get scope(): AmbKind {
    return this.ambWant;
  }

  update(camera: THREE.Camera): void {
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    const L = this.listener;
    L.x = e[12];
    L.y = e[13];
    L.z = e[14];
    let fx = -e[8], fy = -e[9], fz = -e[10];
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl;
    fy /= fl;
    fz /= fl;
    L.fx = fx;
    L.fy = fy;
    L.fz = fz;
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime, tc = 0.015;
    const ls = ctx.listener;
    if (ls.positionX) {
      setParam(ls.positionX, L.x, t, tc);
      setParam(ls.positionY, L.y, t, tc);
      setParam(ls.positionZ, L.z, t, tc);
      setParam(ls.forwardX, fx, t, tc);
      setParam(ls.forwardY, fy, t, tc);
      setParam(ls.forwardZ, fz, t, tc);
      setParam(ls.upX, e[4], t, tc);
      setParam(ls.upY, e[5], t, tc);
      setParam(ls.upZ, e[6], t, tc);
    } else {
      const legacy = ls as unknown as { setPosition(x: number, y: number, z: number): void; setOrientation(a: number, b: number, c: number, d: number, e: number, f: number): void };
      legacy.setPosition(L.x, L.y, L.z);
      legacy.setOrientation(fx, fy, fz, e[4], e[5], e[6]);
    }
    for (const v of this.loops) v.updateDistance(L, t);
  }

  setMaster(v: number): void {
    this.masterVol = clamp01(v);
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : this.masterVol, this.ctx.currentTime, 0.05);
  }

  setMuffle(v: number): void {
    this.muffle = clamp01(v);
    if (!this.ctx || !this.muffleLp || !this.world) return;
    const t = this.ctx.currentTime;
    this.muffleLp.frequency.setTargetAtTime(20000 * Math.pow(380 / 20000, this.muffle), t, 0.06);
    this.world.gain.setTargetAtTime(1 - 0.4 * this.muffle, t, 0.06);
  }

  // ------------------------------------------------------------------ extras (dev pages, tests)

  /** play at an audio-clock time (0 = now) */
  playAt(name: SfxName, when: number, opts: { pos?: THREE.Vector3 | V3; volume?: number; rate?: number; variant?: number; synthOnly?: boolean; bus?: AudioBus } = {}): void {
    const ctx = this.ctx;
    const def = SFX_DEFS[name];
    if (!ctx || !def) return;
    if (!this.offline && (ctx as AudioContext).state !== "running") return;
    const bus = opts.bus ?? sfxBus(def);
    if (!this.offline) {
      const now = ctx.currentTime;
      // a toast right behind another UI sound (the purchase it reports) stays quiet; bursts of the same sound thin out
      if (def.cooldown && now - (this.lastPlay.get(name) ?? -1e9) < def.cooldown) return;
      if (def.cooldown && def.ui && now - this.lastUi < 0.3) return;
      this.lastPlay.set(name, now);
      if (def.ui && !def.cooldown) this.lastUi = now;
    }
    const spatial = !!opts.pos && !def.ui;
    let dist = 0;
    if (spatial) {
      const p = opts.pos!, L = this.listener;
      dist = Math.hypot(p.x - L.x, p.y - L.y, p.z - L.z);
      if (dist > def.max) return;
    }
    // voice limits are a realtime CPU guard; offline renders schedule everything up front
    if (!this.offline && ((this.active.get(name) ?? 0) >= def.voices || (this.voices > 56 && !def.ui))) return;
    const synth = this.pickVariant(name, def, opts.variant);
    const sdef = opts.synthOnly ? undefined : SAMPLE_DEFS[name];
    const recs = sdef ? this.samples.get(name) : undefined;
    const bufs: AudioBuffer[] = [];
    const gains: number[] = [];
    if (recs?.length && sdef) {
      bufs.push(recs[Math.floor(Math.random() * recs.length)]);
      gains.push(sdef.gain);
      if (sdef.mode === "layer" && synth) {
        bufs.push(synth);
        gains.push(1);
      }
    } else if (synth) {
      bufs.push(synth);
      gains.push(1);
    }
    if (!bufs.length) return;
    const t = Math.max(when, ctx.currentTime);
    const vol = (opts.volume ?? 1) * def.gain * Math.pow(10, rand(-1, 1) / 20);
    const rate = Math.max(0.1, (opts.rate ?? 1) * (1 + def.jitter * (Math.random() * 2 - 1)));
    const g = ctx.createGain();
    g.gain.value = vol;
    let pan: PannerNode | null = null;
    if (spatial) {
      pan = this.makePanner(def.ref, def.rolloff ?? 1, def.max);
      this.placePanner(pan, opts.pos!, 0);
      g.connect(pan).connect(this.busIn(bus));
    } else g.connect(this.busIn(bus));
    let send: GainNode | null = null;
    if (bus !== "ui" && def.send > 0) {
      send = ctx.createGain();
      send.gain.value = def.send / (1 + dist / 18);
      g.connect(send).connect(this.busSend(bus));
    }
    let longest: AudioBufferSourceNode | null = null;
    let len = 0;
    const nodes: AudioNode[] = [];
    bufs.forEach((b, i) => {
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.playbackRate.value = rate;
      if (gains[i] !== 1) {
        const sg = ctx.createGain();
        sg.gain.value = gains[i];
        s.connect(sg).connect(g);
        nodes.push(sg);
      } else s.connect(g);
      nodes.push(s);
      s.start(t);
      if (b.duration > len) {
        len = b.duration;
        longest = s;
      }
    });
    this.active.set(name, (this.active.get(name) ?? 0) + 1);
    this.voices++;
    (longest as AudioBufferSourceNode | null)!.onended = () => {
      for (const n of nodes) n.disconnect();
      g.disconnect();
      pan?.disconnect();
      send?.disconnect();
      this.active.set(name, Math.max(0, (this.active.get(name) ?? 1) - 1));
      this.voices = Math.max(0, this.voices - 1);
    };
  }

  /** resolves when every render queued so far has finished */
  async whenIdle(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending.values()]);
  }

  /** render (or fetch) every variant of the given sounds now */
  async preload(names: SfxName[] = SFX_NAMES): Promise<void> {
    if (!this.ctx) return;
    await Promise.all(names.flatMap((n) => Array.from({ length: SFX_DEFS[n].variants }, (_, i) => this.request(`sfx:${n}:${i}`, this.sfxRate(n)))));
  }

  /** render every voice an ambience can play (offline tests, or to avoid first-play gaps) */
  async preloadAmbience(kind: AmbKind): Promise<void> {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;
    const keys = kind === "mine"
      ? ["amb:mine:0", ...[...Array(10).keys()].map((i) => `amb:drip:${i}`), ...[...Array(6).keys()].map((i) => `amb:creak:${i}`), ...[0, 1, 2].map((i) => `amb:rumble:${i}`), ...[0, 1, 2].map((i) => `amb:trickle:${i}`)]
      : kind === "surface"
        ? ["amb:noise:0", ...["bird_robin", "bird_chickadee", "bird_sparrow", "bird_thrush"].flatMap((b) => [0, 1, 2, 3].map((i) => `amb:${b}:${i}`)), "amb:bird_hawk:0", "amb:bird_hawk:1"]
        : [];
    await Promise.all(keys.map((k) => this.request(k, sr)));
    if (kind === "surface") await this.request("sfx:train_whistle:0", this.sfxRate("train_whistle"));
  }

  /** run the scheduler for an explicit window (offline rendering) */
  advance(now: number, horizon: number) {
    this.tick(now, horizon);
  }

  get state(): string {
    return this.ctx ? (this.ctx as AudioContext).state ?? "offline" : "locked";
  }

  get voiceCount(): number {
    return this.voices;
  }

  get workerActive(): boolean {
    return !!this.worker;
  }

  // ------------------------------------------------------------------ graph

  private init() {
    let ctx = this.opts.context;
    if (!ctx) {
      const AC = typeof window !== "undefined" ? window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext : undefined;
      if (!AC) return;
      try {
        ctx = new AC({ latencyHint: "interactive" });
      } catch (e) {
        console.warn("[audio] no AudioContext", e);
        return;
      }
    }
    this.ctx = ctx;
    this.offline = typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
    // master chain: glue compressor → soft clipper (nothing leaves above -0.2 dBFS)
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 10;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.22;
    const clip = ctx.createWaveShaper();
    const n = 4096, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x);
      curve[i] = Math.sign(x) * (a < 0.8 ? a : 0.8 + 0.18 * Math.tanh((a - 0.8) / 0.18));
    }
    clip.curve = curve;
    clip.oversample = "2x";
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.masterVol;
    this.master.connect(comp).connect(clip).connect(ctx.destination);
    this.uiBus = ctx.createGain();
    this.uiBus.connect(this.master);
    this.muffleLp = ctx.createBiquadFilter();
    this.muffleLp.type = "lowpass";
    this.muffleLp.Q.value = 0.6;
    this.muffleLp.frequency.value = 20000;
    this.world = ctx.createGain();
    this.world.connect(this.muffleLp).connect(this.master);
    this.revBus = ctx.createGain();
    // channels: effects + ambience go through the world (muffled by menus); the races too, unless the Races app is
    // open (then straight to the master); UI sounds never muffled. Each channel's reverb send carries its volume.
    const chan = (out: AudioNode | null) => {
      const dry = ctx.createGain();
      if (out) dry.connect(out);
      const wet = ctx.createGain();
      wet.connect(this.revBus!);
      return { dry, wet };
    };
    this.buses.sfx = chan(this.world);
    this.buses.amb = chan(this.world);
    this.buses.race = chan(null);
    this.buses.ui = { dry: this.uiBus, wet: null };
    const rw = ctx.createGain(), rd = ctx.createGain();
    this.buses.race.dry.connect(rw).connect(this.world);
    this.buses.race.dry.connect(rd).connect(this.master);
    this.raceRoute = { world: rw, direct: rd };
    this.sfxBus = this.buses.sfx.dry;
    this.ambBus = this.buses.amb.dry;
    this.applyBuses(0);
    this.setMuffle(this.muffle);
    this.startWorker();
    // reverbs, then the most-used sounds, then the recordings
    for (const kind of ["mine", "outdoor"] as const) {
      void this.request(`ir:${kind}`, ctx.sampleRate).then((buf) => {
        if (!buf || !this.ctx) return;
        const conv = this.ctx.createConvolver();
        conv.normalize = false;
        conv.buffer = buf;
        const ret = this.ctx.createGain();
        ret.gain.value = 0;
        this.revBus!.connect(conv).connect(ret).connect(this.world!);
        this.reverbs[kind] = { conv, ret };
        this.applyReverb(0.01);
      });
    }
    for (const name of PREWARM) for (let i = 0; i < SFX_DEFS[name].variants; i++) void this.request(`sfx:${name}:${i}`, this.sfxRate(name));
    if (this.prepQ.length) this.prepare(this.prepQ.splice(0));
    if (!this.opts.noSamples) void this.loadSamples();
    for (const v of this.loops) v.attach(ctx);
    this.applyAmbience();
    if (!this.offline) {
      this.timer = setInterval(() => this.tick(), 60);
      for (const ev of ["pointerdown", "keydown", "touchend"]) window.addEventListener(ev, this.resumeHook, { capture: true });
    }
  }

  private resume() {
    const c = this.ctx as AudioContext | null;
    if (!c || this.offline || typeof c.resume !== "function") return;
    if (c.state !== "running") c.resume().catch(() => {});
    else for (const ev of ["pointerdown", "keydown", "touchend"]) window.removeEventListener(ev, this.resumeHook, { capture: true });
  }

  makePanner(ref: number, rolloff: number, max: number): PannerNode {
    const p = this.ctx!.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "inverse";
    p.refDistance = ref;
    p.rolloffFactor = rolloff;
    p.maxDistance = Math.max(max * 2, ref * 2);
    return p;
  }

  placePanner(p: PannerNode, v: V3, tc: number) {
    const t = this.ctx!.currentTime;
    if (p.positionX) {
      setParam(p.positionX, v.x, t, tc);
      setParam(p.positionY, v.y, t, tc);
      setParam(p.positionZ, v.z, t, tc);
    } else (p as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(v.x, v.y, v.z);
  }

  forget(v: LoopVoice) {
    this.loops.delete(v);
  }

  private applyReverb(tc = 1.0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const want = this.reverbWant;
    const lvl = { mine: 0.85, outdoor: 0.45 };
    for (const k of ["mine", "outdoor"] as const) this.reverbs[k]?.ret.gain.setTargetAtTime(want === k ? lvl[k] : 0, t, tc);
  }

  // ------------------------------------------------------------------ synthesis plumbing

  private inlineLib() {
    return (this.lib ??= dspLibrary());
  }

  private startWorker() {
    if (this.opts.inline || this.offline || typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined") return;
    try {
      const src = `"use strict";\nconst dspLibrary = ${dspLibrary.toString()};\nconst lib = dspLibrary();\n` +
        "self.onmessage = (e) => { const { id, key, sr } = e.data; try { const r = lib.render(key, sr); self.postMessage({ id, ch: r.ch, sr: r.sr }, r.ch.map((c) => c.buffer)); } catch (err) { self.postMessage({ id, error: String((err && err.message) || err) }); } };";
      const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      const w = new Worker(url);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      w.onmessage = (e: MessageEvent<{ id: number; ch?: Float32Array[]; sr?: number; error?: string }>) => {
        const job = this.jobs.get(e.data.id);
        if (!job) return;
        this.jobs.delete(e.data.id);
        if (e.data.error || !e.data.ch) {
          console.warn(`[audio] couldn't synthesise ${job.key}: ${e.data.error}`);
          job.done(null);
        } else job.done({ ch: e.data.ch, sr: e.data.sr! });
      };
      w.onerror = (e) => {
        console.warn("[audio] synth worker failed, rendering on the main thread", e.message);
        e.preventDefault?.();
        this.worker = null;
        const jobs = [...this.jobs.values()];
        this.jobs.clear();
        for (const j of jobs) this.renderInline(j.key, j.sr).then(j.done);
      };
      this.worker = w;
    } catch (e) {
      console.warn("[audio] no synth worker, rendering on the main thread", e);
      this.worker = null;
    }
  }

  private renderInline(key: string, sr: number): Promise<Rendered | null> {
    return new Promise((res) => {
      const run = () => {
        try {
          res(this.inlineLib().render(key, sr));
        } catch (e) {
          console.warn(`[audio] couldn't synthesise ${key}`, e);
          res(null);
        }
      };
      if (this.offline) run();
      else setTimeout(run, 0);
    });
  }

  private toBuffer(r: Rendered): AudioBuffer {
    const buf = this.ctx!.createBuffer(r.ch.length, r.ch[0].length, r.sr);
    r.ch.forEach((c, i) => buf.getChannelData(i).set(c));
    return buf;
  }

  /** cached buffer for a key, rendering it (worker or inline) on first request */
  request(key: string, sr: number): Promise<AudioBuffer | null> {
    const hit = this.cache.get(key);
    if (hit) return Promise.resolve(hit);
    let p = this.pending.get(key);
    if (!p) {
      const job: Promise<Rendered | null> = this.worker
        ? new Promise((done) => {
          const id = ++this.jobId;
          this.jobs.set(id, { key, sr, done });
          this.worker!.postMessage({ id, key, sr });
        })
        : this.renderInline(key, sr);
      p = job.then((r) => {
        this.pending.delete(key);
        if (!r || !this.ctx || !r.ch.length || !r.ch[0].length) return null;
        const buf = this.toBuffer(r);
        this.cache.set(key, buf);
        return buf;
      });
      this.pending.set(key, p);
    }
    return p;
  }

  private pickVariant(name: SfxName, def: SfxDef, want?: number): AudioBuffer | null {
    if (want !== undefined) {
      const hit = this.cache.get(`sfx:${name}:${want}`);
      if (hit) return hit;
    }
    const ready: number[] = [];
    for (let i = 0; i < def.variants; i++) if (this.cache.has(`sfx:${name}:${i}`)) ready.push(i);
    if (!ready.length) {
      const key = `sfx:${name}:0`;
      if (def.quick && !this.pending.has(key)) {
        // first play before the worker got to it: render this one variant right now (a few ms)
        try {
          const buf = this.toBuffer(this.inlineLib().render(key, this.sfxRate(name)));
          this.cache.set(key, buf);
          return buf;
        } catch {
          return null;
        }
      }
      void this.request(key, this.sfxRate(name));
      return null;
    }
    const last = this.lastVariant.get(name);
    let pick = ready[Math.floor(Math.random() * ready.length)];
    if (ready.length > 1 && pick === last) pick = ready[(ready.indexOf(pick) + 1) % ready.length];
    this.lastVariant.set(name, pick);
    return this.cache.get(`sfx:${name}:${pick}`)!;
  }

  private sfxRate(name: SfxName): number {
    return Math.min(this.ctx!.sampleRate, SFX_DEFS[name].sr ?? 48000);
  }

  layerBuffer(loop: LoopName, l: LayerDef): Promise<AudioBuffer | null> {
    return this.request(`layer:${l.src ?? `${loop}:${l.id}`}`, this.ctx!.sampleRate);
  }

  private eventKey(loop: LoopName, e: EventDef, v: number): string {
    return `ev:${e.src ?? `${loop}:${e.id}`}:${v}`;
  }

  eventBuffer(loop: LoopName, e: EventDef, v: number): Promise<AudioBuffer | null> {
    return this.request(this.eventKey(loop, e, v), this.ctx!.sampleRate);
  }

  cachedEvent(loop: LoopName, e: EventDef, v: number): AudioBuffer | undefined {
    return this.cache.get(this.eventKey(loop, e, v));
  }

  private async loadSamples() {
    const base = this.opts.sampleBase ?? `${(import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/"}audio/`;
    const byFile = new Map<string, Promise<AudioBuffer | null>>();
    const load = (f: string) => {
      let p = byFile.get(f);
      if (!p) {
        p = fetch(base + f)
          .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`${res.status}`))))
          .then((ab) => this.ctx!.decodeAudioData(ab))
          .catch(() => null);
        byFile.set(f, p);
      }
      return p;
    };
    await Promise.all(Object.entries(SAMPLE_DEFS).map(async ([name, def]) => {
      const bufs = (await Promise.all(def!.files.map(load))).filter((b): b is AudioBuffer => !!b);
      if (bufs.length) this.samples.set(name as SfxName, bufs);
    }));
  }

  /** names whose CC0 recordings decoded (dev page) */
  get samplesLoaded(): string[] {
    return [...this.samples.keys()];
  }

  // ------------------------------------------------------------------ ambience

  private applyAmbience() {
    const ctx = this.ctx;
    if (!ctx || this.ambWant === this.ambKind) return;
    this.ambKind = this.ambWant;
    const t = ctx.currentTime;
    for (const stop of this.ambStop) stop(t);
    this.ambStop = [];
    this.ambEvents = [];
    this.leaks = [];
    this.gust.nodes = null;
    this.reverbWant = this.ambKind === "mine" ? "mine" : this.ambKind === "surface" ? "outdoor" : null;
    this.applyReverb(0.8);
    if (this.ambKind === "surface") this.startSurface(ctx);
    else if (this.ambKind === "mine") this.startMine(ctx);
  }

  /** a looping bed source into the ambience bus that fades in, and stops (fading) with the ambience */
  private bed(ctx: BaseAudioContext, key: string, sr: number, wire: (src: AudioBufferSourceNode, out: GainNode) => void, level: number, fadeIn = 2.5) {
    const out = ctx.createGain();
    out.gain.value = 0;
    out.connect(this.ambBus!);
    let src: AudioBufferSourceNode | null = null;
    let dead = false;
    void this.request(key, sr).then((buf) => {
      if (!buf || dead) return;
      src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      wire(src, out);
      const t = ctx.currentTime;
      src.start(t, Math.random() * buf.duration);
      out.gain.setValueAtTime(0, t);
      out.gain.linearRampToValueAtTime(level, t + fadeIn);
    });
    this.ambStop.push((t) => {
      dead = true;
      out.gain.cancelScheduledValues(t);
      out.gain.setValueAtTime(out.gain.value, t);
      out.gain.linearRampToValueAtTime(0, t + 2);
      try {
        src?.stop(t + 2.1);
      } catch {
        /* not started */
      }
      setTimeout(() => out.disconnect(), 2500);
    });
  }

  private startSurface(ctx: BaseAudioContext) {
    const sr = ctx.sampleRate;
    // live wind: one noise bed through four filters whose levels follow a gust process
    this.bed(ctx, "amb:noise:0", sr, (src, out) => {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 380;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 700;
      bp.Q.value = 0.5;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 3500;
      const wh = ctx.createBiquadFilter();
      wh.type = "bandpass";
      wh.frequency.value = 1650;
      wh.Q.value = 6;
      const low = ctx.createGain(), mid = ctx.createGain(), hiss = ctx.createGain(), whistle = ctx.createGain();
      low.gain.value = 0.5;
      mid.gain.value = 0.25;
      hiss.gain.value = 0.08;
      whistle.gain.value = 0.01;
      const pan = ctx.createStereoPanner();
      src.connect(lp).connect(low).connect(out);
      src.connect(bp).connect(mid).connect(out);
      src.connect(hp).connect(hiss).connect(pan).connect(out);
      src.connect(wh).connect(whistle).connect(out);
      this.gust.nodes = { low, mid, hiss, whistle, lp, bp, pan };
    }, 0.55, 3);
    const now = ctx.currentTime;
    const birds = ["bird_robin", "bird_chickadee", "bird_sparrow", "bird_thrush"];
    this.ambEvents.push({
      next: now + rand(1.5, 4),
      every: [2.2, 9],
      fire: (t) => {
        const sp = birds[Math.floor(Math.random() * birds.length)];
        const a = Math.random() * Math.PI * 2, d = rand(10, 45);
        const p = { x: this.listener.x + Math.cos(a) * d, y: this.listener.y + rand(5, 16), z: this.listener.z + Math.sin(a) * d };
        const reps = Math.random() < 0.35 ? 2 : 1;
        for (let i = 0; i < reps; i++) this.ambVoice(`amb:${sp}:${Math.floor(Math.random() * 4)}`, t + i * rand(1.6, 2.6), p, { ref: 9, gain: rand(0.35, 0.6), send: 0.35 });
      },
    });
    this.ambEvents.push({
      next: now + rand(40, 120),
      every: [70, 200],
      fire: (t) => {
        const a = Math.random() * Math.PI * 2, d = rand(80, 160);
        this.ambVoice(`amb:bird_hawk:${Math.floor(Math.random() * 2)}`, t, { x: this.listener.x + Math.cos(a) * d, y: this.listener.y + rand(40, 80), z: this.listener.z + Math.sin(a) * d }, { ref: 60, gain: 0.4, send: 0.6 });
      },
    });
    // a train somewhere down the valley
    this.ambEvents.push({
      next: now + rand(30, 80),
      every: [120, 300],
      fire: (t) => {
        const a = Math.random() * Math.PI * 2;
        this.ambVoice("sfx:train_whistle:0", t, { x: this.listener.x + Math.cos(a) * 420, y: this.listener.y + 20, z: this.listener.z + Math.sin(a) * 420 }, { ref: 320, gain: 0.32, send: 0.9, lowpass: 2200 });
      },
    });
  }

  private startMine(ctx: BaseAudioContext) {
    this.bed(ctx, "amb:mine:0", ctx.sampleRate, (src, out) => src.connect(out), 0.5, 3);
    const now = ctx.currentTime;
    const around = (rMin: number, rMax: number, dy: [number, number]): V3 => {
      const a = Math.random() * Math.PI * 2, d = rand(rMin, rMax);
      return { x: this.listener.x + Math.cos(a) * d, y: this.listener.y + rand(dy[0], dy[1]), z: this.listener.z + Math.sin(a) * d };
    };
    // single drips anywhere around you
    this.ambEvents.push({
      next: now + rand(0.5, 2),
      every: [0.4, 2.4],
      fire: (t) => this.ambVoice(`amb:drip:${Math.floor(Math.random() * 10)}`, t, around(2, 13, [-1.6, -1.2]), { ref: 1.4, gain: rand(0.25, 0.7), send: 0.6 }),
    });
    // steady leaks: the same spot dripping drip... drip...
    this.ambEvents.push({
      next: now + 0.5,
      every: [0.25, 0.25],
      fire: (t) => {
        const L = this.listener;
        this.leaks = this.leaks.filter((k) => Math.hypot(k.pos.x - L.x, k.pos.z - L.z) < 20);
        while (this.leaks.length < 2) this.leaks.push({ pos: around(3, 12, [-1.6, -1.3]), every: [rand(1.1, 1.8), rand(2, 3.2)], next: t + rand(0.2, 2) });
        for (const k of this.leaks) {
          if (k.next > t + 0.25) continue;
          const v = Math.floor(Math.random() * 3);
          this.ambVoice(`amb:drip:${v}`, Math.max(k.next, t), k.pos, { ref: 1.4, gain: rand(0.4, 0.6), send: 0.6, rate: rand(0.97, 1.03) });
          k.next = Math.max(k.next, t) + rand(k.every[0], k.every[1]);
        }
      },
    });
    this.ambEvents.push({ next: now + rand(4, 10), every: [6, 20], fire: (t) => this.ambVoice(`amb:creak:${Math.floor(Math.random() * 6)}`, t, around(4, 15, [0.5, 2]), { ref: 3, gain: rand(0.25, 0.5), send: 0.6 }) });
    this.ambEvents.push({ next: now + rand(15, 40), every: [25, 80], fire: (t) => this.ambVoice(`amb:rumble:${Math.floor(Math.random() * 3)}`, t, around(30, 60, [-10, 10]), { ref: 25, gain: rand(0.4, 0.7), send: 0.7, lowpass: 900 }) });
    this.ambEvents.push({ next: now + rand(10, 30), every: [15, 45], fire: (t) => this.ambVoice(`amb:trickle:${Math.floor(Math.random() * 3)}`, t, around(4, 14, [-0.5, 1.5]), { ref: 2, gain: rand(0.2, 0.4), send: 0.6 }) });
  }

  /** one ambient one-shot at a world position (rendered on first use, skipped until ready) */
  private ambVoice(key: string, when: number, pos: V3, o: { ref: number; gain: number; send: number; rate?: number; lowpass?: number }) {
    const ctx = this.ctx;
    if (!ctx || !this.ambBus) return;
    const buf = this.cache.get(key);
    if (!buf) {
      void this.request(key, key.startsWith("sfx:") ? this.sfxRate(key.split(":")[1] as SfxName) : ctx.sampleRate);
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = o.rate ?? rand(0.96, 1.04);
    const g = ctx.createGain();
    g.gain.value = o.gain;
    let head: AudioNode = src;
    let lp: BiquadFilterNode | null = null;
    if (o.lowpass) {
      lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = o.lowpass;
      src.connect(lp);
      head = lp;
    }
    head.connect(g);
    const pan = this.makePanner(o.ref, 1, 2000);
    this.placePanner(pan, pos, 0);
    g.connect(pan).connect(this.ambBus);
    const send = ctx.createGain();
    send.gain.value = o.send;
    g.connect(send).connect(this.busSend("amb"));
    src.onended = () => {
      src.disconnect();
      lp?.disconnect();
      g.disconnect();
      pan.disconnect();
      send.disconnect();
    };
    src.start(Math.max(when, ctx.currentTime));
  }

  // ------------------------------------------------------------------ scheduler

  private tick(nowArg?: number, horizonArg?: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = nowArg ?? ctx.currentTime;
    const horizon = horizonArg ?? now + 0.2;
    for (const v of this.loops) v.tick(now, horizon);
    for (const e of this.ambEvents) {
      while (e.next < horizon) {
        const t = Math.max(e.next, now);
        e.fire(t);
        e.next = t + rand(e.every[0], e.every[1]);
      }
    }
    // gusts: a slow random walk towards targets that change every few seconds
    const gn = this.gust.nodes;
    if (gn) {
      if (now >= this.gust.until) {
        const calm = Math.random() < 0.55;
        this.gust.target = calm ? rand(0.2, 0.45) : rand(0.65, 1);
        this.gust.until = now + rand(2.5, 7);
      }
      this.gust.v += (this.gust.target - this.gust.v) * 0.05;
      const g = this.gust.v, tc = 0.5;
      setParam(gn.low.gain, 0.35 + 0.5 * g, now, tc);
      setParam(gn.mid.gain, 0.08 + 0.45 * Math.pow(g, 1.5), now, tc);
      setParam(gn.hiss.gain, 0.02 + 0.22 * g * g, now, tc);
      setParam(gn.whistle.gain, 0.04 * g * g * g, now, tc);
      setParam(gn.lp.frequency, 260 + 260 * g, now, tc);
      setParam(gn.bp.frequency, 520 + 520 * g, now, tc);
      setParam(gn.pan.pan, Math.sin(now * 0.07) * 0.6, now, 1);
    }
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const v of [...this.loops]) v.stop(0.05);
    this.worker?.terminate();
    this.worker = null;
    if (typeof window !== "undefined") for (const ev of ["pointerdown", "keydown", "touchend"]) window.removeEventListener(ev, this.resumeHook, { capture: true });
    if (!this.offline) void (this.ctx as AudioContext | null)?.close?.().catch(() => {});
    this.ctx = null;
  }
}

/** The engine every world gets (src/core/engine.ts). */
export function createAudio(opts?: AudioOptions): AudioEngine {
  return new WebAudioEngine(opts);
}
