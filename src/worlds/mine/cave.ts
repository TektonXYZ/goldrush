// Procedural rock: the whole mine is one signed-distance field (air < 0 < rock) built from tunnel segments
// with a blasted-arch profile, vaulted rooms, the shaft and rock pillars, then roughened with rock-character
// displacement (overbreak bulges + faceted joint planes + shale strata). Chunks of it are meshed with surface
// nets on ONE global lattice (so neighbouring chunks share vertices exactly: no cracks), and every vertex gets
// baked attributes: cavity/AO tint, lamp irradiance (with soft SDF shadows), emergency-light irradiance,
// wetness and a floor mask, which the rock shader turns into a lit, wet, gritty mine.
import * as THREE from "three";
import { chisel, clamp, hash3, Simplex3, smoothstep } from "./noise";

export interface RockStyle {
  seed: number;
  bulge: number;
  bulgeFreq: number;
  facetAmp: number;
  facetCell: number;
  /** < 1 squashes facet cells vertically (laminated rock) */
  flatten: number;
  strata: number;
  strataSpacing: number;
  micro: number;
  floorAmp: number;
  wet: number;
  /** albedo multipliers baked into vertex colour for stains (rgb) */
  stain: [number, number, number];
  stainAmt: number;
}

const enum K {
  Seg = 0,
  Room = 1,
  Box = 2,
  Outside = 3,
  Pillar = 4,
}

export class Prim {
  kind = 0;
  x0 = 0; y0 = 0; z0 = 0; x1 = 0; y1 = 0; z1 = 0;
  ax = 0; az = 0; bx = 0; bz = 0; dx = 0; dz = 0; il = 0;
  cx = 0; cz = 0; c = 1; s = 0; hx = 0; hz = 0;
  floor = 0; height = 0; hw = 0; rt = 0; rb = 0; rc = 0; r = 0;
  disp = 1;
}

const MARGIN = 3.2;

function profile(a: number, v: number, h: number, rt: number, rb: number): number {
  const hh = h * 0.5;
  const r = v > hh ? rt : rb;
  const qx = a + r, qy = Math.abs(v - hh) - hh + r;
  const mx = qx > 0 ? qx : 0, my = qy > 0 ? qy : 0;
  return Math.sqrt(mx * mx + my * my) + Math.min(Math.max(qx, qy), 0) - r;
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

export interface Lamp {
  x: number;
  y: number;
  z: number;
  /** optional beam: unit direction + cosine of the outer cone (floodlights); omni when absent */
  dx?: number;
  dy?: number;
  dz?: number;
  cos?: number;
  /** linear rgb × intensity (candela-ish, like three's point lights) */
  r: number;
  g: number;
  b: number;
  range: number;
}

/** everything needed to rebuild the field in a worker (plain data, structured-clone friendly) */
export interface FieldDesc {
  seed: number;
  /** rock style per level 0..4 */
  styles: RockStyle[];
  /** floor height per level 0..4 */
  floors: number[];
  prims: Prim[];
}

function levelIndex(y: number): number {
  return y > -10 ? 0 : y > -30 ? 1 : y > -50 ? 2 : y > -70 ? 3 : 4;
}

export function buildField(desc: FieldDesc): CaveField {
  const at = desc.styles.map((style, i) => ({ style, floor: desc.floors[i] }));
  const f = new CaveField((y) => at[levelIndex(y)], desc.seed);
  for (const p of desc.prims) f.prims.push(Object.assign(new Prim(), p));
  return f;
}

export class CaveField {
  readonly prims: Prim[] = [];
  private simplex: Simplex3;
  /** style + floor height by y (the field spans every level) */
  constructor(readonly styleAt: (y: number) => { style: RockStyle; floor: number }, seed = 7) {
    this.simplex = new Simplex3(seed);
  }

  private push(p: Prim) {
    this.prims.push(p);
    return p;
  }

  /** a straight tunnel piece (XZ from a to b at floor y) with the blasted-arch profile */
  seg(ax: number, az: number, bx: number, bz: number, floor: number, w: number, h: number, rt = 1.55, rb = 0.25, disp = 1) {
    const p = new Prim();
    p.kind = K.Seg;
    p.ax = ax; p.az = az; p.bx = bx; p.bz = bz;
    p.dx = bx - ax; p.dz = bz - az;
    p.il = 1 / Math.max(1e-6, p.dx * p.dx + p.dz * p.dz);
    p.floor = floor; p.height = h; p.hw = w / 2; p.rt = rt; p.rb = rb; p.disp = disp;
    p.x0 = Math.min(ax, bx) - w / 2; p.x1 = Math.max(ax, bx) + w / 2;
    p.z0 = Math.min(az, bz) - w / 2; p.z1 = Math.max(az, bz) + w / 2;
    p.y0 = floor; p.y1 = floor + h;
    return this.push(p);
  }

  /** a vaulted chamber: plan = rounded rectangle (half extents hx × hz, yaw), walls curving into the roof */
  room(cx: number, cz: number, yaw: number, hx: number, hz: number, floor: number, h: number, rt: number, rc = 0.8, rb = 0.3, disp = 1) {
    const p = new Prim();
    p.kind = K.Room;
    p.cx = cx; p.cz = cz; p.c = Math.cos(yaw); p.s = Math.sin(yaw);
    p.hx = hx; p.hz = hz; p.floor = floor; p.height = h; p.rt = rt; p.rc = rc; p.rb = rb; p.disp = disp;
    const ex = Math.abs(p.c) * hx + Math.abs(p.s) * hz, ez = Math.abs(p.s) * hx + Math.abs(p.c) * hz;
    p.x0 = cx - ex; p.x1 = cx + ex; p.z0 = cz - ez; p.z1 = cz + ez; p.y0 = floor; p.y1 = floor + h;
    return this.push(p);
  }

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, disp = 0.2) {
    const p = new Prim();
    p.kind = K.Box;
    p.x0 = x0; p.y0 = y0; p.z0 = z0; p.x1 = x1; p.y1 = y1; p.z1 = z1; p.disp = disp;
    return this.push(p);
  }

  /** open air beyond a cliff face at z > zc above the floor (the portal mouth) */
  outside(zc: number, floor: number, x0: number, x1: number, y1: number) {
    const p = new Prim();
    p.kind = K.Outside;
    p.z0 = zc; p.z1 = zc + 40; p.x0 = x0; p.x1 = x1; p.y0 = floor; p.y1 = y1; p.floor = floor; p.disp = 0.7;
    return this.push(p);
  }

  /** a rock column left standing in a chamber */
  pillar(cx: number, cz: number, r: number, y0: number, y1: number) {
    const p = new Prim();
    p.kind = K.Pillar;
    p.cx = cx; p.cz = cz; p.r = r;
    p.x0 = cx - r; p.x1 = cx + r; p.z0 = cz - r; p.z1 = cz + r; p.y0 = y0; p.y1 = y1;
    return this.push(p);
  }

  private primDist(p: Prim, x: number, y: number, z: number): number {
    switch (p.kind) {
      case K.Seg: {
        let t = ((x - p.ax) * p.dx + (z - p.az) * p.dz) * p.il;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ux = x - (p.ax + t * p.dx), uz = z - (p.az + t * p.dz);
        return profile(Math.sqrt(ux * ux + uz * uz) - p.hw, y - p.floor, p.height, p.rt, p.rb);
      }
      case K.Room: {
        const rx = x - p.cx, rz = z - p.cz;
        const lx = rx * p.c - rz * p.s, lz = rx * p.s + rz * p.c;
        const qx = Math.abs(lx) - p.hx + p.rc, qz = Math.abs(lz) - p.hz + p.rc;
        const mx = qx > 0 ? qx : 0, mz = qz > 0 ? qz : 0;
        const a = Math.sqrt(mx * mx + mz * mz) + Math.min(Math.max(qx, qz), 0) - p.rc;
        return profile(a, y - p.floor, p.height, p.rt, p.rb);
      }
      case K.Box: {
        const cx = (p.x0 + p.x1) / 2, cy = (p.y0 + p.y1) / 2, cz = (p.z0 + p.z1) / 2;
        const qx = Math.abs(x - cx) - (p.x1 - p.x0) / 2, qy = Math.abs(y - cy) - (p.y1 - p.y0) / 2, qz = Math.abs(z - cz) - (p.z1 - p.z0) / 2;
        const mx = qx > 0 ? qx : 0, my = qy > 0 ? qy : 0, mz = qz > 0 ? qz : 0;
        return Math.sqrt(mx * mx + my * my + mz * mz) + Math.min(Math.max(qx, qy, qz), 0);
      }
      case K.Outside:
        return Math.max(p.z0 - z, p.floor - y);
      default:
        return 1e9;
    }
  }

  /** the smooth union of every air primitive, minus pillars. Also reports the blended displacement weight. */
  base(x: number, y: number, z: number, list: Prim[] = this.prims): number {
    let d = MARGIN;
    let wsum = 0, dsum = 0;
    let rock = -1e9;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (x < p.x0 - MARGIN || x > p.x1 + MARGIN || y < p.y0 - MARGIN || y > p.y1 + MARGIN || z < p.z0 - MARGIN || z > p.z1 + MARGIN) continue;
      if (p.kind === K.Pillar) {
        const dx = x - p.cx, dz = z - p.cz;
        rock = Math.max(rock, p.r - Math.sqrt(dx * dx + dz * dz));
        continue;
      }
      const pd = this.primDist(p, x, y, z);
      d = smin(d, pd, 0.9);
      const w = pd < 1.6 ? (1.6 - pd) * (1.6 - pd) : 0;
      wsum += w;
      dsum += w * p.disp;
    }
    this.lastDisp = wsum > 0 ? dsum / wsum : 1;
    if (rock > -1e8) d = -smin(-d, -rock, 1.2);
    // floors are flat at the level's floor height. The smooth union sinks the floor wherever primitives
    // overlap (consecutive drift segments, station + drift + alcove mouths) by up to ~0.4 m, which left the
    // rails, timber sets, fans and machines (all placed on the level floor) floating. Below the floor is solid
    // rock, except down the shaft (the Box primitives).
    const floor = this.styleAt(y).floor;
    if (floor - y > d && !this.inShaft(x, z)) d = floor - y;
    return d;
  }

  private shafts: Prim[] | null = null;
  private inShaft(x: number, z: number): boolean {
    this.shafts ??= this.prims.filter((p) => p.kind === K.Box);
    for (const p of this.shafts) if (x > p.x0 && x < p.x1 && z > p.z0 && z < p.z1) return true;
    return false;
  }

  lastDisp = 1;

  /** rock-character displacement (metres) at a point, scaled by how rough that part of the mine is */
  disp(x: number, y: number, z: number, scale: number): number {
    const { style: st, floor } = this.styleAt(y);
    const n = this.simplex;
    const hf = y - floor;
    const wall = smoothstep(0.02, 1.0, hf);
    let d = 0;
    if (wall > 0) {
      d += st.bulge * n.fbm(x * st.bulgeFreq, y * st.bulgeFreq * 1.25, z * st.bulgeFreq, 3);
      const c = st.facetCell;
      d += st.facetAmp * 2.2 * (chisel(x / c, y / (c * st.flatten), z / c, st.seed) - 0.12);
      if (st.strata > 0) {
        const s = (y + 0.35 * n.noise(x * 0.11, 3.3, z * 0.11)) / st.strataSpacing;
        const g = s - Math.floor(s);
        const tri = g < 0.82 ? g / 0.82 : (1 - g) / 0.18;
        d += st.strata * (tri - 0.5) * 2;
      }
      d += st.micro * n.noise(x * 2.4, y * 2.4, z * 2.4);
      d *= scale;
    }
    const fd = st.floorAmp * n.fbm(x * 0.55, 1.7, z * 0.55, 2);
    return fd * (1 - wall) + d * wall;
  }

  /** the full field: base + displacement inside a band around the surface */
  full(x: number, y: number, z: number, list: Prim[] = this.prims): number {
    const b = this.base(x, y, z, list);
    if (b > 2.2 || b < -2.2) return b;
    return b + this.disp(x, y, z, this.lastDisp);
  }

  /** prims whose (expanded) bounds touch a box */
  cull(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Prim[] {
    return this.prims.filter((p) => !(p.x1 + MARGIN < x0 || p.x0 - MARGIN > x1 || p.y1 + MARGIN < y0 || p.y0 - MARGIN > y1 || p.z1 + MARGIN < z0 || p.z0 - MARGIN > z1));
  }

  /** march from a point toward the air along `dir` until the surface: for placing props/veins on rock */
  surfaceAlong(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT = 14): { t: number; p: THREE.Vector3; n: THREE.Vector3 } | null {
    let t = 0;
    let prev = this.full(ox, oy, oz);
    if (prev > 0) return null;
    for (let i = 0; i < 400 && t < maxT; i++) {
      const step = Math.max(0.04, Math.min(0.25, -prev * 0.6));
      const nt = t + step;
      const v = this.full(ox + dx * nt, oy + dy * nt, oz + dz * nt);
      if (v >= 0) {
        // bisect
        let a = t, b = nt;
        for (let k = 0; k < 10; k++) {
          const m = (a + b) / 2;
          if (this.full(ox + dx * m, oy + dy * m, oz + dz * m) >= 0) b = m;
          else a = m;
        }
        const p = new THREE.Vector3(ox + dx * b, oy + dy * b, oz + dz * b);
        return { t: b, p, n: this.normal(p.x, p.y, p.z) };
      }
      prev = v;
      t = nt;
    }
    return null;
  }

  /** air-facing unit normal (−∇f) */
  normal(x: number, y: number, z: number, e = 0.09, out = new THREE.Vector3()): THREE.Vector3 {
    const gx = this.full(x + e, y, z) - this.full(x - e, y, z);
    const gy = this.full(x, y + e, z) - this.full(x, y - e, z);
    const gz = this.full(x, y, z + e) - this.full(x, y, z - e);
    return out.set(-gx, -gy, -gz).normalize();
  }
}

// ------------------------------------------------------------------ surface nets on the global lattice

export const LATTICE = { ox: -64, oy: -100, oz: -40 };

export interface ChunkSpec {
  /** world-space box to mesh (snapped to the lattice) */
  min: [number, number, number];
  max: [number, number, number];
  h: number;
}

export interface BakeSpec {
  lamps: Lamp[];
  emerg: Lamp[];
  /** lighting-upgrade layers (string lights, floodlights, LED high-bays): scalar intensity in `r` */
  tiers?: Lamp[][];
}

export interface RawChunk {
  pos: Float32Array;
  normal: Float32Array;
  color: Float32Array;
  light: Float32Array;
  misc: Float32Array;
  /** per vertex: irradiance from the three lighting-upgrade layers (scalars, coloured in the shader) */
  tier: Float32Array;
  index: Uint32Array;
  verts: number;
  tris: number;
  ms: number;
}

const EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7], // x edges
  [0, 2], [1, 3], [4, 6], [5, 7], // y edges
  [0, 4], [1, 5], [2, 6], [3, 7], // z edges
];

export function meshChunkRaw(field: CaveField, spec: ChunkSpec, bake: BakeSpec): RawChunk | null {
  const t0 = performance.now();
  const h = spec.h;
  const { ox, oy, oz } = LATTICE;
  // round (not floor/ceil) so two chunks sharing a boundary agree on who owns the lattice layer there
  const i0 = Math.round((spec.min[0] - ox) / h), j0 = Math.round((spec.min[1] - oy) / h), k0 = Math.round((spec.min[2] - oz) / h);
  const i1 = Math.round((spec.max[0] - ox) / h), j1 = Math.round((spec.max[1] - oy) / h), k1 = Math.round((spec.max[2] - oz) / h);
  // points [i0-1, i1] inclusive
  const nx = i1 - i0 + 2, ny = j1 - j0 + 2, nz = k1 - k0 + 2;
  const bx = ox + (i0 - 1) * h, by = oy + (j0 - 1) * h, bz = oz + (k0 - 1) * h;
  const list = field.cull(bx - 1, by - 1, bz - 1, bx + nx * h + 1, by + ny * h + 1, bz + nz * h + 1);
  if (!list.length) return null;
  const N = nx * ny * nz;
  const f = new Float32Array(N);
  // field values: per z slice, the prims that can matter
  for (let c = 0; c < nz; c++) {
    const z = bz + c * h;
    const slice = list.filter((p) => z >= p.z0 - MARGIN && z <= p.z1 + MARGIN);
    for (let b = 0; b < ny; b++) {
      const y = by + b * h;
      const row = (c * ny + b) * nx;
      for (let a = 0; a < nx; a++) {
        const x = bx + a * h;
        if (!slice.length) {
          f[row + a] = MARGIN;
          continue;
        }
        f[row + a] = field.full(x, y, z, slice);
      }
    }
  }
  // one vertex per sign-changing cell
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const pos: number[] = [];
  const cidx = (a: number, b: number, c: number) => a + (nx - 1) * (b + (ny - 1) * c);
  const corner = new Float32Array(8);
  for (let c = 0; c < nz - 1; c++)
    for (let b = 0; b < ny - 1; b++)
      for (let a = 0; a < nx - 1; a++) {
        let mask = 0;
        for (let q = 0; q < 8; q++) {
          const v = f[(a + (q & 1)) + nx * ((b + ((q >> 1) & 1)) + ny * (c + ((q >> 2) & 1)))];
          corner[q] = v;
          if (v > 0) mask |= 1 << q;
        }
        if (mask === 0 || mask === 255) continue;
        let sx = 0, sy = 0, sz = 0, cnt = 0;
        for (let e = 0; e < 12; e++) {
          const [p, q] = EDGES[e];
          const vp = corner[p], vq = corner[q];
          if (vp > 0 === vq > 0) continue;
          const t = vp / (vp - vq);
          const px = (p & 1), py = (p >> 1) & 1, pz = (p >> 2) & 1;
          const qx = (q & 1), qy = (q >> 1) & 1, qz = (q >> 2) & 1;
          sx += px + (qx - px) * t;
          sy += py + (qy - py) * t;
          sz += pz + (qz - pz) * t;
          cnt++;
        }
        cellVert[cidx(a, b, c)] = pos.length / 3;
        pos.push(bx + (a + sx / cnt) * h, by + (b + sy / cnt) * h, bz + (c + sz / cnt) * h);
      }
  const nv = pos.length / 3;
  if (!nv) return null;
  // quads for every OWNED sign-changing lattice edge (lower endpoint inside [i0, i1) etc.)
  const idx: number[] = [];
  const P = (k: number) => [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]];
  const quad = (v0: number, v1: number, v2: number, v3: number, flip: boolean) => {
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return;
    // split along the shorter diagonal
    const a = P(v0), b = P(v1), c = P(v2), d = P(v3);
    const d02 = (a[0] - c[0]) ** 2 + (a[1] - c[1]) ** 2 + (a[2] - c[2]) ** 2;
    const d13 = (b[0] - d[0]) ** 2 + (b[1] - d[1]) ** 2 + (b[2] - d[2]) ** 2;
    if (d02 <= d13) {
      if (flip) idx.push(v0, v2, v1, v0, v3, v2);
      else idx.push(v0, v1, v2, v0, v2, v3);
    } else {
      if (flip) idx.push(v0, v3, v1, v1, v3, v2);
      else idx.push(v0, v1, v3, v1, v2, v3);
    }
  };
  const F = (a: number, b: number, c: number) => f[a + nx * (b + ny * c)];
  for (let c = 1; c < nz - 1; c++)
    for (let b = 1; b < ny - 1; b++)
      for (let a = 1; a < nx - 1; a++) {
        const v = F(a, b, c);
        const inRock = v > 0;
        // x edge (a,b,c)→(a+1,b,c): cells around it share a, vary b-1..b, c-1..c
        if (inRock !== F(a + 1, b, c) > 0) {
          quad(cellVert[cidx(a, b - 1, c - 1)], cellVert[cidx(a, b, c - 1)], cellVert[cidx(a, b, c)], cellVert[cidx(a, b - 1, c)], inRock);
        }
        if (inRock !== F(a, b + 1, c) > 0) {
          quad(cellVert[cidx(a - 1, b, c - 1)], cellVert[cidx(a - 1, b, c)], cellVert[cidx(a, b, c)], cellVert[cidx(a, b, c - 1)], inRock);
        }
        if (inRock !== F(a, b, c + 1) > 0) {
          quad(cellVert[cidx(a - 1, b - 1, c)], cellVert[cidx(a, b - 1, c)], cellVert[cidx(a, b, c)], cellVert[cidx(a - 1, b, c)], inRock);
        }
      }
  // per-vertex attributes
  const normals = new Float32Array(nv * 3);
  const colors = new Float32Array(nv * 3);
  const light = new Float32Array(nv * 3);
  const misc = new Float32Array(nv * 4);
  const tier = new Float32Array(nv * 3);
  const n = new THREE.Vector3();
  const near = (l: Lamp) => l.x > bx - l.range && l.x < bx + nx * h + l.range && l.y > by - l.range && l.y < by + ny * h + l.range && l.z > bz - l.range && l.z < bz + nz * h + l.range;
  const tierLamps = (bake.tiers ?? []).map((list) => list.filter(near));
  const lamps = bake.lamps.filter((l) => l.x > bx - l.range && l.x < bx + nx * h + l.range && l.y > by - l.range && l.y < by + ny * h + l.range && l.z > bz - l.range && l.z < bz + nz * h + l.range);
  const emerg = bake.emerg.filter((l) => l.x > bx - l.range && l.x < bx + nx * h + l.range && l.y > by - l.range && l.y < by + ny * h + l.range && l.z > bz - l.range && l.z < bz + nz * h + l.range);
  const simplex = new Simplex3(31);
  for (let v = 0; v < nv; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    field.normal(x, y, z, 0.07, n);
    normals[v * 3] = n.x;
    normals[v * 3 + 1] = n.y;
    normals[v * 3 + 2] = n.z;
    // ambient occlusion: how much rock crowds the hemisphere above the surface
    let occ = 0;
    const ds = [0.12, 0.3, 0.7, 1.5, 3];
    const ws = [1.4, 1.0, 0.7, 0.45, 0.3];
    for (let s = 0; s < ds.length; s++) {
      const dd = ds[s];
      const fv = s < 3 ? field.full(x + n.x * dd, y + n.y * dd, z + n.z * dd, list) : field.base(x + n.x * dd, y + n.y * dd, z + n.z * dd, list);
      occ += ws[s] * Math.max(0, dd + fv) / dd;
    }
    const ao = clamp(1 - occ * 0.32, 0.08, 1);
    const cav = clamp(1 - Math.max(0, 0.12 + field.full(x + n.x * 0.12, y + n.y * 0.12, z + n.z * 0.12, list)) / 0.12, 0, 1);
    const { style: st, floor } = field.styleAt(y);
    const hf = y - floor;
    const floorMask = smoothstep(0.55, 0.85, n.y) * (1 - smoothstep(0.25, 0.9, hf));
    // wetness: seeping patches, drip streaks down the walls, puddles on the floor
    // seeps darken walls and floors; a ceiling only drips (patches there just mirror the dark)
    const patch = smoothstep(0.15, 0.6, simplex.fbm(x * 0.21, y * 0.12, z * 0.21, 3)) * smoothstep(-0.55, 0.05, n.y);
    const streak = smoothstep(0.35, 0.75, simplex.noise(x * 1.6, y * 0.09, z * 1.6)) * smoothstep(0.2, 1.6, hf) * (1 - floorMask);
    const puddle = floorMask * smoothstep(0.25, 0.6, simplex.fbm(x * 0.17, 9.1, z * 0.17, 2));
    const wet = clamp((patch * 0.55 + streak * 0.8 + puddle) * st.wet, 0, 1);
    // tint: big soft variation, stains where water runs, darker grime toward the floor
    const varA = 1 + 0.22 * simplex.fbm(x * 0.09, y * 0.2, z * 0.09, 3);
    const stain = clamp((streak * 0.9 + patch * 0.35) * st.stainAmt, 0, 1);
    const grime = 0.62 + 0.38 * smoothstep(0, 1.6, hf);
    const speck = 0.92 + 0.16 * hash3(Math.floor(x * 3), Math.floor(y * 3), Math.floor(z * 3), 5);
    const base = ao * varA * grime * speck;
    colors[v * 3] = base * (1 + (st.stain[0] - 1) * stain);
    colors[v * 3 + 1] = base * (1 + (st.stain[1] - 1) * stain);
    colors[v * 3 + 2] = base * (1 + (st.stain[2] - 1) * stain);
    // baked lamp light (same falloff as three's point lights: 1/d² windowed by the range)
    let lr = 0, lg = 0, lb = 0;
    for (const L of lamps) {
      const dx = L.x - x, dy = L.y - y, dz = L.z - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > L.range * L.range) continue;
      const d = Math.sqrt(d2);
      const ndl = (dx * n.x + dy * n.y + dz * n.z) / d;
      const win = 1 - (d / L.range) ** 4;
      let cone = 1;
      if (L.cos !== undefined) {
        const c = -(dx * L.dx! + dy * L.dy! + dz * L.dz!) / d;
        cone = 0.1 + 0.9 * smoothstep(L.cos - 0.2, L.cos + 0.12, c);
      }
      const att = ((win * win) / Math.max(d2, 0.25)) * cone;
      if (ndl <= 0) {
        const fill = ((0.2 * win * win) / (d2 + 3.5)) * 0.35 * cone;
        lr += L.r * fill;
        lg += L.g * fill;
        lb += L.b * fill;
        continue;
      }
      const vis = softShadow(field, list, x + n.x * 0.06, y + n.y * 0.06, z + n.z * 0.06, dx / d, dy / d, dz / d, d - 0.35);
      // + a crude one-bounce fill: lamp light scattered off the surrounding rock reaches every face a little
      const k = ndl * att * vis + ((0.2 * win * win) / (d2 + 3.5)) * (0.35 + 0.65 * vis) * cone;
      lr += L.r * k;
      lg += L.g * k;
      lb += L.b * k;
    }
    // bounce: a little of the lamp light fills the crevices (otherwise lit tunnels look like cut-outs)
    light[v * 3] = lr;
    light[v * 3 + 1] = lg;
    light[v * 3 + 2] = lb;
    let em = 0;
    for (const L of emerg) {
      const dx = L.x - x, dy = L.y - y, dz = L.z - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > L.range * L.range) continue;
      const d = Math.sqrt(d2);
      const ndl = (dx * n.x + dy * n.y + dz * n.z) / d;
      if (ndl <= 0) continue;
      const win = 1 - (d / L.range) ** 4;
      const vis = softShadow(field, list, x + n.x * 0.06, y + n.y * 0.06, z + n.z * 0.06, dx / d, dy / d, dz / d, d - 0.3);
      em += L.r * ndl * ((win * win) / Math.max(d2, 0.25)) * vis;
    }
    // lighting upgrades: string lights hang in open air along the drift (no shadow test), floods and
    // high-bays get a short shadow march so pillars and corners still throw shade
    for (let t = 0; t < tierLamps.length; t++) {
      let acc = 0;
      for (const L of tierLamps[t]) {
        const dx = L.x - x, dy = L.y - y, dz = L.z - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > L.range * L.range) continue;
        const d = Math.sqrt(d2);
        const win = 1 - (d / L.range) ** 4;
        let cone = 1;
        if (L.cos !== undefined) {
          const c = -(dx * L.dx! + dy * L.dy! + dz * L.dz!) / d;
          cone = 0.12 + 0.88 * smoothstep(L.cos - 0.22, L.cos + 0.12, c);
        }
        const ndl = (dx * n.x + dy * n.y + dz * n.z) / d;
        const fill = ((0.22 * win * win) / (d2 + 3.5)) * cone;
        if (ndl <= 0) {
          acc += L.r * fill * 0.35;
          continue;
        }
        const vis = t === 0 ? 1 : quickShadow(field, list, x + n.x * 0.06, y + n.y * 0.06, z + n.z * 0.06, dx / d, dy / d, dz / d, d - 0.3);
        acc += L.r * (((ndl * win * win) / Math.max(d2, 0.25)) * cone * vis + fill * (0.35 + 0.65 * vis));
      }
      tier[v * 3 + t] = acc;
    }
    misc[v * 4] = wet;
    misc[v * 4 + 1] = floorMask;
    misc[v * 4 + 2] = em;
    misc[v * 4 + 3] = cav;
  }
  const index = new Uint32Array(idx);
  const posArr = new Float32Array(pos);
  orientToNormals(index, posArr, normals);
  return { pos: posArr, normal: normals, color: colors, light, misc, tier, index, verts: nv, tris: idx.length / 3, ms: performance.now() - t0 };
}

export function toGeometry(raw: RawChunk): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(raw.pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(raw.normal, 3));
  g.setAttribute("color", new THREE.BufferAttribute(raw.color, 3));
  g.setAttribute("aLight", new THREE.BufferAttribute(raw.light, 3));
  g.setAttribute("aMisc", new THREE.BufferAttribute(raw.misc, 4));
  g.setAttribute("aTier", new THREE.BufferAttribute(raw.tier, 3));
  g.setIndex(new THREE.BufferAttribute(raw.verts > 65535 ? raw.index : new Uint16Array(raw.index), 1));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

/**
 * Penumbra-ish visibility from a surface point toward a lamp. The first metre marches the FULL (displaced)
 * field: a vertex in a recess sits inside the undisplaced base volume, so marching the base field from there
 * would call every recess shadowed. Beyond that the cheap base field handles walls, pillars and corners.
 */
function softShadow(field: CaveField, list: Prim[], x: number, y: number, z: number, dx: number, dy: number, dz: number, maxT: number): number {
  let t = 0.18;
  let res = 1;
  for (let i = 0; i < 28 && t < maxT; i++) {
    const px = x + dx * t, py = y + dy * t, pz = z + dz * t;
    const v = -(t < 1.1 ? field.full(px, py, pz, list) : field.base(px, py, pz, list));
    if (v < 0.015) return 0.06;
    res = Math.min(res, (5 * v) / t);
    t += clamp(v * 0.8, 0.1, 1.6);
  }
  return clamp(res, 0.06, 1);
}

/** a cheaper visibility test for the many upgrade lamps: 12 steps, full field only right off the surface */
function quickShadow(field: CaveField, list: Prim[], x: number, y: number, z: number, dx: number, dy: number, dz: number, maxT: number): number {
  let t = 0.18;
  let res = 1;
  for (let i = 0; i < 12 && t < maxT; i++) {
    const px = x + dx * t, py = y + dy * t, pz = z + dz * t;
    const v = -(t < 0.7 ? field.full(px, py, pz, list) : field.base(px, py, pz, list));
    if (v < 0.015) return 0.1;
    res = Math.min(res, (4 * v) / t);
    t += clamp(v * 0.9, 0.15, 2.2);
  }
  return clamp(res, 0.1, 1);
}

function orientToNormals(idx: Uint32Array, p: Float32Array, nrm: Float32Array) {
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const nx = nrm[a] + nrm[b] + nrm[c], ny = nrm[a + 1] + nrm[b + 1] + nrm[c + 1], nz = nrm[a + 2] + nrm[b + 2] + nrm[c + 2];
    if (fx * nx + fy * ny + fz * nz < 0) {
      const t = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = t;
    }
  }
}
