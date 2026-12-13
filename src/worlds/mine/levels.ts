// What each level is made of: rock character, the SDF primitives (tunnels, rooms, alcoves, shaft, pillars),
// where every lamp / emergency light / beacon hangs (the baker and the live light pool share this list) and
// how the field is cut into chunks for meshing.
import * as THREE from "three";
import type { MineLevel } from "../../core/types";
import { CaveField, type ChunkSpec, type FieldDesc, type Lamp, type RockStyle } from "./cave";
import { ALCOVES, BULKHEAD, DESK, LEVEL_DEFS, LEVEL_Y, PORTAL, ROOM, ROOM_FRAME, SHAFT, SHAFT_EDGE_Z, SLAB_TOP, STATION, TUNNEL, type LevelDef } from "./layout";

// ---------------------------------------------------------------- rock character per level

export const STYLES: RockStyle[] = [
  // 0: portal + control room: weathered grey country rock
  { seed: 11, bulge: 0.3, bulgeFreq: 0.22, facetAmp: 0.17, facetCell: 1.15, flatten: 0.8, strata: 0, strataSpacing: 1, micro: 0.05, floorAmp: 0.05, wet: 0.45, stain: [1.12, 1.0, 0.86], stainAmt: 0.5 },
  // 1: Shallow Drift: foliated ochre schist, ledges every ~0.33 m, iron-oxide stains where water runs
  { seed: 23, bulge: 0.26, bulgeFreq: 0.24, facetAmp: 0.13, facetCell: 0.95, flatten: 0.42, strata: 0.075, strataSpacing: 0.34, micro: 0.04, floorAmp: 0.05, wet: 0.45, stain: [1.12, 1.0, 0.82], stainAmt: 0.45 },
  // 2: Quartz Drift: slate, thin cleavage plates, grey water stains
  { seed: 37, bulge: 0.28, bulgeFreq: 0.2, facetAmp: 0.16, facetCell: 1.05, flatten: 0.36, strata: 0.05, strataSpacing: 0.22, micro: 0.045, floorAmp: 0.05, wet: 0.6, stain: [0.86, 0.9, 0.96], stainAmt: 0.45 },
  // 3: Deep Reef: pale granite, big rounded blocks
  { seed: 41, bulge: 0.42, bulgeFreq: 0.17, facetAmp: 0.2, facetCell: 1.65, flatten: 1, strata: 0, strataSpacing: 1, micro: 0.035, floorAmp: 0.05, wet: 0.5, stain: [1.08, 1.08, 1.1], stainAmt: 0.5 },
  // 4: The Motherlode: the cavern, huge chunky walls
  { seed: 53, bulge: 0.42, bulgeFreq: 0.12, facetAmp: 0.42, facetCell: 1.5, flatten: 0.8, strata: 0, strataSpacing: 1, micro: 0.06, floorAmp: 0.06, wet: 0.4, stain: [1.15, 1.0, 0.8], stainAmt: 0.5 },
];

// ---------------------------------------------------------------- light colours (linear)

function kelvin(hex: string, mul = 1) {
  return new THREE.Color().setStyle(hex, THREE.SRGBColorSpace).multiplyScalar(mul);
}

export const LAMP_COLOR: Record<MineLevel, THREE.Color> = {
  0: kelvin("#ffd9b0"),
  1: kelvin("#ffd3a4"),
  2: kelvin("#fff0e0"),
  3: kelvin("#e9efff"),
  4: kelvin("#ffd2a2"),
};
export const EMERG_COLOR = kelvin("#ff2a14");
export const BEACON_COLOR = kelvin("#ffa412");

export type LampKind = "lantern" | "cage" | "flood" | "desk" | "screen" | "collar" | "shaft" | "string" | "fill";

export interface LampDef {
  id: number;
  level: MineLevel | "shaft";
  pos: THREE.Vector3;
  color: THREE.Color;
  intensity: number;
  range: number;
  kind: LampKind;
  /** baked into the rock vertex light (static, follows the power) */
  baked: boolean;
  /** depth whose excavation turns this lamp on (locked drifts stay dark) */
  drift?: number;
  /** arc length along the drift (lights come on in a wave after a blast) */
  s?: number;
  yaw?: number;
  /** beam direction for floods (baked as a cone) */
  dir?: THREE.Vector3;
}

export interface EmergDef {
  level: MineLevel;
  pos: THREE.Vector3;
  /** wall normal the fixture faces */
  yaw: number;
  drift?: number;
  /** on the rock (settle() moves it onto the actual wall); room fixtures are on the boarded walls */
  rock?: boolean;
}

export interface BeaconDef {
  level: MineLevel;
  pos: THREE.Vector3;
  drift?: number;
  /** what holds it up: sits on something (default), a bracket out of the wall (`from` = a point in the air in
   *  front of that wall), or its own pole from the floor */
  mount?: "sit" | "wall" | "pole";
  from?: THREE.Vector3;
  /** wall mounts: the wall's outward normal (set by settle) */
  normal?: THREE.Vector3;
}

export const LAMPS: LampDef[] = [];
export const EMERGS: EmergDef[] = [];
export const BEACONS: BeaconDef[] = [];

function lamp(d: Omit<LampDef, "id">) {
  LAMPS.push({ ...d, intensity: d.intensity * 1.05, id: LAMPS.length });
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
/** the station collar's yellow header (elevator.ts): top of it, above the level floor */
export const COLLAR_TOP = 3.65;

function placeLights() {
  // level 0: portal tunnel + control room (lanterns hang under the yellow frame beams)
  const c0 = LAMP_COLOR[0];
  for (const z of [40, 34, 28, 22, 16.5]) lamp({ level: 0, pos: V(-0.8, 2.29, z), color: c0, intensity: 10, range: 11, kind: "lantern", baked: true });
  const bulbY = ROOM_FRAME.beamY + 0.01 - 0.51;
  ROOM_FRAME.zs.forEach((z, i) => {
    if (z > ROOM.cz + ROOM.hz - 2) return;
    const xs = i % 2 ? [-4.3, 4.3] : [0];
    for (const x of xs) lamp({ level: 0, pos: V(x, bulbY, z), color: c0, intensity: x === 0 ? 22 : 26, range: 17, kind: "lantern", baked: true });
  });
  lamp({ level: 0, pos: V(0, 4.15, SHAFT.z + SHAFT.rock + 0.55), color: c0, intensity: 9, range: 10, kind: "collar", baked: true });
  lamp({ level: 0, pos: V(DESK.x - 0.35, 1.28, DESK.z - 0.66), color: kelvin("#ffc68a"), intensity: 1.4, range: 4, kind: "desk", baked: true });
  lamp({ level: 0, pos: V(DESK.x + 0.3, 1.12, DESK.z), color: kelvin("#7fd4ff"), intensity: 0.5, range: 3, kind: "screen", baked: false });
  const W = ROOM_FRAME.wallX;
  EMERGS.push({ level: 0, pos: V(0.95, BULKHEAD.lintelY + 0.55, BULKHEAD.z + 0.11), yaw: Math.PI }, { level: 0, pos: V(W - 0.05, 3.2, -1.4), yaw: -Math.PI / 2 }, { level: 0, pos: V(-(W - 0.05), 3.2, -4.6), yaw: Math.PI / 2 });
  // (the first one sits on the cable tray that runs along the right-hand columns, see control.ts)
  BEACONS.push({ level: 0, pos: V(ROOM_FRAME.colX - 0.29, 4.02, 7.1) }, { level: 0, pos: V(SHAFT.x - 1.7, COLLAR_TOP + 0.08, SHAFT_EDGE_Z + 0.08) });

  // shaft: caged bulbs every 10 m on the −X lining wall
  for (let y = 6; y > SHAFT.bottom + 4; y -= 10) lamp({ level: "shaft", pos: V(SHAFT.x - 1.5, y, SHAFT.z + 0.9), color: kelvin("#ffbf7a"), intensity: 5, range: 9, kind: "shaft", baked: true });

  for (const def of LEVEL_DEFS) {
    if (def.level === 0) continue;
    const d = def.level as 1 | 2 | 3 | 4;
    const y = def.y;
    const col = LAMP_COLOR[d];
    // station
    lamp({ level: d, pos: V(-1.9, y + 3.2, -6.4), color: col, intensity: 15, range: 11, kind: "cage", baked: true });
    lamp({ level: d, pos: V(1.9, y + 3.2, -2.8), color: col, intensity: 15, range: 11, kind: "cage", baked: true });
    lamp({ level: d, pos: V(0.6, y + 3.0, SHAFT.z + SHAFT.rock + 0.75), color: col, intensity: 9, range: 9, kind: "collar", baked: true });
    EMERGS.push({ level: d, pos: V(3.45, y + 2.6, -5.6), yaw: -Math.PI / 2, rock: true });
    BEACONS.push({ level: d, pos: V(SHAFT.x - 1.7, y + COLLAR_TOP + 0.08, SHAFT_EDGE_Z + 0.08) });
    const path = def.path;
    if (d < 4) {
      const kind: LampKind = d === 1 ? "lantern" : "cage";
      const hang = d === 1 ? 2.29 : 3.1;
      for (let s = 4.5; s < path.length - 1.5; s += 6.0) {
        const p = path.at(s), n = path.normal(s, -1);
        const off = d === 1 ? 0.8 : 0.35;
        lamp({ level: d, pos: V(p.x + n.x * off, y + hang, p.z + n.z * off), color: col, intensity: d === 1 ? 17 : 13, range: 12.5, kind, baked: true, drift: d, s });
      }
      for (let s0 = 10; s0 < path.length - 2; s0 += 16) {
        // never in a bay's opening (the wall isn't there)
        let s = s0;
        for (const f of def.faces) if (f.side === 1 && Math.abs(f.railS - s) < f.width / 2 + 1) s = f.railS + (s >= f.railS ? 1 : -1) * (f.width / 2 + 1.2);
        const p = path.at(s), n = path.normal(s, 1);
        EMERGS.push({ level: d, pos: V(p.x + n.x * 2.0, y + 2.45, p.z + n.z * 2.0), yaw: Math.atan2(-n.x, -n.z), drift: d, rock: true });
      }
      // on a bracket on the −side wall (settle() puts it on the rock)
      const pb = path.at(33), nb = path.normal(33, -1);
      BEACONS.push({ level: d, pos: V(pb.x + nb.x * 1.9, y + 2.85, pb.z + nb.z * 1.9), drift: d, mount: "wall", from: V(pb.x, y + 2.85, pb.z) });
    } else {
      const cav = def.cavern!;
      for (const s of [3.5, 9.5]) {
        const p = path.at(s);
        lamp({ level: d, pos: V(p.x, y + 3.15, p.z), color: col, intensity: 9, range: 11, kind: "cage", baked: true, drift: d, s });
      }
      // floods on stands around the cavern + a string of lanterns down its spine
      // floods on stands aimed into the chamber (kept clear of the pillars), cage lamps strung down the middle
      // (kept off the alcove axes at z 18/26/42/50 so they never stand in front of a machine)
      const floods: Array<[number, number]> = [[-9.5, 14], [9.5, 13.5], [-10.5, 35], [10.5, 30], [-7, 56], [9.6, 55], [0.8, 31.5]];
      for (const [x, z] of floods) {
        const aim = V(0 - x, -1.6, 33 - z).normalize();
        lamp({ level: d, pos: V(x, y + 3.6, z), color: col, intensity: 46, range: 26, kind: "flood", baked: true, drift: d, s: z, yaw: Math.atan2(-x, 33 - z), dir: aim });
      }
      // bounce light off the floor + walls: invisible, baked only, so the vault reads as a space
      for (const x of [-7, 0, 7]) for (const z of [15, 25, 35, 45, 54])
        lamp({ level: d, pos: V(x, y + 5.5, z), color: col, intensity: 14, range: 20, kind: "fill", baked: true, drift: d, s: z });
      for (let z = 14; z <= 54; z += 6.5) for (const x of [-3.2, 3.2]) lamp({ level: d, pos: V(x + (z % 13 ? 0.5 : -0.5), y + 4.6, z), color: col, intensity: 15, range: 15, kind: "cage", baked: true, drift: d, s: z });
      // (on the walls between the bays: z 42 and 44 were in the openings of faces 3 and 4)
      for (const [x, z] of [[-11.8, 20], [11.8, 34], [-11.8, 38]] as Array<[number, number]>) EMERGS.push({ level: d, pos: V(x, y + 2.6, z), yaw: Math.atan2(-x, 0), drift: d, rock: true });
      BEACONS.push({ level: d, pos: V(0, y + 3.6, 33.5), drift: d, mount: "pole" });
      void cav;
    }
    // one lamp inside every alcove, near the roof toward the mouth
    for (const f of def.faces) {
      for (const k of d === 4 ? [-3.4, 1.8] : [-2.6, 1.6]) {
        const p = f.anchor.clone().addScaledVector(f.dir, k);
        lamp({ level: d, pos: V(p.x, y + (d === 4 ? 5.1 : 3.3), p.z), color: col, intensity: d === 4 ? 22 : d === 1 ? 18 : 14, range: d === 4 ? 15 : 11, kind: "cage", baked: true, drift: d, s: f.railS });
      }
    }
  }
}
placeLights();

// ---------------------------------------------------------------- lighting upgrades (LIGHTING in catalog.ts)

/** tier 1 string lights (warm tungsten), tier 2 work floods (neutral halogen), tier 3 LED high-bays (cold white) */
export const TIER_COLOR: Record<1 | 2 | 3, THREE.Color> = { 1: kelvin("#ffc68c"), 2: kelvin("#fff0dc"), 3: kelvin("#eaf2ff") };

export interface TierLampDef {
  tier: 1 | 2 | 3;
  level: MineLevel;
  /** emitter: the bulb, the flood head, the LED lens */
  pos: THREE.Vector3;
  intensity: number;
  range: number;
  /** beam direction (floods aim at the work, high-bays point down) */
  dir?: THREE.Vector3;
  /** cosine of the beam's half angle (baked cone) */
  cos?: number;
  drift?: number;
  /** floods: where the tripod stands; high-bays: where the rod meets the rock */
  base?: THREE.Vector3;
  yaw?: number;
}

/** a string-light run: the cable's attachment points (bulbs hang under each) */
export interface StringRun {
  level: MineLevel;
  drift?: number;
  pts: THREE.Vector3[];
  /** per point: the height of whatever it's hung from (rock, a cap, a beam): a hanger wire goes up to it */
  mounts?: number[];
}

export const TIER_LAMPS: TierLampDef[] = [];
export const STRING_RUNS: StringRun[] = [];
/** how far a string bulb hangs under its cable */
export const STRING_DROP = 0.13;

function stringRun(level: MineLevel, pts: THREE.Vector3[], drift?: number, intensity = 3.4, range = 7.5) {
  STRING_RUNS.push({ level, drift, pts });
  for (const p of pts) TIER_LAMPS.push({ tier: 1, level, pos: p.clone().add(V(0, -STRING_DROP, 0)), intensity, range, drift });
}

function flood(level: MineLevel, base: THREE.Vector3, target: THREE.Vector3, drift?: number, intensity = 46, range = 19) {
  const head = base.clone().add(V(0, 2.0, 0));
  const dir = target.clone().sub(head).normalize();
  TIER_LAMPS.push({ tier: 2, level, pos: head, base: base.clone(), intensity, range, dir, cos: Math.cos(0.62), drift, yaw: Math.atan2(target.x - base.x, target.z - base.z) });
}

function led(level: MineLevel, lens: THREE.Vector3, ceiling: number, drift?: number, intensity = 25, range = 16) {
  TIER_LAMPS.push({ tier: 3, level, pos: lens.clone(), base: V(lens.x, ceiling, lens.z), intensity, range, dir: V(0, -1, 0), cos: Math.cos(1.05), drift });
}

function placeTiers() {
  // ---- level 0
  {
    const pts: THREE.Vector3[] = [];
    for (let z = PORTAL.mouthZ - 1.5; z > ROOM.cz + ROOM.hz + 0.5; z -= 2.5) pts.push(V(0.62, 2.74, z));
    stringRun(0, pts);
    // a loop around the control room just under the beams, plus a run down the middle
    // (the long sides run under the outermost roof timbers, the ends along the first and last frame beams:
    // the cable is clipped to them, see roomCeiling)
    const xL = ROOM_FRAME.colX - 0.4, zN = ROOM_FRAME.zs[0], zF = ROOM_FRAME.zs[ROOM_FRAME.zs.length - 1], yC = ROOM_FRAME.beamY - 0.12;
    const loop: THREE.Vector3[] = [];
    for (let z = zN; z >= zF; z -= 2.4) loop.push(V(-xL, yC, z));
    for (let x = -xL + 2.4; x <= xL - 1; x += 2.4) loop.push(V(x, yC, zF));
    for (let z = zF; z <= zN; z += 2.4) loop.push(V(xL, yC, z));
    for (let x = xL - 2.4; x >= -xL + 1; x -= 2.4) loop.push(V(x, yC, zN));
    loop.push(loop[0].clone());
    stringRun(0, loop);
    const mid: THREE.Vector3[] = [];
    for (let z = zN; z >= zF; z -= 2.4) mid.push(V(1.55, yC, z));
    stringRun(0, mid);
    // (the room's tripods stand on the slab)
    flood(0, V(-5.6, SLAB_TOP, -6.0), V(0, 1.4, SHAFT_EDGE_Z), undefined, 40);
    flood(0, V(4.2, SLAB_TOP, 10.4), V(ROOM_FRAME.wallX - 1, 1.0, 3.0), undefined, 40);
    flood(0, V(-4.6, SLAB_TOP, 9.6), V(DESK.x, 1.0, DESK.z + 1), undefined, 34);
    for (let z = PORTAL.mouthZ - 3; z > ROOM.cz + ROOM.hz; z -= 6) led(0, V(0, 2.64, z), 3.1, undefined, 22, 13);
    // high-bays on rods from the roof timbers
    for (const x of [-4.75, -0.25, 4.25]) for (const z of [11.4, 5.0, -1.4, -4.6]) led(0, V(x, 4.75, z), ROOM.height - 0.6, undefined, 30, 18);
  }
  // ---- drifts
  for (const def of LEVEL_DEFS) {
    if (def.level === 0) continue;
    const d = def.level as 1 | 2 | 3 | 4;
    const y = def.y;
    const path = def.path;
    const cableY = d === 1 ? 2.74 : d === 2 ? 3.25 : 3.35;
    const ledY = d === 1 ? 2.64 : d === 2 ? 3.2 : 3.3;
    const crown = d === 1 ? 3.12 : 3.72;
    // the station: a run around it + a flood on the gate + two high-bays
    {
      const sx = STATION.hx - 0.75;
      const pts: THREE.Vector3[] = [];
      for (let z = STATION.cz - STATION.hz + 1.2; z <= STATION.cz + STATION.hz - 0.8; z += 2.3) pts.push(V(-sx, y + 3.35, z));
      const back: THREE.Vector3[] = [];
      for (let z = STATION.cz + STATION.hz - 0.8; z >= STATION.cz - STATION.hz + 1.2; z -= 2.3) back.push(V(sx, y + 3.35, z));
      stringRun(d, pts);
      stringRun(d, back);
      flood(d, V(-2.7, y, -1.8), V(0, y + 1.3, SHAFT_EDGE_Z), undefined, 40);
      for (const x of [-1.6, 1.6]) led(d, V(x, y + 3.55, STATION.cz), y + STATION.height - 0.2, undefined, 30, 14);
    }
    // the drift: a cable down the −side, bulbs every 2.6 m; high-bays along the crown every 5.5 m
    const end = def.cavern ? 11.5 : path.length - 2;
    const pts: THREE.Vector3[] = [];
    for (let s = 1.0; s <= end; s += 2.6) {
      const p = path.at(s), n = path.normal(s, -1);
      pts.push(V(p.x + n.x * 0.55, y + cableY, p.z + n.z * 0.55));
    }
    stringRun(d, pts, d);
    for (let s = 3.5; s <= end; s += 5.5) {
      const p = path.at(s);
      led(d, V(p.x, y + ledY, p.z), y + crown, d);
    }
    if (def.cavern) {
      const c = def.cavern;
      const spine: THREE.Vector3[] = [];
      for (let z = 12.5; z <= c.cz + c.hz - 2; z += 2.6) spine.push(V(-1.4, y + 4.6, z));
      stringRun(d, spine, d, 4.2, 9);
      for (const x of [-7, 0, 7]) for (const z of [16, 26, 36, 46, 54]) led(d, V(x, y + 7.2, z), y + c.height - 0.4, d, 60, 24);
    }
    // work faces: a tripod flood at the mouth aimed at the work, a high-bay over the machine
    for (const f of def.faces) {
      const big = d === 4;
      const base = f.mouth.clone().addScaledVector(f.along, f.width / 2 - (big ? 1.2 : 0.75)).addScaledVector(f.dir, big ? 1.4 : 0.9).setY(y);
      const target = f.anchor.clone().addScaledVector(f.dir, big ? 3 : 2).setY(y + 1.2);
      flood(d, base, target, d, big ? 62 : 44, big ? 24 : 19);
      const over = f.anchor.clone().addScaledVector(f.dir, big ? 0.5 : 0.8);
      led(d, V(over.x, y + (big ? 5.55 : 3.9), over.z), y + (big ? 6.4 : 4.45), d, big ? 46 : 32, big ? 20 : 15);
    }
  }
}
placeTiers();

export function bakeLamps(): { lamps: Lamp[]; emerg: Lamp[]; tiers: Lamp[][] } {
  const lamps: Lamp[] = LAMPS.filter((l) => l.baked).map((l) => ({
    x: l.pos.x, y: l.pos.y, z: l.pos.z, r: l.color.r * l.intensity, g: l.color.g * l.intensity, b: l.color.b * l.intensity, range: l.range,
    ...(l.dir ? { dx: l.dir.x, dy: l.dir.y, dz: l.dir.z, cos: Math.cos(0.75) } : {}),
  }));
  const emerg: Lamp[] = EMERGS.map((e) => ({ x: e.pos.x, y: e.pos.y, z: e.pos.z, r: EMERG_INTENSITY, g: 0, b: 0, range: 9 }));
  const tiers: Lamp[][] = [1, 2, 3].map((t) =>
    TIER_LAMPS.filter((l) => l.tier === t).map((l) => ({
      x: l.pos.x, y: l.pos.y, z: l.pos.z, r: l.intensity, g: 0, b: 0, range: l.range,
      ...(l.dir && l.cos !== undefined ? { dx: l.dir.x, dy: l.dir.y, dz: l.dir.z, cos: l.cos } : {}),
    })),
  );
  return { lamps, emerg, tiers };
}

export const EMERG_INTENSITY = 11;

// ---------------------------------------------------------------- the field

export function buildFieldDesc(): FieldDesc {
  const f = new CaveField(() => ({ style: STYLES[0], floor: 0 }));
  // the shaft: one tall box through every level (+ a sump below the bottom station)
  f.box(SHAFT.x - SHAFT.rock, SHAFT.bottom, SHAFT.z - SHAFT.rock, SHAFT.x + SHAFT.rock, SHAFT.top, SHAFT.z + SHAFT.rock, 0.08);
  // level 0
  f.seg(0, PORTAL.outerZ + 1, 0, ROOM.cz + ROOM.hz - 0.5, 0, TUNNEL.w, TUNNEL.h, 1.55, 0.25, 0.85);
  f.outside(PORTAL.mouthZ, 0, -40, 40, 30);
  f.room(ROOM.cx, ROOM.cz, 0, ROOM.hx, ROOM.hz, 0, ROOM.height, 2.6, 1.4, 0.3, 0.5);
  for (const def of LEVEL_DEFS) {
    if (def.level === 0) continue;
    addDriftLevel(f, def);
  }
  return { seed: 7, styles: STYLES, floors: [0, LEVEL_Y[1], LEVEL_Y[2], LEVEL_Y[3], LEVEL_Y[4]], prims: f.prims };
}

function addDriftLevel(f: CaveField, def: LevelDef) {
  const y = def.y;
  f.room(0, STATION.cz, 0, STATION.hx, STATION.hz, y, STATION.height, 1.6, 0.9, 0.25, 0.55);
  const path = def.path;
  const step = 2;
  const end = def.cavern ? 12 : path.length;
  let prev = path.at(0);
  for (let s = step; s <= end + 0.01; s += step) {
    const p = path.at(Math.min(s, end));
    f.seg(prev.x, prev.z, p.x, p.z, y, TUNNEL.w, TUNNEL.h, 1.55, 0.25, 1);
    prev = p;
  }
  if (def.cavern) {
    const c = def.cavern;
    f.room(c.cx, c.cz, 0, c.hx, c.hz, y, c.height, 6.5, 4, 0.5, 1.7);
    for (const pl of def.pillars) f.pillar(pl.x, pl.z, pl.r, y - 1, y + c.height + 2);
  }
  for (const face of def.faces) {
    const big = def.level === 4;
    const A = big ? ALCOVES.big : ALCOVES.std;
    // from slightly inside the drift / cavern to the rock face
    const inner = big ? -(face.anchor.distanceTo(face.mouth) + 0.9) : -(A.d / 2 + 1.2);
    const outer = big ? A.d - face.anchor.distanceTo(face.mouth) + 0.2 : A.d / 2;
    const mid = (inner + outer) / 2;
    const hz = (outer - inner) / 2;
    const cx = face.anchor.x + face.dir.x * mid, cz = face.anchor.z + face.dir.z * mid;
    f.room(cx, cz, face.yaw, A.w / 2, hz, y, A.h, big ? 2.6 : 1.8, big ? 1.2 : 0.9, 0.3, big ? 1.1 : 0.9);
  }
}

// ---------------------------------------------------------------- chunks

export const CELL = 0.3;

export interface ChunkJob {
  /** which group the mesh belongs to */
  group: MineLevel | "shaft";
  spec: ChunkSpec;
}

export function chunkJobs(): ChunkJob[] {
  const jobs: ChunkJob[] = [];
  const S = SHAFT;
  const col = (y0: number, y1: number): ChunkJob => ({ group: "shaft", spec: { min: [S.x - 3, y0, S.z - 3], max: [S.x + 3, y1, S.z + 2.6], h: CELL } });
  // level bands (y) — chunk boundaries sit in solid rock except where the shaft crosses them
  const band: Record<MineLevel, [number, number]> = { 0: [-2.1, 11.1], 1: [-21.6, -14.1], 2: [-41.6, -34.1], 3: [-61.6, -54.1], 4: [-81.6, -64.2] };
  jobs.push({ group: 0, spec: { min: [-11.5, band[0][0], -13.8], max: [11.5, band[0][1], 18], h: CELL } });
  jobs.push({ group: 0, spec: { min: [-11.5, band[0][0], 18], max: [11.5, band[0][1], 50.6], h: CELL } });
  for (const def of LEVEL_DEFS) {
    if (def.level === 0) continue;
    const box = new THREE.Box3();
    for (const p of def.path.pts) box.expandByPoint(p);
    for (const fc of def.faces) {
      const far = fc.anchor.clone().addScaledVector(fc.dir, (def.level === 4 ? ALCOVES.big.d : ALCOVES.std.d) / 2 + 1);
      box.expandByPoint(far);
      box.expandByPoint(fc.anchor.clone().addScaledVector(fc.along, 6));
      box.expandByPoint(fc.anchor.clone().addScaledVector(fc.along, -6));
    }
    if (def.cavern) box.expandByPoint(V(def.cavern.hx + 2, def.y, def.cavern.cz + def.cavern.hz + 2)).expandByPoint(V(-def.cavern.hx - 2, def.y, def.cavern.cz - def.cavern.hz));
    const x0 = Math.min(box.min.x - 4, -5), x1 = Math.max(box.max.x + 4, 5);
    const z0 = -13.8, z1 = box.max.z + 4;
    const [y0, y1] = band[def.level];
    const zm = def.level === 4 ? 30 : 30;
    jobs.push({ group: def.level, spec: { min: [x0, y0, z0], max: [x1, y1, zm], h: CELL } });
    jobs.push({ group: def.level, spec: { min: [x0, y0, zm], max: [x1, y1, z1], h: CELL } });
  }
  // the shaft between bands, and the sump under the bottom station
  jobs.push(col(band[1][1], band[0][0]));
  jobs.push(col(band[2][1], band[1][0]));
  jobs.push(col(band[3][1], band[2][0]));
  jobs.push(col(band[4][1], band[3][0]));
  jobs.push(col(SHAFT.bottom - 1.5, band[4][0]));
  return jobs;
}

// ---------------------------------------------------------------- fixtures meet what holds them up

/**
 * The underside of the man-made roof over (x, z) on a level, if there is one: the control room's yellow frame
 * beams and roof timbers, the timber sets' caps and lagging in the adit tunnel and on the Shallow Drift.
 * (Steel-arch and bolted drifts hang things from the rock.)
 */
function structureCeiling(level: MineLevel, x: number, z: number): number | null {
  const y0 = LEVEL_Y[level];
  if (level === 0) {
    const zTop = Math.max(...ROOM_FRAME.zs), zBot = Math.min(...ROOM_FRAME.zs);
    if (Math.abs(x) <= ROOM_FRAME.colX + 0.1 && z >= zBot - 0.2 && z <= zTop + 0.2) {
      for (const fz of ROOM_FRAME.zs) if (Math.abs(z - fz) < 0.13) return ROOM_FRAME.beamY + 0.12 - 0.11;
      return ROOM_FRAME.beamY + 0.32 - 0.08;
    }
    if (Math.abs(x) < 2.0 && z > ROOM.cz + ROOM.hz + 0.6 && z < PORTAL.mouthZ - 0.6) return 3.1;
    return null;
  }
  if (level === 1) {
    const def = LEVEL_DEFS[1];
    // nearest point on the drift: timbered between the station and the end, except at the bay mouths
    let best = 1e9, bs = 0;
    for (let s = 0; s <= def.path.length; s += 0.25) {
      const p = def.path.at(s);
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < best) {
        best = d;
        bs = s;
      }
    }
    const near = def.faces.some((f) => Math.abs(f.railS - bs) < f.width / 2 + 0.4);
    if (Math.sqrt(best) < 2.0 && bs > 1.2 && bs < def.path.length - 1.2 && !near) return y0 + 3.1;
  }
  return null;
}

let FIELD: CaveField | null = null;
function field(): CaveField {
  FIELD ??= buildFieldShared();
  return FIELD;
}
function buildFieldShared(): CaveField {
  const desc = buildFieldDesc();
  const at = desc.styles.map((style, i) => ({ style, floor: desc.floors[i] }));
  const f = new CaveField((y) => at[y > -10 ? 0 : y > -30 ? 1 : y > -50 ? 2 : y > -70 ? 3 : 4], desc.seed);
  f.prims.push(...desc.prims);
  return f;
}

/** height of the first thing above (x, y, z) a fixture can hang from: a roof structure or the rock */
export function mountAbove(level: MineLevel, x: number, y: number, z: number): number {
  const st = structureCeiling(level, x, z);
  const hit = field().surfaceAlong(x, y, z, 0, 1, 0, 12);
  const rock = hit ? hit.p.y : y + 12;
  return st !== null && st > y - 0.02 ? Math.min(st, rock) : rock;
}

/** where a horizontal line from `from` along `dir` meets the rock, and the wall's outward normal there */
function wallHit(from: THREE.Vector3, dir: THREE.Vector3, max = 6): { p: THREE.Vector3; n: THREE.Vector3 } | null {
  const hit = field().surfaceAlong(from.x, from.y, from.z, dir.x, dir.y, dir.z, max);
  if (!hit) return null;
  const n = hit.n.clone().setY(0);
  if (n.lengthSq() < 1e-4) n.copy(dir).negate();
  return { p: hit.p, n: n.normalize() };
}

function settle() {
  // emergency lights on rock: flat on the actual wall (they sat up to 2 m off it, or in a bay's opening)
  for (const e of EMERGS) {
    if (!e.rock) continue;
    const out = V(Math.sin(e.yaw), 0, Math.cos(e.yaw));
    const from = e.pos.clone().addScaledVector(out, 2.2);
    const w = wallHit(from, out.clone().negate(), 8);
    if (!w) continue;
    e.pos.copy(w.p).addScaledVector(w.n, 0.05);
    e.yaw = Math.atan2(w.n.x, w.n.z);
  }
  for (const b of BEACONS) {
    if (b.mount !== "wall" || !b.from) continue;
    const dir = b.pos.clone().sub(b.from).setY(0).normalize();
    const w = wallHit(b.from, dir, 6);
    if (!w) continue;
    // the dome sits on a bracket 0.22 m out from the rock
    b.pos.copy(w.p).addScaledVector(w.n, 0.22);
    b.normal = w.n;
  }
  // string lights: every attachment point gets the height of what it's hung from
  for (const run of STRING_RUNS) run.mounts = run.pts.map((p) => mountAbove(run.level, p.x, p.y, p.z));
  // LED high-bays: the rod goes up to the rock / the roof timber over it (they used to end in mid-air)
  for (const t of TIER_LAMPS) {
    if (t.tier !== 3 || !t.base) continue;
    t.base.y = mountAbove(t.level, t.pos.x, t.pos.y + 0.25, t.pos.z) + 0.04;
  }
}
settle();
