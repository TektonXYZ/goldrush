// GoldRush Downs on the speakers. Two places show the race: the Saloon projector (the sound comes from the screen:
// spatial, fading with distance, muffled like the rest of the world when a menu is up) and the Races app (flat,
// fuller, never muffled). Every cue is taken off the same clock as the picture (timeline.ts momentOf +
// director.ts planShot), so the bugle, the gate, the hooves, the roar and the photo click land on their frames:
//   parade   murmur in the stand, the field walking (louder on the close-ups), the odd snort
//   post     "call to the post" on the bugle as the parade ends, horses knocking in the stalls, the crowd tensing
//   running  starter's bell + the gate banging open, hooves that follow the field's speed and the camera,
//            the crowd building to a roar down the stretch
//   results  the cheer at the line, the photo-finish camera, the judges' bell, the winner's fanfare, then your
//            stinger if you had a horse in it; the replay's hooves in slow motion
import type * as THREE from "three";
import { HORSE_COUNT, RACE_EVERY_MS, RACE_RUN_MS, nextRaceId, raceStart, type RaceBoard } from "../../shared/race";
import type { AudioEngine, LoopHandle, SfxName } from "../core/types";
import { planShot, type ShotPlan } from "./director";
import { POST_MS, momentOf, type Phase } from "./timeline";

export type RaceSoundMode = "off" | "app" | "screen";

/** one-shots the broadcast plays (rendered as soon as it's first heard, so the first bugle isn't skipped) */
const RACE_SFX: SfxName[] = ["race_gate", "race_bugle", "race_snort", "race_stall", "race_cheer", "race_shutter", "race_bell", "race_fanfare", "sting_win", "sting_lose"];

/** how much of the hooves each camera hears (the long lens across the infield hears less than the rail camera) */
const SHOT_HOOVES: Record<ShotPlan["kind"], number> = {
  wide: 0.4, card: 0.6, drone: 0.3, "headon-walk": 0.6, "gate-front": 1, "gate-side": 0.85, "gate-behind": 0.85,
  "back-track": 0.6, turn: 0.55, headon: 0.8, stretch: 0.95, finish: 1, photo: 0, replay: 0.7, winner: 0.35, pullup: 0.75,
};

/** results timeline (ms after the winner's nose hits the line), matching director.ts */
const AT_SHUTTER = 4500;
const AT_BELL = 5700;
const AT_FANFARE = 6500;
const AT_STING = 8900;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

interface Prev {
  raceId: number;
  phase: Phase;
  tPhase: number;
  toOff: number;
  now: number;
}

export class RaceSound {
  private mode: RaceSoundMode = "off";
  private pos: THREE.Vector3 | null = null;
  private loops: { crowd: LoopHandle; roar: LoopHandle; gallop: LoopHandle; walk: LoopHandle } | null = null;
  private sent = new Map<LoopHandle, { v: number; r: number }>();
  private prev: Prev | null = null;
  private nextSnort = 0;
  private nextStall = 0;
  private prepared = false;

  constructor(private audio: AudioEngine) {}

  /** where the race is heard: nowhere, the Races app, or the projector at `pos` */
  setMode(mode: RaceSoundMode, pos: THREE.Vector3 | null = null) {
    const samePos = mode !== "screen" || (!!pos && !!this.pos && pos.distanceToSquared(this.pos) < 0.01);
    if (mode === this.mode && samePos) return;
    this.stopLoops(mode === "off" ? 1.2 : 0.5);
    this.mode = mode;
    this.pos = pos ? pos.clone() : null;
    this.audio.focusRaces(mode === "app");
    this.prev = null;
    if (mode === "off") return;
    if (!this.prepared) {
      this.prepared = true;
      this.audio.prepare(RACE_SFX);
    }
    const o = mode === "screen" && this.pos ? { pos: this.pos, volume: 0 } : { volume: 0 };
    this.loops = {
      crowd: this.audio.loop("race_crowd", o),
      roar: this.audio.loop("race_roar", o),
      gallop: this.audio.loop("race_gallop", o),
      walk: this.audio.loop("race_walk", o),
    };
  }

  get active(): RaceSoundMode {
    return this.mode;
  }

  /**
   * Once a frame while the race is heard: `now` = server time, `myHorse(raceId)` = the horse this player backed in
   * that race (null = no bet).
   */
  update(boardIn: RaceBoard | null, now: number, myHorse: (raceId: number) => number | null) {
    const L = this.loops;
    if (this.mode === "off" || !L) return;
    const nid = nextRaceId(now);
    const board: RaceBoard = boardIn ?? { everyMs: RACE_EVERY_MS, runMs: RACE_RUN_MS, next: { id: nid, startAt: raceStart(nid) }, live: null, recent: [] };
    const m = momentOf(board, now);
    const plan = planShot(m, now);
    const run = m.run;

    // ---------------- beds: the stand, the field
    let crowd = 0.3, roar = 0, gallop = 0, rate = 1, walk = 0;
    if (m.phase === "parade") {
      walk = plan.kind === "card" || plan.kind === "headon-walk" ? 0.85 : 0.35;
    } else if (m.phase === "post") {
      const k = smooth(15_000, 0, m.toOff);
      crowd = 0.38 + 0.25 * k;
      roar = 0.18 * k;
    } else if (run) {
      // the crowd lives in real time (it doesn't watch the replay)
      const T = m.t, home = run.firstHome;
      roar = T < home ? 0.2 + 0.8 * smooth(home - 16_000, home, T) : 1 - 0.85 * smooth(home + 2500, home + 22_000, T);
      crowd = 0.45;
      // the hooves follow the picture: slowed down in the replay, gone in the frozen photo
      const S = plan.raceT;
      if (S !== null && plan.rate > 0) {
        let v = 0;
        for (let h = 0; h < HORSE_COUNT; h++) v += (run.dist(h, S + 100) - run.dist(h, S - 100)) / 0.2;
        const speed = Math.max(0, v / HORSE_COUNT / 16);
        gallop = Math.min(1, speed * 1.1) * SHOT_HOOVES[plan.kind];
        rate = (0.55 + 0.45 * Math.min(1, speed)) * plan.rate;
        // a walking field after the pull-up sounds like a walk, not a slow gallop
        if (speed < 0.3) {
          walk = (0.3 - speed) / 0.3 * 0.6;
          gallop *= speed / 0.3;
        }
      }
    }
    this.level(L.crowd, crowd, 1);
    this.level(L.roar, roar * 0.9, 1);
    this.level(L.gallop, gallop, Math.max(0.3, rate));
    this.level(L.walk, walk, 1);

    // ---------------- cues (on transitions only: walking up to the screen mid-race doesn't replay the bugle)
    const p = this.prev;
    const fresh = !!p && now - p.now < 2000 && now >= p.now;
    const same = fresh && p!.raceId === m.raceId;
    const pos = this.mode === "screen" && this.pos ? this.pos : undefined;
    const play = (n: SfxName, volume = 1) => this.audio.play(n, { pos, volume });
    if (same && m.phase === "parade" && p!.toOff > POST_MS + 6000 && m.toOff <= POST_MS + 6000) play("race_bugle");
    if (fresh && m.phase === "running" && (p!.phase !== "running" || p!.raceId !== m.raceId) && m.t < 3000) play("race_gate");
    if (same && m.phase === "results") {
      const a = p!.phase === "results" ? p!.tPhase : -1, b = m.tPhase;
      const crossed = (x: number) => a < x && b >= x;
      if (p!.phase === "running" && b < 1500) play("race_cheer");
      if (crossed(AT_SHUTTER)) play("race_shutter");
      if (crossed(AT_BELL)) play("race_bell");
      if (crossed(AT_FANFARE)) play("race_fanfare");
      if (crossed(AT_STING) && run) {
        const mine = myHorse(m.raceId);
        // your result is yours: not spatial, but on the races channel
        if (mine !== null) this.audio.play(mine === run.winner ? "sting_win" : "sting_lose", { bus: "race" });
      }
    }
    // horses being horses: a snort in the parade, knocks and snorts in the gate (on the broadcast's clock)
    const t = now;
    if (!fresh) this.nextSnort = this.nextStall = 0;
    if (m.phase === "parade" || m.phase === "post") {
      if (!this.nextSnort) this.nextSnort = t + 3000 + Math.random() * 6000;
      if (t >= this.nextSnort) {
        this.nextSnort = t + (m.phase === "post" ? 5000 + Math.random() * 7000 : 9000 + Math.random() * 14_000);
        play("race_snort", m.phase === "post" ? 0.8 : plan.kind === "card" ? 0.9 : 0.5);
      }
      if (m.phase === "post" && m.toOff > 4000) {
        if (!this.nextStall) this.nextStall = t + 2000 + Math.random() * 4000;
        if (t >= this.nextStall) {
          this.nextStall = t + 3500 + Math.random() * 7000;
          play("race_stall", 0.7);
        }
      }
    }
    this.prev = { raceId: m.raceId, phase: m.phase, tPhase: m.tPhase, toOff: m.toOff, now };
  }

  private level(h: LoopHandle, v: number, r: number) {
    const s = this.sent.get(h);
    if (!s || Math.abs(s.v - v) > 0.01) {
      h.setVolume(v);
      this.sent.set(h, { v, r: s?.r ?? 1 });
    }
    const s2 = this.sent.get(h)!;
    if (Math.abs(s2.r - r) > 0.01) {
      h.setRate(r);
      s2.r = r;
    }
  }

  private stopLoops(fade: number) {
    if (!this.loops) return;
    for (const h of Object.values(this.loops)) h.stop(fade);
    this.loops = null;
    this.sent.clear();
  }

  dispose() {
    this.setMode("off");
  }
}
