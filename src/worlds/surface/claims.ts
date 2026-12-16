// The 50 claims. Every plot always has its mine portal cut into the terrace wall; claimed plots get the
// company sign, an office shack, rails + ore cart, lamps, a fence and surface buildings by depth; free plots
// get boards across the portal and a FOR SALE sign.
//
// Rendering: every kit piece is instanced across all plots (one InstancedMesh per piece × material), so 50
// claims cost the same draw calls as one. setClaims diffs by plot id and only rebuilds the plots that changed.
// Painted faces (company sign, plaque, FOR SALE) are the only per-plot meshes.
import * as THREE from "three";
import { CLAIM_PRICE } from "../../../shared/catalog";
import { PLOTS, type Plot } from "../../../shared/plots";
import type { PublicClaim } from "../../../shared/types";
import { Physics } from "../../core/physics";
import type { Interactable, SurfaceWorld, WorldContext } from "../../core/types";
import { patchTree, type AtmoUniforms } from "./atmosphere";
import { canvasTexture, paintCompanySign, paintForSale, paintPlaque } from "./signs";
import { flatten } from "./vegetation";

type PieceId =
  | "portal" | "shack" | "sign_company" | "sign_forsale" | "headframe_wood" | "headframe_steel" | "hoist_house" | "ore_bin"
  | "conveyor" | "mill" | "fuel_tank_small" | "ore_cart" | "ore_heap" | "pile_rock" | "fence_2m" | "fence_post" | "lamp_post" | "crates" | "rail"
  | "boards" | "keg" | "wheelbarrow" | "explosives_crate";

/** children that are animated, painted or otherwise handled separately */
const SPECIAL = /^(sign_face|plaque_face|forsale_face|sheave|sheave_0|sheave_1|stack_top|hoist_slot|cable_slot)$/;

interface Part {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

/** an instanced piece shared by every plot */
class Pool {
  readonly meshes: THREE.InstancedMesh[] = [];
  private slots: number[] = []; // slot id -> instance index
  private owner: number[] = []; // instance index -> slot id
  private free: number[] = [];
  count = 0;
  constructor(parts: Part[], readonly capacity: number, group: THREE.Group, opts: { shadow: boolean; name: string }) {
    for (const p of parts) {
      const im = new THREE.InstancedMesh(p.geometry, p.material, capacity);
      im.count = 0;
      im.castShadow = opts.shadow;
      im.receiveShadow = true;
      im.name = `claim_${opts.name}`;
      im.frustumCulled = true;
      this.meshes.push(im);
      group.add(im);
    }
  }
  add(m: THREE.Matrix4): number {
    if (this.count >= this.capacity) return -1;
    const idx = this.count++;
    const slot = this.free.length ? this.free.pop()! : this.slots.length;
    this.slots[slot] = idx;
    this.owner[idx] = slot;
    for (const im of this.meshes) im.setMatrixAt(idx, m);
    return slot;
  }
  set(slot: number, m: THREE.Matrix4) {
    const idx = this.slots[slot];
    if (idx === undefined || idx < 0) return;
    for (const im of this.meshes) im.setMatrixAt(idx, m);
  }
  remove(slot: number) {
    const idx = this.slots[slot];
    if (idx === undefined || idx < 0) return;
    const last = --this.count;
    if (idx !== last) {
      const tmp = new THREE.Matrix4();
      for (const im of this.meshes) {
        im.getMatrixAt(last, tmp);
        im.setMatrixAt(idx, tmp);
      }
      const movedSlot = this.owner[last];
      this.slots[movedSlot] = idx;
      this.owner[idx] = movedSlot;
    }
    this.slots[slot] = -1;
    this.free.push(slot);
  }
  commit() {
    for (const im of this.meshes) {
      im.count = this.count;
      im.instanceMatrix.needsUpdate = true;
      if (this.count) im.computeBoundingSphere();
    }
  }
}

interface Animated {
  pool: Pool;
  slot: number;
  /** piece world matrix × child pivot */
  base: THREE.Matrix4;
  angle: number;
  speed: number;
}

interface PlotState {
  key: string;
  claim: PublicClaim | null;
  slots: Array<{ pool: Pool; slot: number }>;
  meshes: THREE.Object3D[];
  anims: Animated[];
  emitters: Array<{ stop(): void }>;
  colliders: THREE.Mesh[];
  interact: Interactable | null;
  signKey: string;
  lampPos: THREE.Vector3[];
}

interface Placement {
  id: PieceId;
  x: number;
  z: number;
  yaw?: number;
  y?: number;
}

const H = Math.PI / 2;
const PI = Math.PI;

// ---------------------------------------------------------------- the claim layout
// Plot-local metres: x across the pad (+x on the right seen from town), z toward town; the pad is 22 × 18 m centred
// on 0 with the portal cut into the cliff at its back edge (z = −9). A clear path runs from the gate (the company
// sign at the front edge) straight up the rails to the portal. The left half is the office and, at depth 4, the
// mill; the right half is the shaft. Every piece stays inside the pad and nothing overlaps (DEV builds warn if a
// layout edit makes two footprints collide).
/** the shaft: the headframe faces the cliff, its back legs lean toward town and the hoist house stands behind them */
const SHAFT = { x: 5.8, z: -2.3 };
/** hoist house = headframe-local (0, 0, −8.2) at the same yaw: its cable slot meets the headframe's hoist slot */
const HOIST = { x: 5.8, z: -2.3 + 8.2 };
/** the ore bin stands beside the headframe tower (between it and the pad's right edge) */
const BIN_X = 9.7;
/** depth 4: the conveyor runs along x from under the bin's chute (tail, x = BIN_X) up to the mill's feed hatch */
const CONV_Z = -6.45;
/** depth 4: the mill fills the back-left (its feed hatch sits at mill-local z −4.0, i.e. on CONV_Z) */
const MILL = { x: -6.8, z: -2.45 };
/** free plots: the FOR SALE sign stands by the gateway, clear of the view up to the boarded adit */
const FOR_SALE = { x: 3.4, z: 8.4 };
/** the office shack (depths 1–3), porch toward the road across a fenced yard */
const SHACK = { x: -6.8, z: 1.4 };

/** fence bays (2 m, post at the start) from (x0, z0) to (x1, z1), closed by a post at the far end */
function fenceRun(P: Placement[], x0: number, z0: number, x1: number, z1: number) {
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  const n = Math.max(1, Math.round(len / 2));
  const yaw = Math.atan2(-dz, dx);
  for (let k = 0; k < n; k++) {
    const t = (k + 0.5) / n;
    P.push({ id: "fence_2m", x: x0 + dx * t, z: z0 + dz * t, yaw });
  }
  P.push({ id: "fence_post", x: x1, z: z1 });
}

function layout(claim: PublicClaim | null): Placement[] {
  const P: Placement[] = [{ id: "portal", x: 0, z: -9 }];
  if (!claim) {
    // an empty fenced plot: the adit boarded up, the old waste dump, the FOR SALE sign by the open gateway
    P.push({ id: "boards", x: 0, z: -9 }, { id: "sign_forsale", x: FOR_SALE.x, z: FOR_SALE.z }, { id: "pile_rock", x: -6.4, z: -5.8, yaw: 0.6 });
    fenceRun(P, -10.95, 8.95, -4.95, 8.95);
    fenceRun(P, 10.95, 8.95, 4.95, 8.95);
    fenceRun(P, -10.95, 8.95, -10.95, 4.95);
    fenceRun(P, 10.95, 8.95, 10.95, 4.95);
    return P;
  }
  const d = Math.max(1, Math.min(4, claim.deepest));
  // the gate: company sign over the path, a lamp each side with its gooseneck out over the sign's face
  P.push({ id: "sign_company", x: 0, z: 8.3 });
  P.push({ id: "lamp_post", x: -2.6, z: 8.55 }, { id: "lamp_post", x: 2.6, z: 8.55 });
  // rails out of the portal (the portal model carries the first 4 m) + the ore cart
  for (const z of [-4, -2]) P.push({ id: "rail", x: 0, z });
  P.push({ id: "ore_cart", x: 0, z: -3.6, y: 0.16 });
  // left half: the office shack behind a small yard, the ore stockpile by the adit; at depth 4 the mill (the office
  // moves into its front room)
  if (d < 4) {
    P.push({ id: "shack", x: SHACK.x, z: SHACK.z });
    P.push({ id: "ore_heap", x: -6.2, z: -5.6, yaw: 0.4 });
    P.push({ id: "wheelbarrow", x: -3.7, z: -5.0, yaw: 0.35 });
    P.push({ id: "keg", x: -3.75, z: 2.9 }, { id: "keg", x: -3.7, z: 3.55, yaw: 1.3 });
  } else P.push({ id: "mill", x: MILL.x, z: MILL.z });
  P.push({ id: "crates", x: -9.75, z: 7.4, yaw: 0.15 });
  P.push({ id: "keg", x: -10.25, z: 5.5, yaw: 0.6 });
  fenceRun(P, -10.95, 8.95, -4.95, 8.95);
  fenceRun(P, -10.95, 8.95, -10.95, 2.95);
  // right half: the shaft
  if (d === 1) {
    // a prospect: waste tipped beside the adit, powder kept well away from the office
    P.push({ id: "pile_rock", x: 6.0, z: -6.0, yaw: -0.3 });
    P.push({ id: "explosives_crate", x: 8.9, z: -2.4, yaw: 0.2 }, { id: "explosives_crate", x: 8.95, z: -1.85, yaw: -0.1 });
    P.push({ id: "crates", x: 8.6, z: 1.8, yaw: 0.3 });
    P.push({ id: "keg", x: 3.6, z: -6.6 });
  } else {
    P.push({ id: d === 2 ? "headframe_wood" : "headframe_steel", x: SHAFT.x, z: SHAFT.z, yaw: PI });
    if (d >= 3) P.push({ id: "hoist_house", x: HOIST.x, z: HOIST.z, yaw: PI });
    if (d === 4) {
      // bin chute (toward the cliff) over the conveyor's tail hopper; the conveyor's head enters the mill
      P.push({ id: "ore_bin", x: BIN_X, z: CONV_Z + 3.05, yaw: PI });
      P.push({ id: "conveyor", x: BIN_X - 6, z: CONV_Z, yaw: -H });
    } else P.push({ id: "ore_bin", x: BIN_X, z: -2.9 });
    P.push({ id: "pile_rock", x: 9.4, z: -8.6 });
    if (d === 2) P.push({ id: "crates", x: 10.2, z: 3.3, yaw: H });
  }
  P.push({ id: "fuel_tank_small", x: 9.9, z: 6.0, yaw: H });
  fenceRun(P, 10.95, 8.95, d >= 3 ? 8.95 : 4.95, 8.95);
  fenceRun(P, 10.95, 8.95, 10.95, 2.95);
  return P;
}

/** footprints (piece-local x0, x1, z0, z1) for the DEV overlap check; small props and fences are allowed to touch */
const FOOT: Partial<Record<PieceId, [number, number, number, number]>> = {
  shack: [-2.3, 2.75, -1.9, 3.62], mill: [-3.85, 3.7, -5.0, 5.4], hoist_house: [-2.75, 2.75, -2.6, 2.6],
  headframe_steel: [-2.3, 2.3, -5.6, 3.2], headframe_wood: [-1.9, 1.9, -6.5, 2.55], ore_bin: [-1.5, 1.5, -2.2, 2.75],
  conveyor: [-1.1, 1.1, -6.6, 6.0], fuel_tank_small: [-1.3, 1.3, -0.65, 0.65], crates: [-1.15, 1.4, -0.56, 0.52],
  ore_heap: [-1.5, 1.5, -1.2, 1.2], pile_rock: [-1.5, 1.5, -1.2, 1.2], sign_company: [-2.55, 2.55, -1.3, 0.55],
  lamp_post: [-0.13, 0.13, -0.13, 0.13], ore_cart: [-0.56, 0.56, -1.2, 1.2], keg: [-0.3, 0.3, -0.3, 0.3],
  wheelbarrow: [-0.35, 0.35, -1.0, 0.9], explosives_crate: [-0.35, 0.35, -0.22, 0.22],
};

function rectOf(p: Placement): { x0: number; x1: number; z0: number; z1: number } | null {
  const f = FOOT[p.id];
  if (!f) return null;
  const c = Math.cos(p.yaw ?? 0), s = Math.sin(p.yaw ?? 0);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [lx, lz] of [[f[0], f[2]], [f[1], f[2]], [f[0], f[3]], [f[1], f[3]]]) {
    const x = p.x + lx * c + lz * s, z = p.z - lx * s + lz * c;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  return { x0, x1, z0, z1 };
}

/** DEV: report footprints that overlap or leave the pad (the conveyor is elevated: only its supports matter) */
function checkLayout(list: Placement[], tag: string) {
  const r = list.map(rectOf);
  for (let i = 0; i < list.length; i++) {
    const a = r[i];
    if (!a) continue;
    if (a.x0 < -11.4 || a.x1 > 11.4 || a.z1 > 9.6) console.warn(`[claims] ${tag}: ${list[i].id} leaves the pad`, a);
    for (let j = i + 1; j < list.length; j++) {
      const b = r[j];
      if (!b) continue;
      const pair = `${list[i].id}+${list[j].id}`;
      if (/conveyor\+(ore_bin|mill)|(ore_bin|mill)\+conveyor/.test(pair)) continue; // the belt runs into both by design
      if (a.x0 < b.x1 - 0.02 && b.x0 < a.x1 - 0.02 && a.z0 < b.z1 - 0.02 && b.z0 < a.z1 - 0.02) console.warn(`[claims] ${tag}: ${list[i].id} overlaps ${list[j].id}`);
    }
  }
}
if (import.meta.env?.DEV) {
  for (let d = 1; d <= 4; d++) checkLayout(layout({ deepest: d } as PublicClaim), `depth ${d}`);
  checkLayout(layout(null), "for sale");
}

/** collision boxes in the piece's local frame: [cx, cy, cz, sx, sy, sz] */
const COLLIDE: Partial<Record<PieceId, number[][]>> = {
  // body, porch deck (walkable: two 0.155 m steps lead up to it), porch rails, bench, rain barrel
  shack: [
    [0, 1.5, 0, 4.3, 3.0, 3.3], [0, 0.235, 2.25, 4.4, 0.47, 1.5], [-1.0, 0.155, 3.155, 1.2, 0.31, 0.31], [-1.0, 0.078, 3.465, 1.2, 0.155, 0.31],
    [-2.13, 0.95, 2.25, 0.14, 1.0, 1.5], [2.13, 0.95, 2.25, 0.14, 1.0, 1.5], [-1.91, 0.95, 2.92, 0.58, 1.0, 0.14], [0.91, 0.95, 2.92, 2.58, 1.0, 0.14],
    [0.85, 0.69, 1.76, 1.3, 0.44, 0.38], [2.42, 0.43, -1.05, 0.62, 0.86, 0.62],
  ],
  hoist_house: [[0, 2.25, 0, 5.1, 4.5, 4.7]],
  // crusher house, stamp hall, front room, stack, leach tank, office step
  mill: [[1.0, 4.7, -3.125, 5.1, 9.4, 3.75], [-0.15, 3.3, 0.2, 7.4, 6.6, 3.5], [-0.95, 2.0, 3.325, 5.8, 4.0, 3.35], [-2.6, 4, -3.85, 1.9, 8, 1.9],
    [2.75, 0.95, 3.45, 1.8, 1.9, 1.8], [-1.6, 0.1, 5.25, 1.3, 0.2, 0.5]],
  ore_bin: [[0, 2.6, 0, 2.95, 5.2, 3.1]],
  sign_company: [[-2.05, 2.4, 0, 0.28, 4.8, 0.28], [2.05, 2.4, 0, 0.28, 4.8, 0.28]],
  sign_forsale: [[-0.78, 1.25, 0, 0.2, 2.5, 0.2]],
  lamp_post: [[0, 2.5, 0, 0.25, 5, 0.25]],
  fence_2m: [[0, 0.6, 0, 2.1, 1.2, 0.12]],
  fence_post: [[0, 0.68, 0, 0.16, 1.35, 0.16]],
  fuel_tank_small: [[0, 1.2, 0, 2.5, 2.4, 1.2]],
  crates: [[0.1, 0.7, 0, 2.4, 1.4, 1.0]],
  ore_heap: [[0, 0.4, 0, 2.6, 0.8, 2.0]],
  pile_rock: [[0, 0.45, 0, 2.8, 0.9, 2.6]],
  // tower (no walking into the shaft), the foot of each back leg, the winch
  headframe_wood: [[0, 4.3, 1.0, 3.3, 8.6, 3.1], [-1.55, 1.2, -5.6, 0.6, 2.4, 1.4], [1.55, 1.2, -5.6, 0.6, 2.4, 1.4], [0.3, 0.6, -4.7, 2.8, 1.2, 1.3]],
  headframe_steel: [[0, 7, 1.0, 4.5, 14, 4.2], [-2.05, 1.5, -4.75, 1.0, 3.0, 1.9], [2.05, 1.5, -4.75, 1.0, 3.0, 1.9]],
  // supports + the low tail end (t = 0 tail at z −6 … 1 head at z +6; the head hangs off the mill wall)
  conveyor: [[0, 0.95, -5.2, 1.6, 1.9, 2.4], [0, 1.2, -2.4, 1.42, 2.4, 0.3], [0, 2.0, 1.2, 2.42, 4.0, 0.3]],
  boards: [[0, 1.9, 0.15, 4.6, 3.9, 0.3]],
  ore_cart: [[0, 0.65, 0, 1.1, 1.2, 2.3]],
  keg: [[0, 0.43, 0, 0.6, 0.86, 0.6]],
  wheelbarrow: [[0, 0.32, -0.05, 0.7, 0.64, 1.9]],
  explosives_crate: [[0, 0.18, 0, 0.7, 0.36, 0.44]],
};

const CAPACITY: Record<PieceId, number> = {
  portal: 50, shack: 50, sign_company: 50, sign_forsale: 50, headframe_wood: 50, headframe_steel: 50, hoist_house: 50, ore_bin: 50,
  conveyor: 50, mill: 50, fuel_tank_small: 50, ore_cart: 50, ore_heap: 50, pile_rock: 100, fence_2m: 700, fence_post: 200, lamp_post: 100,
  crates: 100, rail: 200, boards: 50, keg: 250, wheelbarrow: 50, explosives_crate: 100,
};

const NO_SHADOW = new Set<PieceId>(["fence_2m", "fence_post", "rail", "crates", "ore_heap", "pile_rock", "ore_cart", "keg", "wheelbarrow", "explosives_crate"]);
/** heavy pieces get one pool per quadrant of the valley so off-screen claims are culled */
const HEAVY = new Set<PieceId>(["portal", "headframe_steel", "headframe_wood", "mill", "ore_bin", "shack", "conveyor", "hoist_house"]);

/** board centres (m, along U) of the library planks texture (2 m tile, boards run along V): one board per plank */
const PLANK_U = [0.2285, 0.4482, 0.6738, 0.8975, 1.1201, 1.3447, 1.5693, 1.791, 2.0107];

function boardsGeometry(): THREE.BufferGeometry {
  // weathered planks nailed across the 4.4 × 3.8 opening, plus an X brace. Each plank gets exactly one board of
  // the planks texture across its width (u) with the grain along its length (v).
  const parts: THREE.BufferGeometry[] = [];
  const rnd = (i: number) => Math.sin(i * 12.9898) * 0.5 + 0.5;
  const plank = (w: number, h: number, d: number, k: number) => {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    const pos = g.attributes.position as THREE.BufferAttribute;
    const uv = new Float32Array(pos.count * 2);
    const c = PLANK_U[Math.floor(rnd(k + 17) * PLANK_U.length) % PLANK_U.length];
    const off = rnd(k + 29) * 4;
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = c + (pos.getY(i) / h) * 0.17;
      uv[i * 2 + 1] = pos.getX(i) + off;
    }
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    return g;
  };
  for (let i = 0; i < 9; i++) {
    const y = 0.35 + i * 0.4 + (rnd(i) - 0.5) * 0.06;
    const g = plank(5.0 + rnd(i + 3) * 0.3, 0.26, 0.05, i);
    g.rotateZ((rnd(i + 7) - 0.5) * 0.06);
    g.translate((rnd(i + 11) - 0.5) * 0.2, y, 0.16 + (i % 2) * 0.02);
    parts.push(g);
  }
  for (const s of [-1, 1]) {
    const g = plank(5.6, 0.24, 0.06, 40 + s);
    g.rotateZ(s * 0.62);
    g.translate(0, 1.9, 0.23);
    parts.push(g);
  }
  return mergeBoxes(parts);
}

function mergeBoxes(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let total = 0;
  for (const g of list) total += g.attributes.position.count;
  const P = new Float32Array(total * 3), N = new Float32Array(total * 3), U = new Float32Array(total * 2);
  let o = 0;
  for (const g of list) {
    P.set(g.attributes.position.array as Float32Array, o * 3);
    N.set(g.attributes.normal.array as Float32Array, o * 3);
    U.set(g.attributes.uv.array as Float32Array, o * 2);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(P, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(N, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(U, 2));
  return out;
}

export interface ClaimsSystem {
  group: THREE.Group;
  /** collision for whatever setClaims built (rebuilt on change) */
  physics: Physics;
  /** portals: static collision added once to the world physics */
  staticColliders: THREE.Object3D;
  set(claims: PublicClaim[], myPlotId: number | null): void;
  update(dt: number, t: number, camPos: THREE.Vector3): void;
  /** set when the static far shadow map should be re-rendered */
  dirtyShadows: boolean;
  /** lamp bulb world positions on claimed pads (for the dynamic light pool) */
  lamps: THREE.Vector3[];
  /** stop emitters, free painted textures */
  dispose(): void;
}

export async function createClaims(
  ctx: WorldContext,
  atmo: AtmoUniforms,
  interactables: Interactable[],
  getOn: () => SurfaceWorld["on"],
): Promise<ClaimsSystem> {
  const group = new THREE.Group();
  group.name = "claims";
  const physics = new Physics();
  const staticColliders = new THREE.Group();

  // ---------------- models
  const ids: PieceId[] = ["portal", "shack", "sign_company", "sign_forsale", "headframe_wood", "headframe_steel", "hoist_house", "ore_bin", "conveyor", "mill", "fuel_tank_small", "ore_cart", "ore_heap", "pile_rock", "fence_2m", "fence_post", "lamp_post", "crates", "keg"];
  const models = new Map<PieceId, THREE.Object3D>();
  await Promise.all(
    ids.map(async (id) => {
      const m = await ctx.assets.model(`claim-kit.glb#${id === "ore_heap" ? "pile_rock" : id}`);
      models.set(id, m);
    }),
  );
  const rail = await ctx.assets.model("mine-kit.glb#rail_2m");
  models.set("rail", rail);
  // small yard props shared with the mine
  for (const id of ["wheelbarrow", "explosives_crate"] as const) models.set(id, await ctx.assets.model(`mine-kit.glb#${id}`));
  const boardsMesh = new THREE.Mesh(boardsGeometry(), ctx.materials.get("wood_planks"));
  models.set("boards", boardsMesh);
  // everything mined here is gold: the heaps are ochre-stained, gold-bearing rock with twinkling flecks, and any
  // coal-black ore left in the kit (cart loads) becomes the same gold ore
  const oreLook = new Map<THREE.Material, THREE.Material>();
  const goldOreLook = (m: THREE.Material): THREE.Material => {
    let o = oreLook.get(m);
    if (o) return o;
    const c = m.clone() as THREE.MeshStandardMaterial;
    c.color?.multiply(new THREE.Color(1.3, 1.02, 0.6));
    const prevHook = m.onBeforeCompile;
    const prevKey = m.customProgramCacheKey();
    c.onBeforeCompile = (shader, renderer) => {
      prevHook.call(c, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        {
          vec3 oreW = cameraPosition + transpose( mat3( viewMatrix ) ) * ( - vViewPosition );
          vec3 cell = floor( oreW * 14.0 );
          float h = fract( sin( dot( cell, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
          float fleck = step( 0.975, h );
          float tw = 0.55 + 0.45 * sin( dot( normalize( vViewPosition ), vec3( 23.0, 17.0, 31.0 ) ) * 3.0 + h * 40.0 );
          totalEmissiveRadiance += vec3( 1.0, 0.72, 0.28 ) * fleck * tw * 1.6;
        }`,
      );
    };
    c.customProgramCacheKey = () => `${prevKey}|gold_heap_v1`;
    oreLook.set(m, c);
    return c;
  };
  for (const [id, m] of models) {
    m.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const swap = (mat: THREE.Material) => (id === "ore_heap" || /coal_ore/.test(mat.name) ? goldOreLook(mat) : mat);
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
    });
  }
  for (const m of models.values()) {
    if (m.userData?.placeholder) {
      // placeholder box: give it a plausible size so the layout still reads
      m.scale.set(2, 2, 2);
    }
    patchTree(m, atmo);
  }

  // special children: painted faces, sheaves, stack top
  const childOf = (id: PieceId, name: string) => models.get(id)?.getObjectByName(name) as THREE.Mesh | undefined;
  const rel = (id: PieceId, child: THREE.Object3D | undefined): THREE.Matrix4 | null => {
    const root = models.get(id);
    if (!root || !child) return null;
    root.updateMatrixWorld(true);
    return root.matrixWorld.clone().invert().multiply(child.matrixWorld);
  };

  // ---------------- pools: one per piece per quadrant of the valley (each quadrant culls on its own)
  const Q = 4;
  const quadOf = (p: Plot) => Math.floor((((p.angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / ((Math.PI * 2) / Q)) % Q;
  const plotsPerQuad = Array.from({ length: Q }, (_, q) => PLOTS.filter((p) => quadOf(p) === q).length);
  const pools = new Map<string, Pool>();
  for (const [id, m] of models) {
    const clone = m.clone(true);
    // strip special children before flattening (they're handled per plot / animated)
    const strip: THREE.Object3D[] = [];
    clone.traverse((o) => {
      if (o !== clone && SPECIAL.test(o.name)) strip.push(o);
    });
    for (const s of strip) s.parent?.remove(s);
    const parts = flatten(clone);
    if (HEAVY.has(id)) {
      for (let q = 0; q < Q; q++) {
        const cap = Math.ceil((CAPACITY[id] * Math.max(1, plotsPerQuad[q])) / 50) + 2;
        pools.set(`${id}|${q}`, new Pool(parts, cap, group, { shadow: !NO_SHADOW.has(id), name: `${id}_${q}` }));
      }
    } else pools.set(`${id}|*`, new Pool(parts, CAPACITY[id], group, { shadow: !NO_SHADOW.has(id), name: id }));
  }
  const poolFor = (id: PieceId, p: Plot) => pools.get(HEAVY.has(id) ? `${id}|${quadOf(p)}` : `${id}|*`);
  // animated sheaves
  const sheavePools = new Map<string, { pool: Pool; rel: THREE.Matrix4 }>();
  for (const [id, names] of [["headframe_wood", ["sheave"]], ["headframe_steel", ["sheave_0", "sheave_1"]]] as const) {
    for (const n of names) {
      const ch = childOf(id, n);
      const r = rel(id, ch);
      if (!ch || !r) continue;
      const c = ch.clone(true);
      c.position.set(0, 0, 0);
      c.rotation.set(0, 0, 0);
      c.scale.set(1, 1, 1);
      c.updateMatrixWorld(true);
      sheavePools.set(`${id}:${n}`, { pool: new Pool(flatten(c), 50, group, { shadow: true, name: `${id}_${n}` }), rel: r });
    }
  }
  // painted face templates
  const faceTpl = (id: PieceId, name: string) => {
    const ch = childOf(id, name);
    const r = rel(id, ch);
    if (!ch || !r || !(ch as THREE.Mesh).isMesh) return null;
    return { geometry: (ch as THREE.Mesh).geometry, material: (ch as THREE.Mesh).material as THREE.Material, rel: r };
  };
  const signTpl = faceTpl("sign_company", "sign_face");
  const plaqueTpl = faceTpl("sign_company", "plaque_face");
  const saleTpl = faceTpl("sign_forsale", "forsale_face");
  const stackRel = rel("mill", childOf("mill", "stack_top"));
  const bulbRel = rel("lamp_post", childOf("lamp_post", "bulb")) ?? new THREE.Matrix4().makeTranslation(0, 4.8, 0.9);

  // portals on every plot: static, added once (also to the static collision)
  const tmp = new THREE.Matrix4(), tq = new THREE.Quaternion(), tv = new THREE.Vector3(), ts = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
  const plotMatrix = (p: Plot) => new THREE.Matrix4().compose(tv.set(p.x, p.y, p.z), tq.setFromAxisAngle(up, p.yaw), ts.set(1, 1, 1));
  const pieceMatrix = (p: Plot, pl: Placement) =>
    plotMatrix(p).multiply(tmp.compose(tv.set(pl.x, pl.y ?? 0, pl.z), tq.setFromAxisAngle(up, pl.yaw ?? 0), ts.set(1, 1, 1)));
  const portalModel = models.get("portal")!;
  for (const p of PLOTS) {
    const m = pieceMatrix(p, { id: "portal", x: 0, z: -9 });
    poolFor("portal", p)!.add(m);
    const c = portalModel.clone(true);
    c.matrixAutoUpdate = false;
    c.matrix.copy(m);
    c.matrixWorldNeedsUpdate = true;
    staticColliders.add(c);
  }
  for (let q = 0; q < Q; q++) pools.get(`portal|${q}`)!.commit();
  staticColliders.updateMatrixWorld(true);

  // ---------------- per plot
  const states = new Map<number, PlotState>();
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const faceMats: THREE.Material[] = [];
  let myPlot: number | null = null;
  const flagMesh = makeFlag();
  flagMesh.visible = false;
  group.add(flagMesh);
  patchTree(flagMesh, atmo);

  let faceT = 0;
  const sys: ClaimsSystem = {
    group,
    physics,
    staticColliders,
    dirtyShadows: false,
    lamps: [],
    set(list, my) {
      myPlot = my;
      const byId = new Map(list.map((c) => [c.plotId, c]));
      let changed = false;
      for (const p of PLOTS) {
        const c = byId.get(p.id) ?? null;
        const key = c ? `${c.company}|${c.username}|${c.level}|${c.deepest}|${c.policy}|${c.powered}|${my === p.id}` : `free|${my === p.id}`;
        const st = states.get(p.id);
        if (st && st.key === key) {
          st.claim = c;
          continue;
        }
        if (st) teardown(st);
        states.set(p.id, build(p, c, key, st?.signKey === signKeyOf(c) ? st : null));
        changed = true;
      }
      // the flag on my plot
      const mp = my ? PLOTS.find((p) => p.id === my) : undefined;
      flagMesh.visible = !!mp;
      if (mp) {
        flagMesh.matrixAutoUpdate = false;
        flagMesh.matrix.copy(pieceMatrix(mp, { id: "lamp_post", x: -10.2, z: 8.2 }));
        flagMesh.matrixWorldNeedsUpdate = true;
      }
      if (changed) {
        sys.lamps = [];
        for (const st2 of states.values()) for (const l of st2.lampPos) sys.lamps.push(l);
        for (const pool of pools.values()) pool.commit();
        for (const sp of sheavePools.values()) sp.pool.commit();
        physics.clear();
        for (const st of states.values()) for (const c of st.colliders) physics.add(c);
        physics.build();
        sys.dirtyShadows = true;
      }
    },
    dispose() {
      for (const st of states.values()) teardown(st);
      states.clear();
    },
    update(dt, t, camPos) {
      faceT -= dt;
      if (faceT <= 0) {
        faceT = 0.3;
        for (const st of states.values()) {
          for (const m of st.meshes) {
            const lim = m.userData.faceRange as number | undefined;
            if (!lim) continue;
            m.visible = m.userData.facePos.distanceToSquared(camPos) < lim * lim;
          }
        }
      }
      for (const st of states.values()) {
        for (const a of st.anims) {
          a.angle += a.speed * dt;
          a.pool.set(a.slot, tmp.copy(a.base).multiply(new THREE.Matrix4().makeRotationX(a.angle)));
        }
      }
      for (const sp of sheavePools.values()) for (const im of sp.pool.meshes) im.instanceMatrix.needsUpdate = true;
      if (flagMesh.visible) (flagMesh.material as THREE.ShaderMaterial & { userData: { t: { value: number } } }).userData.t.value = t;
      void camPos;
    },
  };

  function signKeyOf(c: PublicClaim | null) {
    return c ? `${c.company}|${c.username}|${c.level}` : "free";
  }

  function teardown(st: PlotState) {
    for (const s of st.slots) s.pool.remove(s.slot);
    for (const a of st.anims) a.pool.remove(a.slot);
    for (const e of st.emitters) e.stop();
    for (const m of st.meshes) {
      group.remove(m);
      const mesh = m as THREE.Mesh;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    if (st.interact) {
      const i = interactables.indexOf(st.interact);
      if (i >= 0) interactables.splice(i, 1);
    }
  }

  function faceMesh(tpl: { geometry: THREE.BufferGeometry; material: THREE.Material; rel: THREE.Matrix4 }, world: THREE.Matrix4, canvas: HTMLCanvasElement, glow = 0): THREE.Mesh {
    const mat = (tpl.material as THREE.MeshStandardMaterial).clone();
    const tex = canvasTexture(canvas, ctx.quality.anisotropy);
    mat.map = tex;
    mat.color.set("#ffffff");
    mat.roughness = 0.82;
    mat.metalness = 0;
    if (glow > 0) {
      mat.emissiveMap = tex;
      mat.emissive.set("#ffffff");
      mat.emissiveIntensity = glow;
    }
    faceMats.push(mat);
    const mesh = new THREE.Mesh(tpl.geometry, mat);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(world).multiply(tpl.rel);
    mesh.matrixWorldNeedsUpdate = true;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.userData.facePos = new THREE.Vector3().setFromMatrixPosition(mesh.matrix);
    mesh.userData.faceRange = 210;
    patchTree(mesh, atmo);
    return mesh;
  }

  function build(p: Plot, claim: PublicClaim | null, key: string, _prev: PlotState | null): PlotState {
    const st: PlotState = { key, claim, slots: [], meshes: [], anims: [], emitters: [], colliders: [], interact: null, signKey: signKeyOf(claim), lampPos: [] };
    const list = layout(claim).filter((pl) => pl.id !== "portal");
    for (const pl of list) {
      const pool = poolFor(pl.id, p);
      if (!pool) continue;
      const m = pieceMatrix(p, pl);
      const slot = pool.add(m);
      if (slot >= 0) st.slots.push({ pool, slot });
      // sheaves
      for (const [k, sp] of sheavePools) {
        if (!k.startsWith(`${pl.id}:`)) continue;
        const base = m.clone().multiply(sp.rel);
        const s = sp.pool.add(base);
        if (s >= 0) st.anims.push({ pool: sp.pool, slot: s, base, angle: Math.random() * 6, speed: claim?.powered ? (pl.id === "headframe_steel" ? 1.6 : 1.1) * (k.endsWith("_1") ? -1 : 1) : 0 });
      }
      // painted faces
      if (pl.id === "sign_company" && claim) {
        if (signTpl) st.meshes.push(faceMesh(signTpl, m, paintCompanySign(claim.company), 0.32));
        if (plaqueTpl) st.meshes.push(faceMesh(plaqueTpl, m, paintPlaque(claim.username, claim.level), 0.3));
      }
      if (pl.id === "sign_forsale" && saleTpl) {
        const f = faceMesh(saleTpl, m, paintForSale(p.id), 0.26);
        f.userData.faceRange = 130;
        st.meshes.push(f);
      }
      if (pl.id === "lamp_post") st.lampPos.push(new THREE.Vector3().setFromMatrixPosition(m.clone().multiply(bulbRel)));
      // mill smoke
      if (pl.id === "mill" && claim?.powered && stackRel) {
        const top = new THREE.Vector3().setFromMatrixPosition(m.clone().multiply(stackRel));
        st.emitters.push(ctx.fx.emitter("smoke", top, { rate: 2.2, scale: 2.4, color: "#4a4643", dir: new THREE.Vector3(0.3, 1, 0.1) }));
      }
      // collision
      for (const b of COLLIDE[pl.id] ?? []) {
        const box = new THREE.Mesh(boxGeo);
        box.matrixAutoUpdate = false;
        box.matrix.copy(m).multiply(new THREE.Matrix4().compose(tv.set(b[0], b[1], b[2]), tq.identity(), ts.set(b[3], b[4], b[5])));
        box.matrixWorld.copy(box.matrix);
        st.colliders.push(box);
      }
    }
    for (const mesh of st.meshes) group.add(mesh);

    // interaction
    const on = getOn;
    if (claim) {
      const c = claim;
      const pos = new THREE.Vector3().setFromMatrixPosition(pieceMatrix(p, { id: "portal", x: 0, z: -8.2, y: 1.9 }));
      st.interact = {
        id: `portal_${p.id}`,
        position: pos,
        radius: 7,
        prompt: () => {
          const cur = states.get(p.id)?.claim ?? c;
          if (myPlot === p.id) return "Enter your mine";
          if (cur.policy === "closed") return `${cur.company} · closed to visitors`;
          return `Request a tour of ${cur.company}`;
        },
        onInteract: () => {
          const cur = states.get(p.id)?.claim ?? c;
          if (myPlot !== p.id && cur.policy === "closed") return;
          on().portal?.(p.id);
        },
      };
    } else {
      const pos = new THREE.Vector3().setFromMatrixPosition(pieceMatrix(p, { id: "sign_forsale", x: FOR_SALE.x, z: FOR_SALE.z, y: 1.6 }));
      st.interact = {
        id: `forsale_${p.id}`,
        position: pos,
        radius: 5,
        prompt: () => `Claim No. ${p.id} — $${(CLAIM_PRICE / 100).toLocaleString("en-US")}`,
        onInteract: () => on().forSale?.(p.id),
      };
    }
    interactables.push(st.interact);
    return st;
  }

  return sys;
}

/** safety-yellow flag on a pole marking your own claim (cloth waves in the vertex shader) */
function makeFlag(): THREE.Mesh {
  const g = new THREE.PlaneGeometry(1.6, 1.0, 16, 8).translate(0.8, 0, 0);
  const pole = new THREE.CylinderGeometry(0.04, 0.05, 7, 8).translate(0, 3.5, 0);
  const t = { value: 0 };
  const mat = new THREE.MeshStandardMaterial({ color: "#f2b705", roughness: 0.75, side: THREE.DoubleSide });
  mat.userData.t = t;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uT = t;
    sh.vertexShader = "uniform float uT;\n" + sh.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       float k = position.x / 1.6;
       transformed.z += sin( uT * 5.0 - position.x * 4.0 ) * 0.14 * k + sin( uT * 3.1 - position.x * 2.3 + position.y ) * 0.06 * k;
       transformed.y -= k * k * 0.12;`,
    );
  };
  mat.customProgramCacheKey = () => "claim_flag_v1";
  const cloth = new THREE.Mesh(g, mat);
  cloth.position.set(0.05, 6.4, 0);
  cloth.castShadow = true;
  const poleMesh = new THREE.Mesh(pole, new THREE.MeshStandardMaterial({ color: "#b8bcc0", metalness: 1, roughness: 0.4 }));
  poleMesh.castShadow = true;
  const holder = new THREE.Mesh(new THREE.BufferGeometry(), mat);
  holder.add(poleMesh, cloth);
  (holder as THREE.Mesh & { material: THREE.Material }).material = mat;
  return holder;
}
