// GoldRush Downs, the place: a dirt oval on a desert flat under red-rock mesas, white post-and-rail fences, a
// red-barn grandstand packed with hats, the judges' box and a timber FINISH arch, the starting gate on the back
// straight, saguaros, sage and dead trees, and a few props borrowed from the town. Ground + mesas use the
// surface's own terrain shader (same textures, same aerial haze), so it looks like the same valley's country.
// Static parts are merged per material; posts, crowd and plants are instanced.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { HORSES } from "../../shared/race";
import type { Assets, MaterialLibrary, Quality } from "../core/types";
import type { AtmoUniforms } from "../worlds/surface/atmosphere";
import { Simplex, mulberry32 } from "../worlds/surface/noise";
import { createTerrainMaterial, type TerrainTextures } from "../worlds/surface/terrainMaterial";
import { stallOff } from "./timeline";
import { LOOP, START_S, TRACK, trackAt, type XZ } from "./track";

const SERIF = '"MLSerif", "DejaVu Serif", Georgia, serif';
const COND = '"Barlow Condensed", "Arial Narrow", sans-serif';

/** grandstand + finish, in the local frame */
export const STAND = { x0: 4, x1: 92, z0: TRACK.width + 13, rows: 10, rowD: 0.85, rowH: 0.5, base: 1.4 };
export const FINISH_X = -TRACK.straight / 2 + TRACK.finishS;

export interface Scenery {
  group: THREE.Group;
  /** gate doors swing open over the first 0.3 s after the off; the gate is hidden once the field is long gone */
  setGate(tOff: number, visible: boolean): void;
  /** crowd: time (s) and excitement 0..1 */
  setCrowd(time: number, cheer: number): void;
  /** ground height of the open country (0 on the flat around the oval) */
  ground(x: number, z: number): number;
  stats: { tris: number };
}

// ------------------------------------------------------------------ geometry helpers (UVs in metres)

function mbox(w: number, h: number, d: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) {
    const k = f * 4 + i;
    uv.setXY(k, uv.getX(k) * dims[f][0], uv.getY(k) * dims[f][1]);
  }
  return g;
}

function mcyl(rTop: number, rBot: number, h: number, seg = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const c = Math.PI * 2 * Math.max(rTop, rBot);
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * c, uv.getY(i) * h);
  return g;
}

const Q = new THREE.Quaternion();
const E = new THREE.Euler();
const V = new THREE.Vector3();
const S1 = new THREE.Vector3(1, 1, 1);
function mat(x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s: THREE.Vector3 = S1) {
  return new THREE.Matrix4().compose(V.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz, "YXZ")), s);
}

/** collects static geometry per material, merged at the end (one draw call per material) */
class Batch {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  add(m: THREE.Material, g: THREE.BufferGeometry, at?: THREE.Matrix4) {
    const geo = at ? g.clone().applyMatrix4(at) : g;
    for (const k of Object.keys(geo.attributes)) if (!["position", "normal", "uv"].includes(k)) geo.deleteAttribute(k);
    if (!geo.index) geo.setIndex([...Array(geo.attributes.position.count).keys()]);
    let list = this.parts.get(m);
    if (!list) this.parts.set(m, (list = []));
    list.push(geo);
  }
  build(into: THREE.Object3D, shadows = true) {
    for (const [m, list] of this.parts) {
      const g = mergeGeometries(list, false);
      if (!g) continue;
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, m);
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      into.add(mesh);
    }
    this.parts.clear();
  }
}

/** a rectangular bar following the oval at `off` metres from the inner rail */
function railGeometry(off: number, y: number, w: number, h: number, step = 1.5): THREE.BufferGeometry {
  const n = Math.ceil(LOOP / step);
  const p: XZ = { x: 0, z: 0 }, o: XZ = { x: 0, z: 0 };
  const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
  // four faces: top, outer, bottom, inner (each its own strip so the normals are flat)
  const faces: Array<[number, number, number, number, number, number]> = [
    // [lateral a, height a, lateral b, height b, normal lateral, normal up]
    [-w / 2, h / 2, w / 2, h / 2, 0, 1],
    [w / 2, h / 2, w / 2, -h / 2, 1, 0],
    [w / 2, -h / 2, -w / 2, -h / 2, 0, -1],
    [-w / 2, -h / 2, -w / 2, h / 2, -1, 0],
  ];
  for (const [la, ha, lb, hb, nl, nu] of faces) {
    const base = pos.length / 3;
    for (let i = 0; i <= n; i++) {
      const s = (i / n) * LOOP;
      trackAt(s, off, p, undefined, o);
      for (const [l, hh] of [[la, ha], [lb, hb]]) {
        pos.push(p.x + o.x * l, y + hh, p.z + o.z * l);
        nrm.push(o.x * nl, nu, o.z * nl);
        uv.push(s, hh + l);
      }
    }
    for (let i = 0; i < n; i++) {
      const a = base + i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

// ------------------------------------------------------------------ painted boards

function texOf(c: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function board(text: string, w: number, h: number, style: "cream" | "dark" | "white"): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  const bg = style === "dark" ? "#2a1a10" : style === "white" ? "#ece6d6" : "#eadbb6";
  const ink = style === "dark" ? "#f2c14e" : "#7a1f15";
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  // plank seams + grain
  const rnd = mulberry32(text.length * 97 + w);
  const planks = Math.max(2, Math.round(h / 90));
  for (let i = 1; i < planks; i++) {
    g.fillStyle = "rgba(0,0,0,.18)";
    g.fillRect(0, (i * h) / planks - 1, w, 3);
  }
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(${style === "dark" ? "255,220,160" : "60,30,10"},${0.02 + rnd() * 0.04})`;
    g.fillRect(rnd() * w, rnd() * h, 20 + rnd() * 160, 1 + rnd() * 2);
  }
  const bw = Math.round(h * 0.07);
  g.strokeStyle = style === "dark" ? "#c8962c" : "#7a1f15";
  g.lineWidth = bw;
  g.strokeRect(bw * 1.2, bw * 1.2, w - bw * 2.4, h - bw * 2.4);
  // lettering with a sign-painter's drop shade
  let px = h * 0.62;
  g.font = `700 ${px}px ${SERIF}`;
  while (g.measureText(text).width > w * 0.88 && px > 10) g.font = `700 ${(px -= 2)}px ${SERIF}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = style === "dark" ? "#5a2c0c" : "rgba(0,0,0,.35)";
  g.fillText(text, w / 2 + px * 0.05, h / 2 + px * 0.06);
  g.fillStyle = ink;
  g.fillText(text, w / 2, h / 2 + px * 0.02);
  for (let i = 0; i < 90; i++) {
    g.fillStyle = `rgba(${style === "dark" ? "0,0,0" : "120,90,60"},${rnd() * 0.12})`;
    g.beginPath();
    g.arc(rnd() * w, rnd() * h, 2 + rnd() * 18, 0, Math.PI * 2);
    g.fill();
  }
  return texOf(c);
}

/** red-white-blue bunting fan */
function fanTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const g = c.getContext("2d")!;
  const cols = ["#b3261e", "#f1ece0", "#22407a", "#f1ece0", "#b3261e"];
  for (let i = 0; i < 5; i++) {
    g.fillStyle = cols[i];
    g.beginPath();
    g.moveTo(128, 0);
    g.arc(128, 0, 126, Math.PI * (i / 5), Math.PI * ((i + 1) / 5));
    g.closePath();
    g.fill();
  }
  g.fillStyle = "#22407a";
  g.beginPath();
  g.arc(128, 0, 30, 0, Math.PI);
  g.fill();
  return texOf(c);
}

function numberPlate(n: number, color: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#f4efe2";
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = color;
  g.fillRect(0, 0, 128, 22);
  g.fillStyle = "#1b1410";
  g.font = `800 92px ${COND}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(String(n), 64, 76);
  return texOf(c);
}

// ------------------------------------------------------------------ terrain (desert flat + mesas)

/** distance from a point to the oval's centre segment (the track spans R … R + width) */
export function ovalQ(x: number, z: number) {
  const half = TRACK.straight / 2;
  const cx = Math.max(-half, Math.min(half, x));
  return Math.hypot(x - cx, z + TRACK.radius);
}

function makeHeight(seed: number) {
  const n = new Simplex(seed);
  const rnd = mulberry32(seed * 31 + 7);
  const mesas: Array<{ x: number; z: number; r: number; h: number; seed: number }> = [];
  // big mesas on the far side (behind the back straight and the turns: the cameras' backdrops) and buttes
  const ring = [
    { a: -1.75, d: 1250, r: 330, h: 150 },
    { a: -1.25, d: 1500, r: 420, h: 185 },
    { a: -2.35, d: 1050, r: 210, h: 120 },
    { a: -0.6, d: 1350, r: 300, h: 140 },
    { a: -2.9, d: 1400, r: 360, h: 170 },
    { a: 0.25, d: 1700, r: 450, h: 160 },
    { a: 2.7, d: 1650, r: 380, h: 150 },
    { a: 1.6, d: 2100, r: 520, h: 200 },
    { a: -1.95, d: 720, r: 70, h: 135 },
    { a: -0.95, d: 820, r: 55, h: 120 },
    { a: -2.65, d: 900, r: 60, h: 110 },
    { a: 3.05, d: 950, r: 80, h: 95 },
  ];
  for (const m of ring) mesas.push({ x: Math.cos(m.a) * m.d, z: -TRACK.radius + Math.sin(m.a) * m.d, r: m.r * (0.9 + rnd() * 0.2), h: m.h * (0.9 + rnd() * 0.2), seed: rnd() * 100 });
  const flatR = TRACK.radius + TRACK.width + 70;
  const height = (x: number, z: number) => {
    const q = ovalQ(x, z);
    const k = Math.min(1, Math.max(0, (q - flatR) / 260));
    const kk = k * k * (3 - 2 * k);
    let h = kk * (n.fbm(x / 520, z / 520, 4) * 16 + n.fbm(x / 140, z / 140, 3) * 3.5 + 4);
    // far ridges on the horizon
    const far = Math.min(1, Math.max(0, (q - 1600) / 900));
    h += far * n.ridged(x / 900, z / 900, 5) * 260;
    for (const m of mesas) {
      const dx = x - m.x, dz = z - m.z;
      const d = Math.hypot(dx, dz);
      if (d > m.r * 2.1) continue;
      const a = Math.atan2(dz, dx);
      const edge = m.r * (1 + 0.16 * n.noise(Math.cos(a) * 1.6 + m.seed, Math.sin(a) * 1.6 + m.seed) + 0.07 * n.noise(Math.cos(a) * 5 + m.seed, Math.sin(a) * 5 - m.seed));
      const u = d / edge;
      let mh: number;
      if (u < 1) mh = m.h * (1 - 0.02 * n.noise(x / 60, z / 60));
      else if (u < 1.08) mh = m.h * (1 - 0.62 * Math.pow((u - 1) / 0.08, 0.7));
      else if (u < 1.75) mh = m.h * 0.38 * Math.pow(1 - (u - 1.08) / 0.67, 1.6);
      else mh = 0;
      h = Math.max(h, mh + (mh > 0 ? h * 0.5 : 0));
    }
    return h;
  };
  return { height, noise: n };
}

function buildTerrain(atmo: AtmoUniforms, tex: TerrainTextures | null, quality: Quality, height: (x: number, z: number) => number, noise: Simplex): THREE.Mesh[] {
  const N = quality.level === "low" ? 256 : 384;
  const rings: number[] = [0];
  let r = 0;
  while (r < 3400) {
    r += r < 240 ? 4 : Math.max(4, r * 0.045);
    rings.push(r);
  }
  const R = rings.length;
  const cz = -TRACK.radius;
  // inner rings are stretched along X so the fine ones hug the oval (monotonic: never folds)
  const stretch = (rr: number) => {
    const s = Math.min(1, Math.max(0, (rr - 250) / 450));
    return 1 + 0.5 * (1 - s * s * (3 - 2 * s));
  };
  const pos = new Float32Array(R * N * 3);
  for (let i = 0; i < R; i++) {
    const sx = stretch(rings[i]);
    for (let j = 0; j < N; j++) {
      const a = (j / N) * Math.PI * 2;
      const x = Math.cos(a) * rings[i] * sx, z = cz + Math.sin(a) * rings[i];
      const k = (i * N + j) * 3;
      pos[k] = x;
      pos[k + 1] = height(x, z);
      pos[k + 2] = z;
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < R - 1; i++) {
    for (let j = 0; j < N; j++) {
      const a = i * N + j, b = i * N + ((j + 1) % N), d = (i + 1) * N + j, e = (i + 1) * N + ((j + 1) % N);
      // counter-clockwise seen from above (normals up)
      if ((i + j) & 1) idx.push(a, b, e, a, e, d);
      else idx.push(a, b, d, b, e, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.Uint32BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const nrm = g.attributes.normal as THREE.BufferAttribute;
  const splat = new Float32Array(R * N * 4), misc = new Float32Array(R * N * 4);
  for (let v = 0; v < R * N; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const q = ovalQ(x, z);
    const ny = nrm.getY(v);
    const pat = noise.fbm(x / 38, z / 38, 3);
    const big = noise.fbm(x / 210 + 5, z / 210, 3);
    let road: number, gravel: number, scree = 0, wall = 0;
    if (q < TRACK.radius - 2) {
      // infield: dry grass with bare patches
      road = Math.max(0, Math.min(1, 0.2 + pat * 0.6 - big * 0.2));
      gravel = 0;
    } else if (q < TRACK.radius + TRACK.width + 40) {
      // aprons around the oval: trodden dirt and grit
      road = 0.92;
      gravel = 0.18 + Math.max(0, pat) * 0.3;
    } else {
      // open desert: sandy dirt, gravel pans, clumps of dry grass
      road = Math.max(0, Math.min(1, 0.72 + big * 0.35 + pat * 0.25));
      gravel = Math.max(0, Math.min(1, 0.15 + noise.fbm(x / 70 - 9, z / 70, 3) * 0.5));
    }
    // mesas: rock by slope (the shader's job), strata on the cliffs, scree on the talus
    if (y > 6) {
      const steep = 1 - ny;
      wall = Math.min(1, Math.max(0, (steep - 0.35) * 3));
      scree = Math.min(1, Math.max(0, (steep - 0.12) * 4)) * (1 - wall);
      road *= 1 - Math.min(1, steep * 3);
    }
    splat[v * 4] = road;
    splat[v * 4 + 1] = gravel;
    splat[v * 4 + 3] = scree;
    misc[v * 4] = 1 - Math.min(0.35, wall * 0.25);
    misc[v * 4 + 2] = wall;
    misc[v * 4 + 3] = 1;
  }
  g.setAttribute("aSplat", new THREE.BufferAttribute(splat, 4));
  g.setAttribute("aMisc", new THREE.BufferAttribute(misc, 4));
  g.computeBoundingSphere();
  const tm = createTerrainMaterial(atmo, tex);
  const ground = new THREE.Mesh(g, tm);
  ground.name = "race_ground";
  ground.receiveShadow = true;

  // the racing surface: its own ribbon so the edges are crisp under the rails
  const n = Math.ceil(LOOP / 1.5);
  const P: number[] = [], NN: number[] = [], SP: number[] = [], MI: number[] = [], I: number[] = [];
  const p: XZ = { x: 0, z: 0 };
  const lanes = [-0.7, 1.2, TRACK.width / 2, TRACK.width - 1.2, TRACK.width + 0.7];
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * LOOP;
    for (const off of lanes) {
      trackAt(s, off, p);
      P.push(p.x, 0.04, p.z);
      NN.push(0, 1, 0);
      // harrowed loam, a little damp and darker along the rail where it's watered most
      SP.push(1, 0.04, off < 2 ? 0.22 : off > TRACK.width - 2 ? 0.08 : 0.05, 0);
      MI.push(off < 0 || off > TRACK.width ? 0.85 : 1, 0, 0, 1);
    }
  }
  const L = lanes.length;
  for (let i = 0; i < n; i++) for (let k = 0; k < L - 1; k++) {
    const a = i * L + k, b = a + 1, c = a + L, d = c + 1;
    I.push(a, b, c, b, d, c);
  }
  const tg = new THREE.BufferGeometry();
  tg.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  tg.setAttribute("normal", new THREE.Float32BufferAttribute(NN, 3));
  tg.setAttribute("aSplat", new THREE.Float32BufferAttribute(SP, 4));
  tg.setAttribute("aMisc", new THREE.Float32BufferAttribute(MI, 4));
  tg.setIndex(I);
  tg.computeBoundingSphere();
  const track = new THREE.Mesh(tg, tm);
  track.name = "race_track";
  track.receiveShadow = true;
  return [ground, track];
}

// ------------------------------------------------------------------ plants

function saguaro(seed: number): THREE.BufferGeometry {
  const rnd = mulberry32(seed);
  const parts: THREE.BufferGeometry[] = [];
  const ribbed = (g: THREE.BufferGeometry, r: number) => {
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i);
      const a = Math.atan2(z, x), d = Math.hypot(x, z);
      if (d < 1e-4) continue;
      const k = 1 + 0.09 * Math.pow(Math.abs(Math.cos(a * 6)), 3) * (d / r);
      p.setXYZ(i, x * k, p.getY(i), z * k);
    }
    g.computeVertexNormals();
    return g;
  };
  const H = 4.5 + rnd() * 3.5, R = 0.28 + rnd() * 0.1;
  const trunk = ribbed(new THREE.CylinderGeometry(R * 0.92, R, H, 24, 6, true), R);
  trunk.translate(0, H / 2, 0);
  const cap = new THREE.SphereGeometry(R * 0.92, 24, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  cap.translate(0, H, 0);
  parts.push(trunk, cap);
  const arms = Math.floor(rnd() * 3.2);
  for (let i = 0; i < arms; i++) {
    const a = rnd() * Math.PI * 2;
    const y0 = H * (0.38 + rnd() * 0.3);
    const out = 0.65 + rnd() * 0.4, up = 1.1 + rnd() * 1.6, r = R * (0.6 + rnd() * 0.15);
    const curve = new THREE.CubicBezierCurve3(
      new THREE.Vector3(0, y0, 0),
      new THREE.Vector3(Math.cos(a) * out * 1.1, y0 - 0.05, Math.sin(a) * out * 1.1),
      new THREE.Vector3(Math.cos(a) * out, y0 + 0.4, Math.sin(a) * out),
      new THREE.Vector3(Math.cos(a) * out, y0 + up, Math.sin(a) * out),
    );
    const tube = new THREE.TubeGeometry(curve, 10, r, 12, false);
    const top = new THREE.SphereGeometry(r, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2);
    top.translate(Math.cos(a) * out, y0 + up, Math.sin(a) * out);
    parts.push(tube, top);
  }
  for (const p of parts) {
    for (const k of Object.keys(p.attributes)) if (k !== "position" && k !== "normal") p.deleteAttribute(k);
    if (!p.index) p.setIndex([...Array(p.attributes.position.count).keys()]);
  }
  return mergeGeometries(parts, false)!;
}

/** every mesh under `root` baked into its root-relative transform: [geometry, material] pairs for instancing */
function flattenModel(root: THREE.Object3D): Array<[THREE.BufferGeometry, THREE.Material]> {
  const out: Array<[THREE.BufferGeometry, THREE.Material]> = [];
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (m as THREE.SkinnedMesh).isSkinnedMesh) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    const g = m.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    if (mats.length === 1 || !g.groups.length) out.push([g, mats[0]]);
    else for (const grp of g.groups) {
      const sub = g.clone();
      if (sub.index) sub.setIndex(new THREE.BufferAttribute(sub.index.array.slice(grp.start, grp.start + grp.count), 1));
      sub.clearGroups();
      out.push([sub, mats[grp.materialIndex ?? 0]]);
    }
  });
  return out;
}

function instanced(into: THREE.Object3D, parts: Array<[THREE.BufferGeometry, THREE.Material]>, mats: THREE.Matrix4[], shadow = true) {
  if (!mats.length) return;
  for (const [g, m] of parts) {
    const im = new THREE.InstancedMesh(g, m, mats.length);
    mats.forEach((mm, i) => im.setMatrixAt(i, mm));
    im.castShadow = shadow;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    into.add(im);
  }
}

// ------------------------------------------------------------------ the crowd

type CrowdU = { uTime: { value: number }; uCheer: { value: number } };

function crowdMaterial(u: CrowdU, part: "body" | "head" | "hat"): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: part === "head" ? 0.6 : 0.85 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = u.uTime;
    sh.uniforms.uCheer = u.uCheer;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nuniform float uCheer;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        {
          vec3 ip = vec3( instanceMatrix[3] );
          float ph = fract( sin( dot( ip.xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
          float idle = sin( uTime * ( 0.6 + ph ) + ph * 40.0 ) * 0.02;
          float jump = uCheer * abs( sin( uTime * ( 7.0 + ph * 3.0 ) + ph * 20.0 ) ) * ( 0.06 + ph * 0.1 );
          transformed.y += idle + jump;
          ${part === "hat" ? `
          // the keen ones wave their hats in the air
          float waver = step( 0.55, ph ) * smoothstep( 0.2, 0.6, uCheer );
          transformed.y += waver * ( 0.42 + 0.06 * sin( uTime * 9.0 + ph * 30.0 ) );
          transformed.x += waver * sin( uTime * 6.0 + ph * 50.0 ) * 0.22;` : ""}
        }`,
      );
  };
  m.customProgramCacheKey = () => `race_crowd_${part}`;
  return m;
}

function buildCrowd(into: THREE.Object3D, quality: Quality, u: CrowdU) {
  const rnd = mulberry32(77);
  const spots: Array<{ x: number; y: number; z: number; seated: boolean }> = [];
  const fill = quality.level === "low" ? 0.32 : quality.level === "medium" ? 0.5 : 0.66;
  for (let r = 0; r < STAND.rows; r++) {
    const y = STAND.base + r * STAND.rowH;
    const z = STAND.z0 + STAND.rowD * r + 0.5;
    for (let x = STAND.x0 + 0.8; x < STAND.x1 - 0.8; x += 0.62) {
      // fuller near the finish line
      const near = 1 - Math.min(1, Math.abs(x - FINISH_X) / 70) * 0.45;
      if (rnd() < fill * near) spots.push({ x: x + (rnd() - 0.5) * 0.16, y, z, seated: true });
    }
  }
  // standing along the outer rail in front of the stand, two or three deep near the line
  for (let x = STAND.x0 - 20; x < STAND.x1 + 6; x += 0.55) {
    const near = 1 - Math.min(1, Math.abs(x - FINISH_X) / 55);
    for (let k = 0; k < 3; k++) if (rnd() < (0.25 + near * 0.6) * (k === 0 ? 1 : k === 1 ? 0.7 : 0.35) * (fill / 0.66)) {
      spots.push({ x: x + (rnd() - 0.5) * 0.3, y: 0, z: TRACK.width + 1.3 + k * 0.75 + rnd() * 0.25, seated: false });
    }
  }
  const n = spots.length;
  const strip = (g: THREE.BufferGeometry) => (g.deleteAttribute("uv"), g);
  // torso + arms + legs (legs sink into the step when seated), head, hat
  const torso = mergeGeometries([
    new THREE.CylinderGeometry(0.17, 0.21, 0.62, 7).translate(0, 1.18, 0),
    new THREE.BoxGeometry(0.34, 0.86, 0.2).translate(0, 0.43, 0),
    new THREE.CylinderGeometry(0.05, 0.05, 0.56, 4).rotateZ(0.18).translate(0.24, 1.15, 0.03),
    new THREE.CylinderGeometry(0.05, 0.05, 0.56, 4).rotateZ(-0.18).translate(-0.24, 1.15, 0.03),
  ].map(strip))!;
  const head = strip(new THREE.SphereGeometry(0.11, 7, 5).translate(0, 1.62, 0));
  const hat = mergeGeometries([new THREE.CylinderGeometry(0.24, 0.25, 0.02, 10).translate(0, 1.7, 0), new THREE.CylinderGeometry(0.09, 0.12, 0.14, 7).translate(0, 1.77, 0)].map(strip))!;
  const meshes = [
    new THREE.InstancedMesh(torso, crowdMaterial(u, "body"), n),
    new THREE.InstancedMesh(head, crowdMaterial(u, "head"), n),
    new THREE.InstancedMesh(hat, crowdMaterial(u, "hat"), n),
  ];
  const shirts = ["#8a2b22", "#e8e2d2", "#3b4f6b", "#6b5a3a", "#2f3a2e", "#b88a4a", "#d8cfb8", "#5a2f2a", "#1f2a3a", "#9a6a3a", "#c94f2c", "#4a6a8a"];
  const skins = ["#c9906a", "#a8704c", "#e0b090", "#7a4e33", "#d9a07a"];
  const hats = ["#3a2a1c", "#5a4028", "#1e1a16", "#b89a6a", "#e8dcc0", "#6a4a2a", "#2a2420"];
  const c = new THREE.Color();
  spots.forEach((s, i) => {
    const sc = 0.92 + rnd() * 0.16;
    // everyone faces the track (−Z), a few turned to chat
    const yaw = Math.PI + (rnd() - 0.5) * (rnd() < 0.1 ? 1.6 : 0.4);
    const m = mat(s.x, s.y - (s.seated ? 0.55 : 0), s.z, yaw, 0, 0, new THREE.Vector3(sc, sc, sc));
    for (const im of meshes) im.setMatrixAt(i, m);
    meshes[0].setColorAt(i, c.set(shirts[Math.floor(rnd() * shirts.length)]));
    meshes[1].setColorAt(i, c.set(skins[Math.floor(rnd() * skins.length)]));
    meshes[2].setColorAt(i, c.set(hats[Math.floor(rnd() * hats.length)]));
  });
  for (const im of meshes) {
    im.castShadow = false;
    im.receiveShadow = true;
    im.frustumCulled = false;
    into.add(im);
  }
  return n;
}

// ------------------------------------------------------------------ the whole place

export async function buildScenery(opts: { materials: MaterialLibrary; assets: Assets; atmo: AtmoUniforms; terrainTextures: TerrainTextures | null; quality: Quality }): Promise<Scenery> {
  const { materials, assets, atmo, quality } = opts;
  const group = new THREE.Group();
  group.name = "race_scenery";
  const L = (name: string) => materials.get(name);
  const white = L("wood_painted_white"), red = L("wood_painted_red"), planks = L("wood_planks"), timber = L("wood_timber"), dark = L("wood_dark");
  const roof = L("corrugated"), glass = L("glass_dark"), steel = L("steel_dark"), gatePaint = L("paint_red");
  const b = new Batch();
  const p: XZ = { x: 0, z: 0 }, t: XZ = { x: 0, z: 0 }, o: XZ = { x: 0, z: 0 };
  const { height, noise } = makeHeight(1849);

  for (const m of buildTerrain(atmo, opts.terrainTextures, quality, height, noise)) group.add(m);

  // ---------------- rails: whitewashed posts every 2.5 m, two rails, inner and outer
  const postGeo = mbox(0.13, 1.18, 0.13).translate(0, 0.59, 0);
  const posts: THREE.Matrix4[] = [];
  for (const off of [-0.35, TRACK.width + 0.35]) {
    for (let s = 0; s < LOOP; s += 2.5) {
      trackAt(s, off, p, t);
      posts.push(mat(p.x, 0, p.z, Math.atan2(t.x, t.z)));
    }
    b.add(white, railGeometry(off, 1.12, 0.1, 0.16));
    b.add(white, railGeometry(off + (off < 0 ? -0.02 : 0.02), 0.62, 0.06, 0.14));
  }
  instanced(group, [[postGeo, white]], posts);

  // ---------------- the grandstand: red barn sides, stepped plank rows, a tin roof on white posts
  const { x0, x1, z0, rows, rowD, rowH, base } = STAND;
  const W = x1 - x0, xc = (x0 + x1) / 2;
  const depth = rows * rowD;
  b.add(white, mbox(W, base, 0.3), mat(xc, base / 2, z0 - 0.15));
  for (let r = 0; r < rows; r++) {
    const top = base + r * rowH;
    b.add(planks, mbox(W, top, rowD), mat(xc, top / 2, z0 + rowD * (r + 0.5)));
    b.add(dark, mbox(W, 0.06, 0.32), mat(xc, top + 0.39, z0 + rowD * r + 0.62));
  }
  const back = z0 + depth + 0.15;
  const wallH = 12.4;
  b.add(red, mbox(W + 0.6, wallH, 0.3), mat(xc, wallH / 2, back));
  for (const x of [x0 - 0.15, x1 + 0.15]) b.add(red, mbox(0.3, wallH, depth + 0.6), mat(x, wallH / 2, z0 + depth / 2));
  for (const x of [x0 - 0.32, x1 + 0.32]) for (let k = 0; k < 3; k++) b.add(white, mbox(0.06, 0.18, depth + 0.6), mat(x, 3 + k * 3.6, z0 + depth / 2));
  // roof slab sloping toward the track, fascia board along the front, posts
  const frontY = 9.6, backY = wallH;
  const run = depth + 2.4;
  const slope = Math.atan2(backY - frontY, run);
  b.add(roof, mbox(W + 2.2, 0.12, Math.hypot(run, backY - frontY) + 0.4), mat(xc, (frontY + backY) / 2 + 0.1, z0 - 1.6 + run / 2, 0, -slope));
  b.add(white, mbox(W + 2.2, 0.62, 0.1), mat(xc, frontY - 0.15, z0 - 1.65));
  for (let k = 0; k <= 12; k++) b.add(white, mbox(0.24, frontY - base, 0.24), mat(x0 + (k * W) / 12, base + (frontY - base) / 2, z0 + 0.15));
  // bunting fans on the fascia and the apron wall
  const fanMat = new THREE.MeshStandardMaterial({ map: fanTexture(), transparent: true, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9 });
  const fans: THREE.Matrix4[] = [];
  for (let k = 0; k < 12; k++) fans.push(mat(x0 + (k + 0.5) * (W / 12), frontY - 1.05, z0 - 1.72, Math.PI));
  for (let k = 0; k < 12; k++) fans.push(mat(x0 + (k + 0.5) * (W / 12), base - 0.62, z0 - 0.32, Math.PI));
  instanced(group, [[new THREE.PlaneGeometry(2.4, 1.2), fanMat]], fans, false);
  // the big sign on the roof
  const signW = 34, signH = 4, signY = backY + 2.6 + signH / 2;
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(signW, signH), new THREE.MeshStandardMaterial({ map: board("GOLDRUSH DOWNS", 2048, 240, "dark"), roughness: 0.75 }));
  sign.position.set(xc, signY, back - 1.2);
  sign.rotation.y = Math.PI;
  sign.castShadow = true;
  group.add(sign);
  b.add(dark, mbox(signW + 0.6, signH + 0.5, 0.25), mat(xc, signY, back - 1.05));
  for (const dx of [-signW / 3, 0, signW / 3]) b.add(timber, mbox(0.3, 3.4, 0.3), mat(xc + dx, backY + 1.4, back - 0.9));
  // flagpoles on the roof with pennants in the runners' colours
  HORSES.forEach((h, i) => {
    const x = x0 + 6 + (i * (W - 12)) / 4;
    b.add(white, mcyl(0.05, 0.07, 6), mat(x, backY + 3, back + 0.3));
    const pen = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.9), new THREE.MeshStandardMaterial({ color: h.color, side: THREE.DoubleSide, roughness: 0.8 }));
    pen.position.set(x + 0.92, backY + 5.4, back + 0.3);
    group.add(pen);
  });
  // painted ads on the apron wall
  ["COLD SARSAPARILLA", "ASSAY OFFICE", "GENERAL STORE", "LAND OFFICE · CLAIMS", "SALOON"].forEach((txt, i) => {
    const ad = new THREE.Mesh(new THREE.PlaneGeometry(6.5, 0.9), new THREE.MeshStandardMaterial({ map: board(txt, 1024, 140, i % 2 ? "white" : "cream"), roughness: 0.8 }));
    ad.position.set(x0 + 8 + i * ((W - 16) / 4), base * 0.55, z0 - 0.31);
    ad.rotation.y = Math.PI;
    group.add(ad);
  });

  // ---------------- judges' box at the line (outer side) + the timber FINISH arch
  const jx = FINISH_X, jz = TRACK.width + 5;
  for (const dx of [-1, 1]) for (const dz of [-1, 1]) b.add(timber, mbox(0.22, 3.4, 0.22), mat(jx + dx * 1.05, 1.7, jz + dz * 1.0));
  b.add(red, mbox(2.6, 2.3, 2.4), mat(jx, 4.55, jz));
  b.add(glass, mbox(2.0, 0.9, 0.05), mat(jx, 4.9, jz - 1.22));
  b.add(roof, mbox(3.2, 0.1, 3.0), mat(jx, 5.8, jz, 0, 0.08));
  // the arch stands just past the line, so the photo-finish camera on the line sees clean through
  const ARCH_X = FINISH_X + 4;
  for (const z of [-1.4, TRACK.width + 1.4]) b.add(timber, mbox(0.4, 8.4, 0.4), mat(ARCH_X, 4.2, z));
  b.add(dark, mbox(0.3, 1.9, TRACK.width + 3.6), mat(ARCH_X, 7.75, TRACK.width / 2));
  const finTex = board("FINISH", 1024, 160, "cream");
  for (const side of [-1, 1]) {
    const f = new THREE.Mesh(new THREE.PlaneGeometry(TRACK.width + 3.2, 1.6), new THREE.MeshStandardMaterial({ map: finTex, roughness: 0.8 }));
    f.position.set(ARCH_X + side * 0.16, 7.75, TRACK.width / 2);
    f.rotation.y = side * (Math.PI / 2);
    group.add(f);
  }
  // red-and-white finish disc on the inner rail
  const dc = document.createElement("canvas");
  dc.width = dc.height = 128;
  const dg = dc.getContext("2d")!;
  for (let i = 0; i < 4; i++) {
    dg.fillStyle = i % 2 ? "#f2eee2" : "#b3261e";
    dg.beginPath();
    dg.moveTo(64, 64);
    dg.arc(64, 64, 64, (i * Math.PI) / 2, ((i + 1) * Math.PI) / 2);
    dg.fill();
  }
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.55, 24), new THREE.MeshStandardMaterial({ map: texOf(dc), side: THREE.DoubleSide, roughness: 0.6 }));
  disc.position.set(FINISH_X, 2.6, -0.9);
  disc.rotation.y = Math.PI / 2;
  group.add(disc);
  b.add(white, mcyl(0.06, 0.08, 2.6), mat(FINISH_X, 1.3, -0.9));
  // the line itself: lime across the dirt
  const line = new THREE.Mesh(new THREE.PlaneGeometry(0.16, TRACK.width), new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2 }));
  line.rotation.x = -Math.PI / 2;
  line.position.set(FINISH_X, 0.06, TRACK.width / 2);
  line.receiveShadow = true;
  group.add(line);
  // distance poles: 200 and 100 to go
  for (const [togo, col] of [[200, "#b3261e"], [100, "#22407a"]] as const) {
    trackAt(TRACK.finishS - togo, -0.9, p);
    b.add(white, mcyl(0.07, 0.09, 3.2), mat(p.x, 1.6, p.z));
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.5, 10), new THREE.MeshStandardMaterial({ color: col, roughness: 0.6 }));
    band.position.set(p.x, 2.9, p.z);
    group.add(band);
  }

  // ---------------- the starting gate (back straight), built in its own frame: +Z = running direction,
  // +X = toward the inner rail (so `off` metres out is local x = −off), then dropped onto the track
  const gate = new THREE.Group();
  gate.name = "race_gate";
  trackAt(START_S, 0, p, t, o);
  gate.position.set(p.x, 0, p.z);
  gate.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(-o.x, 0, -o.z), new THREE.Vector3(0, 1, 0), new THREE.Vector3(t.x, 0, t.z)));
  const gb = new Batch();
  const offs = [...Array(6).keys()].map((k) => stallOff(0) - 0.85 + k * 1.7);
  const span = offs[5] - offs[0];
  const mid = -(offs[0] + offs[5]) / 2;
  for (const off of offs) {
    gb.add(white, mbox(0.14, 1.5, 2.9), mat(-off, 1.12, 0.05));
    gb.add(gatePaint, mbox(0.16, 0.16, 3.1), mat(-off, 2.62, 0.05));
    for (const along of [-1.45, 1.55]) gb.add(gatePaint, mbox(0.14, 2.7, 0.14), mat(-off, 1.35, along));
  }
  for (const along of [-1.45, 1.55]) gb.add(gatePaint, mbox(span + 0.6, 0.38, 0.22), mat(mid, 2.75, along));
  gb.add(steel, mbox(span + 1.2, 0.08, 3.4), mat(mid, 3.0, 0.05));
  for (const along of [-1.2, 1.3]) gb.add(dark, mcyl(0.55, 0.55, 0.22, 16).rotateZ(Math.PI / 2), mat(-(offs[5] + 0.55), 0.55, along));
  gb.build(gate);
  const leaves: Array<{ pivot: THREE.Object3D; side: number }> = [];
  for (let h = 0; h < HORSES.length; h++) {
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), new THREE.MeshStandardMaterial({ map: numberPlate(h + 1, HORSES[h].color), roughness: 0.6 }));
    plate.position.set(-stallOff(h), 2.78, 1.68);
    gate.add(plate);
    for (const side of [-1, 1]) {
      // hinged on the partitions either side of the bay; each leaf reaches to the bay's centre
      const pivot = new THREE.Group();
      pivot.position.set(-(stallOff(h) + side * 0.84), 1.0, 1.6);
      const leaf = new THREE.Mesh(mbox(0.8, 1.25, 0.06), gatePaint);
      leaf.position.x = side * 0.4;
      leaf.castShadow = true;
      pivot.add(leaf);
      gate.add(pivot);
      leaves.push({ pivot, side });
    }
  }
  group.add(gate);

  // ---------------- plants, rocks and props
  const rnd = mulberry32(2026);
  const cactusMat = new THREE.MeshStandardMaterial({ color: 0x5f7448, roughness: 0.78 });
  const cactusVariants = [saguaro(1), saguaro(2), saguaro(3), saguaro(4)];
  const cacti: THREE.Matrix4[][] = cactusVariants.map(() => []);
  const free = (x: number, z: number) => {
    const q = ovalQ(x, z);
    if (q > TRACK.radius - 6 && q < TRACK.radius + TRACK.width + 6) return false;
    if (x > x0 - 30 && x < x1 + 30 && z > TRACK.width - 2 && z < back + 30) return false;
    return true;
  };
  const scatter = (count: number, rMin: number, rMax: number, fn: (x: number, z: number) => void) => {
    let k = 0, tries = 0;
    while (k < count && tries++ < count * 20) {
      const a = rnd() * Math.PI * 2, r = rMin + Math.sqrt(rnd()) * (rMax - rMin);
      const x = Math.cos(a) * r * 1.3, z = -TRACK.radius + Math.sin(a) * r;
      if (!free(x, z) || height(x, z) > 12) continue;
      fn(x, z);
      k++;
    }
  };
  scatter(quality.level === "low" ? 90 : 220, 150, 900, (x, z) => {
    const v = Math.floor(rnd() * cacti.length), s = 0.8 + rnd() * 0.5;
    cacti[v].push(mat(x, height(x, z) - 0.1, z, rnd() * 6.28, (rnd() - 0.5) * 0.06, 0, new THREE.Vector3(s, s, s)));
  });
  // a few in the infield, close enough for the cameras
  for (let i = 0; i < 9; i++) {
    const x = -110 + rnd() * 220, z = -TRACK.radius + (rnd() - 0.5) * 70;
    if (!free(x, z)) continue;
    cacti[Math.floor(rnd() * cacti.length)].push(mat(x, -0.1, z, rnd() * 6.28, 0, 0, new THREE.Vector3(1.1, 1.1, 1.1)));
  }
  cactusVariants.forEach((g, i) => instanced(group, [[g, cactusMat]], cacti[i]));

  const nature = await assets.glb("nature.glb").catch(() => null);
  if (nature) {
    const kinds: Array<[string, number, number, number]> = [
      // node, count, scale min, scale max
      ["grass_tuft", quality.level === "low" ? 300 : 900, 0.9, 1.6],
      ["bush_a", 160, 0.5, 0.9],
      ["bush_b", 160, 0.5, 0.9],
      ["boulder_a", 70, 0.6, 2.2],
      ["boulder_b", 70, 0.6, 2.2],
      ["rock_cluster", 40, 0.8, 1.8],
      ["pine_dead", 14, 0.7, 1.0],
    ];
    for (const [node, count, s0, s1] of kinds) {
      const src = nature.scene.getObjectByName(node);
      if (!src) continue;
      const parts = flattenModel(src);
      const list: THREE.Matrix4[] = [];
      const small = node === "grass_tuft" || node.startsWith("bush");
      scatter(count, small ? 95 : 160, small ? 520 : 1100, (x, z) => {
        const s = s0 + rnd() * (s1 - s0);
        list.push(mat(x, height(x, z) - 0.05, z, rnd() * 6.28, 0, 0, new THREE.Vector3(s, s, s)));
      });
      // the infield gets grass tufts and sage too
      if (small) for (let i = 0; i < count / 6; i++) {
        const x = -150 + rnd() * 300, z = -TRACK.radius + (rnd() - 0.5) * 100;
        if (!free(x, z)) continue;
        const s = s0 + rnd() * (s1 - s0);
        list.push(mat(x, -0.05, z, rnd() * 6.28, 0, 0, new THREE.Vector3(s, s, s)));
      }
      instanced(group, parts, list, !small);
    }
  }
  // borrowed from town: the infield windmill, a water tower, wagons, barrels and hitching rails by the stand
  const props: Array<[string, number, number, number]> = [
    ["town.glb#windmill", -40, -TRACK.radius - 18, 0.6],
    ["town.glb#water_tower", 95, -TRACK.radius + 10, -0.4],
    ["town.glb#wagon", x0 - 14, TRACK.width + 9, 0.3],
    ["town.glb#wagon", x1 + 12, TRACK.width + 12, -0.9],
    ["town.glb#barrels", x0 - 9, TRACK.width + 6, 0],
    ["town.glb#barrels", x1 + 6, TRACK.width + 7, 1.2],
    ["town.glb#hitching_post", x0 - 6, TRACK.width + 11, 0],
    ["town.glb#hitching_post", x1 + 4, TRACK.width + 14, 0],
  ];
  for (let k = 0; k < 9; k++) props.push(["town.glb#telegraph_pole", -260 + k * 62, back + 26, Math.PI / 2]);
  await Promise.all(props.map(async ([ref, x, z, ry]) => {
    const m = await assets.model(ref).catch(() => null);
    if (!m || m.userData.placeholder) return;
    m.position.set(x, 0, z);
    m.rotation.y = ry;
    m.traverse((c) => {
      const mm = c as THREE.Mesh;
      if (mm.isMesh) {
        mm.castShadow = true;
        mm.receiveShadow = true;
      }
    });
    group.add(m);
  }));

  b.build(group);

  const crowdU: CrowdU = { uTime: { value: 0 }, uCheer: { value: 0 } };
  buildCrowd(group, quality, crowdU);

  let tris = 0;
  group.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry;
    tris += ((g.index ? g.index.count : g.attributes.position.count) / 3) * ((m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1);
  });

  return {
    group,
    stats: { tris },
    ground: height,
    setGate(tOff, visible) {
      gate.visible = visible;
      const k = tOff <= 0 ? 0 : Math.min(1, tOff / 300);
      const open = 1 - Math.pow(1 - k, 3);
      // swing forward (+Z): the leaf on the +X side turns negative about Y and vice versa
      for (const l of leaves) l.pivot.rotation.y = -l.side * open * 1.75;
    },
    setCrowd(time, cheer) {
      crowdU.uTime.value = time;
      crowdU.uCheer.value = cheer;
    },
  };
}
