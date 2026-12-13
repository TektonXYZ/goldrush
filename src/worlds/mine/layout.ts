// The mine's floor plan. Every coordinate lives here so the cave generator, props, lights, rails, faces and
// the MineWorld API all agree. Metres, Y-up. The player walks in from the portal (+Z) through the control
// room to the shaft (−Z end); every drift station opens on the +Z side of the same shaft, 20 m apart.
import * as THREE from "three";
import type { Depth } from "../../../shared/catalog";
import type { MineLevel } from "../../core/types";

export const LEVEL_Y: Record<MineLevel, number> = { 0: 0, 1: -20, 2: -40, 3: -60, 4: -80 };
export const LEVELS: MineLevel[] = [0, 1, 2, 3, 4];

/** shaft centre (x, z), inner half-size of the lining, half-size of the rock cut */
export const SHAFT = { x: 0, z: -10.3, inner: 1.7, rock: 1.95, top: 9.5, bottom: -86 };
/** the shaft edge on the station side (all stations open toward +Z) */
export const SHAFT_EDGE_Z = SHAFT.z + SHAFT.rock;
export const CAGE = { half: 1.3, height: 3.06 };

export const TUNNEL = { w: 4.4, h: 3.8 };

/** which level a height belongs to */
export function levelOfY(y: number): MineLevel {
  if (y > -10) return 0;
  if (y > -30) return 1;
  if (y > -50) return 2;
  if (y > -70) return 3;
  return 4;
}

// ---------------------------------------------------------------- paths

export class Path {
  readonly pts: THREE.Vector3[] = [];
  readonly cum: number[] = [];
  readonly length: number;

  constructor(ctrl: Array<[number, number]>, y: number, step = 0.5) {
    const curve = new THREE.CatmullRomCurve3(ctrl.map(([x, z]) => new THREE.Vector3(x, y, z)), false, "centripetal");
    const approx = curve.getLength();
    const n = Math.max(2, Math.ceil(approx / step));
    let acc = 0;
    for (let i = 0; i <= n; i++) {
      const p = curve.getPointAt(i / n);
      if (i > 0) acc += p.distanceTo(this.pts[i - 1]);
      this.pts.push(p);
      this.cum.push(acc);
    }
    this.length = acc;
  }

  private seg(s: number): [number, number] {
    const c = this.cum;
    if (s <= 0) return [0, 0];
    if (s >= this.length) return [c.length - 2, 1];
    let lo = 0, hi = c.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c[mid] <= s) lo = mid;
      else hi = mid;
    }
    return [lo, (s - c[lo]) / Math.max(1e-6, c[lo + 1] - c[lo])];
  }

  at(s: number, out = new THREE.Vector3()): THREE.Vector3 {
    const [i, t] = this.seg(s);
    return out.lerpVectors(this.pts[i], this.pts[Math.min(i + 1, this.pts.length - 1)], t);
  }

  /** unit tangent (XZ) */
  tangent(s: number, out = new THREE.Vector3()): THREE.Vector3 {
    const a = this.at(Math.max(0, s - 0.6));
    const b = this.at(Math.min(this.length, s + 0.6));
    return out.subVectors(b, a).setY(0).normalize();
  }

  /** horizontal normal: side +1 / −1 */
  normal(s: number, side: number, out = new THREE.Vector3()): THREE.Vector3 {
    const t = this.tangent(s);
    return out.set(t.z * side, 0, -t.x * side);
  }
}

// ---------------------------------------------------------------- level definitions

export interface FaceDef {
  depth: Depth;
  index: number;
  /** floor centre of the alcove (machine origin) */
  anchor: THREE.Vector3;
  /** object yaw: +Z of the machine points into the rock face */
  yaw: number;
  /** unit vector into the face */
  dir: THREE.Vector3;
  /** where the alcove meets the drift (status board, prompt) */
  mouth: THREE.Vector3;
  /** the drift/cavern wall line at the alcove (shoring kits start here and run +Z into the alcove) */
  wall: THREE.Vector3;
  /** along-the-drift tangent at the face */
  along: THREE.Vector3;
  /** arc length on the level's rail path where carts stop for this face */
  railS: number;
  width: number;
  depthM: number;
  height: number;
  side: number;
}

export interface LevelDef {
  level: MineLevel;
  y: number;
  /** drift / main haulage path (station → far end); level 0: portal → shaft */
  path: Path;
  faces: FaceDef[];
  /** gold level: the cavern */
  cavern?: { cx: number; cz: number; hx: number; hz: number; height: number };
  pillars: Array<{ x: number; z: number; r: number }>;
}

const ALCOVE = { w: 7, d: 9, h: 4.5 };
const ALCOVE4 = { w: 10, d: 12, h: 6.5 };

function yawOf(dir: THREE.Vector3) {
  return Math.atan2(dir.x, dir.z);
}

function driftFaces(depth: Depth, path: Path, specs: Array<[number, number]>): FaceDef[] {
  return specs.map(([s, side], index) => {
    const p = path.at(s);
    const dir = path.normal(s, side);
    const along = path.tangent(s);
    const half = TUNNEL.w / 2;
    const anchor = p.clone().addScaledVector(dir, half + ALCOVE.d / 2);
    const mouth = p.clone().addScaledVector(dir, half - 0.15);
    const wall = p.clone().addScaledVector(dir, half);
    return { depth, index, anchor, yaw: yawOf(dir), dir, mouth, wall, along, railS: s, width: ALCOVE.w, depthM: ALCOVE.d, height: ALCOVE.h, side };
  });
}

export const PORTAL = {
  /** z of the cliff face / the mouth line */
  mouthZ: 45.5,
  /** the tunnel runs from here (just outside) toward the control room */
  outerZ: 50,
};

export const ROOM = { cx: 0, cz: 3.0, hx: 8.6, hz: 11.6, height: 7.2 };
/** the control room's steel portal frames: columns at ±COL_X, yellow beams across at BEAM_Y, one frame per z */
export const ROOM_FRAME = (() => {
  const colX = ROOM.hx - 0.75;
  const zs: number[] = [];
  for (let z = ROOM.cz + ROOM.hz - 1.6; z > ROOM.cz - ROOM.hz + 0.8; z -= 3.2) zs.push(+z.toFixed(3));
  return { colX, beamY: 5.2, zs, wallX: colX + 0.2 };
})();
/**
 * the entrance end of the control room: a timber bulkhead on the first frame (closes the corners beside the
 * tunnel mouth) with a steel door frame around the tunnel: posts at ±doorX, lintel underside at lintelY
 */
export const BULKHEAD = { z: ROOM_FRAME.zs[0], doorX: 2.75, lintelY: 3.6 };
/** the control room's concrete slab: its top (furniture stands on it) */
export const SLAB_TOP = 0.05;
/** the desk + computer (left wall, the bay between the frames at z 0.2 and 3.4) */
export const DESK = { x: -(ROOM_FRAME.wallX - 0.47), z: 1.8 };
export const STATION = { cz: -4.8, hx: 3.6, hz: 3.8, height: 4.2 };

function buildLevels(): LevelDef[] {
  const L: LevelDef[] = [];
  // level 0: portal tunnel → control room → shaft
  L.push({ level: 0, y: 0, path: new Path([[0, PORTAL.outerZ], [0, 30], [0, 10], [0, SHAFT_EDGE_Z - 0.2]], 0), faces: [], pillars: [] });
  // levels 1–3: curving drifts
  const ctrl: Record<1 | 2 | 3, Array<[number, number]>> = {
    1: [[0, -3], [0, 6], [1.6, 18], [4.4, 30], [4, 43], [0.6, 55], [-1, 66]],
    2: [[0, -3], [0, 6], [-2, 18], [-5, 31], [-4.2, 45], [-0.6, 57], [1.2, 66]],
    3: [[0, -3], [0, 7], [2.4, 19], [2.2, 33], [-1.8, 46], [-3, 58], [-1.6, 67]],
  };
  const faceSpecs: Array<[number, number]> = [[14, 1], [27, -1], [40, 1], [53, -1]];
  const faceSpecs2: Array<[number, number]> = [[14, -1], [27, 1], [40, -1], [53, 1]];
  for (const d of [1, 2, 3] as const) {
    const y = LEVEL_Y[d];
    const path = new Path(ctrl[d], y);
    L.push({ level: d, y, path, faces: driftFaces(d, path, d === 2 ? faceSpecs2 : faceSpecs), pillars: [] });
  }
  // level 4: short drift into the Motherlode cavern, alcoves around its walls, two rock pillars
  {
    const y = LEVEL_Y[4];
    const path = new Path([[0, -3], [0, 8], [0.5, 22], [-0.5, 40], [0, 56]], y);
    const cav = { cx: 0, cz: 33, hx: 13, hz: 25, height: 12.5 };
    const specs: Array<[number, number]> = [[18, 1], [26, -1], [42, 1], [50, -1]];
    const faces = specs.map(([z, side], index): FaceDef => {
      const dir = new THREE.Vector3(side, 0, 0);
      const wallX = side * cav.hx;
      const anchor = new THREE.Vector3(wallX + side * (ALCOVE4.d / 2 - 0.4), y, z);
      const mouth = new THREE.Vector3(wallX - side * 0.6, y, z);
      // the rail runs along the cavern centre; carts stop level with the alcove
      const wall = new THREE.Vector3(wallX, y, z);
      return { depth: 4, index, anchor, yaw: yawOf(dir), dir, mouth, wall, along: new THREE.Vector3(0, 0, 1), railS: z + 3, width: ALCOVE4.w, depthM: ALCOVE4.d, height: ALCOVE4.h, side };
    });
    L.push({ level: 4, y, path, faces, cavern: cav, pillars: [{ x: -5.2, z: 24, r: 2.6 }, { x: 5.4, z: 39, r: 2.9 }] });
  }
  return L;
}

export const LEVEL_DEFS: LevelDef[] = buildLevels();

export function faceDef(depth: Depth, face: number): FaceDef {
  return LEVEL_DEFS[depth].faces[face];
}

export const ALCOVES = { std: ALCOVE, big: ALCOVE4 };

// ---------------------------------------------------------------- control room furniture (level 0)

/** object yaw facing +X (into the room from the left wall) / −X (from the right wall) */
export const FACE_PX = Math.PI / 2;
export const FACE_NX = -Math.PI / 2;

export const CONTROL = {
  desk: { pos: new THREE.Vector3(-6.05, 0, 2.6), yaw: FACE_PX },
  chair: { pos: new THREE.Vector3(-5.05, 0, 2.6), yaw: FACE_NX },
  monitor: { pos: new THREE.Vector3(-6.35, 0.78, 2.6), yaw: FACE_PX },
  keyboard: { pos: new THREE.Vector3(-5.8, 0.78, 2.6), yaw: FACE_PX },
  pc: { pos: new THREE.Vector3(-6.3, 0, 3.55), yaw: FACE_PX },
  lamp: { pos: new THREE.Vector3(-6.4, 0.78, 1.75), yaw: FACE_PX },
  mapBoard: { pos: new THREE.Vector3(-6.72, 1.25, 5.3), yaw: FACE_PX },
  phone: { pos: new THREE.Vector3(-6.75, 1.35, 0.6), yaw: FACE_PX },
  lockers: { pos: new THREE.Vector3(-6.45, 0, 9.4), yaw: FACE_PX },
  firstAid: { pos: new THREE.Vector3(-6.75, 1.45, 7.4), yaw: FACE_PX },
  helmetRack: { pos: new THREE.Vector3(-6.7, 1.2, 11.6), yaw: FACE_PX },
  toolRack: { pos: new THREE.Vector3(6.65, 0, 9.4), yaw: FACE_NX },
  generator: { pos: new THREE.Vector3(5.75, 0, 2.2), yaw: FACE_NX },
  fuelTank: { pos: new THREE.Vector3(5.85, 0, -2.6), yaw: FACE_NX },
  oreBin: { pos: new THREE.Vector3(4.2, 0, -6.4), yaw: FACE_NX },
  stretcher: { pos: new THREE.Vector3(6.7, 1.0, 6.4), yaw: FACE_NX },
  waterTank: { pos: new THREE.Vector3(-5.8, 0, -6.6), yaw: FACE_PX },
  explosives: { pos: new THREE.Vector3(-3.6, 0, -7.4), yaw: 0 },
  callPanel: { pos: new THREE.Vector3(2.25, 1.25, SHAFT_EDGE_Z + 0.12), yaw: 0 },
  /** seated eye at the computer */
  eye: new THREE.Vector3(-5.02, 1.22, 2.6),
};

export const SPAWN = { pos: new THREE.Vector3(0, 0.02, 42.6), yaw: Math.PI };
