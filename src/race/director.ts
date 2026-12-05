// The broadcast director: which camera is live, where it sits and what it looks at, as a function of the race
// clock (so every screen cuts at the same moment). Between races: the post parade (runner close-ups with name
// cards, the stand, a drone pass, a head-on). At the post: the gate. The running: gate break, a tracking camera
// down the back straight, a crane in the far turn, the long-lens head-on into the stretch, a tracking shot with
// the leaders, the finish-line camera. After: the photo, a slow-motion replay, then the winner.
import * as THREE from "three";
import { HORSE_COUNT } from "../../shared/race";
import { FINISH_X } from "./scenery";
import type { RaceMoment, RunnerPose } from "./timeline";
import { START_S, TRACK, raceS, trackAt, type XZ } from "./track";

export type ShotLabel = null | "PHOTO FINISH" | "REPLAY";

export interface ShotPlan {
  /** changes on every cut */
  key: string;
  kind: "wide" | "card" | "drone" | "headon-walk" | "gate-front" | "gate-side" | "gate-behind" | "back-track" | "turn" | "headon" | "stretch" | "finish" | "photo" | "replay" | "winner" | "pullup";
  /** race time to show (ms after the off); null outside a race */
  raceT: number | null;
  /** animation rate: 1 live, 0 frozen, < 1 slow motion */
  rate: number;
  label: ShotLabel;
  /** runner featured on a name card */
  card: number | null;
}

/** race distance where the far turn starts / ends */
const BACK_END = TRACK.straight + Math.PI * TRACK.radius + TRACK.straight - START_S;
const TURN_END = BACK_END + Math.PI * TRACK.radius;
const P: XZ = { x: 0, z: 0 };
const tp = (s: number, off: number, y: number, out = new THREE.Vector3()) => {
  trackAt(s, off, P);
  return out.set(P.x, y, P.z);
};

/** what to show (decided before the runners are posed) */
export function planShot(m: RaceMoment, now: number): ShotPlan {
  const base = { raceT: null as number | null, rate: 1, label: null as ShotLabel, card: null as number | null };
  if (m.phase === "parade") {
    const k = Math.floor(now / 8000);
    const seq = ["wide", "card", "card", "drone", "card", "card", "headon-walk", "card"] as const;
    const kind = seq[k % seq.length];
    return { ...base, key: `parade-${k}`, kind, card: kind === "card" ? k % HORSE_COUNT : null };
  }
  if (m.phase === "post") {
    if (m.toOff > 6000) {
      const k = Math.floor(now / 7000);
      const kind = (["gate-front", "gate-side", "gate-behind"] as const)[k % 3];
      return { ...base, key: `post-${k}`, kind, raceT: m.run ? m.t : null };
    }
    return { ...base, key: "off", kind: "gate-front", raceT: m.run ? m.t : null };
  }
  const run = m.run!;
  if (m.phase === "running") {
    const t = m.t;
    const lead = Math.max(...[...Array(HORSE_COUNT).keys()].map((h) => run.dist(h, t)));
    let kind: ShotPlan["kind"];
    if (t < 3500) kind = "gate-front";
    else if (lead < BACK_END - 8) kind = "back-track";
    else if (lead < TURN_END - 10) kind = "turn";
    else if (lead < TRACK.raceLen - 85) kind = "headon";
    else if (lead < TRACK.raceLen - 14) kind = "stretch";
    else kind = "finish";
    return { ...base, key: kind === "gate-front" ? "off" : `run-${kind}`, kind, raceT: t };
  }
  // results
  const since = m.tPhase;
  const home = run.firstHome;
  if (since < 1200) return { ...base, key: "run-finish", kind: "finish", raceT: m.t };
  if (since < 4500) return { ...base, key: "pullup", kind: "pullup", raceT: m.t };
  if (since < 10_500) return { ...base, key: "photo", kind: "photo", raceT: home, rate: 0, label: "PHOTO FINISH" };
  if (since < 28_500) return { ...base, key: "replay", kind: "replay", raceT: home - 7000 + (since - 10_500) * 0.45, rate: 0.45, label: "REPLAY" };
  const k = Math.floor((since - 28_500) / 9000);
  return { ...base, key: `after-${k}`, kind: k % 3 === 2 ? "wide" : "winner", raceT: m.t };
}

export interface CameraState {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
}

/** camera for a plan, given every runner's pose at the shown time */
export class Director {
  readonly cam: CameraState = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 30 };
  private lastKey = "";
  private want: CameraState = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 30 };
  private v = new THREE.Vector3();

  frame(plan: ShotPlan, poses: RunnerPose[], winner: number | null, now: number, dt: number): CameraState {
    const w = this.want;
    const cut = plan.key !== this.lastKey;
    this.lastKey = plan.key;
    // the bunch: mean race distance (between races, the middle of the parade)
    const racing = plan.raceT !== null && plan.raceT > 0;
    const meanD = poses.reduce((a, p) => a + Math.max(0, p.d), 0) / poses.length;
    const packS = racing ? raceS(meanD) : poses[2].s;
    const shotT = (now % 8000) / 8000;
    let smooth = 0; // seconds of lag (0 = locked off)
    switch (plan.kind) {
      case "wide":
        w.pos.set(FINISH_X - 40 + 30 * shotT, 7, -38);
        w.look.set(FINISH_X - 12 + 20 * shotT, 4.5, TRACK.width + 16);
        w.fov = 40;
        break;
      case "card": {
        const p = poses[plan.card ?? 0];
        tp(p.s + 2.6 + 1.2 * shotT, p.off + 4.3, 1.75, w.pos);
        tp(p.s + 0.3, p.off, 1.35, w.look);
        w.fov = 30;
        smooth = 0.25;
        break;
      }
      case "drone":
        // the crane over the outer rail: the oval, the infield and the mesas beyond
        w.pos.set(FINISH_X + 30 - 50 * shotT, 18, TRACK.width + 8);
        w.look.set(FINISH_X - 40 - 40 * shotT, 0, -TRACK.radius);
        w.fov = 42;
        break;
      case "headon-walk": {
        const p = poses[0];
        tp(p.s + 30, p.off, 1.9, w.pos);
        tp(p.s - 8, p.off, 1.4, w.look);
        w.fov = 18;
        smooth = 0.3;
        break;
      }
      case "gate-front": {
        tp(START_S + 24, -3.5, 2.3, w.pos);
        tp(START_S + 1, 5.2, 1.4, w.look);
        if (racing) {
          // follow the break as the field comes at us
          tp(packS + 2, 5, 1.3, this.v);
          w.look.lerp(this.v, Math.min(1, (plan.raceT ?? 0) / 2500));
        }
        w.fov = 34;
        smooth = racing ? 0.15 : 0;
        break;
      }
      case "gate-side":
        tp(START_S + 3, -14, 3.2, w.pos);
        tp(START_S, 5, 1.3, w.look);
        w.fov = 40;
        break;
      case "gate-behind":
        tp(START_S - 18, 5.2, 4.6, w.pos);
        tp(START_S + 22, 5.2, 0.8, w.look);
        w.fov = 42;
        break;
      case "back-track":
        // a camera car inside the rail, keeping pace a few metres ahead of the bunch
        tp(packS + 9, -30, 6, w.pos);
        tp(packS + 2, 5, 1.2, w.look);
        w.fov = 14;
        smooth = 0.35;
        break;
      case "turn":
        // the crane at the centre of the far turn, swinging round with them
        trackAt(packS + 14, -34, P);
        w.pos.set(P.x, 9, P.z);
        tp(packS + 2, 5, 1.0, w.look);
        w.fov = 22;
        smooth = 0.3;
        break;
      case "headon": {
        // long lens from the end of the straight: the field bobbing straight at us
        tp(TRACK.straight - 5, TRACK.width / 2, 3.4, w.pos);
        tp(packS, 5, 1.3, w.look);
        w.fov = THREE.MathUtils.radToDeg(2 * Math.atan(16 / w.pos.distanceTo(w.look)));
        smooth = 0.2;
        break;
      }
      case "stretch":
        tp(packS + 6, TRACK.width + 10, 3.2, w.pos);
        tp(packS + 1.5, 5, 1.2, w.look);
        w.fov = 25;
        smooth = 0.3;
        break;
      case "finish":
      case "photo":
        // on the line from the infield side, the stand behind
        w.pos.set(FINISH_X, plan.kind === "photo" ? 4.4 : 3.8, -9);
        if (plan.kind === "finish" && winner !== null && poses[winner].d > TRACK.raceLen + 2) {
          tp(poses[winner].s, poses[winner].off, 1.3, this.v);
          w.look.set(FINISH_X, 1.3, 7).lerp(this.v, Math.min(1, (poses[winner].d - TRACK.raceLen - 2) / 25));
          smooth = 0.25;
        } else w.look.set(FINISH_X, plan.kind === "photo" ? 1.0 : 0.9, 7);
        w.fov = plan.kind === "photo" ? 20 : 28;
        break;
      case "replay":
        tp(packS + 3.5, TRACK.width + 5.5, 2.7, w.pos);
        tp(packS + 1, 5, 1.25, w.look);
        w.fov = 30;
        smooth = 0.25;
        break;
      case "pullup": {
        // ride along with the winner past the line
        const p = poses[winner ?? 0];
        tp(p.s + 7, p.off + 10, 2.6, w.pos);
        tp(p.s + 1, p.off, 1.3, w.look);
        w.fov = 30;
        smooth = 0.12;
        break;
      }
      case "winner": {
        const p = poses[winner ?? 0];
        tp(p.s, p.off, 1.3, this.v);
        const a = (now / 1000) * 0.22;
        w.pos.set(this.v.x + Math.cos(a) * 6.5, 2.1, this.v.z + Math.sin(a) * 6.5);
        w.look.copy(this.v);
        w.fov = 32;
        smooth = 0.4;
        break;
      }
    }
    const c = this.cam;
    if (cut || smooth === 0 || dt <= 0) {
      c.pos.copy(w.pos);
      c.look.copy(w.look);
      c.fov = w.fov;
    } else {
      const k = 1 - Math.exp(-dt / smooth);
      c.pos.lerp(w.pos, k);
      c.look.lerp(w.look, k);
      c.fov += (w.fov - c.fov) * k;
    }
    return c;
  }
}
