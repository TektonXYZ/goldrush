// The surface plan: everything the terrain, the vegetation scatter, the town and the claims must agree on.
// All derived from shared/plots.ts (valley, terraces, plots) and shared/town.ts (town spots).
// Coordinates: metres, Y up, θ measured as x = r·cos θ, z = r·sin θ (θ = π due west). −Z is "north".
import { PLOTS, PLOT_D, PLOT_W, VALLEY, type Plot } from "../../../shared/plots";
import { TOWN } from "../../../shared/town";
import { angDiff } from "./noise";

export const DEG = Math.PI / 180;

/** golden hour: the sun hangs low in the west-south-west, over the railway pass (overridden by the HDRI manifest) */
export const SUN_DEFAULT = { azimuth: Math.PI + 0.06, elevation: 12 * DEG };

// ------------------------------------------------------------------ polylines (roads, ramps, rail, creek)

export interface PathPt {
  x: number;
  z: number;
  /** road surface height (ramps), ignored for floor roads */
  y: number;
}

export interface Path {
  id: string;
  pts: PathPt[];
  /** half width of the flat part */
  half: number;
  /** blend width beyond `half` (cut / fill shoulders) */
  shoulder: number;
  kind: "road" | "ramp" | "rail" | "creek" | "street" | "trail";
  /** precomputed segment bounds for quick rejection */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function mkPath(id: string, kind: Path["kind"], pts: PathPt[], half: number, shoulder: number): Path {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const m = half + shoulder;
  return { id, kind, pts, half, shoulder, minX: minX - m, maxX: maxX + m, minZ: minZ - m, maxZ: maxZ + m };
}

const polar = (r: number, th: number, y = 0): PathPt => ({ x: r * Math.cos(th), z: r * Math.sin(th), y });

/** Catmull-Rom resample of control points into a smooth polyline (y interpolated too) */
function spline(ctrl: PathPt[], step = 2): PathPt[] {
  const out: PathPt[] = [];
  const P = (i: number) => ctrl[Math.max(0, Math.min(ctrl.length - 1, i))];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const len = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const cr = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({ x: cr(p0.x, p1.x, p2.x, p3.x), z: cr(p0.z, p1.z, p2.z, p3.z), y: p1.y + (p2.y - p1.y) * (t2 * (3 - 2 * t)) });
    }
  }
  out.push({ ...ctrl[ctrl.length - 1] });
  return out;
}

// ------------------------------------------------------------------ terraces + plots

export const A = VALLEY.A;
export const B = VALLEY.B;
/** terrace road bands (in front of the pads) */
export const ROAD_A = { inner: A.inner, outer: A.r - PLOT_D / 2 - 0.2 };
export const ROAD_B = { inner: B.inner, outer: B.r - PLOT_D / 2 - 0.2 };

export const PLOTS_A = PLOTS.filter((p) => p.ring === "A");
export const PLOTS_B = PLOTS.filter((p) => p.ring === "B");
export const SPACING_A = (Math.PI * 2 - VALLEY.railHalfAngle * 2) / A.count;
export const SPACING_B = (Math.PI * 2 - VALLEY.railHalfAngle * 2) / B.count;
export const TERRACE_START = VALLEY.railAngle + VALLEY.railHalfAngle; // first plot side of the pass
export const TERRACE_SPAN = Math.PI * 2 - VALLEY.railHalfAngle * 2;

/** plot-local → world (local +Z = front = toward town, local +X = to the plot's right when facing town) */
export function plotToWorld(p: Plot, lx: number, lz: number): { x: number; z: number } {
  const s = Math.sin(p.yaw), c = Math.cos(p.yaw);
  return { x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c };
}

export function worldToPlot(p: Plot, x: number, z: number): { lx: number; lz: number } {
  const dx = x - p.x, dz = z - p.z;
  const s = Math.sin(p.yaw), c = Math.cos(p.yaw);
  return { lx: dx * c - dz * s, lz: dx * s + dz * c };
}

/** angular offset (radians) to the nearest plot of a ring, and that plot */
export function nearestPlot(ring: "A" | "B", th: number): { d: number; plot: Plot } {
  const list = ring === "A" ? PLOTS_A : PLOTS_B;
  const sp = ring === "A" ? SPACING_A : SPACING_B;
  const rel = angDiff(th, TERRACE_START);
  const u = (rel < 0 ? rel + Math.PI * 2 : rel) / sp - 0.5;
  let i = Math.round(u);
  i = Math.max(0, Math.min(list.length - 1, i));
  const plot = list[i];
  return { d: angDiff(th, plot.angle), plot };
}

/** 0..1: how much of the terrace system exists at angle θ (0 inside the railway pass) */
export function terraceMask(th: number): number {
  const d = Math.abs(angDiff(th, VALLEY.railAngle));
  const t = (d - (VALLEY.railHalfAngle - 3 * DEG)) / (5 * DEG);
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}

/** angular distance from due west (the pass) */
export const passDist = (th: number) => Math.abs(angDiff(th, VALLEY.railAngle));

// ------------------------------------------------------------------ ramps

/** gap angle between plot i and i+1 of a ring (i is 0-based) */
function gapAngle(ring: "A" | "B", i: number): number {
  const sp = ring === "A" ? SPACING_A : SPACING_B;
  return TERRACE_START + (i + 1) * sp;
}

/** A→B ramps: radial cuts through the A-B wall where a ring-A gap lines up with a ring-B gap */
function abRamps(): Path[] {
  const out: Path[] = [];
  for (let i = 0; i < A.count - 1; i++) {
    const ta = gapAngle("A", i);
    let best = 1e9, tb = 0;
    for (let j = 0; j < B.count - 1; j++) {
      const t = gapAngle("B", j);
      const d = Math.abs(angDiff(t, ta));
      if (d < best) {
        best = d;
        tb = t;
      }
    }
    if (best > 1.6 * DEG) continue;
    const t = (ta + tb) / 2;
    // a gentle S so it reads as a built road, not a ruler line
    const pts = spline([polar(ROAD_A.inner + 3.2, ta, A.y), polar(170, t + 0.2 * DEG, A.y + 7.2), polar(ROAD_B.inner + 3.0, tb, B.y)], 1.5);
    out.push(mkPath(`ramp_ab_${i}`, "ramp", pts, 3.0, 5));
  }
  return out;
}

/** floor → terrace A: diagonal ramps cut across the front slope */
const FLOOR_RAMP_ANGLES: Array<[number, number]> = [
  [12 * DEG, 1], [72 * DEG, -1], [128 * DEG, 1], [234 * DEG, -1], [290 * DEG, 1], [342 * DEG, -1],
];

function floorRamps(): Path[] {
  return FLOOR_RAMP_ANGLES.map(([th, dir], i) => {
    const span = 17 * DEG * dir;
    const pts = spline(
      [
        polar(VALLEY.floorR - 8, th - dir * 2 * DEG, 0),
        polar(VALLEY.floorR + 2, th + span * 0.25, 1.6),
        polar(126, th + span * 0.62, 5.6),
        polar(ROAD_A.inner + 3.0, th + span, A.y),
      ],
      1.5,
    );
    return mkPath(`ramp_fa_${i}`, "ramp", pts, 3.2, 6);
  });
}

/** where the terrace roads run down into the railway pass */
function passRamps(): Path[] {
  const out: Path[] = [];
  for (const side of [1, -1]) {
    const th0 = VALLEY.railAngle + side * (VALLEY.railHalfAngle + 0.5 * DEG);
    const pts = spline([polar(143, th0, A.y), polar(141, th0 - side * 6 * DEG, A.y - 3.6), polar(136, th0 - side * 13 * DEG, 2.0), polar(124, th0 - side * 17 * DEG, 0.8)], 1.5);
    out.push(mkPath(`ramp_pass_${side > 0 ? "s" : "n"}`, "ramp", pts, 3.2, 6));
  }
  return out;
}

// ------------------------------------------------------------------ floor roads, streets, rail, creek

export const SQUARE_R = 23;
export const MAIN_ST = { x0: -58, x1: -14, half: 7.5 };
export const RAIL = {
  z: TOWN.railZ,
  /** where the line enters the valley (and keeps going out of sight) */
  xWest: -620,
  /** buffer stop at the end of the line, just past the platform */
  xEnd: -60,
  /** ground level of the track bed (track_10m models its own ballast prism; railhead at +0.47) */
  bedY: 0.0,
  railTop: 0.47,
};

function floorRoads(): Path[] {
  const roads: Path[] = [];
  // Main Street (flat, wide) and the depot forecourt
  roads.push(mkPath("main_st", "street", [{ x: MAIN_ST.x0, z: 0, y: 0 }, { x: MAIN_ST.x1, z: 0, y: 0 }], MAIN_ST.half, 4));
  // from the square out to the bottom of each floor ramp, with a lazy bend
  FLOOR_RAMP_ANGLES.forEach(([th, dir], i) => {
    const end = polar(VALLEY.floorR - 8, th - dir * 2 * DEG);
    const mid = polar(64, th - dir * 11 * DEG + Math.sin(i * 2.3) * 4 * DEG);
    const start = polar(SQUARE_R - 2, th - dir * 3 * DEG);
    // the two westward ramps (234°, 128°) would cut through Main Street's buildings: run them around town
    if (Math.cos(th) < -0.4) {
      const sideZ = Math.sin(th) > 0 ? 34 : -34;
      const pts = spline([{ x: -6, z: Math.sign(sideZ) * 20, y: 0 }, { x: -20, z: sideZ, y: 0 }, { x: mid.x, z: mid.z, y: 0 }, end], 2);
      roads.push(mkPath(`road_${i}`, "road", pts, 3.4, 4));
      return;
    }
    roads.push(mkPath(`road_${i}`, "road", spline([start, mid, end], 2), 3.4, 4));
  });

  // gas station forecourt access from the square
  roads.push(mkPath("gas_lane", "road", spline([{ x: 14, z: -12, y: 0 }, { x: 24, z: -20, y: 0 }, { x: 30, z: -26, y: 0 }], 2), 4.5, 3));
  return roads;
}

function railPath(): Path {
  return mkPath("rail", "rail", [{ x: RAIL.xWest, z: RAIL.z, y: 0 }, { x: RAIL.xEnd + 6, z: RAIL.z, y: 0 }], 2.6, 5);
}

/** a spring-fed creek: rises at the foot of the north-east slope, wanders past the square, leaves by the pass */
function creekPath(): Path {
  const ctrl: PathPt[] = [
    { x: 78, z: -86, y: 0 },
    { x: 66, z: -62, y: 0 },
    { x: 70, z: -36, y: 0 },
    { x: 58, z: -8, y: 0 },
    { x: 44, z: 22, y: 0 },
    { x: 18, z: 44, y: 0 },
    { x: -14, z: 50, y: 0 },
    { x: -48, z: 44, y: 0 },
    { x: -82, z: 40, y: 0 },
    { x: -112, z: 30, y: 0 },
    { x: -150, z: 25, y: 0 },
    { x: -200, z: 26, y: 0 },
    { x: -240, z: 34, y: 0 },
    { x: -280, z: 40, y: 0 },
    { x: -330, z: 32, y: 0 },
    { x: -400, z: 24, y: 0 },
    { x: -480, z: 22, y: 0 },
  ];
  return mkPath("creek", "creek", spline(ctrl, 2), 2.1, 3.5);
}

export const RAMPS: Path[] = [...abRamps(), ...floorRamps(), ...passRamps()];
export const ROADS: Path[] = floorRoads();
export const RAIL_PATH = railPath();
export const CREEK = creekPath();
export const ALL_PATHS: Path[] = [...ROADS, ...RAMPS, RAIL_PATH, CREEK];

/** the rock spur the railway cuts through on its way into the valley */
export const SPUR = { x: -272, z: -4, r: 34, h: 17 };

/** nearest point on a polyline: distance, interpolated y, and the segment direction */
export function pathDist(p: Path, x: number, z: number): { d: number; y: number; t: number; dx: number; dz: number } {
  let best = Infinity, by = 0, bt = 0, bdx = 1, bdz = 0;
  const pts = p.pts;
  let acc = 0;
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) total += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const ex = b.x - a.x, ez = b.z - a.z;
    const l2 = ex * ex + ez * ez;
    const len = Math.sqrt(l2);
    let u = l2 > 0 ? ((x - a.x) * ex + (z - a.z) * ez) / l2 : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const px = a.x + ex * u, pz = a.z + ez * u;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) {
      best = d;
      by = a.y + (b.y - a.y) * u;
      bt = (acc + len * u) / Math.max(total, 1e-6);
      bdx = ex / (len || 1);
      bdz = ez / (len || 1);
    }
    acc += len;
  }
  return { d: best, y: by, t: bt, dx: bdx, dz: bdz };
}

// ------------------------------------------------------------------ town footprints (flattening, scatter exclusion, collision)

export interface Footprint {
  id: string;
  x: number;
  z: number;
  /** half extents in the building's local frame (x across the front, z front-back) */
  hx: number;
  hz: number;
  yaw: number;
}

/** expected building sizes; the real models replace these once town.glb exists (see town.ts) */
export const TOWN_FOOTPRINTS: Footprint[] = [
  { id: "depot", ...TOWN.depot, hx: 9, hz: 6.5 },
  { id: "land_office", ...TOWN.landOffice, hx: 6, hz: 6 },
  { id: "assay_office", ...TOWN.assayOffice, hx: 6, hz: 6 },
  { id: "general_store", ...TOWN.generalStore, hx: 7, hz: 6 },
  { id: "saloon", ...TOWN.saloon, hx: 7, hz: 6.5 },
  { id: "gas_station", ...TOWN.gasStation, hx: 9, hz: 8 },
];

/** the flat town pad: Main Street, the square, the depot yard, the gas station */
export function townFlat(x: number, z: number): number {
  // Main Street block
  const ms = rectWeight(x, z, (MAIN_ST.x0 + MAIN_ST.x1) / 2 - 6, 0, (MAIN_ST.x1 - MAIN_ST.x0) / 2 + 14, 30, 10);
  // the square
  const sq = 1 - smoothstep(SQUARE_R + 6, SQUARE_R + 22, Math.hypot(x, z));
  // depot + yard along the track
  const dp = rectWeight(x, z, -92, 6, 44, 22, 12);
  // gas station
  const gs = 1 - smoothstep(20, 34, Math.hypot(x - TOWN.gasStation.x, z - TOWN.gasStation.z));
  return Math.max(ms, sq, dp, gs);
}

function rectWeight(x: number, z: number, cx: number, cz: number, hx: number, hz: number, fall: number): number {
  const dx = Math.max(0, Math.abs(x - cx) - hx);
  const dz = Math.max(0, Math.abs(z - cz) - hz);
  return 1 - smoothstep(0, fall, Math.hypot(dx, dz));
}

function smoothstep(e0: number, e1: number, v: number) {
  const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** is (x, z) inside a plot pad (plus margin)? returns the plot or null */
export function padAt(x: number, z: number, margin = 0): Plot | null {
  const r = Math.hypot(x, z);
  let ring: "A" | "B" | null = null;
  if (r > A.r - PLOT_D / 2 - margin - 2 && r < A.r + PLOT_D / 2 + margin + 2) ring = "A";
  else if (r > B.r - PLOT_D / 2 - margin - 2 && r < B.r + PLOT_D / 2 + margin + 2) ring = "B";
  if (!ring) return null;
  const { plot } = nearestPlot(ring, Math.atan2(z, x));
  const { lx, lz } = worldToPlot(plot, x, z);
  return Math.abs(lx) <= PLOT_W / 2 + margin && Math.abs(lz) <= PLOT_D / 2 + margin ? plot : null;
}
