// Eureka Gulch terrain: an analytic height field (valley floor → terrace A → terrace B → mountains, the
// railway pass in the west, roads, ramps, pads, the creek) and the polar-grid mesh built from it.
// The mesh is polar so the terrace edges and the cliffs behind the pads fall exactly on vertex rings.
import * as THREE from "three";
import { PLOT_D, VALLEY } from "../../../shared/plots";
import {
  A, ALL_PATHS, B, CREEK, DEG, RAIL, RAMPS, ROAD_A, ROAD_B, ROADS, SPUR, nearestPlot, padAt, passDist,
  terraceMask, townFlat, type Path,
} from "./layout";
import { Simplex, angDiff, clamp01, lerp, smooth } from "./noise";

// ------------------------------------------------------------------ path segment index

class SegIndex {
  private cells = new Map<number, number[]>();
  readonly ax: Float64Array;
  readonly az: Float64Array;
  readonly ay: Float64Array;
  readonly bx: Float64Array;
  readonly bz: Float64Array;
  readonly by: Float64Array;
  readonly path: Int32Array;
  readonly t0: Float64Array;
  readonly t1: Float64Array;
  constructor(public paths: Path[], private cell = 12) {
    let n = 0;
    for (const p of paths) n += p.pts.length - 1;
    this.ax = new Float64Array(n);
    this.az = new Float64Array(n);
    this.ay = new Float64Array(n);
    this.bx = new Float64Array(n);
    this.bz = new Float64Array(n);
    this.by = new Float64Array(n);
    this.path = new Int32Array(n);
    this.t0 = new Float64Array(n);
    this.t1 = new Float64Array(n);
    let k = 0;
    paths.forEach((p, pi) => {
      let total = 0;
      for (let i = 0; i < p.pts.length - 1; i++) total += Math.hypot(p.pts[i + 1].x - p.pts[i].x, p.pts[i + 1].z - p.pts[i].z);
      let acc = 0;
      for (let i = 0; i < p.pts.length - 1; i++) {
        const a = p.pts[i], b = p.pts[i + 1];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        this.ax[k] = a.x;
        this.az[k] = a.z;
        this.ay[k] = a.y;
        this.bx[k] = b.x;
        this.bz[k] = b.z;
        this.by[k] = b.y;
        this.path[k] = pi;
        this.t0[k] = acc / total;
        this.t1[k] = (acc + len) / total;
        acc += len;
        const m = p.half + p.shoulder;
        const x0 = Math.floor((Math.min(a.x, b.x) - m) / cell), x1 = Math.floor((Math.max(a.x, b.x) + m) / cell);
        const z0 = Math.floor((Math.min(a.z, b.z) - m) / cell), z1 = Math.floor((Math.max(a.z, b.z) + m) / cell);
        for (let ix = x0; ix <= x1; ix++) {
          for (let iz = z0; iz <= z1; iz++) {
            const key = (ix + 2048) * 4096 + (iz + 2048);
            let arr = this.cells.get(key);
            if (!arr) this.cells.set(key, (arr = []));
            arr.push(k);
          }
        }
        k++;
      }
    });
  }

  candidates(x: number, z: number): number[] | undefined {
    return this.cells.get((Math.floor(x / this.cell) + 2048) * 4096 + (Math.floor(z / this.cell) + 2048));
  }
}

// ------------------------------------------------------------------ the field

export interface TerrainSample {
  h: number;
  /** packed dirt: roads, ramps, terrace roads, pads, the town */
  road: number;
  /** gravel: rail ballast, yards, creek banks */
  gravel: number;
  /** creek bed */
  wet: number;
  /** loose rock at wall feet, in cuttings */
  scree: number;
  /** 0..1: inside a cut rock wall (terrace cliffs, cuttings, ramp cuts) */
  wall: number;
  /** distance to the creek centre line (m) */
  creekD: number;
}

const S = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export class TerrainField {
  readonly n1 = new Simplex(1849);
  readonly n2 = new Simplex(77);
  readonly n3 = new Simplex(2026);
  readonly n4 = new Simplex(31);
  readonly n5 = new Simplex(555);
  private seg = new SegIndex(ALL_PATHS);
  private pathKind: Path["kind"][] = ALL_PATHS.map((p) => p.kind);
  private pathHalf = ALL_PATHS.map((p) => p.half);
  private pathShoulder = ALL_PATHS.map((p) => p.shoulder);
  /** best weight / target y per path for the current sample (scratch) */
  private pw = new Float64Array(ALL_PATHS.length);
  private py = new Float64Array(ALL_PATHS.length);
  private pd = new Float64Array(ALL_PATHS.length);
  private pt = new Float64Array(ALL_PATHS.length);
  /** creek water level along the path (monotone downstream), sampled at CREEK.pts */
  creekLevel: Float64Array = new Float64Array(0);
  private creekIdx = ALL_PATHS.indexOf(CREEK);
  private noCreek = false;
  private out: TerrainSample = { h: 0, road: 0, gravel: 0, wet: 0, scree: 0, wall: 0, creekD: 1e9 };
  /** azimuth of the sun: the mountains are kept low on that side so the valley still gets the light */
  sunAz: number;

  constructor(sunAz: number) {
    this.sunAz = sunAz;
    // the creek's water level: the uncarved ground along its course, smoothed, never rising downstream
    this.noCreek = true;
    const pts = CREEK.pts;
    const raw = pts.map((p) => this.sample(p.x, p.z).h);
    this.noCreek = false;
    const lv = new Float64Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      let acc = 0, n = 0;
      for (let k = -4; k <= 4; k++) {
        const j = Math.min(pts.length - 1, Math.max(0, i + k));
        acc += raw[j];
        n++;
      }
      const v = acc / n - 0.25;
      lv[i] = i === 0 ? v : Math.min(lv[i - 1] - 0.004, v);
    }
    this.creekLevel = lv;
  }

  /** water level at path parameter t (0..1 along the creek) */
  creekLevelAt(t: number): number {
    const lv = this.creekLevel;
    if (!lv.length) return 0;
    const f = Math.min(lv.length - 1, Math.max(0, t * (lv.length - 1)));
    const i = Math.floor(f);
    const k = f - i;
    return lv[i] + (lv[Math.min(lv.length - 1, i + 1)] - lv[i]) * k;
  }

  /** gentle valley-floor undulation (low octaves only: roads follow this) */
  floorBase(x: number, z: number): number {
    return 0.75 * this.n1.fbm(x / 95, z / 95, 2);
  }

  /** the terrace profile for one ring at radius r: shelf, cliff behind the pads, rounded top */
  private wall(r: number, notch: number, base: number, rib: number, cliffTop: number, top: number, rTop: number, y0: number): { y: number; wall: number } {
    // notch (behind a pad): a near-vertical rock cliff the portal sits in, then a rounded climb
    let yn: number, wn: number;
    if (r <= base) {
      yn = y0;
      wn = 0;
    } else if (r < base + 3.6) {
      const t = (r - base) / 3.6;
      yn = y0 + (cliffTop - y0) * (1 - Math.pow(1 - t, 1.5));
      wn = 1;
    } else {
      const t = clamp01((r - base - 3.6) / (rTop - base - 3.6));
      yn = cliffTop + (top - cliffTop) * (1 - (1 - t) * (1 - t));
      wn = 1 - t * 0.6;
    }
    // rib (between pads): the hillside comes forward, a steep rocky slope
    let yr: number, wr: number;
    if (r <= rib) {
      yr = y0;
      wr = 0;
    } else {
      const t = clamp01((r - rib) / (rTop - rib));
      yr = y0 + (top - y0) * (1 - (1 - t) * (1 - t) * (1 - t * 0.35));
      wr = t < 1 ? 0.75 : 0;
    }
    return { y: lerp(yr, yn, notch), wall: lerp(wr, wn, notch) };
  }

  /** natural terrain before roads/pads: floor, terraces, pass, mountains */
  natural(x: number, z: number, r: number, th: number, o: TerrainSample): number {
    const tm = terraceMask(th);
    const floor = this.floorBase(x, z) + 0.22 * this.n2.noise(x / 26, z / 26);
    let wall = 0;
    let scree = 0;

    // ---------------- terraces (outside the pass)
    let terr = floor;
    if (tm > 0 && r > 96) {
      const rs = 104 + 3.5 * this.n3.noise(Math.cos(th) * 3.1, Math.sin(th) * 3.1);
      if (r < A.inner) {
        // the grassy front slope up to terrace A
        const t = clamp01((r - rs) / (A.inner - rs));
        const s = S(t);
        const bump = Math.sin(Math.PI * t);
        terr = lerp(floor, A.y, s) + bump * (1.4 * this.n3.fbm(x / 34, z / 34, 3) - 2.2 * Math.max(0, this.n4.noise(x / 46, z / 46)) ** 2);
        wall = bump * 0.15;
      } else if (r < B.inner + 1) {
        const { d } = nearestPlot("A", th);
        const notch = 1 - smooth(4.4 * DEG, 6.6 * DEG, Math.abs(d));
        const ribR = 149 + 2.2 * this.n4.noise(Math.cos(th) * 9, Math.sin(th) * 9);
        // behind the portal (|x| < 8.5 m) the wall starts 4.2 m back so the adit's tunnel stub stays clear
        const lat = Math.abs(Math.sin(d) * r);
        const baseA = lerp(A.r + PLOT_D / 2 + 1.3, A.r + PLOT_D / 2 + 4.2, 1 - smooth(8.5, 10.5, lat));
        const w = this.wall(r, notch, baseA, ribR, A.y + 13.5, A.wallTop, B.inner, A.y);
        terr = w.y;
        wall = w.wall;
        if (wall > 0) {
          // rock relief on the cliff faces
          terr += wall * (1.3 * this.n5.fbm(x / 9, z / 9, 3) + 0.6 * this.n2.noise(x / 3.2, z / 3.2)) * smooth(0, 0.6, (r - (notch > 0.5 ? baseA : ribR)) / 4);
          scree = Math.max(scree, (1 - notch) * smooth(3, 0, Math.abs(r - ribR - 1)));
        } else terr += 0.05 * this.n2.noise(x / 7, z / 7);
      } else {
        const { d } = nearestPlot("B", th);
        const notch = 1 - smooth(3.5 * DEG, 5.2 * DEG, Math.abs(d));
        const ribR = 196 + 2.0 * this.n4.noise(Math.cos(th) * 11 + 5, Math.sin(th) * 11);
        const lat = Math.abs(Math.sin(d) * r);
        const baseB = lerp(B.r + PLOT_D / 2 + 1.3, B.r + PLOT_D / 2 + 4.2, 1 - smooth(8.5, 10.5, lat));
        const w = this.wall(r, notch, baseB, ribR, B.y + 13.5, B.wallTop, 226, B.y);
        terr = w.y;
        wall = w.wall;
        if (wall > 0) {
          terr += wall * (1.5 * this.n5.fbm(x / 10, z / 10, 3) + 0.7 * this.n2.noise(x / 3.4, z / 3.4)) * smooth(0, 0.6, (r - (notch > 0.5 ? baseB : ribR)) / 4);
          scree = Math.max(scree, (1 - notch) * smooth(3, 0, Math.abs(r - ribR - 1)));
        } else terr += 0.05 * this.n2.noise(x / 7, z / 7);
        if (r > 224) terr = B.wallTop + (r - 224) * 0.35 + 2.5 * this.n3.fbm(x / 30, z / 30, 3);
      }
    }

    // ---------------- the railway pass: a low river corridor between rising flanks
    let pass = floor;
    if (tm < 1) {
      const pdist = passDist(th);
      // corridor half-width grows westward; the flanks climb away from it
      const corridor = Math.abs(z - 14) - (18 + Math.max(0, -x - 112) * 0.12);
      const flank = smooth(0, 70, corridor) * (10 + 26 * smooth(130, 300, r));
      pass = floor * (1 - smooth(110, 160, r)) - 0.004 * Math.max(0, r - 112) + flank + 2.2 * this.n3.fbm(x / 60, z / 60, 3) * smooth(110, 200, r);
      // the knoll the track cuts through
      const sd = Math.hypot(x - SPUR.x, z - SPUR.z) / SPUR.r;
      if (sd < 1.6) pass += SPUR.h * Math.exp(-sd * sd * 1.6) * (0.8 + 0.4 * this.n5.fbm(x / 14, z / 14, 3));
      // past the terraces' ends the hillside rounds off into the pass
      pass = lerp(pass, Math.max(pass, terr * 0.85), smooth(VALLEY.railHalfAngle - 4 * DEG, VALLEY.railHalfAngle + 3 * DEG, pdist) * smooth(120, 150, r));
    }

    let h = lerp(pass, terr, tm);
    o.wall = wall * tm;
    o.scree = scree * tm;

    // ---------------- mountains: a forested shoulder behind the rim, then the range; low on the sunset side
    if (r > 218) {
      const env = smooth(222, 310, r) * 0.3 + smooth(270, 620, r) * 0.7;
      const sunSide = 1 - smooth(0.55, 1.35, Math.abs(angDiff(th, this.sunAz)));
      const amp = lerp(340, 70, sunSide);
      const big = this.n2.ridged(x / 760 + 3.1, z / 760 - 1.7, 5);
      const mid = this.n3.fbm(x / 210, z / 210, 4);
      const crags = this.n5.ridged(x / 75, z / 75, 3);
      let m = env * (amp * (0.28 + 0.72 * Math.pow(big, 1.35)) + 34 * mid + 12 * crags * env);
      if (r > 700) {
        const far = smooth(700, 1500, r);
        const fr = this.n4.ridged(x / 1300 + 9, z / 1300 - 4, 5);
        m += far * (60 + 560 * Math.pow(fr, 1.3)) * lerp(1, 0.25, sunSide);
      }
      h += m;
    }
    return h;
  }

  /** everything at (x, z): final height + surface masks */
  sample(x: number, z: number): TerrainSample {
    const o = this.out;
    o.road = o.gravel = o.wet = o.scree = o.wall = 0;
    o.creekD = 1e9;
    const r = Math.hypot(x, z);
    const th = Math.atan2(z, x);
    let h = this.natural(x, z, r, th, o);

    // ---------------- town pad
    if (r < 160) {
      const tf = townFlat(x, z);
      if (tf > 0) {
        h = lerp(h, 0.02 * this.n2.noise(x / 9, z / 9), tf);
        o.road = Math.max(o.road, tf * 0.75);
        o.gravel = Math.max(o.gravel, tf * 0.25);
        o.wall *= 1 - tf;
      }
    }

    // ---------------- terrace roads (front of each shelf)
    const tm = terraceMask(th);
    if (tm > 0.01) {
      const ra = smooth(ROAD_A.inner - 1.5, ROAD_A.inner + 0.5, r) * (1 - smooth(ROAD_A.outer - 0.5, ROAD_A.outer + 1.5, r));
      const rb = smooth(ROAD_B.inner - 1.5, ROAD_B.inner + 0.5, r) * (1 - smooth(ROAD_B.outer - 0.5, ROAD_B.outer + 1.5, r));
      o.road = Math.max(o.road, Math.max(ra, rb) * tm);
    }

    // ---------------- paths (roads, rail, ramps, creek)
    const cand = this.seg.candidates(x, z);
    if (cand) {
      const pw = this.pw, py = this.py, pd = this.pd;
      pw.fill(0);
      pd.fill(1e9);
      const sg = this.seg;
      for (let i = 0; i < cand.length; i++) {
        const k = cand[i];
        const ex = sg.bx[k] - sg.ax[k], ez = sg.bz[k] - sg.az[k];
        const l2 = ex * ex + ez * ez;
        let u = l2 > 0 ? ((x - sg.ax[k]) * ex + (z - sg.az[k]) * ez) / l2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const dx = x - (sg.ax[k] + ex * u), dz = z - (sg.az[k] + ez * u);
        const d = Math.sqrt(dx * dx + dz * dz);
        const p = sg.path[k];
        if (d < pd[p]) {
          pd[p] = d;
          py[p] = sg.ay[k] + (sg.by[k] - sg.ay[k]) * u;
          pw[p] = 1 - S((d - this.pathHalf[p]) / this.pathShoulder[p]);
          this.pt[p] = sg.t0[k] + (sg.t1[k] - sg.t0[k]) * u;
        }
      }
      // floor roads + street: follow the smooth floor, slightly sunk, packed dirt
      for (let p = 0; p < pw.length; p++) {
        if (pw[p] <= 0) continue;
        const kind = this.pathKind[p];
        if (kind === "road" || kind === "street") {
          const flat = this.floorBase(x, z) * (1 - townFlat(x, z)) - 0.05;
          h = lerp(h, flat, pw[p]);
          const core = 1 - S((pd[p] - this.pathHalf[p] + 0.6) / 1.6);
          o.road = Math.max(o.road, core);
          o.wall *= 1 - pw[p];
        }
      }
      // rail bed: a level grade through the pass (a rock cutting through the knoll)
      for (let p = 0; p < pw.length; p++) {
        if (pw[p] <= 0 || this.pathKind[p] !== "rail") continue;
        const above = h - RAIL.bedY;
        h = lerp(h, RAIL.bedY, pw[p]);
        const core = 1 - S((pd[p] - this.pathHalf[p]) / 0.8);
        o.gravel = Math.max(o.gravel, core);
        o.road = Math.max(o.road * (1 - core), (1 - core) * pw[p] * 0.6);
        if (above > 1.5 && core < 1) {
          // cut faces
          o.wall = Math.max(o.wall, (1 - core) * smooth(1.5, 5, above));
          o.scree = Math.max(o.scree, (1 - core) * 0.6);
        }
      }
      // ramps: carved into the slopes and walls, override everything natural
      for (let p = 0; p < pw.length; p++) {
        if (pw[p] <= 0 || this.pathKind[p] !== "ramp") continue;
        const above = h - py[p];
        h = lerp(h, py[p], pw[p]);
        const core = 1 - S((pd[p] - this.pathHalf[p] + 0.3) / 1.2);
        o.road = Math.max(o.road * (1 - core * 0.2), core);
        o.wall = lerp(o.wall, above > 2 ? smooth(2, 6, above) : 0, pw[p]) * (1 - core);
        if (above > 1.2) o.scree = Math.max(o.scree, (1 - core) * pw[p] * 0.8);
      }
    }

    // ---------------- pads: exactly flat
    if ((r > A.r - PLOT_D / 2 - 3 && r < A.r + PLOT_D / 2 + 3) || (r > B.r - PLOT_D / 2 - 3 && r < B.r + PLOT_D / 2 + 3)) {
      if (tm > 0.5) {
        const pad = padAt(x, z, 0.6);
        if (pad) {
          h = pad.y;
          o.road = Math.max(o.road, 0.85);
          o.gravel = Math.max(o.gravel, 0.3);
          o.wall = 0;
          o.scree *= 0.4;
        }
      }
    }

    // ---------------- the creek: a channel cut to the (monotone) water level, small levees where the ground dips
    const cp = this.creekIdx;
    if (cand && !this.noCreek && cp >= 0 && this.pd[cp] < 12) {
      const d = this.pd[cp];
      o.creekD = d;
      const level = this.creekLevelAt(this.pt[cp]);
      const inner = 1 - S(d / (CREEK.half + 0.5));
      const bank = 1 - S((d - CREEK.half) / CREEK.shoulder);
      if (bank > 0) {
        const floorY = level - 0.14 - 0.5 * inner;
        h = Math.min(h, lerp(h, floorY, bank));
        // keep the banks just above the water so the ribbon never shows its edges
        const lev = (1 - S((d - CREEK.half - 0.9) / 1.6)) * (1 - inner);
        if (d > CREEK.half * 0.9) h = Math.max(h, lerp(h, level + 0.12, lev));
        o.wet = Math.max(o.wet, 1 - S((d - CREEK.half * 0.55) / 1.2));
        o.gravel = Math.max(o.gravel, bank * 0.65 * (1 - o.wet));
        o.road *= 1 - bank;
      }
    }

    o.h = h;
    return o;
  }

  height(x: number, z: number): number {
    return this.sample(x, z).h;
  }

  /** forest density 0..1 (patches of pines on the slopes and the rim, sparse on the floor) */
  forest(x: number, z: number, h: number, slopeY: number): number {
    const r = Math.hypot(x, z);
    const patches = smooth(-0.35, 0.3, this.n4.fbm(x / 160, z / 160, 3) + 0.22 * this.n1.noise(x / 41, z / 41));
    let band = 0;
    if (r < 96) band = 0.035; // a few trees on the floor
    else if (r < 140) band = 0.16 * smooth(104, 118, r); // the front slope: scattered, the terraces stay in view
    else if (r < 216) band = 0.3; // terrace ribs/walls (rock mostly)
    else band = 1.0 * (1 - smooth(230, 380, h)) * smooth(218, 236, r); // mountainsides up to the tree line
    const steep = smooth(0.52, 0.74, slopeY);
    return clamp01(patches * band * steep * 1.35);
  }
}

// ------------------------------------------------------------------ mesh

export interface TerrainBuild {
  chunks: THREE.Mesh[];
  /** position-only, playable area, for the physics BVH */
  collision: THREE.BufferGeometry;
  stats: { verts: number; tris: number; ms: number };
}

interface Band {
  r0: number;
  r1: number;
  seg: number;
  sectors: number;
  rings: number[];
  /** include in collision */
  collide: boolean;
  shadow: boolean;
}

function ringsBetween(r0: number, r1: number, step: number | ((r: number) => number)): number[] {
  const out: number[] = [];
  let r = r0;
  while (r < r1 - 1e-6) {
    out.push(r);
    r += typeof step === "number" ? step : step(r);
  }
  out.push(r1);
  return out;
}

function bands(quality: number): Band[] {
  const q = quality; // 1 = full
  const fine = (r: number) => ((r > 163.5 && r < 174.5) || (r > 208.5 && r < 219.5) ? 0.5 : 1);
  return [
    { r0: 0, r1: 40, seg: Math.round(192 * q), sectors: 1, rings: ringsBetween(0, 40, 1), collide: true, shadow: true },
    { r0: 40, r1: 80, seg: Math.round(384 * q), sectors: 4, rings: ringsBetween(40, 80, 1), collide: true, shadow: true },
    { r0: 80, r1: 152, seg: Math.round(640 * q), sectors: 8, rings: ringsBetween(80, 152, 1), collide: true, shadow: true },
    { r0: 152, r1: 262, seg: Math.round(1280 * q), sectors: 20, rings: ringsBetween(152, 262, fine), collide: true, shadow: true },
    { r0: 262, r1: 640, seg: Math.round(640 * q), sectors: 16, rings: ringsBetween(262, 640, (r) => 1.7 + (r - 262) * 0.013), collide: false, shadow: true },
    { r0: 640, r1: 3400, seg: Math.round(320 * q), sectors: 8, rings: ringsBetween(640, 3400, (r) => 12 + (r - 640) * 0.075), collide: false, shadow: false },
  ];
}

/**
 * Build the terrain mesh. Every vertex carries the surface masks the splat shader needs:
 *   aSplat = (road, gravel, wet, scree), aMisc = (ao, forest, wall, creek distance / 10).
 */
export function buildTerrain(field: TerrainField, material: THREE.Material, opts: { quality?: number; collideR?: number } = {}): TerrainBuild {
  const t0 = performance.now();
  const chunks: THREE.Mesh[] = [];
  const collideParts: THREE.BufferGeometry[] = [];
  let totalV = 0, totalT = 0;
  const collideR = opts.collideR ?? 252;
  const list = bands(opts.quality ?? 1);

  for (let bi = 0; bi < list.length; bi++) {
    const band = list[bi];
    const R = band.rings.length;
    const N = band.seg;
    const hasCenter = band.r0 === 0;
    // grid of (R rings × N segments); ring 0 of a band starting at 0 is the centre point (repeated)
    const pos = new Float32Array(R * N * 3);
    const splat = new Float32Array(R * N * 4);
    const misc = new Float32Array(R * N * 4);
    const prevN = bi > 0 ? list[bi - 1].seg : N;
    const ratio = N / prevN; // 2 at a band boundary (coarser inside)
    const nextN = bi < list.length - 1 ? list[bi + 1].seg : N;
    const down = N / nextN; // 2 when the next band out is coarser
    for (let i = 0; i < R; i++) {
      const r = band.rings[i];
      for (let j = 0; j < N; j++) {
        const k = i * N + j;
        let x: number, z: number;
        const th = (j / N) * Math.PI * 2;
        x = r * Math.cos(th);
        z = r * Math.sin(th);
        let h: number;
        // T-junction fix on a ring shared with a coarser band (inside: this band's first ring; outside: its last):
        // the extra vertices sit on the straight edge between their neighbours, so the seam can't open
        const step = i === 0 && bi > 0 && ratio > 1 ? ratio : i === R - 1 && Number.isInteger(down) && down > 1 ? down : 0;
        if (step && j % step !== 0) {
          const ja = j - (j % step), jb = (ja + step) % N;
          const tha = (ja / N) * Math.PI * 2, thb = (jb / N) * Math.PI * 2;
          const f = (j % step) / step;
          const xa = r * Math.cos(tha), za = r * Math.sin(tha), xb = r * Math.cos(thb), zb = r * Math.sin(thb);
          x = lerp(xa, xb, f);
          z = lerp(za, zb, f);
          const sa = field.sample(xa, za);
          const ha = sa.h;
          const hb = field.sample(xb, zb).h;
          h = lerp(ha, hb, f);
          const s = field.sample(x, z);
          splat.set([s.road, s.gravel, s.wet, s.scree], k * 4);
          misc.set([1, 0, s.wall, Math.min(1, s.creekD / 10)], k * 4);
        } else {
          const s = field.sample(x, z);
          h = s.h;
          splat.set([s.road, s.gravel, s.wet, s.scree], k * 4);
          misc.set([1, 0, s.wall, Math.min(1, s.creekD / 10)], k * 4);
        }
        pos[k * 3] = x;
        pos[k * 3 + 1] = h;
        pos[k * 3 + 2] = z;
      }
      if (hasCenter && i === 0) {
        // centre ring: all N copies of the same point
        for (let j = 1; j < N; j++) pos.copyWithin(j * 3, 0, 3);
      }
    }

    // normals from the grid (central differences in ring / segment directions)
    const nrm = new Float32Array(R * N * 3);
    const tr = new THREE.Vector3(), ts = new THREE.Vector3(), n = new THREE.Vector3();
    for (let i = 0; i < R; i++) {
      for (let j = 0; j < N; j++) {
        const k = i * N + j;
        const st = bi >= 4 ? 2 : 1;
        const i0 = Math.max(0, i - st), i1 = Math.min(R - 1, i + st);
        const j0 = (j - st + N) % N, j1 = (j + st) % N;
        tr.set(pos[(i1 * N + j) * 3] - pos[(i0 * N + j) * 3], pos[(i1 * N + j) * 3 + 1] - pos[(i0 * N + j) * 3 + 1], pos[(i1 * N + j) * 3 + 2] - pos[(i0 * N + j) * 3 + 2]);
        ts.set(pos[(i * N + j1) * 3] - pos[(i * N + j0) * 3], pos[(i * N + j1) * 3 + 1] - pos[(i * N + j0) * 3 + 1], pos[(i * N + j1) * 3 + 2] - pos[(i * N + j0) * 3 + 2]);
        if (hasCenter && i === 0) n.set(0, 1, 0);
        else n.crossVectors(ts, tr).normalize();
        if (n.y < 0) n.negate();
        nrm[k * 3] = n.x;
        nrm[k * 3 + 1] = n.y;
        nrm[k * 3 + 2] = n.z;
      }
    }
    // band seams: recompute boundary-ring normals analytically so neighbouring bands agree
    const fixRing = (i: number) => {
      for (let j = 0; j < N; j++) {
        const k = i * N + j;
        const x = pos[k * 3], z = pos[k * 3 + 2];
        const e = 0.75;
        const hx = field.height(x + e, z) - field.height(x - e, z);
        const hz = field.height(x, z + e) - field.height(x, z - e);
        n.set(-hx, 2 * e, -hz).normalize();
        nrm[k * 3] = n.x;
        nrm[k * 3 + 1] = n.y;
        nrm[k * 3 + 2] = n.z;
      }
    };
    if (bi > 0) fixRing(0);
    if (bi < list.length - 1 && band.r1 < 700) fixRing(R - 1);

    // ambient occlusion from local concavity + forest density (needs slope)
    for (let i = 0; i < R; i++) {
      const ia = Math.max(0, i - 2), ib = Math.min(R - 1, i + 2);
      const dr = Math.max(0.5, band.rings[ib] - band.rings[ia]);
      for (let j = 0; j < N; j++) {
        const k = i * N + j;
        const r = band.rings[i];
        const step = Math.max(1, Math.round((dr / Math.max(r, 1)) / ((Math.PI * 2) / N)));
        const ja = (j - step + N) % N, jb = (j + step) % N;
        const avg = (pos[(ia * N + j) * 3 + 1] + pos[(ib * N + j) * 3 + 1] + pos[(i * N + ja) * 3 + 1] + pos[(i * N + jb) * 3 + 1]) / 4;
        const conc = pos[k * 3 + 1] - avg; // < 0 in hollows
        const scale = 2.2 / Math.max(1, dr);
        misc[k * 4] = THREE.MathUtils.clamp(1 + conc * scale, 0.45, 1.08);
        misc[k * 4 + 1] = field.forest(pos[k * 3], pos[k * 3 + 2], pos[k * 3 + 1], nrm[k * 3 + 1]) * (1 - splat[k * 4]) * (1 - splat[k * 4 + 1]);
      }
    }

    // split into sector chunks
    let sectors = band.sectors;
    while (N % sectors !== 0 && sectors > 1) sectors--;
    const perSector = N / sectors;
    for (let s = 0; s < sectors; s++) {
      const jStart = s * perSector;
      const cols = perSector + 1; // include the seam column
      const vcount = R * cols;
      const P = new Float32Array(vcount * 3), Nn = new Float32Array(vcount * 3), SP = new Float32Array(vcount * 4), MI = new Float32Array(vcount * 4);
      for (let i = 0; i < R; i++) {
        for (let c = 0; c < cols; c++) {
          const j = (jStart + c) % N;
          const src = i * N + j, dst = i * cols + c;
          P.set(pos.subarray(src * 3, src * 3 + 3), dst * 3);
          Nn.set(nrm.subarray(src * 3, src * 3 + 3), dst * 3);
          SP.set(splat.subarray(src * 4, src * 4 + 4), dst * 4);
          MI.set(misc.subarray(src * 4, src * 4 + 4), dst * 4);
        }
      }
      const idx: number[] = [];
      for (let i = 0; i < R - 1; i++) {
        for (let c = 0; c < cols - 1; c++) {
          const a = i * cols + c, b = a + 1, d = (i + 1) * cols + c, e = d + 1;
          if (hasCenter && i === 0) {
            idx.push(a, e, d);
            continue;
          }
          // alternate the diagonal for a less directional look
          if ((i + c) & 1) idx.push(a, b, e, a, e, d);
          else idx.push(a, b, d, b, e, d);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(P, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(Nn, 3));
      g.setAttribute("aSplat", new THREE.BufferAttribute(SP, 4));
      g.setAttribute("aMisc", new THREE.BufferAttribute(MI, 4));
      g.setIndex(vcount > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
      g.computeBoundingSphere();
      g.computeBoundingBox();
      const mesh = new THREE.Mesh(g, material);
      mesh.name = `terrain_b${bi}_s${s}`;
      mesh.receiveShadow = true;
      mesh.castShadow = band.shadow;
      mesh.matrixAutoUpdate = false;
      mesh.userData.band = bi;
      chunks.push(mesh);
      totalV += vcount;
      totalT += idx.length / 3;
      if (band.collide && band.r0 < collideR) {
        // collision copy, clipped to the playable radius
        const cIdx: number[] = [];
        for (let i = 0; i < R - 1; i++) {
          if (band.rings[i] > collideR) break;
          for (let c = 0; c < cols - 1; c++) {
            const a = i * cols + c, b = a + 1, d = (i + 1) * cols + c, e = d + 1;
            if (hasCenter && i === 0) cIdx.push(a, e, d);
            else cIdx.push(a, b, d, b, e, d);
          }
        }
        const cg = new THREE.BufferGeometry();
        cg.setAttribute("position", new THREE.BufferAttribute(P, 3));
        cg.setIndex(vcount > 65535 ? new THREE.Uint32BufferAttribute(cIdx, 1) : new THREE.Uint16BufferAttribute(cIdx, 1));
        collideParts.push(cg);
      }
    }
  }

  // merge collision parts into one geometry (positions only)
  let vTot = 0, iTot = 0;
  for (const g of collideParts) {
    vTot += g.attributes.position.count;
    iTot += g.index!.count;
  }
  const cp = new Float32Array(vTot * 3);
  const ci = new Uint32Array(iTot);
  let vo = 0, io = 0;
  for (const g of collideParts) {
    cp.set(g.attributes.position.array as Float32Array, vo * 3);
    const src = g.index!.array;
    for (let i = 0; i < src.length; i++) ci[io + i] = src[i] + vo;
    vo += g.attributes.position.count;
    io += src.length;
  }
  const collision = new THREE.BufferGeometry();
  collision.setAttribute("position", new THREE.BufferAttribute(cp, 3));
  collision.setIndex(new THREE.BufferAttribute(ci, 1));
  return { chunks, collision, stats: { verts: totalV, tris: totalT, ms: performance.now() - t0 } };
}

export { RAMPS, ROADS };
