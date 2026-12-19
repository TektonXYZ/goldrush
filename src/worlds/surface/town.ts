// The town on the valley floor: depot + platform with the train standing at it, Main Street (Land Office,
// Assay Office, General Store, Saloon) with boardwalks, lamps, wagons and barrels, the gas station with its
// price board, the leaderboard monument in the square (topped by the developer's statue: statue.ts), the water
// tower, the windmill, and the railway out through the pass with telegraph poles. Static meshes are merged per
// material (a handful of draw calls).
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Physics } from "../../core/physics";
import type { LeaderRow } from "../../../shared/types";
import { TOWN } from "../../../shared/town";
import type { GasBoard, Interactable, SurfaceWorld, WorldContext } from "../../core/types";
import { patchTree, type AtmoUniforms } from "./atmosphere";
import { RAIL, SQUARE_R } from "./layout";
import { canvasTexture, paintGasBoard, paintLeaderboard } from "./signs";
import { createDevStatue } from "./statue";
import { raceView } from "../../race/view";
import type { TerrainField } from "./terrain";

export interface TownSystem {
  group: THREE.Group;
  /** world positions of every lamp bulb (street lamps) for the dynamic light pool */
  lamps: THREE.Vector3[];
  /** render meshes used as collision (buildings, platform, track) */
  colliders: THREE.Object3D;
  spawn: { pos: THREE.Vector3; yaw: number };
  setGas(g: GasBoard): void;
  setLeaders(rows: LeaderRow[]): void;
  update(dt: number, t: number): void;
  dispose(): void;
  stats: { meshes: number; tris: number };
  /** dev: every placed prop (world transform kept) + how far the ground under it varied, for placement checks */
  debug: { props: Array<{ ref: string; obj: THREE.Object3D }>; decks: THREE.Object3D[] };
  /** where the town's sound sources sit (soundscape.ts): the windmill head, the locomotive at the platform */
  sounds: { windmill: THREE.Vector3 | null; loco: THREE.Vector3 | null };
}

interface Placed {
  ref: string;
  x: number;
  z: number;
  yaw: number;
  y?: number;
  /** stretch along local x (boardwalks sized to their gap) */
  sx?: number;
}

/**
 * How a prop meets what is under it.
 *   rest: upright, its base on the HIGHEST support under its feet (barrels, benches: nothing sinks into a porch)
 *   post: upright, its base on the LOWEST ground under its feet (lamps, poles, trestles: legs reach the ground,
 *         the uphill side is buried a little, never a floating foot)
 *   tilt: follows the slope under its contact points (wagons: all four wheels on the ground)
 */
type Sit = "rest" | "post" | "tilt";
const SIT: Record<string, Sit> = {
  wagon: "tilt",
  street_lamp: "post",
  telegraph_pole: "post",
  hitching_post: "post",
  water_tower: "post",
  windmill: "post",
};

/** the rectangle (model-local x/z) of the vertices a model stands on: within 6 cm of its lowest point */
function contactRect(o: THREE.Object3D): { x0: number; x1: number; z0: number; z1: number } {
  o.position.set(0, 0, 0);
  o.rotation.set(0, 0, 0);
  o.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  let minY = Infinity;
  const meshes: THREE.Mesh[] = [];
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh && m.geometry?.attributes?.position) meshes.push(m);
  });
  for (const m of meshes) {
    const p = m.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) minY = Math.min(minY, v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld).y);
  }
  const r = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const m of meshes) {
    const p = m.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
      if (v.y > minY + 0.06) continue;
      r.x0 = Math.min(r.x0, v.x);
      r.x1 = Math.max(r.x1, v.x);
      r.z0 = Math.min(r.z0, v.z);
      r.z1 = Math.max(r.z1, v.z);
    }
  }
  if (!Number.isFinite(r.x0)) return { x0: -0.1, x1: 0.1, z0: -0.1, z1: 0.1 };
  return r;
}

/** merge every static mesh under `roots` into one mesh per material (world transforms baked) */
function mergeByMaterial(roots: THREE.Object3D[], skip: (o: THREE.Object3D) => boolean): THREE.Mesh[] {
  const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const root of roots) {
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry || skip(m)) return;
      let p: THREE.Object3D | null = m;
      while (p) {
        if (skip(p)) return;
        p = p.parent;
      }
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const base = m.geometry;
      if (mats.length > 1 && base.groups.length) {
        for (const grp of base.groups) {
          const g = base.clone();
          if (g.index) g.setIndex(new THREE.BufferAttribute(g.index.array.slice(grp.start, grp.start + grp.count), 1));
          g.clearGroups();
          g.applyMatrix4(m.matrixWorld);
          const mat = mats[grp.materialIndex ?? 0];
          if (!groups.has(mat)) groups.set(mat, []);
          groups.get(mat)!.push(g);
        }
      } else {
        const g = base.clone();
        g.applyMatrix4(m.matrixWorld);
        if (!groups.has(mats[0])) groups.set(mats[0], []);
        groups.get(mats[0])!.push(g);
      }
    });
  }
  const out: THREE.Mesh[] = [];
  for (const [mat, list] of groups) {
    const norm = unify(list);
    const merged = norm.length === 1 ? norm[0] : mergeGeometries(norm, false);
    if (!merged) continue;
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = !/^(emit_|glass|label_glass)/.test(mat.name);
    mesh.receiveShadow = true;
    mesh.name = `town_${mat.name}`;
    out.push(mesh);
  }
  return out;
}

/** same attribute set, float32, indexed: so geometries from different exports merge */
function unify(list: THREE.BufferGeometry[]): THREE.BufferGeometry[] {
  const names = new Set<string>();
  for (const g of list) for (const n of Object.keys(g.attributes)) names.add(n);
  for (const n of [...names]) if (!list.every((g) => g.attributes[n]) && n !== "color") names.delete(n);
  return list.map((g0) => {
    const g = new THREE.BufferGeometry();
    const count = g0.attributes.position.count;
    for (const n of names) {
      const a = g0.attributes[n] as THREE.BufferAttribute | undefined;
      const size = a?.itemSize ?? (list.find((x) => x.attributes[n])!.attributes[n].itemSize);
      const f = new Float32Array(count * size);
      if (a) for (let i = 0; i < count; i++) for (let c = 0; c < size; c++) f[i * size + c] = a.getComponent(i, c);
      else f.fill(1);
      g.setAttribute(n, new THREE.BufferAttribute(f, size));
    }
    if (g0.index) g.setIndex(new THREE.BufferAttribute(new Uint32Array(g0.index.array), 1));
    else {
      const idx = new Uint32Array(count);
      for (let i = 0; i < count; i++) idx[i] = i;
      g.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    return g;
  });
}

/**
 * A named child inside a cloned node. GLTFLoader makes node names unique per file, so a name that repeats
 * across nodes (board_face, board, door, bulb...) comes back as "board_face_1" etc. on all but the first.
 */
function child(root: THREE.Object3D, base: string): THREE.Object3D | undefined {
  const re = new RegExp(`^${base}(_\\d+)?$`);
  let found: THREE.Object3D | undefined;
  root.traverse((o) => {
    if (!found && re.test(o.name)) found = o;
  });
  return found;
}

export async function createTown(
  ctx: WorldContext,
  atmo: AtmoUniforms,
  field: TerrainField,
  interactables: Interactable[],
  getOn: () => SurfaceWorld["on"],
  init: { gas: GasBoard; leaders: LeaderRow[] },
): Promise<TownSystem> {
  const group = new THREE.Group();
  group.name = "town";
  const load = (ref: string) => ctx.assets.model(`town.glb#${ref}`);
  const place = (o: THREE.Object3D, x: number, y: number, z: number, yaw: number) => {
    o.position.set(x, y, z);
    o.rotation.set(0, yaw, 0);
    o.updateMatrixWorld(true);
    return o;
  };
  const ground = (x: number, z: number) => field.height(x, z);

  // ---------------- the depot: line its "track" empty up with the rails (track runs along the model's X)
  const depot = await load("depot");
  const depotZ = TOWN.depot.z;
  place(depot, TOWN.depot.x, 0, depotZ, TOWN.depot.yaw);
  // spawn on the platform by the waiting-room door (the depot's own `spawn` empty), facing east
  const spawn = { pos: new THREE.Vector3(TOWN.spawn.x, TOWN.spawn.y, TOWN.spawn.z), yaw: TOWN.spawn.yaw };
  const spawnE = child(depot, "spawn");
  if (spawnE) spawnE.getWorldPosition(spawn.pos);

  // ---------------- Main Street + square buildings
  const buildings: Array<[string, { x: number; z: number; yaw: number }]> = [
    ["land_office", TOWN.landOffice], ["assay_office", TOWN.assayOffice], ["general_store", TOWN.generalStore], ["saloon", TOWN.saloon],
    ["gas_station", TOWN.gasStation], ["monument", TOWN.monument],
  ];
  const placed: THREE.Object3D[] = [depot];
  const byName = new Map<string, THREE.Object3D>();
  byName.set("depot", depot);
  await Promise.all(
    buildings.map(async ([id, s]) => {
      const o = await load(id);
      place(o, s.x, 0, s.z, s.yaw);
      placed.push(o);
      byName.set(id, o);
    }),
  );

  // ---------------- what props stand on: the porches, the depot platform, the pads (+ the boardwalks, below)
  const bldPhys = new Physics();
  for (const o of placed) bldPhys.add(o);
  bldPhys.build();
  const bwPhys = new Physics();
  /** a deck under (x, z) up to 0.85 m above the terrain (never a roof or a railing), or null */
  const deckAt = (phys: Physics, x: number, z: number, g: number) => {
    const d = phys.groundAt(x, z, g + 0.85);
    return d !== null && d > g + 0.03 ? d : null;
  };
  /** the top of whatever is under (x, z): terrain, a porch, the platform or a boardwalk */
  const support = (x: number, z: number) => {
    const g = ground(x, z);
    return Math.max(g, deckAt(bldPhys, x, z, g) ?? g, deckAt(bwPhys, x, z, g) ?? g);
  };

  // ---------------- props
  const props: Placed[] = [];
  // boardwalks: fill the gaps between the Main Street porches exactly (no seams, no overlapping decks) and run
  // a little past the ends. The porch spans are measured on the models, so rebuilt fronts still line up.
  const porchSpan = (s: { x: number; z: number; yaw: number }): [number, number] | null => {
    const zMid = s.z + Math.cos(s.yaw) * 5.2;
    const on = (x: number) => (deckAt(bldPhys, x, zMid, ground(x, zMid)) ?? 0) > 0.3;
    if (!on(s.x) && !on(s.x + 2) && !on(s.x - 2)) return null;
    const run = (dir: number) => {
      let x = s.x, last = s.x, miss = 0;
      for (let i = 0; i < 170 && miss < 5; i++) {
        x += dir * 0.1;
        if (on(x)) {
          last = x;
          miss = 0;
        } else miss++;
      }
      return last + dir * 0.05;
    };
    return [run(-1), run(1)];
  };
  const fill = (a: number, b: number, z: number, yaw: number) => {
    const len = b - a;
    if (len < 0.3) return;
    const n = Math.max(1, Math.round(len / 4));
    for (let k = 0; k < n; k++) props.push({ ref: "boardwalk_4m", x: a + (len / n) * (k + 0.5), z, yaw, sx: len / n / 4 });
  };
  const span = (s: { x: number; z: number; yaw: number }, half: number) => porchSpan(s) ?? [s.x - half, s.x + half];
  const loP = span(TOWN.landOffice, 5.5), asP = span(TOWN.assayOffice, 4.65), gsP = span(TOWN.generalStore, 7), saP = span(TOWN.saloon, 6.5);
  const bwN = TOWN.landOffice.z + 5.5, bwS = TOWN.generalStore.z - 5.5;
  fill(loP[0] - 4, loP[0], bwN, 0);
  fill(loP[1], asP[0], bwN, 0);
  fill(asP[1], asP[1] + 8, bwN, 0);
  fill(gsP[0] - 4, gsP[0], bwS, Math.PI);
  fill(gsP[1], saP[0], bwS, Math.PI);
  fill(saP[1], saP[1] + 4, bwS, Math.PI);
  // street lamps in pairs across the street, in front of the boardwalks between the fronts (never a door);
  // the square's ring carries the rhythm on at the east end
  const lampZ = 8.7;
  for (const x of [Math.min(loP[0], gsP[0]) - 2, ((loP[1] + asP[0]) / 2 + (gsP[1] + saP[0]) / 2) / 2]) {
    props.push({ ref: "street_lamp", x, z: -lampZ, yaw: 0 }, { ref: "street_lamp", x, z: lampZ, yaw: Math.PI });
  }
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
    props.push({ ref: "street_lamp", x: Math.cos(a) * (SQUARE_R - 3), z: Math.sin(a) * (SQUARE_R - 3), yaw: Math.atan2(-Math.cos(a), -Math.sin(a)) });
  }
  // the square: benches facing the monument
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    props.push({ ref: "bench", x: Math.cos(a) * 8.4, z: Math.sin(a) * 8.4, yaw: Math.atan2(-Math.cos(a), -Math.sin(a)) });
  }
  // GoldRush Downs: the race screen stands in the lot beside the Saloon, looking up Main Street, two benches facing it
  const scr = { x: TOWN.saloon.x + 11.5, z: TOWN.saloon.z + 2, yaw: -2.79 };
  const scrF = { x: Math.sin(scr.yaw), z: Math.cos(scr.yaw) }, scrR = { x: Math.cos(scr.yaw), z: -Math.sin(scr.yaw) };
  for (const k of [-1.15, 1.15]) {
    props.push({ ref: "bench", x: scr.x + scrF.x * 5 + scrR.x * k, z: scr.z + scrF.z * 5 + scrR.z * k, yaw: scr.yaw + Math.PI });
  }
  props.push(
    // hitching posts by the saloon doors, the store and the land office
    { ref: "hitching_post", x: -29.5, z: 7.6, yaw: 0 }, { ref: "hitching_post", x: -22.8, z: 7.6, yaw: 0 }, { ref: "hitching_post", x: -46, z: 7.6, yaw: 0 },
    { ref: "hitching_post", x: -41, z: -7.6, yaw: 0 },
    // wagons parked along the kerbs (tongues pointing along the street), in the depot yard, beside the fuel pad
    { ref: "wagon", x: -41, z: 5.0, yaw: Math.PI / 2 - 0.04 }, { ref: "wagon", x: -15, z: -5.2, yaw: -Math.PI / 2 + 0.03 },
    { ref: "wagon", x: -64, z: 16.5, yaw: 2.4 }, { ref: "wagon", x: 19.75, z: -33.4, yaw: -Math.PI / 4 },
    // barrels: on the boardwalks at the ends of the porch lines (the shops dress their own porches), at the
    // end of the platform under the canopy (clear of the spawn and the waiting-room door), on the fuel pad
    { ref: "barrels", x: gsP[0] - 2.3, z: bwS + 0.75, yaw: Math.PI / 2 + 0.12 }, { ref: "barrels", x: loP[0] - 2.2, z: bwN - 0.75, yaw: Math.PI / 2 - 0.1 },
    { ref: "barrels", x: asP[1] + 2.2, z: bwN - 0.75, yaw: Math.PI / 2 + 0.1 },
    { ref: "barrels", x: -63.1, z: depotZ - 0.65, yaw: Math.PI / 2 + 0.06 }, { ref: "barrels", x: 36.5, z: -20.5, yaw: -0.8 },
    // platform benches by the station wall and under the canopy, facing the track
    { ref: "bench", x: -88, z: depotZ - 1.05, yaw: Math.PI }, { ref: "bench", x: -71, z: depotZ - 0.75, yaw: Math.PI },
  );
  // water tower by the line west of the platform, windmill down by the creek
  props.push({ ref: "water_tower", x: -116, z: RAIL.z - 5.0, yaw: 0 });
  // track: 10 m segments from the pass to the buffer stop
  const xEnd = -58;
  for (let x = xEnd - 5; x > RAIL.xWest; x -= 10) props.push({ ref: "track_10m", x, z: RAIL.z, yaw: 0 });
  props.push({ ref: "buffer_stop", x: xEnd, z: RAIL.z, yaw: 0 });
  // telegraph poles along the north side of the line, from beyond the platform (clear of the water tower) out
  // through the pass: 4.2 m off the rails in the open, closer in where the line runs through a cutting, so a pole
  // stands at the foot of the cut, never half way up its face
  for (let x = -100; x > RAIL.xWest + 20; x -= 42) {
    const off = [4.2, 3.6, 3.1, 2.75].find((d) => {
      const z = RAIL.z - d;
      return Math.abs(ground(x, z - 0.15) - ground(x, z + 0.15)) < 0.12;
    }) ?? 2.75;
    props.push({ ref: "telegraph_pole", x, z: RAIL.z - off, yaw: 0 });
  }

  const propObjs = await Promise.all(props.map((p) => load(p.ref)));
  // boardwalks continue the porch line: same base as the buildings
  const decks: THREE.Object3D[] = [...placed];
  propObjs.forEach((o, i) => {
    const p = props[i];
    if (p.ref !== "boardwalk_4m") return;
    place(o, p.x, p.y ?? 0, p.z, p.yaw);
    if (p.sx) {
      o.scale.x = p.sx;
      o.updateMatrixWorld(true);
    }
    bwPhys.add(o);
    decks.push(o);
  });
  bwPhys.build();
  const rects = new Map<string, ReturnType<typeof contactRect>>();
  /** put a prop down on what is under its feet (see Sit) */
  const setDown = (o: THREE.Object3D, ref: string, x: number, z: number, yaw: number) => {
    let r = rects.get(ref);
    if (!r) rects.set(ref, (r = contactRect(o)));
    const sit = SIT[ref] ?? "rest";
    const s = Math.sin(yaw), c = Math.cos(yaw);
    const at = (lx: number, lz: number) => support(x + lx * c + lz * s, z - lx * s + lz * c);
    const ix = (r.x1 - r.x0) * 0.08, iz = (r.z1 - r.z0) * 0.08;
    const xs = [r.x0 + ix, (r.x0 + r.x1) / 2, r.x1 - ix], zs = [r.z0 + iz, (r.z0 + r.z1) / 2, r.z1 - iz];
    const h: number[] = [];
    for (const lz of zs) for (const lx of xs) h.push(at(lx, lz));
    const lo = Math.min(...h), hi = Math.max(...h);
    o.userData.sit = { mode: sit, lo, hi, rect: r };
    if (sit !== "tilt") return place(o, x, sit === "rest" ? hi : lo, z, yaw);
    // tilt: a plane through the four corners of the contact rect, lifted so no corner is under the ground
    const [bl, br, fl, fr] = [at(xs[0], zs[0]), at(xs[2], zs[0]), at(xs[0], zs[2]), at(xs[2], zs[2])];
    const lenX = xs[2] - xs[0], lenZ = zs[2] - zs[0];
    const kz = (fl + fr - bl - br) / 2 / lenZ, kx = (br + fr - bl - fl) / 2 / lenX;
    const cx = (xs[0] + xs[2]) / 2, cz = (zs[0] + zs[2]) / 2;
    let y0 = (bl + br + fl + fr) / 4 - kx * cx - kz * cz;
    for (let j = 0; j < 9; j++) {
      const lx = xs[j % 3], lz = zs[Math.floor(j / 3)];
      y0 = Math.max(y0, h[j] - kx * lx - kz * lz - 0.02);
    }
    o.position.set(x, y0, z);
    o.rotation.set(-Math.atan(kz), yaw, Math.atan(kx), "YXZ");
    o.updateMatrixWorld(true);
    return o;
  };
  propObjs.forEach((o, i) => {
    const p = props[i];
    if (p.ref === "boardwalk_4m") return;
    if (p.ref === "track_10m" || p.ref === "buffer_stop") place(o, p.x, RAIL.bedY, p.z, p.yaw);
    else setDown(o, p.ref, p.x, p.z, p.yaw);
  });

  const lamps: THREE.Vector3[] = [
    // lanterns under the platform canopy (depot-local x 8.6..21.6) and by the waiting room
    new THREE.Vector3(TOWN.depot.x + 11, 3.4, TOWN.depot.z - 2.6),
    new THREE.Vector3(TOWN.depot.x + 18.5, 3.4, TOWN.depot.z - 2.6),
    new THREE.Vector3(TOWN.depot.x + 2.5, 3.2, TOWN.depot.z - 1.9),
  ];
  propObjs.forEach((o, i) => {
    if (props[i].ref !== "street_lamp") return;
    const bulb = child(o, "bulb");
    const p = new THREE.Vector3();
    if (bulb) bulb.getWorldPosition(p);
    else p.set(props[i].x, 3.55, props[i].z);
    lamps.push(p);
  });

  // ---------------- the train standing at the platform (animated parts stay separate)
  const train = new THREE.Group();
  const loco = await load("locomotive");
  const coach = await load("coach");
  const boxcar = await load("boxcar");
  const railTop = RAIL.bedY + RAIL.railTop;
  const locoX = xEnd - 8.33 - 1.2;
  place(loco, locoX, railTop, RAIL.z, Math.PI / 2);
  place(coach, locoX - 17.1, railTop, RAIL.z, Math.PI / 2);
  place(boxcar, locoX - 17.1 - 14.6, railTop, RAIL.z, Math.PI / 2);
  const front = locoX + 8.33;
  train.add(loco, coach, boxcar);
  const smokeE = child(loco, "smoke");
  const smokePos = new THREE.Vector3();
  if (smokeE) smokeE.getWorldPosition(smokePos);
  else smokePos.set(front - 3, railTop + 4.4, RAIL.z);
  const emitters = [
    ctx.fx.emitter("steam", smokePos, { rate: 2.5, scale: 1.6 }),
    ctx.fx.emitter("smoke", smokePos.clone().add(new THREE.Vector3(0, 0.4, 0)), { rate: 0.8, scale: 1.4, color: "#55504a" }),
  ];

  // ---------------- windmill (rotor spins)
  const windmill = await load("windmill");
  setDown(windmill, "windmill", 12.5, 33, -Math.PI / 2 + 0.35);
  const rotor = child(windmill, "rotor");

  // ---------------- a warm light spilling out of the land office's open doors
  const landOffice = byName.get("land_office");
  const doorLight = landOffice ? child(landOffice, "door_light") : undefined;
  if (doorLight) {
    const pl = new THREE.PointLight(0xffb36b, 30, 14, 1.6);
    doorLight.getWorldPosition(pl.position);
    group.add(pl);
  }

  // ---------------- boards
  const gasStation = byName.get("gas_station")!;
  const monument = byName.get("monument")!;
  // the developer's statue replaces the bronze 49er (loads while the boards are painted; its own model, never merged)
  const devStatueP = createDevStatue(ctx, monument, interactables, getOn);
  // the named node can be the mesh itself or a group around it (the monument's is): take the first mesh
  const faceMesh = (o: THREE.Object3D | undefined): THREE.Mesh | undefined => {
    if (!o) return undefined;
    if ((o as THREE.Mesh).isMesh) return o as THREE.Mesh;
    let found: THREE.Mesh | undefined;
    o.traverse((c) => {
      if (!found && (c as THREE.Mesh).isMesh) found = c as THREE.Mesh;
    });
    return found;
  };
  const gasFace = faceMesh(child(gasStation, "board_face"));
  const monFace = faceMesh(child(monument, "board_face"));
  const aspectOf = (m: THREE.Mesh | undefined, fallback: number) => {
    if (!m?.geometry) return fallback;
    m.geometry.computeBoundingBox();
    const s = m.geometry.boundingBox!.getSize(new THREE.Vector3());
    const dims = [s.x, s.y, s.z].sort((a, b) => b - a);
    // the larger in-plane dimension is usually the width for these boards, but use y as height when present
    const w = Math.max(s.x, s.z), h = s.y > 1e-3 ? s.y : dims[1];
    return w > 1e-3 ? h / w : fallback;
  };
  const gasAspect = aspectOf(gasFace, 1.25);
  const monAspect = aspectOf(monFace, 0.75);
  const boardMat = (m: THREE.Mesh | undefined, glow: number) => {
    if (!m) return null;
    const mat = (m.material as THREE.MeshStandardMaterial).clone();
    mat.color.set("#ffffff");
    mat.roughness = 0.6;
    mat.metalness = 0;
    if (glow > 0) {
      mat.emissive.set("#ffffff");
      mat.emissiveIntensity = glow;
    }
    m.material = mat;
    return mat;
  };
  const gasMat = boardMat(gasFace, 0.9);
  const monMat = boardMat(monFace, 0);
  const setGas = (g: GasBoard) => {
    if (!gasMat) return;
    const tex = canvasTexture(paintGasBoard(g, gasAspect), ctx.quality.anisotropy);
    gasMat.map?.dispose();
    gasMat.map = tex;
    gasMat.emissiveMap = tex;
    gasMat.needsUpdate = true;
  };
  const setLeaders = (rows: LeaderRow[]) => {
    if (!monMat) return;
    const tex = canvasTexture(paintLeaderboard(rows, monAspect), ctx.quality.anisotropy);
    monMat.map?.dispose();
    monMat.map = tex;
    monMat.needsUpdate = true;
  };
  setGas(init.gas);
  setLeaders(init.leaders);

  // ---------------- merge the statics
  const keep = new Set<THREE.Object3D>();
  for (const f of [gasFace, monFace]) if (f) keep.add(f);
  if (rotor) keep.add(rotor);
  // the old 49er and the dedication plaque stay out of the merge (and so out of the scene and the colliders):
  // the TekTonXyz bust stands on the pedestal instead and its plaque covers the west face
  for (const n of ["monument_statue", "monument_signs"]) {
    const o = child(monument, n);
    if (o) keep.add(o);
  }
  const skipTown = (o: THREE.Object3D) => keep.has(o);
  const mergedTown = mergeByMaterial([...placed, windmill, ...propObjs.filter((_o, i) => props[i].ref !== "track_10m")], skipTown);
  const mergedTrack = mergeByMaterial(propObjs.filter((_, i) => props[i].ref === "track_10m"), () => false);
  for (const m of [...mergedTown, ...mergedTrack]) group.add(m);
  // the painted boards + rotor + train stay as their own objects (re-parented with their world transforms)
  for (const f of [gasFace, monFace]) {
    if (!f) continue;
    f.updateMatrixWorld(true);
    const wm = f.matrixWorld.clone();
    f.removeFromParent();
    f.matrixAutoUpdate = false;
    f.matrix.copy(wm);
    group.add(f);
  }
  windmill.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !(rotor && isUnder(m, rotor))) m.visible = false; // merged already
  });
  group.add(windmill);
  group.add(train);
  const ANIM = /^(wheels_\d+|mainrod_[lr]|siderod_[lr]|crosshead_[lr])$/;
  const trainMerged = mergeByMaterial([train], (o) => ANIM.test(o.name));
  train.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !underName(m, ANIM)) m.visible = false;
  });
  for (const m of trainMerged) group.add(m);
  const devStatue = await devStatueP;
  group.add(devStatue.group);
  patchTree(group, atmo);

  // ---------------- collision: the buildings, platform and train as they are (the player walks the boardwalks)
  const colliders = new THREE.Group();
  for (const m of mergedTown) if (!/^town_(emit_|glass|label)/.test(m.name)) colliders.add(new THREE.Mesh(m.geometry));
  for (const m of trainMerged) colliders.add(new THREE.Mesh(m.geometry));
  for (const m of mergedTrack) colliders.add(new THREE.Mesh(m.geometry));
  // the monument's two 26 cm steps stop the walker dead: an invisible ramp laid over their nosings walks you up
  const monRamp = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 5.1, 0.54, 32));
  monRamp.position.set(TOWN.monument.x, ground(TOWN.monument.x, TOWN.monument.z) + 0.27, TOWN.monument.z);
  monRamp.updateMatrix();
  monRamp.matrixAutoUpdate = false;
  colliders.add(monRamp);

  // ---------------- GoldRush Downs: the race screen in the lot beside the Saloon (src/ui/race.ts paints it)
  const scrW = 6.0;
  const scrH = (scrW * 9) / 16;
  const screen = new THREE.Group();
  screen.name = "race_screen";
  const wood = new THREE.MeshStandardMaterial({ color: 0x2a1a0e, roughness: 0.85 });
  const frame = new THREE.Mesh(new THREE.BoxGeometry(scrW + 0.36, scrH + 0.36, 0.14), wood);
  // the picture: GoldRush Downs rendered live (src/race/view.ts swaps its map to the race once it's built)
  const pic = new THREE.Mesh(new THREE.PlaneGeometry(scrW, scrH), new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xcfcfcf }));
  pic.position.z = 0.08;
  screen.add(frame, pic);
  // free-standing on two posts, looking up Main Street; both posts reach the ground (the lower of the two spots)
  const postX = [-scrW / 2 + 0.25, scrW / 2 - 0.25];
  const base = Math.min(...postX.map((dx) => ground(scr.x + scrR.x * dx, scr.z + scrR.z * dx)));
  const lift = 2.1;
  const posts: THREE.Mesh[] = [];
  for (const dx of postX) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, lift + scrH / 2 + 0.5, 0.24), wood);
    post.position.set(dx, -(scrH / 2 + lift) / 2 + 0.25, -0.12);
    screen.add(post);
    posts.push(post);
  }
  screen.position.set(scr.x, base + lift + scrH / 2, scr.z);
  screen.rotation.y = scr.yaw;
  screen.updateMatrixWorld(true);
  group.add(screen);
  raceView.attachProjector(pic);
  // you walk round the screen, not through its posts
  for (const m of [frame, ...posts]) {
    const c = new THREE.Mesh(m.geometry);
    c.matrixAutoUpdate = false;
    c.matrix.copy(m.matrixWorld);
    colliders.add(c);
  }

  // ---------------- interactables
  const on = getOn;
  const scrUse = { x: scr.x + scrF.x * 2.5, z: scr.z + scrF.z * 2.5 };
  interactables.push({
    id: "race_screen",
    position: new THREE.Vector3(scrUse.x, ground(scrUse.x, scrUse.z) + 1.6, scrUse.z),
    radius: 7,
    prompt: () => "Horse races: bet",
    onInteract: () => on().races?.(),
  });
  const d = TOWN.doors;
  interactables.push({
    id: "land_office",
    position: new THREE.Vector3(d.landOffice.x, 1.6, d.landOffice.z),
    radius: 5,
    prompt: () => "Buy a claim",
    onInteract: () => on().landOffice?.(),
  });
  const gasPos = new THREE.Vector3(d.gasBoard.x, 2.5, d.gasBoard.z);
  if (gasFace) new THREE.Box3().setFromObject(gasFace).getCenter(gasPos);
  interactables.push({ id: "gas_board", position: gasPos, radius: 18, prompt: () => "Gas prices", onInteract: () => on().gasBoard?.() });
  const monPos = new THREE.Vector3(d.monument.x, 2, d.monument.z);
  if (monFace) new THREE.Box3().setFromObject(monFace).getCenter(monPos);
  interactables.push({ id: "monument", position: monPos, radius: 9, prompt: () => "Leaderboard", onInteract: () => on().monument?.() });

  let tris = 0;
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.visible && m.geometry.index) tris += m.geometry.index.count / 3;
  });
  return {
    group,
    lamps,
    colliders,
    spawn,
    setGas,
    setLeaders,
    stats: { meshes: group.children.length, tris: Math.round(tris) },
    debug: { props: [...props.map((p, i) => ({ ref: p.ref, obj: propObjs[i] })), { ref: "windmill", obj: windmill }], decks },
    sounds: {
      windmill: (rotor ?? windmill).getWorldPosition(new THREE.Vector3()),
      loco: smokePos.clone().setY(smokePos.y - 2.5),
    },
    update(dt, t) {
      if (rotor) rotor.rotation.z += dt * 1.35;
      devStatue.update(dt, t);
    },
    dispose() {
      for (const e of emitters) e.stop();
      devStatue.dispose();
    },
  };
}

function isUnder(o: THREE.Object3D, parent: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === parent) return true;
  return false;
}

function underName(o: THREE.Object3D, re: RegExp): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (re.test(p.name)) return true;
  return false;
}
