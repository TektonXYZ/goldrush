// Small procedural furniture and clutter for the control room (the kit has the big pieces): an office corner
// (filing cabinet, shelf of binders, clock, notice board, bin, mat), a workbench with a pegboard, the main
// switchboard and its cables, the generator's exhaust hood, a change-room bench, safety boards, extinguishers,
// supplies. Every piece is a Group whose origin sits on the floor (or the wall, for wall pieces) and whose
// front faces +Z, like the mine-kit nodes. Library materials, UVs in metres.
import * as THREE from "three";
import type { WorldContext } from "../../core/types";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { FONT_COND, FONT_MONO, FONT_STENCIL, boxGeo, canvasTex, cylGeo } from "./kit";

type Mat = THREE.Material | string;

class Build {
  readonly root = new THREE.Group();
  constructor(private ctx: WorldContext, name: string) {
    this.root.name = name;
  }
  mat(m: Mat) {
    return typeof m === "string" ? this.ctx.materials.get(m) : m;
  }
  mesh(geo: THREE.BufferGeometry, m: Mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, parent: THREE.Object3D = this.root) {
    const o = new THREE.Mesh(geo, this.mat(m));
    o.position.set(x, y, z);
    o.rotation.set(rx, ry, rz);
    o.castShadow = o.receiveShadow = true;
    parent.add(o);
    return o;
  }
  /** box by its centre */
  box(w: number, h: number, d: number, m: Mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    return this.mesh(boxGeo(w, h, d), m, x, y, z, rx, ry, rz);
  }
  cyl(r: number, h: number, m: Mat, x = 0, y = 0, z = 0, axis: "x" | "y" | "z" = "y", seg = 16, r2?: number) {
    const g = cylGeo(r, r2 ?? r, h, seg);
    if (axis === "x") g.rotateZ(Math.PI / 2);
    if (axis === "z") g.rotateX(Math.PI / 2);
    return this.mesh(g, m, x, y, z);
  }
  /**
   * One mesh per material: every unnamed part is baked (its transform applied) into a merged geometry, so a
   * piece made of thirty boxes costs a handful of draw calls. Named parts (things the world drives) stay.
   */
  finish(): THREE.Group {
    const root = this.root;
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const byMat = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; shadow: boolean }>();
    const drop: THREE.Mesh[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.name || Array.isArray(m.material)) return;
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(k)) g.deleteAttribute(k);
      if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
      const e = byMat.get(m.material) ?? { geos: [], shadow: false };
      e.geos.push(g);
      e.shadow ||= m.castShadow;
      byMat.set(m.material, e);
      drop.push(m);
    });
    for (const m of drop) m.removeFromParent();
    for (const [mat, e] of byMat) {
      const geo = mergeGeometries(e.geos, false);
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = e.shadow;
      mesh.receiveShadow = true;
      root.add(mesh);
    }
    return root;
  }

  /** a flat picture (canvas) on a thin backing, facing +Z */
  card(w: number, h: number, tex: THREE.Texture, x: number, y: number, z: number, rz = 0) {
    const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 });
    return this.mesh(new THREE.PlaneGeometry(w, h), m, x, y, z, 0, 0, rz);
  }
}

const rand = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// ---------------------------------------------------------------- office corner

/** four-drawer steel filing cabinet (0.47 × 1.32 × 0.62), floor */
export function filingCabinet(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "filing_cabinet");
  b.box(0.47, 1.3, 0.6, "paint_grey", 0, 0.66, -0.01);
  b.box(0.45, 0.02, 0.58, "steel_dark", 0, 0.01, 0);
  for (let i = 0; i < 4; i++) {
    const y = 0.17 + i * 0.315;
    b.box(0.43, 0.29, 0.02, "paint_grey", 0, y, 0.3, 0, 0, 0);
    b.box(0.16, 0.02, 0.03, "steel", 0, y + 0.06, 0.32);
    b.box(0.08, 0.04, 0.005, "paint_white", 0, y + 0.1, 0.312);
  }
  // a dent of paperwork on top
  b.box(0.3, 0.05, 0.22, "paint_white", 0.03, 1.335, 0.05, 0, 0.12, 0);
  b.box(0.28, 0.03, 0.2, "paint_yellow", 0.02, 1.375, 0.04, 0, -0.2, 0);
  return b.finish();
}

/** a plank shelf on two steel brackets with binders, a radio and a box of files; origin = wall, shelf top */
export function binderShelf(ctx: WorldContext, len = 1.5): THREE.Group {
  const b = new Build(ctx, "binder_shelf");
  b.box(len, 0.03, 0.26, "wood_dark", 0, -0.015, 0.13);
  for (const x of [-len / 2 + 0.15, len / 2 - 0.15]) {
    b.box(0.03, 0.22, 0.02, "steel_dark", x, -0.12, 0.01);
    b.box(0.03, 0.02, 0.22, "steel_dark", x, -0.04, 0.12);
    b.box(0.02, 0.22, 0.02, "steel_dark", x, -0.1, 0.12, -0.8, 0, 0);
  }
  const r = rand(31);
  const cols = ["paint_red", "paint_blue", "paint_black", "paint_yellow", "paint_green", "paint_white", "paint_blue", "paint_black"];
  let x = -len / 2 + 0.06;
  for (let i = 0; i < 9; i++) {
    const w = 0.055 + r() * 0.03, h = 0.27 + r() * 0.05;
    const lean = i === 8 ? 0.35 : 0;
    b.box(w, h, 0.22, cols[i % cols.length], x + w / 2 + (lean ? 0.06 : 0), h / 2 * Math.cos(lean), 0.13, 0, 0, -lean);
    b.box(w * 0.7, 0.05, 0.005, "paint_white", x + w / 2, h * 0.7, 0.242);
    x += w + 0.004;
  }
  // a two-way radio in its charger
  b.box(0.11, 0.05, 0.1, "plastic_black", len / 2 - 0.35, 0.025, 0.12);
  b.box(0.06, 0.2, 0.04, "plastic_black", len / 2 - 0.35, 0.15, 0.12);
  b.cyl(0.006, 0.14, "plastic_black", len / 2 - 0.33, 0.32, 0.12);
  b.box(0.012, 0.012, 0.005, ctx.materials.get("emit_green", { emissive: 3 }), len / 2 - 0.35, 0.045, 0.172);
  // archive box
  b.box(0.32, 0.24, 0.24, "canvas", len / 2 - 0.12 - 0.04, 0.12, 0.13);
  return b.finish();
}

/** an analogue wall clock (it shows the time it is when the mine is built); origin = wall */
export function wallClock(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "wall_clock");
  b.cyl(0.17, 0.05, "plastic_black", 0, 0, 0.025, "z", 28);
  const now = new Date();
  const tex = canvasTex(256, 256, (g, w) => {
    g.fillStyle = "#f1eee6";
    g.beginPath();
    g.arc(w / 2, w / 2, w / 2, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "#1c1c1c";
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      const r0 = i % 5 ? 112 : 100;
      g.lineWidth = i % 5 ? 2 : 6;
      g.beginPath();
      g.moveTo(128 + Math.sin(a) * r0, 128 - Math.cos(a) * r0);
      g.lineTo(128 + Math.sin(a) * 120, 128 - Math.cos(a) * 120);
      g.stroke();
    }
    g.fillStyle = "#1c1c1c";
    g.font = `600 18px ${FONT_COND}`;
    g.textAlign = "center";
    g.fillText("EUREKA SUPPLY", 128, 88);
    const hand = (a: number, len: number, wid: number, col: string) => {
      g.strokeStyle = col;
      g.lineWidth = wid;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(128 - Math.sin(a) * 14, 128 + Math.cos(a) * 14);
      g.lineTo(128 + Math.sin(a) * len, 128 - Math.cos(a) * len);
      g.stroke();
    };
    const m = now.getMinutes(), hr = (now.getHours() % 12) + m / 60;
    hand((hr / 12) * Math.PI * 2, 62, 9, "#1c1c1c");
    hand((m / 60) * Math.PI * 2, 96, 6, "#1c1c1c");
    hand(((now.getSeconds() / 60) * Math.PI * 2), 100, 2, "#b3261e");
  });
  b.mesh(new THREE.CircleGeometry(0.155, 32), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4 }), 0, 0, 0.051);
  return b.finish();
}

/** a cork notice board with pinned sheets; origin = wall */
export function noticeBoard(ctx: WorldContext, company: string): THREE.Group {
  const b = new Build(ctx, "notice_board");
  b.box(1.0, 0.7, 0.03, "wood_dark", 0, 0, 0.015);
  const tex = canvasTex(640, 448, (g, w, h) => {
    g.fillStyle = "#a07444";
    g.fillRect(0, 0, w, h);
    const r = rand(9);
    for (let i = 0; i < 2600; i++) {
      g.fillStyle = r() > 0.5 ? "rgba(70,40,15,0.18)" : "rgba(230,190,140,0.15)";
      g.fillRect(r() * w, r() * h, 2, 2);
    }
    const sheet = (x: number, y: number, sw: number, sh: number, rot: number, col: string, draw: (g: CanvasRenderingContext2D) => void) => {
      g.save();
      g.translate(x, y);
      g.rotate(rot);
      g.fillStyle = "rgba(0,0,0,0.28)";
      g.fillRect(-sw / 2 + 4, -sh / 2 + 5, sw, sh);
      g.fillStyle = col;
      g.fillRect(-sw / 2, -sh / 2, sw, sh);
      g.fillStyle = "#222";
      draw(g);
      g.fillStyle = "#c62f22";
      g.beginPath();
      g.arc(0, -sh / 2 + 10, 6, 0, Math.PI * 2);
      g.fill();
      g.restore();
    };
    sheet(150, 150, 220, 250, -0.04, "#f3f0e6", (g) => {
      g.font = `700 22px ${FONT_COND}`;
      g.textAlign = "center";
      g.fillText("SHIFT ROSTER", 0, -80);
      g.font = `600 14px ${FONT_MONO}`;
      g.textAlign = "left";
      ["DAY   06:00  A", "SWING 14:00  B", "NIGHT 22:00  C", "", "BLAST 13:30 / 21:30", "CLEAR THE LEVEL"].forEach((t, i) => g.fillText(t, -92, -46 + i * 24));
    });
    sheet(420, 120, 240, 150, 0.05, "#ffd84a", (g) => {
      g.font = `700 30px ${FONT_STENCIL}`;
      g.textAlign = "center";
      g.fillText("TAG IN", 0, -14);
      g.fillText("TAG OUT", 0, 26);
      g.font = `600 13px ${FONT_COND}`;
      g.fillText("EVERY SHIFT · EVERY LEVEL", 0, 54);
    });
    sheet(400, 330, 200, 150, -0.07, "#e9eef2", (g) => {
      g.font = `700 18px ${FONT_COND}`;
      g.textAlign = "center";
      g.fillText(company.toUpperCase().slice(0, 22), 0, -40);
      g.font = `600 13px ${FONT_MONO}`;
      g.fillText("ASSAY RESULTS", 0, -14);
      for (let i = 0; i < 4; i++) {
        g.fillRect(-70, 4 + i * 14, 40 + ((i * 37) % 60), 6);
      }
    });
    sheet(560, 330, 110, 140, 0.1, "#ffffff", (g) => {
      g.fillStyle = "#6d7d86";
      g.fillRect(-44, -54, 88, 70);
      g.fillStyle = "#3c4a52";
      g.beginPath();
      g.moveTo(-44, 16);
      g.lineTo(-10, -24);
      g.lineTo(14, 0);
      g.lineTo(44, -30);
      g.lineTo(44, 16);
      g.fill();
      g.fillStyle = "#222";
      g.font = `600 12px ${FONT_COND}`;
      g.textAlign = "center";
      g.fillText("PORTAL · DAY ONE", 0, 40);
    });
  });
  b.card(0.94, 0.64, tex, 0, 0, 0.031);
  return b.finish();
}

/** the safety-record board ("N days without a lost-time injury"); origin = wall */
export function safetyBoard(ctx: WorldContext, days: number): THREE.Group {
  const b = new Build(ctx, "safety_board");
  b.box(1.1, 0.62, 0.03, "steel_dark", 0, 0, 0.015);
  const tex = canvasTex(704, 384, (g, w, h) => {
    g.fillStyle = "#1f5b33";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "#f2f0e8";
    g.lineWidth = 8;
    g.strokeRect(14, 14, w - 28, h - 28);
    g.fillStyle = "#f2f0e8";
    g.textAlign = "center";
    g.font = `700 54px ${FONT_STENCIL}`;
    g.fillText("SAFETY FIRST", w / 2, 92);
    g.fillStyle = "#101010";
    g.fillRect(w / 2 - 120, 122, 240, 120);
    g.fillStyle = "#ffd84a";
    g.font = `700 104px ${FONT_MONO}`;
    g.fillText(String(days).padStart(3, "0"), w / 2, 220);
    g.fillStyle = "#f2f0e8";
    g.font = `600 32px ${FONT_COND}`;
    g.fillText("DAYS WITHOUT A LOST-TIME INJURY", w / 2, 300);
    g.font = `600 22px ${FONT_COND}`;
    g.fillText("REPORT EVERY NEAR MISS", w / 2, 344);
  });
  b.card(1.06, 0.58, tex, 0, 0, 0.031);
  return b.finish();
}

/** a pedal bin (floor) */
export function wasteBin(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "waste_bin");
  b.cyl(0.16, 0.42, "plastic_black", 0, 0.21, 0, "y", 18, 0.14);
  b.cyl(0.165, 0.02, "plastic_black", 0, 0.43, 0);
  b.box(0.18, 0.03, 0.12, "paint_white", 0.03, 0.445, 0.02, 0.2, 0.4, 0.1);
  return b.finish();
}

/** a ribbed rubber floor mat (w along X, d along Z), floor */
export function floorMat(ctx: WorldContext, w: number, d: number): THREE.Group {
  const b = new Build(ctx, "floor_mat");
  const m = b.box(w, 0.012, d, "rubber", 0, 0.006, 0);
  m.castShadow = false;
  return b.finish();
}

/** a low steel table of core trays and sample bags (1.5 × 0.8 × 0.6), floor */
export function sampleTable(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "sample_table");
  b.box(1.5, 0.04, 0.6, "steel_dark", 0, 0.76, 0);
  for (const x of [-0.7, 0.7]) for (const z of [-0.26, 0.26]) b.box(0.04, 0.74, 0.04, "steel_dark", x, 0.37, z);
  b.box(1.42, 0.03, 0.52, "galvanized", 0, 0.2, 0);
  // core trays: rows of split core, each row a different rock
  const rocks = ["rock_pale", "rock", "rock_red", "gold_ore"];
  for (let t = 0; t < 2; t++) {
    const tx = -0.36 + t * 0.74;
    b.box(0.66, 0.05, 0.5, "wood_timber", tx, 0.805, 0);
    for (let row = 0; row < 4; row++) {
      const z = -0.18 + row * 0.12;
      const core = b.mesh(cylGeo(0.022, 0.022, 0.6, 10).rotateZ(Math.PI / 2), rocks[(row + t) % rocks.length], tx, 0.85, z);
      core.scale.set(1, 1, 0.55);
    }
  }
  // calico sample bags on the shelf, tied off
  const r = rand(4);
  const calico = ctx.materials.get("canvas", { tint: "#b5a785" });
  for (let i = 0; i < 5; i++) {
    const bag = b.mesh(sackGeo(0.15, 0.13, 0.11), calico, -0.55 + i * 0.27, 0.215, (r() - 0.5) * 0.2, 0, r() * 0.6, (r() - 0.5) * 0.15);
    bag.scale.y = 0.9 + r() * 0.3;
  }
  // a hand lens and a clipboard
  b.box(0.22, 0.01, 0.3, "plastic_black", 0.55, 0.785, 0.12, 0, 0.3, 0);
  b.box(0.2, 0.004, 0.27, "paint_white", 0.55, 0.792, 0.12, 0, 0.3, 0);
  return b.finish();
}

/** a soft sack (w × h × d, sitting on its base) */
function sackGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(0.5, 12, 8);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // squarish sides, a flat bottom, a gathered neck on top
    const k = 1.25 - 0.25 * Math.abs(y * 2);
    x = Math.sign(x) * Math.min(0.5, Math.abs(x) * k);
    z = Math.sign(z) * Math.min(0.5, Math.abs(z) * k);
    if (y > 0.3) {
      x *= 1 - (y - 0.3) * 3.5;
      z *= 1 - (y - 0.3) * 3.5;
    }
    y = Math.max(-0.5, y);
    p.setXYZ(i, x * w, (y + 0.5) * h, z * d);
  }
  g.computeVertexNormals();
  return g;
}

/** a changing-room bench (1.3 long), floor */
export function bench(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "bench");
  b.box(1.3, 0.05, 0.32, "wood_timber", 0, 0.44, 0);
  for (const x of [-0.5, 0.5]) {
    b.box(0.05, 0.42, 0.05, "steel_dark", x, 0.21, -0.11);
    b.box(0.05, 0.42, 0.05, "steel_dark", x, 0.21, 0.11);
    b.box(0.05, 0.04, 0.27, "steel_dark", x, 0.1, 0);
  }
  // a pair of boots under it, a hard hat on it
  b.box(0.12, 0.16, 0.28, "rubber", -0.2, 0.08, 0.02, 0, 0.1, 0);
  b.box(0.12, 0.16, 0.28, "rubber", -0.05, 0.08, 0.04, 0, -0.05, 0);
  const hat = b.mesh(new THREE.SphereGeometry(0.13, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), "helmet_white", 0.35, 0.465, 0);
  hat.scale.set(1, 0.8, 1.15);
  b.cyl(0.165, 0.012, "helmet_white", 0.35, 0.47, 0.01);
  return b.finish();
}

/** coat hooks with a hi-vis vest and a jacket; origin = wall */
export function coatHooks(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "coat_hooks");
  b.box(0.8, 0.08, 0.025, "wood_dark", 0, 0, 0.012);
  for (const x of [-0.3, 0, 0.3]) b.box(0.02, 0.02, 0.09, "steel", x, 0.0, 0.06, 0.4, 0, 0);
  const vest = b.box(0.42, 0.62, 0.05, "fabric_hivis", -0.3, -0.33, 0.06);
  vest.rotation.z = 0.04;
  b.box(0.43, 0.04, 0.052, "fabric_reflective", -0.3, -0.42, 0.06, 0, 0, 0.04);
  b.box(0.43, 0.04, 0.052, "fabric_reflective", -0.3, -0.25, 0.06, 0, 0, 0.04);
  b.box(0.46, 0.75, 0.08, "fabric_denim", 0.3, -0.4, 0.07, 0, 0, -0.03);
  return b.finish();
}

// ---------------------------------------------------------------- workshop

/** a heavy timber workbench (2.2 × 0.9 × 0.75) with a vice, a tool box and a pegboard; floor, back on the wall */
export function workbench(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "workbench");
  const L = 2.2, D = 0.75;
  b.box(L, 0.07, D, "wood_timber", 0, 0.875, D / 2 - 0.4);
  for (const x of [-L / 2 + 0.08, L / 2 - 0.08]) for (const z of [-0.33, D - 0.47]) b.box(0.07, 0.84, 0.07, "steel_dark", x, 0.42, z);
  b.box(L - 0.1, 0.03, D - 0.1, "wood_planks", 0, 0.2, D / 2 - 0.4);
  b.box(L, 0.08, 0.03, "steel_dark", 0, 0.8, D - 0.39);
  // vice on the right end
  b.box(0.16, 0.12, 0.2, "paint_blue", L / 2 - 0.2, 0.97, D - 0.45);
  b.box(0.18, 0.1, 0.05, "paint_blue", L / 2 - 0.2, 0.97, D - 0.31);
  b.cyl(0.012, 0.3, "steel", L / 2 - 0.2, 0.95, D - 0.22, "x");
  // tool box + a coffee can of bolts + a rag
  b.box(0.5, 0.22, 0.24, "paint_red", -0.55, 1.02, -0.18);
  b.box(0.44, 0.02, 0.05, "steel", -0.55, 1.14, -0.18);
  b.cyl(0.06, 0.13, "galvanized", -0.15, 0.975, -0.15);
  b.box(0.22, 0.02, 0.16, "canvas", 0.2, 0.92, 0.05, 0, 0.5, 0);
  // pegboard with a few hand tools
  b.box(1.6, 0.9, 0.02, "wood_planks", 0, 1.6, -0.39);
  const tools: Array<[number, number, number, number]> = [[-0.55, 1.65, 0.05, 0.38], [-0.35, 1.7, 0.035, 0.3], [-0.15, 1.6, 0.06, 0.24], [0.2, 1.68, 0.05, 0.42], [0.45, 1.62, 0.03, 0.3]];
  for (const [x, y, w, h] of tools) b.box(w, h, 0.02, "steel", x, y, -0.37);
  b.box(0.18, 0.06, 0.04, "paint_red", 0.2, 1.88, -0.36);
  b.box(0.12, 0.05, 0.04, "paint_yellow", -0.35, 1.86, -0.36);
  return b.finish();
}

/** an L bracket the stretcher rests on; origin = wall, top of the bracket */
export function stretcherBracket(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "stretcher_bracket");
  b.box(0.05, 0.25, 0.02, "steel_dark", 0, -0.12, 0.01);
  b.box(0.05, 0.02, 0.62, "steel_dark", 0, -0.01, 0.31);
  b.box(0.04, 0.3, 0.02, "steel_dark", 0, -0.12, 0.16, 0.85, 0, 0);
  b.box(0.05, 0.08, 0.02, "steel_dark", 0, 0.03, 0.61);
  return b.finish();
}

/** a wall-mounted fire extinguisher with its sign; origin = wall at the bracket */
export function extinguisher(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "extinguisher");
  b.box(0.12, 0.08, 0.06, "steel_dark", 0, 0.42, 0.03);
  b.cyl(0.08, 0.5, "paint_red", 0, 0.25, 0.1, "y", 16);
  b.mesh(new THREE.SphereGeometry(0.08, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2), "paint_red", 0, 0.5, 0.1);
  b.box(0.05, 0.08, 0.05, "plastic_black", 0, 0.6, 0.1);
  b.box(0.1, 0.015, 0.03, "plastic_black", 0.03, 0.64, 0.1);
  b.cyl(0.012, 0.32, "plastic_black", 0.07, 0.42, 0.13);
  const tex = canvasTex(128, 192, (g, w, h) => {
    g.fillStyle = "#b3261e";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#fff";
    g.font = `700 20px ${FONT_COND}`;
    g.textAlign = "center";
    g.fillText("FIRE", w / 2, 150);
    g.fillText("EXTINGUISHER", w / 2, 174);
    g.fillRect(w / 2 - 14, 40, 28, 80);
    g.fillRect(w / 2 - 6, 26, 12, 16);
  });
  b.card(0.18, 0.27, tex, 0, 0.86, 0.006);
  return b.finish();
}

// ---------------------------------------------------------------- power

/**
 * the main switchboard (1.1 × 2.0 × 0.4) on the floor against the wall, with its cables rising up the wall to
 * a tray under the beams; `rise` = how high the tray is
 */
export function switchboard(ctx: WorldContext, rise: number, trayZ: number): THREE.Group {
  const b = new Build(ctx, "switchboard");
  b.box(1.1, 0.1, 0.4, "steel_dark", 0, 0.05, 0);
  b.box(1.1, 1.9, 0.4, "paint_grey", 0, 1.05, 0);
  for (const x of [-0.275, 0.275]) {
    b.box(0.53, 1.84, 0.02, "paint_grey", x, 1.05, 0.21);
    b.box(0.03, 0.14, 0.03, "plastic_black", x + (x < 0 ? 0.22 : -0.22), 1.1, 0.23);
  }
  const tex = canvasTex(256, 128, (g, w, h) => {
    g.fillStyle = "#f2f0e8";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#111";
    g.font = `700 40px ${FONT_STENCIL}`;
    g.textAlign = "center";
    g.fillText("MAIN DB", w / 2, 52);
    g.font = `600 26px ${FONT_COND}`;
    g.fillText("415 V · GENSET FEED", w / 2, 96);
  });
  b.card(0.36, 0.18, tex, -0.275, 1.72, 0.222);
  const warn = canvasTex(128, 112, (g, w, h) => {
    g.fillStyle = "#ffd200";
    g.beginPath();
    g.moveTo(w / 2, 6);
    g.lineTo(w - 6, h - 6);
    g.lineTo(6, h - 6);
    g.closePath();
    g.fill();
    g.strokeStyle = "#111";
    g.lineWidth = 7;
    g.stroke();
    g.fillStyle = "#111";
    g.beginPath();
    g.moveTo(68, 30);
    g.lineTo(50, 66);
    g.lineTo(64, 66);
    g.lineTo(56, 94);
    g.lineTo(80, 56);
    g.lineTo(66, 56);
    g.closePath();
    g.fill();
  });
  b.card(0.16, 0.14, warn, 0.275, 1.72, 0.222);
  // indicator lamps (the world can drive them), meters
  const on = (ctx.materials.get("emit_green") as THREE.MeshStandardMaterial).clone();
  on.name = "emit_green";
  b.cyl(0.02, 0.02, on, -0.4, 1.45, 0.225, "z", 10).name = "db_on";
  b.cyl(0.02, 0.02, "emit_red", -0.33, 1.45, 0.225, "z", 10);
  for (const x of [0.12, 0.3]) {
    b.cyl(0.045, 0.02, "plastic_black", x, 1.42, 0.225, "z", 16);
    b.cyl(0.038, 0.004, "paint_white", x, 1.42, 0.236, "z", 16);
  }
  // cable glands on top + the cables up the wall, swinging out into the tray in front of the columns
  // (`trayZ` = how far in front of the board's back the tray's middle is)
  const cableMat = ctx.materials.get("cable");
  for (const [x, r] of [[-0.3, 0.035], [-0.12, 0.028], [0.08, 0.028], [0.3, 0.035]] as Array<[number, number]>) {
    b.cyl(r + 0.012, 0.06, "steel", x, 2.03, -0.08);
    const c = new THREE.CatmullRomCurve3([new THREE.Vector3(x, 2.0, -0.08), new THREE.Vector3(x, rise - 0.45, -0.08), new THREE.Vector3(x * 0.6, rise - 0.15, trayZ * 0.6), new THREE.Vector3(x * 0.4, rise + 0.02, trayZ)], false, "catmullrom", 0.3);
    b.mesh(new THREE.TubeGeometry(c, 20, r, 8, false), cableMat);
  }
  return b.finish();
}

/** a galvanised cable-ladder tray (along X, length `len`) with cables in it; origin = wall at the tray */
export function cableTray(ctx: WorldContext, len: number): THREE.Group {
  const b = new Build(ctx, "cable_tray");
  for (const z of [0.02, 0.32]) b.box(len, 0.08, 0.015, "galvanized", 0, 0, z);
  for (let x = -len / 2 + 0.15; x < len / 2; x += 0.3) b.box(0.03, 0.012, 0.3, "galvanized", x, -0.035, 0.17);
  for (let x = -len / 2 + 0.5; x < len / 2; x += 1.6) b.box(0.03, 0.18, 0.34, "steel_dark", x, 0.06, 0.17);
  const cable = ctx.materials.get("cable");
  for (const [z, r] of [[0.08, 0.035], [0.15, 0.028], [0.22, 0.028], [0.29, 0.035]] as Array<[number, number]>) b.mesh(cylGeo(r, r, len, 8).rotateZ(Math.PI / 2), cable, 0, -0.02 + r, z);
  return b.finish();
}

/** a heavy power cable along a polyline (lying on the floor / clipped to walls) */
export function cableRun(ctx: WorldContext, pts: THREE.Vector3[], r = 0.03): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.2);
  const m = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, pts.length * 10), r, 8, false), ctx.materials.get("cable"));
  m.castShadow = m.receiveShadow = true;
  m.userData.noCollide = true;
  return m;
}

/**
 * the generator's exhaust: a hood hanging over the stack (smoke still puffs out under it), a pipe up to the
 * beams and across into the wall. `stack` = the stack tip (world), `wallX` = where the pipe leaves.
 */
export function exhaustHood(ctx: WorldContext, stack: THREE.Vector3, wallX: number, topY: number): THREE.Group {
  const b = new Build(ctx, "exhaust_hood");
  const rust = ctx.materials.get("rust");
  const hoodY = stack.y + 0.32;
  // the hood: an open cone
  const cone = new THREE.CylinderGeometry(0.11, 0.26, 0.22, 18, 1, true);
  const hood = b.mesh(cone, rust, stack.x, hoodY + 0.11, stack.z);
  (hood.material as THREE.Material).side = THREE.DoubleSide;
  // pipe: up from the hood, a bend, across to the wall
  const r = 0.1;
  const bendR = 0.28;
  const upTop = topY - bendR;
  const up = b.mesh(cylGeo(r, r, upTop - (hoodY + 0.22), 14), rust, stack.x, (hoodY + 0.22 + upTop) / 2, stack.z);
  void up;
  const elbow = new THREE.TorusGeometry(bendR, r, 10, 12, Math.PI / 2);
  // the torus lies in XY around its centre: put the centre at (stack.x + bendR, upTop) so it joins both pipes
  b.mesh(elbow, rust, stack.x + bendR, upTop, stack.z, 0, 0, Math.PI / 2);
  const runX0 = stack.x + bendR, runX1 = wallX;
  b.mesh(cylGeo(r, r, runX1 - runX0, 14).rotateZ(Math.PI / 2), rust, (runX0 + runX1) / 2, topY, stack.z);
  // collars + a wall sleeve
  b.cyl(r + 0.02, 0.05, "steel_dark", stack.x, hoodY + 0.25, stack.z);
  b.cyl(r + 0.03, 0.05, "steel_dark", wallX - 0.03, topY, stack.z, "x");
  b.box(0.04, 0.4, 0.4, "steel_dark", wallX - 0.005, topY, stack.z);
  // a strap up to the roof timbers
  b.box(0.03, 0.5, 0.03, "steel_dark", (runX0 + runX1) / 2, topY + r + 0.25, stack.z);
  return b.finish();
}

// ---------------------------------------------------------------- supplies

/** a wooden cable drum lying on its rim (Ø1.0, 0.6 wide), floor */
export function cableDrum(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "cable_drum");
  for (const z of [-0.27, 0.27]) b.mesh(cylGeo(0.5, 0.5, 0.05, 24).rotateX(Math.PI / 2), "wood_planks", 0, 0.5, z);
  b.mesh(cylGeo(0.33, 0.33, 0.5, 24).rotateX(Math.PI / 2), ctx.materials.get("cable"), 0, 0.5, 0);
  b.mesh(cylGeo(0.08, 0.08, 0.62, 12).rotateX(Math.PI / 2), "steel_dark", 0, 0.5, 0);
  // the loose end trailing off the drum to the floor
  const end = new THREE.CatmullRomCurve3([new THREE.Vector3(0.1, 0.83, 0.1), new THREE.Vector3(0.45, 0.6, 0.15), new THREE.Vector3(0.6, 0.05, 0.25), new THREE.Vector3(1.1, 0.03, 0.4)]);
  b.mesh(new THREE.TubeGeometry(end, 24, 0.028, 8, false), ctx.materials.get("cable"));
  return b.finish();
}

/** a stack of lagging boards and props on dunnage (2.4 long), floor */
export function timberStack(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "timber_stack");
  const r = rand(12);
  for (const x of [-0.9, 0, 0.9]) b.box(0.1, 0.1, 0.9, "wood_timber", x, 0.05, 0);
  let y = 0.1;
  for (let layer = 0; layer < 5; layer++) {
    const n = layer < 3 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const w = 0.24, h = 0.05;
      b.box(2.4 + (r() - 0.5) * 0.1, h, w, "wood_planks", (r() - 0.5) * 0.06, y + h / 2, -0.3 + i * 0.3 + (r() - 0.5) * 0.03, 0, (r() - 0.5) * 0.03, 0);
    }
    y += 0.052;
  }
  // a few round props on top, chained
  for (let i = 0; i < 3; i++) b.mesh(cylGeo(0.09, 0.09, 2.2, 10).rotateZ(Math.PI / 2), "wood_timber", (r() - 0.5) * 0.1, y + 0.09, -0.18 + i * 0.18);
  b.box(0.02, 0.02, 0.8, "steel_dark", 0.6, y + 0.19, 0);
  return b.finish();
}

/** cement / stonedust bags on a pallet (the kit pallet goes underneath), floor at the pallet top */
export function bagStack(ctx: WorldContext): THREE.Group {
  const b = new Build(ctx, "bag_stack");
  const r = rand(8);
  // brown paper sacks of stone dust
  const mat = ctx.materials.get("canvas", { tint: "#8a7558" });
  for (let layer = 0; layer < 3; layer++)
    for (let i = 0; i < 3; i++) {
      const rot = layer % 2 ? Math.PI / 2 : 0;
      const g = new THREE.BoxGeometry(0.62, 0.13, 0.36, 3, 1, 2);
      const p = g.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < p.count; k++) {
        // round the bags off
        const x = p.getX(k), z = p.getZ(k);
        const s = 1 - 0.18 * Math.pow(Math.abs(x) / 0.31, 4) - 0.12 * Math.pow(Math.abs(z) / 0.18, 4);
        p.setY(k, p.getY(k) * s);
      }
      g.computeVertexNormals();
      const off = layer % 2 ? [(i - 1) * 0.38, 0] : [0, (i - 1) * 0.36];
      b.mesh(g, mat, off[0] + (r() - 0.5) * 0.04, 0.065 + layer * 0.125, off[1] + (r() - 0.5) * 0.04, 0, rot + (r() - 0.5) * 0.1, 0);
    }
  return b.finish();
}

// ---------------------------------------------------------------- the shift office

/**
 * Glass-topped partitions that make the bay between two frames (z0..z1, wall at x = wallX, open toward +X
 * up to xFront) into the shift office: painted lower panels, glass, steel mullions, a hanging name board and
 * a strip light over the desk. Returns the group and the partition footprints (for colliders).
 */
export function officeBay(ctx: WorldContext, wallX: number, xFront: number, z0: number, z1: number, name: string, lamp: { x: number; z: number }): { group: THREE.Group; walls: THREE.Box3[]; tube: THREE.MeshStandardMaterial; tubePos: THREE.Vector3 } {
  const b = new Build(ctx, "office_bay");
  const walls: THREE.Box3[] = [];
  const glass = ctx.materials.get("glass");
  for (const z of [z0, z1]) {
    const len = xFront - wallX;
    const cx = (wallX + xFront) / 2;
    b.box(len, 0.06, 0.08, "steel_dark", cx, 0.03, z);
    b.box(len, 0.94, 0.05, "wood_painted_white", cx, 0.53, z);
    b.box(len, 0.05, 0.09, "steel_dark", cx, 1.02, z);
    const pane = b.box(len, 1.24, 0.012, glass, cx, 1.66, z);
    pane.castShadow = false;
    b.box(len, 0.06, 0.08, "steel_dark", cx, 2.31, z);
    for (let x = xFront; x > wallX + 0.3; x -= 1.0) b.box(0.05, x === xFront ? 2.34 : 1.3, 0.08, "steel_dark", x, x === xFront ? 1.17 : 1.66, z);
    // (0.3 thick: a sprinting player at a low frame rate moves ~0.5 m a step and would pop through a thin box)
    walls.push(new THREE.Box3(new THREE.Vector3(wallX, 0, z - 0.15), new THREE.Vector3(xFront + 0.05, 2.36, z + 0.15)));
  }
  // the name board, hung from the beam at the middle of the bay front on two chains
  const zm = (z0 + z1) / 2;
  const tex = canvasTex(768, 160, (g, w, h) => {
    g.fillStyle = "#1e2a2f";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "#e8b400";
    g.lineWidth = 8;
    g.strokeRect(10, 10, w - 20, h - 20);
    g.fillStyle = "#e8b400";
    g.textAlign = "center";
    g.font = `700 64px ${FONT_STENCIL}`;
    g.fillText("SHIFT OFFICE", w / 2, 84);
    g.fillStyle = "#cfd8db";
    g.font = `600 30px ${FONT_COND}`;
    g.fillText(name.toUpperCase().slice(0, 34), w / 2, 130);
  });
  const signY = 2.95;
  const sign = new THREE.Group();
  sign.position.set(xFront + 0.05, signY, zm);
  sign.rotation.y = Math.PI / 2;
  b.root.add(sign);
  b.mesh(boxGeo(1.7, 0.36, 0.04), "steel_dark", 0, 0, 0, 0, 0, 0, sign);
  b.mesh(new THREE.PlaneGeometry(1.66, 0.32), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 }), 0, 0, 0.021, 0, 0, 0, sign);
  b.mesh(new THREE.PlaneGeometry(1.66, 0.32), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 }), 0, 0, -0.021, 0, Math.PI, 0, sign);
  // a V of chain up to one hook on the frame beam over the bay front (beam underside 5.2 m)
  const hook = 5.2 - signY, half = 0.75;
  const len = Math.hypot(half, hook - 0.18);
  for (const sx of [-1, 1]) b.mesh(boxGeo(0.014, len, 0.014), "steel", (sx * half) / 2, (0.18 + hook) / 2, 0, 0, 0, sx * Math.atan2(half, hook - 0.18), sign);
  const light = stripLight(ctx, b, lamp.x, lamp.z);
  return { group: b.finish(), walls, ...light };
}

/** a twin-tube fluorescent fitting on chains from the roof timbers (the tubes are one emissive material) */
function stripLight(ctx: WorldContext, b: Build, x: number, z: number): { tube: THREE.MeshStandardMaterial; tubePos: THREE.Vector3 } {
  const y = 2.75;
  const tube = (ctx.materials.get("emit_white") as THREE.MeshStandardMaterial).clone();
  tube.emissiveIntensity = 2.2;
  b.box(0.22, 0.06, 1.3, "paint_white", x, y + 0.03, z);
  for (const dx of [-0.05, 0.05]) b.mesh(cylGeo(0.016, 0.016, 1.22, 8).rotateX(Math.PI / 2), tube, x + dx, y - 0.015, z);
  for (const dz of [-0.55, 0.55]) b.box(0.012, 5.44 - (y + 0.06), 0.012, "steel", x, (5.44 + y + 0.06) / 2, z + dz);
  return { tube, tubePos: new THREE.Vector3(x, y - 0.1, z) };
}
