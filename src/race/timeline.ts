// What GoldRush Downs is showing at any moment, as a pure function of the race board and the server clock, so
// every screen in the valley shows the same thing: the post parade (horses walking the oval between races), the
// post (standing in the gate for the last 75 s), the running (shared/race.ts's film, eased out of the gate) and the
// results (gallop-out, photo, replay, winner). Distances are along the inner rail (track.ts).
import { HORSE_COUNT, RACE_RESULT_MS, RACE_RUN_MS, raceFilm, type RaceBoard, type RaceFilm, type RaceReveal } from "../../shared/race";
import { LOOP, START_S, TRACK, mod, raceS } from "./track";

/** the gate opens this long after the official start (by then every screen has polled the reveal) */
export const OFF_DELAY_MS = 2500;
/** the horses stand in the gate for the last stretch before the off */
export const POST_MS = 75_000;
/** out of the gate: the film's clock runs slow at first, so the field takes ~2 s to reach full stride */
const WARP_MS = 1200;
const WALK = 1.6;
const PARADE_GAP = 9;
const PARADE_OFF = 12.5;
/** gallop-out after the line: speed decays from the finishing speed toward a walk with this time constant (s) */
const PULL_UP_S = 7;

export type Phase = "parade" | "post" | "running" | "results";

export interface RunnerPose {
  /** arc length along the inner rail (m) */
  s: number;
  /** metres out from the inner rail */
  off: number;
  /** ground speed (m/s) */
  speed: number;
  /** race distance covered (m), −1 outside a race */
  d: number;
}

export interface RaceMoment {
  phase: Phase;
  /** the race on screen */
  raceId: number;
  /** ms until the gate opens (parade / post), 0 after */
  toOff: number;
  /** ms since the gate opened (running / results), < 0 before */
  t: number;
  /** ms since this phase began */
  tPhase: number;
  run: RaceRun | null;
}

export const stallOff = (h: number) => 1.8 + 1.7 * h;

const warp = (t: number) => (t <= 0 ? 0 : t - WARP_MS * (1 - Math.exp(-t / WARP_MS)));

/** One race's running, from its reveal: distance, speed and lane of every horse at any time since the off. */
export class RaceRun {
  readonly film: RaceFilm;
  /** ms after the off each horse's nose reaches the line */
  readonly finishT: number[];
  /** finishing order, winner first */
  readonly order: number[];
  private vFin: number[];

  constructor(readonly reveal: RaceReveal) {
    this.film = raceFilm(reveal);
    this.order = this.film.order;
    this.finishT = [];
    this.vFin = [];
    for (let h = 0; h < HORSE_COUNT; h++) {
      // first film time at which the horse reaches 1: coarse scan, then bisect
      let lo = 0, hi = RACE_RUN_MS;
      for (let tau = 0; tau <= RACE_RUN_MS; tau += 50) {
        if (this.film.at(tau)[h] >= 1) {
          hi = tau;
          lo = Math.max(0, tau - 50);
          break;
        }
      }
      for (let k = 0; k < 20; k++) {
        const mid = (lo + hi) / 2;
        if (this.film.at(mid)[h] >= 1) hi = mid;
        else lo = mid;
      }
      // warp(t) ≈ t − WARP_MS once t ≫ WARP_MS
      this.finishT[h] = hi + WARP_MS;
      const a = this.film.at(hi - 300)[h], b = this.film.at(hi)[h];
      this.vFin[h] = Math.max(8, ((b - a) * TRACK.raceLen) / 0.3);
    }
  }

  get winner() {
    return this.reveal.winner;
  }

  /** race distance (m) at `t` ms after the off; past the line the horse gallops out and pulls up */
  dist(h: number, t: number): number {
    const tf = this.finishT[h];
    if (t < tf) return this.film.at(warp(t))[h] * TRACK.raceLen;
    const s = (t - tf) / 1000, v0 = this.vFin[h];
    return TRACK.raceLen + WALK * s + (v0 - WALK) * PULL_UP_S * (1 - Math.exp(-s / PULL_UP_S));
  }

  pose(h: number, t: number, out: RunnerPose): RunnerPose {
    const d = this.dist(h, t);
    const t0 = Math.max(0, t - 60);
    const v = (this.dist(h, t + 60) - this.dist(h, t0)) / ((t + 60 - t0) / 1000);
    // break from the stall lane toward the rail, a little drifting, then fan out wide after the line
    const k = smooth(0, 9000, t);
    const lane = 1.3 + 1.35 * h + 0.35 * Math.sin(t / 3100 + h * 1.7);
    const past = t > this.finishT[h] ? Math.min(3.5, ((t - this.finishT[h]) / 1000) * 0.18) : 0;
    out.s = raceS(d);
    out.off = stallOff(h) + (lane - stallOff(h)) * k + past;
    out.speed = Math.max(0, v);
    out.d = d;
    return out;
  }

  /** running order at `t` (furthest first) */
  orderAt(t: number): number[] {
    const d = [...Array(HORSE_COUNT).keys()].map((h) => this.dist(h, t));
    return [...Array(HORSE_COUNT).keys()].sort((a, b) => d[b] - d[a]);
  }

  /** the winner's nose hits the line (ms after the off) */
  get firstHome() {
    return this.finishT[this.order[0]];
  }
  get lastHome() {
    return Math.max(...this.finishT);
  }
}

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** between races the field walks the oval in single file near the outer rail (by the server clock, so in sync) */
export function paradePose(h: number, now: number, out: RunnerPose): RunnerPose {
  out.s = mod(TRACK.finishS + 40 + (now / 1000) * WALK - PARADE_GAP * h, LOOP);
  out.off = PARADE_OFF;
  out.speed = WALK;
  out.d = -1;
  return out;
}

/** loaded in the gate */
export function postPose(h: number, out: RunnerPose): RunnerPose {
  out.s = START_S;
  out.off = stallOff(h);
  out.speed = 0;
  out.d = 0;
  return out;
}

let runCache: RaceRun | null = null;
export function runOf(r: RaceReveal): RaceRun {
  if (runCache?.reveal.id !== r.id || runCache.reveal.seed !== r.seed) runCache = new RaceRun(r);
  return runCache;
}

/** what's on screen at server time `now` */
export function momentOf(board: RaceBoard, now: number): RaceMoment {
  const live = board.live;
  if (live && now < live.startAt + RACE_RUN_MS + RACE_RESULT_MS) {
    const run = runOf(live);
    const t = now - (live.startAt + OFF_DELAY_MS);
    if (t < 0) return { phase: "post", raceId: live.id, toOff: -t, t, tPhase: POST_MS + t, run };
    if (t < run.firstHome) return { phase: "running", raceId: live.id, toOff: 0, t, tPhase: t, run };
    return { phase: "results", raceId: live.id, toOff: 0, t, tPhase: t - run.firstHome, run };
  }
  const toOff = board.next.startAt + OFF_DELAY_MS - now;
  // the previous race's results ended at (its start + run + results)
  const paradeFrom = board.next.startAt - board.everyMs + RACE_RUN_MS + RACE_RESULT_MS;
  const wait = Math.max(0, toOff);
  if (toOff <= POST_MS) return { phase: "post", raceId: board.next.id, toOff: wait, t: -wait, tPhase: POST_MS - wait, run: null };
  return { phase: "parade", raceId: board.next.id, toOff, t: -toOff, tPhase: Math.max(0, now - paradeFrom), run: null };
}
