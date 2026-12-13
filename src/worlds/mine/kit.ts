// The mine kit: `mine-kit.glb#<node>` clones, with procedural stand-ins (same node + child names as the
// contract) for anything the Blender agents haven't delivered yet, so the mine looks finished either way and
// the real models drop in with no code change. Also: instancing of repeated pieces and small geometry helpers.
import * as THREE from "three";
import type { MaterialLibrary, WorldContext } from "../../core/types";

// ---------------------------------------------------------------- geometry helpers (UVs in metres)

export function boxGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const dims: Array<[number, number]> = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++)
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * dims[f][0], uv.getY(i) * dims[f][1]);
    }
  return g;
}

export function cylGeo(rTop: number, rBot: number, h: number, seg = 14, open = false): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const circ = Math.PI * 2 * Math.max(rTop, rBot);
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * circ, uv.getY(i) * h);
  return g;
}

/** an irregular rock lump (faceted), radius ≈ 1 */
export function lumpGeo(seed: number, detail = 1, squash = 1): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, detail).toNonIndexed();
  const p = g.attributes.position as THREE.BufferAttribute;
  const rnd = (i: number) => {
    const x = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  // displace by position (so shared corners stay welded), then flatten a few random planes
  const planes = [0, 1, 2, 3].map((k) => new THREE.Vector3(rnd(k * 3 + 1) - 0.5, rnd(k * 3 + 2) - 0.5, rnd(k * 3 + 3) - 0.5).normalize());
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const key = Math.round(v.x * 50) * 7 + Math.round(v.y * 50) * 13 + Math.round(v.z * 50) * 29;
    let r = 0.82 + 0.3 * rnd(key);
    for (const pl of planes) {
      const d = v.dot(pl);
      if (d > 0.6) r *= 0.6 / d + (1 - 0.6 / d) * 0.25;
    }
    v.multiplyScalar(r);
    v.y *= squash;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------- canvas helpers

export function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export const FONT_STENCIL = "'Saira Stencil One', 'Barlow Condensed', Impact, sans-serif";
export const FONT_COND = "'Barlow Condensed', 'Barlow', 'Arial Narrow', sans-serif";
export const FONT_MONO = "'JetBrains Mono', ui-monospace, monospace";

function meshTex(): THREE.CanvasTexture {
  const t = canvasTex(128, 128, (g) => {
    g.clearRect(0, 0, 128, 128);
    g.strokeStyle = "#cfd3d6";
    g.lineWidth = 5;
    for (let i = -128; i < 256; i += 32) {
      g.beginPath();
      g.moveTo(i, 0);
      g.lineTo(i + 128, 128);
      g.stroke();
      g.beginPath();
      g.moveTo(i + 128, 0);
      g.lineTo(i, 128);
      g.stroke();
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------- the builder for stand-ins

class B {
  readonly root: THREE.Group;
  constructor(private lib: MaterialLibrary, name: string) {
    this.root = new THREE.Group();
    this.root.name = name;
  }
  mat(n: string) {
    return this.lib.get(n);
  }
  add(geo: THREE.BufferGeometry, mat: THREE.Material | string, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, parent: THREE.Object3D = this.root, name = "") {
    const m = new THREE.Mesh(geo, typeof mat === "string" ? this.mat(mat) : mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    if (name) m.name = name;
    parent.add(m);
    return m;
  }
  box(w: number, h: number, d: number, mat: THREE.Material | string, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, parent?: THREE.Object3D, name = "") {
    return this.add(boxGeo(w, h, d), mat, x, y, z, rx, ry, rz, parent, name);
  }
  cyl(r: number, h: number, mat: THREE.Material | string, x = 0, y = 0, z = 0, axis: "x" | "y" | "z" = "y", seg = 14, parent?: THREE.Object3D, name = "", r2?: number) {
    const g = cylGeo(r, r2 ?? r, h, seg);
    if (axis === "x") g.rotateZ(Math.PI / 2);
    if (axis === "z") g.rotateX(Math.PI / 2);
    return this.add(g, mat, x, y, z, 0, 0, 0, parent, name);
  }
  /** a beam between two points (square section) */
  beam(a: THREE.Vector3, b: THREE.Vector3, w: number, h: number, mat: THREE.Material | string, parent?: THREE.Object3D) {
    const d = new THREE.Vector3().subVectors(b, a);
    const len = d.length();
    const g = boxGeo(w, h, len);
    const m = this.add(g, mat, 0, 0, 0, 0, 0, 0, parent);
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d.normalize());
    return m;
  }
  empty(name: string, x = 0, y = 0, z = 0, parent: THREE.Object3D = this.root) {
    const o = new THREE.Object3D();
    o.name = name;
    o.position.set(x, y, z);
    parent.add(o);
    return o;
  }
  group(name = "", x = 0, y = 0, z = 0, parent: THREE.Object3D = this.root) {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  }
  emissive(name: string, intensity = 3) {
    const m = (this.lib.get(name) as THREE.MeshStandardMaterial).clone();
    m.emissiveIntensity = intensity;
    return m;
  }
}

function archPoints(halfW: number, wallH: number, crown: number, n = 14): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  const r = halfW;
  const ry = crown - wallH;
  pts.push(new THREE.Vector3(-halfW, 0, 0), new THREE.Vector3(-halfW, wallH, 0));
  for (let i = 1; i < n; i++) {
    const a = Math.PI - (i / n) * Math.PI;
    pts.push(new THREE.Vector3(Math.cos(a) * r, wallH + Math.sin(a) * ry, 0));
  }
  pts.push(new THREE.Vector3(halfW, wallH, 0), new THREE.Vector3(halfW, 0, 0));
  return pts;
}

const STANDINS: Record<string, (b: B) => void> = {
  timber_set(b) {
    for (const s of [-1, 1]) b.box(0.24, 2.82, 0.24, "wood_timber", s * 1.86, 1.41, 0, 0, 0, s * -0.035);
    b.box(4.3, 0.28, 0.27, "wood_timber", 0, 2.94, 0);
    for (let i = -2; i <= 2; i++) b.box(0.18, 0.05, 1.7, "wood_planks", i * 0.62, 3.11, 0, 0, 0, i * 0.04);
    for (const s of [-1, 1]) b.box(0.16, 0.22, 0.26, "wood_dark", s * 1.55, 2.69, 0, 0, 0, s * 0.6);
  },
  steel_arch(b) {
    const pts = archPoints(2.02, 2.15, 3.52);
    for (let i = 0; i < pts.length - 1; i++) b.beam(pts[i], pts[i + 1], 0.13, 0.16, "steel_dark");
    for (const s of [-1, 1]) b.box(0.3, 0.03, 0.3, "steel_dark", s * 2.02, 0.015, 0);
    for (const s of [-1, 1]) b.beam(new THREE.Vector3(s * 1.95, 1.6, -0.95), new THREE.Vector3(s * 1.95, 1.6, 0.95), 0.04, 0.04, "steel");
  },
  bolt_plate(b) {
    b.box(0.16, 0.16, 0.012, "galvanized", 0, 0, 0.006);
    b.cyl(0.028, 0.05, "steel", 0, 0, 0.035, "z", 6);
  },
  mesh_panel(b) {
    const t = meshTex();
    t.repeat.set(2, 2);
    const m = new THREE.MeshStandardMaterial({ map: t, alphaTest: 0.4, metalness: 0.8, roughness: 0.45, color: 0xb8bcc0, side: THREE.DoubleSide, name: "custom_mesh" });
    b.add(new THREE.PlaneGeometry(2, 2), m, 0, 0, 0.02);
  },
  rail_2m(b) {
    for (const s of [-1, 1]) {
      b.box(0.05, 0.075, 2, "steel_dark", s * 0.33, 0.165, 0);
      b.box(0.03, 0.012, 2, "steel", s * 0.33, 0.208, 0);
    }
    for (const z of [-0.68, 0, 0.68]) b.box(0.95, 0.11, 0.17, "wood_timber", 0, 0.075, z, 0, (z * 7) % 0.06);
  },
  rail_bumper(b) {
    b.box(1.0, 0.25, 0.25, "wood_timber", 0, 0.45, 0);
    for (const s of [-1, 1]) b.beam(new THREE.Vector3(s * 0.33, 0.2, -0.8), new THREE.Vector3(s * 0.33, 0.55, 0), 0.08, 0.08, "steel_dark");
  },
  ore_cart(b) {
    const body = b.group("body", 0, 0.42, 0);
    b.box(0.92, 0.05, 1.42, "steel_dark", 0, 0.02, 0, 0, 0, 0, body);
    b.box(0.05, 0.62, 1.5, "rust", -0.5, 0.33, 0, 0, 0, 0.12, body);
    b.box(0.05, 0.62, 1.5, "rust", 0.5, 0.33, 0, 0, 0, -0.12, body);
    b.box(1.0, 0.62, 0.05, "rust", 0, 0.33, 0.74, 0.1, 0, 0, body);
    b.box(1.0, 0.62, 0.05, "rust", 0, 0.33, -0.74, -0.1, 0, 0, body);
    b.box(1.12, 0.05, 1.62, "steel_dark", 0, 0.64, 0, 0, 0, 0, body);
    b.box(0.82, 0.12, 1.5, "steel_dark", 0, 0.3, 0);
    for (const s of [-1, 1]) b.box(0.12, 0.12, 0.2, "steel_dark", 0, 0.3, s * 0.85);
    let k = 0;
    for (const z of [-0.45, 0.45])
      for (const x of [-0.33, 0.33]) {
        const w = b.group(`wheel_${k++}`, x, 0.18, z);
        b.cyl(0.18, 0.06, "cast_iron", 0, 0, 0, "x", 12, w);
        b.cyl(0.2, 0.025, "steel_dark", -Math.sign(x) * 0.035, 0, 0, "x", 12, w);
      }
  },
  lantern(b) {
    b.cyl(0.015, 0.36, "steel_dark", 0, 0.82, 0, "y", 6);
    b.cyl(0.11, 0.035, "steel_dark", 0, 0.62, 0, "y", 10, undefined, "", 0.07);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      b.box(0.012, 0.28, 0.012, "steel_dark", Math.cos(a) * 0.075, 0.46, Math.sin(a) * 0.075);
    }
    const glass = new THREE.MeshStandardMaterial({ color: 0xfff0d8, roughness: 0.1, transparent: true, opacity: 0.25, name: "custom_glass" });
    b.cyl(0.068, 0.26, glass, 0, 0.46, 0, "y", 12);
    b.add(new THREE.SphereGeometry(0.045, 12, 8), b.emissive("emit_warm", 6), 0, 0.46, 0, 0, 0, 0, undefined, "bulb");
    b.cyl(0.09, 0.03, "steel_dark", 0, 0.31, 0, "y", 10);
  },
  bulb_cage(b) {
    b.cyl(0.07, 0.05, "steel_dark", 0, 0.22, 0, "y", 10);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      b.box(0.008, 0.16, 0.008, "steel", Math.cos(a) * 0.06, 0.12, Math.sin(a) * 0.06);
    }
    b.add(new THREE.SphereGeometry(0.04, 12, 8), b.emissive("emit_warm", 6), 0, 0.11, 0, 0, 0, 0, undefined, "bulb");
  },
  cable_2m(b) {
    b.cyl(0.014, 2, "cable", 0, 0, 0, "z", 6);
  },
  vent_duct_2m(b) {
    b.cyl(0.4, 2, "hose_yellow", 0, 0, 0, "z", 18);
    for (let z = -0.875; z <= 0.9; z += 0.25) b.cyl(0.41, 0.03, "hose_yellow", 0, 0, z, "z", 18);
  },
  pipe_2m(b) {
    b.cyl(0.075, 2, "galvanized", 0, 0, 0, "z", 10);
    b.cyl(0.11, 0.04, "steel_dark", 0, 0, 0.98, "z", 10);
  },
  generator(b) {
    b.box(3.7, 0.14, 1.6, "steel_dark", 0, 0.07, 0);
    b.box(3.2, 1.55, 1.38, "paint_yellow", -0.1, 0.92, 0);
    b.box(0.32, 1.5, 1.38, "steel_dark", 1.62, 0.9, 0);
    for (let i = 0; i < 9; i++) b.box(0.02, 1.3, 0.04, "steel", 1.79, 0.9, -0.55 + i * 0.14);
    for (let i = 0; i < 7; i++) b.box(1.4, 0.03, 0.02, "steel_dark", -0.7, 0.5 + i * 0.16, 0.7);
    b.box(0.6, 0.55, 0.08, "paint_grey", -1.2, 1.15, 0.72);
    b.box(0.5, 0.18, 0.02, "plastic_black", -1.2, 1.28, 0.765);
    b.box(0.09, 0.09, 0.06, b.emissive("emit_green", 4), -0.98, 1.0, 0.77, 0, 0, 0, undefined, "status_light");
    b.cyl(0.08, 0.95, "rust", 1.0, 2.1, -0.3, "y", 10);
    b.cyl(0.11, 0.18, "steel_dark", 1.0, 1.72, -0.3, "y", 10);
    b.empty("exhaust", 1.0, 2.6, -0.3);
    b.empty("snd", 0, 1, 0.8);
  },
  fuel_tank(b) {
    b.box(2.3, 0.12, 1.15, "steel_dark", 0, 0.06, 0);
    for (const x of [-0.8, 0.8]) b.box(0.12, 0.35, 1.0, "steel_dark", x, 0.28, 0);
    b.cyl(0.56, 2.25, "paint_red", 0, 0.98, 0, "x", 20);
    b.cyl(0.12, 0.2, "steel_dark", 0.6, 1.6, 0, "y", 10);
    const face = canvasTex(256, 256, (g) => {
      g.fillStyle = "#f1ece0";
      g.beginPath();
      g.arc(128, 128, 124, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = "#222";
      g.lineWidth = 6;
      g.stroke();
      for (let i = 0; i <= 8; i++) {
        const a = (-120 + i * 30) * (Math.PI / 180) - Math.PI / 2;
        g.lineWidth = i % 4 === 0 ? 7 : 4;
        g.strokeStyle = i < 2 ? "#c0261b" : "#222";
        g.beginPath();
        g.moveTo(128 + Math.cos(a) * 92, 128 + Math.sin(a) * 92);
        g.lineTo(128 + Math.cos(a) * 112, 128 + Math.sin(a) * 112);
        g.stroke();
      }
      g.fillStyle = "#222";
      g.font = `bold 34px ${FONT_COND}`;
      g.textAlign = "center";
      g.fillText("E", 64, 190);
      g.fillText("F", 192, 190);
      g.font = `bold 26px ${FONT_COND}`;
      g.fillText("DIESEL", 128, 84);
    });
    const dial = b.group("dial", 0, 1.05, 0.585);
    b.cyl(0.21, 0.06, "steel_dark", 0, 0, -0.02, "z", 20, dial);
    b.add(new THREE.CircleGeometry(0.18, 32), new THREE.MeshStandardMaterial({ map: face, roughness: 0.4, name: "label_dial" }), 0, 0, 0.012, 0, 0, 0, dial);
    const needle = b.group("gauge_needle", 0, 0, 0.02, dial);
    b.box(0.012, 0.15, 0.006, "paint_red", 0, 0.06, 0, 0, 0, 0, needle);
    b.cyl(0.018, 0.012, "steel_dark", 0, 0, 0.004, "z", 10, needle);
  },
  desk(b) {
    b.box(1.6, 0.045, 0.8, "wood_dark", 0, 0.745, 0);
    for (const x of [-0.75, 0.75]) for (const z of [-0.35, 0.35]) b.box(0.05, 0.72, 0.05, "steel_dark", x, 0.36, z);
    b.box(0.42, 0.62, 0.7, "paint_grey", 0.52, 0.4, 0);
    for (let i = 0; i < 3; i++) b.box(0.36, 0.17, 0.02, "paint_grey", 0.52, 0.62 - i * 0.2, 0.36);
  },
  office_chair(b) {
    b.box(0.5, 0.08, 0.48, "plastic_black", 0, 0.48, 0);
    b.box(0.46, 0.58, 0.07, "plastic_black", 0, 0.84, -0.24, -0.1);
    b.cyl(0.03, 0.4, "chrome", 0, 0.25, 0, "y", 8);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      b.box(0.04, 0.03, 0.3, "plastic_black", Math.sin(a) * 0.15, 0.06, Math.cos(a) * 0.15, 0, a);
      b.cyl(0.03, 0.03, "plastic_black", Math.sin(a) * 0.29, 0.03, Math.cos(a) * 0.29, "x", 8);
    }
  },
  monitor(b) {
    b.box(0.26, 0.02, 0.2, "plastic_black", 0, 0.01, 0);
    b.box(0.05, 0.22, 0.04, "plastic_black", 0, 0.12, -0.02);
    b.box(0.64, 0.42, 0.06, "plastic_black", 0, 0.42, 0.0);
    const screen = new THREE.MeshStandardMaterial({ color: 0x0b1418, roughness: 0.25, emissive: new THREE.Color("#2a6b88"), emissiveIntensity: 1.2, name: "emit_screen" });
    b.add(new THREE.PlaneGeometry(0.57, 0.35), screen, 0, 0.42, 0.031, 0, 0, 0, undefined, "screen");
  },
  pc_tower(b) {
    b.box(0.2, 0.44, 0.45, "plastic_black", 0, 0.22, 0);
    b.box(0.01, 0.01, 0.01, b.emissive("emit_green", 3), 0.06, 0.4, 0.226);
  },
  keyboard(b) {
    b.box(0.44, 0.025, 0.15, "plastic_black", 0, 0.012, 0);
  },
  desk_lamp(b) {
    b.cyl(0.08, 0.025, "paint_black", 0, 0.012, 0, "y", 14);
    b.beam(new THREE.Vector3(0, 0.02, 0), new THREE.Vector3(0.05, 0.32, 0.06), 0.02, 0.02, "steel_dark");
    b.beam(new THREE.Vector3(0.05, 0.32, 0.06), new THREE.Vector3(0.02, 0.42, 0.24), 0.02, 0.02, "steel_dark");
    b.cyl(0.04, 0.12, "paint_green", 0.02, 0.42, 0.26, "y", 14, undefined, "", 0.09);
    b.add(new THREE.SphereGeometry(0.03, 10, 8), b.emissive("emit_warm", 5), 0.02, 0.37, 0.26, 0, 0, 0, undefined, "bulb");
  },
  tool_rack(b) {
    for (const x of [-0.85, 0.85]) b.box(0.08, 1.9, 0.08, "wood_timber", x, 0.95, -0.1);
    b.box(1.8, 1.1, 0.04, "wood_planks", 0, 1.25, -0.12);
    b.box(1.8, 0.06, 0.12, "wood_timber", 0, 1.72, -0.06);
    // pickaxe, shovel, sledge
    b.box(0.04, 1.0, 0.04, "wood_timber", -0.5, 1.15, 0.0);
    b.box(0.6, 0.06, 0.05, "steel_dark", -0.5, 1.62, 0.0, 0, 0, 0.12);
    b.box(0.04, 1.1, 0.04, "wood_timber", 0.05, 1.2, 0.0);
    b.box(0.26, 0.32, 0.03, "steel", 0.05, 0.6, 0.02);
    b.box(0.045, 0.9, 0.045, "wood_timber", 0.55, 1.1, 0.0);
    b.box(0.13, 0.13, 0.25, "cast_iron", 0.55, 1.6, 0.0);
  },
  lockers(b) {
    for (let i = 0; i < 4; i++) {
      const x = -0.6 + i * 0.4;
      b.box(0.39, 1.9, 0.5, i % 2 ? "paint_blue" : "paint_grey", x, 0.95, 0);
      for (let k = 0; k < 4; k++) b.box(0.22, 0.012, 0.01, "steel_dark", x, 1.65 - k * 0.04, 0.252);
      b.box(0.02, 0.12, 0.03, "chrome", x + 0.14, 1.0, 0.26);
    }
  },
  first_aid(b) {
    const t = canvasTex(128, 128, (g) => {
      g.fillStyle = "#1f7a3a";
      g.fillRect(0, 0, 128, 128);
      g.fillStyle = "#fff";
      g.fillRect(50, 20, 28, 88);
      g.fillRect(20, 50, 88, 28);
    });
    b.box(0.42, 0.42, 0.14, "paint_green", 0, 0.21, 0);
    b.add(new THREE.PlaneGeometry(0.38, 0.38), new THREE.MeshStandardMaterial({ map: t, roughness: 0.6, name: "label_aid" }), 0, 0.21, 0.071);
  },
  phone_box(b) {
    b.box(0.26, 0.36, 0.14, "paint_red", 0, 0.18, 0);
    b.box(0.06, 0.24, 0.06, "plastic_black", -0.09, 0.2, 0.09);
    b.cyl(0.01, 0.3, "cable", 0.0, 0.08, 0.08, "x", 5);
  },
  map_board(b) {
    b.box(1.66, 1.16, 0.05, "wood_dark", 0, 0.58, 0);
    const face = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, name: "sign_face" });
    b.add(new THREE.PlaneGeometry(1.56, 1.06), face, 0, 0.58, 0.027, 0, 0, 0, undefined, "board_face");
  },
  ore_bin(b) {
    const w = 1.7, d = 1.3;
    for (const x of [-w / 2 + 0.05, w / 2 - 0.05]) for (const z of [-d / 2 + 0.05, d / 2 - 0.05]) b.box(0.08, 0.6, 0.08, "steel_dark", x, 0.3, z);
    b.box(w, 0.04, d, "steel_dark", 0, 0.6, 0);
    b.box(w, 0.75, 0.05, "paint_yellow", 0, 0.97, d / 2, 0.08);
    b.box(w, 0.75, 0.05, "paint_yellow", 0, 0.97, -d / 2, -0.08);
    b.box(0.05, 0.75, d, "paint_yellow", w / 2, 0.97, 0, 0, 0, -0.08);
    b.box(0.05, 0.75, d, "paint_yellow", -w / 2, 0.97, 0, 0, 0, 0.08);
    const fill = b.group("fill", 0, 0.62, 0);
    const heap = new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    heap.scale(0.78, 0.62, 0.58);
    b.add(heap, "gold_ore", 0, 0, 0, 0, 0, 0, fill);
  },
  elevator_cage(b) {
    const H = 3, W = 2.4;
    b.box(W, 0.08, W, "steel", 0, 0.04, 0);
    b.box(W, 0.06, W, "steel_dark", 0, H - 0.03, 0);
    for (const x of [-1, 1]) for (const z of [-1, 1]) b.box(0.1, H, 0.1, "paint_yellow", x * (W / 2 - 0.05), H / 2, z * (W / 2 - 0.05));
    for (const y of [0.1, 1.1, 2.9]) {
      b.box(W, 0.07, 0.07, "paint_yellow", 0, y, -W / 2 + 0.05);
      for (const x of [-1, 1]) b.box(0.07, 0.07, W, "paint_yellow", x * (W / 2 - 0.05), y, 0);
    }
    const t = meshTex();
    t.repeat.set(4, 5);
    const meshMat = new THREE.MeshStandardMaterial({ map: t, alphaTest: 0.4, metalness: 0.75, roughness: 0.5, color: 0xa8aaa8, side: THREE.DoubleSide, name: "custom_cagemesh" });
    b.add(new THREE.PlaneGeometry(W - 0.1, H - 0.2), meshMat, 0, H / 2, -W / 2 + 0.05);
    for (const x of [-1, 1]) b.add(new THREE.PlaneGeometry(W - 0.1, H - 0.2), meshMat, x * (W / 2 - 0.05), H / 2, 0, 0, Math.PI / 2);
    // sliding gate (front, +Z)
    const gate = b.group("gate", 0, 0, W / 2 - 0.02);
    for (const y of [0.15, 2.15]) b.box(2.2, 0.06, 0.04, "paint_yellow", 0, y, 0, 0, 0, 0, gate);
    for (let i = 0; i < 9; i++) b.box(0.03, 2.0, 0.03, "steel", -1.05 + i * 0.2625, 1.15, 0, 0, 0, 0, gate);
    b.box(0.06, 0.06, 0.02, "paint_red", 0.95, 1.1, 0.03, 0, 0, 0, gate);
    // roof light + hoist shackle
    b.add(new THREE.SphereGeometry(0.06, 12, 8), b.emissive("emit_warm", 6), 0, H - 0.14, 0, 0, 0, 0, undefined, "cage_light");
    b.box(0.3, 0.3, 0.1, "steel_dark", 0, H + 0.15, 0);
    b.cyl(0.05, 0.2, "steel_dark", 0, H + 0.32, 0, "x", 10);
  },
  shaft_frame(b) {
    const S = 1.7;
    for (const x of [-1, 1]) for (const z of [-1, 1]) b.box(0.16, 4, 0.16, "steel_dark", x * S, 2, z * S);
    for (const y of [0.1]) {
      for (const z of [-1, 1]) b.box(S * 2, 0.16, 0.12, "steel_dark", 0, y, z * S);
      b.box(0.12, 0.16, S * 2, "steel_dark", -S, y, 0);
      b.box(0.12, 0.16, S * 2, "steel_dark", S, y, 0);
    }
    for (const x of [-1, 1]) b.box(0.07, 4, 0.1, "steel", x * 1.32, 2, 0);
  },
  call_panel(b) {
    b.box(0.32, 0.5, 0.1, "paint_yellow", 0, 0.25, 0);
    const scr = new THREE.MeshStandardMaterial({ color: 0x081014, roughness: 0.3, emissive: new THREE.Color("#3a9b7a"), emissiveIntensity: 1.0, name: "emit_screen" });
    b.add(new THREE.PlaneGeometry(0.22, 0.12), scr, 0, 0.39, 0.051, 0, 0, 0, undefined, "panel_screen");
    for (let i = 0; i < 4; i++) {
      const m = b.add(cylGeo(0.022, 0.022, 0.02, 12).rotateX(Math.PI / 2), "plastic_black", 0, 0.27 - i * 0.055, 0.055, 0, 0, 0, undefined, `btn_${i + 1}`);
      m.name = `btn_${i + 1}`;
    }
  },
  rubble_wall(b) {
    const rnd = (i: number) => {
      const x = Math.sin(i * 91.7) * 43758.5;
      return x - Math.floor(x);
    };
    let k = 0;
    for (let row = 0; row < 6; row++) {
      const y = 0.2 + row * 0.6;
      const span = row < 4 ? 2.1 : 2.1 - (row - 3) * 0.5;
      for (let x = -span; x <= span; x += 0.55) {
        const s = 0.35 + rnd(k++) * 0.35;
        const m = b.add(lumpGeo(k, 1, 0.75), row % 2 ? "rock" : "rock_dark", x + (rnd(k++) - 0.5) * 0.3, y + (rnd(k++) - 0.5) * 0.2, (rnd(k++) - 0.5) * 0.9);
        m.scale.setScalar(s);
        m.rotation.set(rnd(k++) * 6, rnd(k++) * 6, rnd(k++) * 6);
      }
    }
    for (let i = 0; i < 14; i++) {
      const m = b.add(lumpGeo(100 + i, 1, 0.6), "rock", (rnd(k++) - 0.5) * 4, 0.12, 0.6 + rnd(k++) * 1.1);
      m.scale.setScalar(0.18 + rnd(k++) * 0.22);
    }
  },
  explosives_crate(b) {
    b.box(0.62, 0.38, 0.42, "wood_planks", 0, 0.19, 0);
    const t = canvasTex(256, 96, (g) => {
      g.fillStyle = "#7b5b38";
      g.fillRect(0, 0, 256, 96);
      g.fillStyle = "#b3261e";
      g.font = `bold 44px ${FONT_STENCIL}`;
      g.textAlign = "center";
      g.fillText("EXPLOSIVES", 128, 62);
    });
    b.add(new THREE.PlaneGeometry(0.56, 0.2), new THREE.MeshStandardMaterial({ map: t, roughness: 0.8, name: "label_expl" }), 0, 0.2, 0.212);
  },
  detonator(b) {
    b.box(0.3, 0.22, 0.2, "wood_dark", 0, 0.11, 0);
    b.cyl(0.015, 0.3, "steel", 0, 0.37, 0, "y", 6);
    b.box(0.22, 0.03, 0.03, "plastic_black", 0, 0.52, 0);
  },
  barrel(b) {
    b.cyl(0.29, 0.88, "paint_blue", 0, 0.44, 0, "y", 18);
    for (const y of [0.05, 0.3, 0.58, 0.83]) b.cyl(0.3, 0.025, "steel_dark", 0, y, 0, "y", 18);
  },
  crate(b) {
    b.box(0.8, 0.8, 0.8, "wood_planks", 0, 0.4, 0);
    for (const s of [-1, 1]) b.box(0.84, 0.08, 0.04, "wood_timber", 0, 0.4 + s * 0.3, 0.41);
  },
  pallet(b) {
    for (const z of [-0.35, 0, 0.35]) b.box(1.2, 0.1, 0.1, "wood_timber", 0, 0.05, z);
    for (let x = -0.55; x <= 0.56; x += 0.183) b.box(0.13, 0.025, 0.85, "wood_planks", x, 0.112, 0);
  },
  sign_danger(b) {
    const t = canvasTex(256, 160, (g) => {
      g.fillStyle = "#f2b705";
      g.fillRect(0, 0, 256, 160);
      g.fillStyle = "#111";
      g.fillRect(0, 0, 256, 40);
      g.fillStyle = "#f2b705";
      g.font = `bold 34px ${FONT_STENCIL}`;
      g.textAlign = "center";
      g.fillText("DANGER", 128, 32);
      g.fillStyle = "#111";
      g.font = `bold 30px ${FONT_COND}`;
      g.fillText("OPEN SHAFT", 128, 92);
      g.fillText("KEEP GATE CLOSED", 128, 132);
    });
    b.add(new THREE.PlaneGeometry(0.6, 0.38), new THREE.MeshStandardMaterial({ map: t, roughness: 0.6, name: "label_danger" }), 0, 0.19, 0.005);
    b.box(0.62, 0.4, 0.01, "steel_dark", 0, 0.19, -0.003);
  },
  sign_exit(b) {
    const t = canvasTex(256, 96, (g) => {
      g.fillStyle = "#1f7a3a";
      g.fillRect(0, 0, 256, 96);
      g.fillStyle = "#fff";
      g.font = `bold 50px ${FONT_COND}`;
      g.textAlign = "center";
      g.fillText("EXIT  ➜", 128, 66);
    });
    b.add(new THREE.PlaneGeometry(0.5, 0.19), new THREE.MeshStandardMaterial({ map: t, roughness: 0.5, emissive: new THREE.Color("#2fbf63"), emissiveIntensity: 0.6, emissiveMap: t, name: "label_exit" }), 0, 0.1, 0.005);
  },
  sign_level(b) {
    b.box(1.26, 0.52, 0.04, "steel_dark", 0, 0.26, -0.02);
    const face = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, name: "sign_face" });
    b.add(new THREE.PlaneGeometry(1.2, 0.46), face, 0, 0.26, 0.002, 0, 0, 0, undefined, "face");
  },
  fan_unit(b) {
    b.cyl(0.52, 1.0, "paint_yellow", 0, 0.62, 0, "z", 22);
    for (const s of [-1, 1]) b.box(0.12, 0.62, 0.12, "steel_dark", s * 0.38, 0.31, 0);
    const blades = b.group("blades", 0, 0.62, 0.3);
    for (let i = 0; i < 5; i++) b.box(0.12, 0.42, 0.02, "steel", 0, 0.22, 0, 0, 0.35, (i / 5) * Math.PI * 2, blades).geometry.translate(0, 0, 0);
    b.cyl(0.1, 0.2, "steel_dark", 0, 0, 0, "z", 12, blades);
  },
  light_stand(b) {
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      b.beam(new THREE.Vector3(Math.cos(a) * 0.6, 0, Math.sin(a) * 0.6), new THREE.Vector3(0, 1.0, 0), 0.04, 0.04, "steel_dark");
    }
    b.cyl(0.03, 2.4, "steel", 0, 1.6, 0, "y", 8);
    b.box(0.5, 0.36, 0.16, "paint_yellow", 0, 2.85, 0.05, -0.35);
    b.add(new THREE.PlaneGeometry(0.42, 0.28), b.emissive("emit_white", 6), 0, 2.82, 0.14, -0.35, 0, 0, undefined, "bulb");
  },
  wheelbarrow(b) {
    b.box(0.6, 0.3, 0.8, "paint_green", 0, 0.55, 0, 0.15);
    b.cyl(0.18, 0.08, "rubber", 0, 0.18, 0.55, "x", 12);
    for (const s of [-1, 1]) b.box(0.04, 0.04, 1.3, "wood_timber", s * 0.25, 0.5, -0.2, -0.1);
  },
  helmet_rack(b) {
    b.box(1.2, 0.06, 0.2, "wood_timber", 0, 0, 0);
    for (let i = 0; i < 4; i++) {
      const hm = b.add(new THREE.SphereGeometry(0.14, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), i === 2 ? "helmet_white" : "helmet_yellow", -0.45 + i * 0.3, 0.04, 0.05);
      hm.scale.set(1, 0.85, 1.15);
    }
  },
  stretcher(b) {
    b.box(0.55, 0.04, 1.9, "paint_orange", 0, 0, 0);
    for (const s of [-1, 1]) b.box(0.04, 0.05, 2.1, "aluminium", s * 0.28, 0, 0);
  },
  water_tank(b) {
    b.cyl(0.5, 1.4, "paint_blue", 0, 0.75, 0, "y", 20);
    b.cyl(0.04, 0.2, "chrome", 0.48, 0.3, 0, "x", 8);
  },
  shoring_1(b) {
    // timber sets across a 7 m alcove + cribs at the mouth
    for (const z of [-3.2, -0.6, 2.0]) {
      for (const s of [-1, 1]) b.box(0.26, 3.6, 0.26, "wood_timber", s * 3.05, 1.8, z, 0, 0, s * -0.03);
      b.box(6.5, 0.3, 0.3, "wood_timber", 0, 3.72, z);
      for (let i = -4; i <= 4; i++) b.box(0.16, 0.05, 2.4, "wood_planks", i * 0.72, 3.9, z + 0.8);
    }
    for (const s of [-1, 1])
      for (let k = 0; k < 6; k++) {
        const rot = k % 2 ? Math.PI / 2 : 0;
        for (const o of [-0.3, 0.3]) b.box(0.9, 0.18, 0.18, "wood_timber", s * 2.6 + (rot ? o : 0), 0.09 + k * 0.18, -4.0 + (rot ? 0 : o), 0, rot);
      }
  },
  shoring_2(b) {
    for (const z of [-3.6, -1.4, 0.8, 3.0]) {
      const pts = archPoints(3.2, 2.6, 4.2, 16).map((p) => p.add(new THREE.Vector3(0, 0, z)));
      for (let i = 0; i < pts.length - 1; i++) b.beam(pts[i], pts[i + 1], 0.16, 0.2, "steel_dark");
    }
    for (const s of [-1, 1]) for (const y of [1.0, 2.0]) b.beam(new THREE.Vector3(s * 3.12, y, -3.6), new THREE.Vector3(s * 3.12, y, 3.0), 0.05, 0.05, "steel");
  },
  shoring_3(b) {
    for (let z = -3.5; z <= 3.6; z += 1.4)
      for (let i = 0; i <= 8; i++) {
        const a = Math.PI - (i / 8) * Math.PI;
        const p = new THREE.Vector3(Math.cos(a) * 3.15, 2.35 + Math.sin(a) * 1.85, z);
        const plate = b.box(0.18, 0.18, 0.014, "galvanized", p.x, p.y, p.z);
        plate.lookAt(new THREE.Vector3(0, 2.0, z));
      }
    for (const z of [-3.5, -0.7, 2.1]) {
      const pts = archPoints(3.12, 2.35, 4.15, 14).map((p) => p.add(new THREE.Vector3(0, 0, z)));
      for (let i = 1; i < pts.length - 2; i++) b.beam(pts[i], pts[i + 1], 0.12, 0.01, "galvanized");
    }
  },
  shoring_4(b) {
    for (const z of [-5.0, -2.0, 1.0, 4.0]) {
      for (const s of [-1, 1]) {
        b.box(0.34, 6.0, 0.34, "steel_dark", s * 4.6, 3.0, z);
        b.box(0.6, 0.06, 0.6, "steel_dark", s * 4.6, 0.03, z);
      }
      b.box(9.6, 0.42, 0.36, "steel_dark", 0, 6.1, z);
      for (const s of [-1, 1]) b.beam(new THREE.Vector3(s * 4.5, 5.0, z), new THREE.Vector3(s * 3.4, 5.95, z), 0.2, 0.2, "steel_dark");
    }
    for (const s of [-1, 1]) b.beam(new THREE.Vector3(s * 4.6, 3.0, -5.0), new THREE.Vector3(s * 4.6, 3.0, 4.0), 0.12, 0.12, "steel");
  },
};

// ---------------------------------------------------------------- the kit

export class Kit {
  private protos = new Map<string, Promise<THREE.Object3D>>();
  readonly real = new Set<string>();

  constructor(private ctx: WorldContext, readonly file = "mine-kit.glb") {}

  standIn(name: string): THREE.Object3D {
    const b = new B(this.ctx.materials, name);
    const fn = STANDINS[name];
    if (fn) fn(b);
    else b.box(0.5, 0.5, 0.5, "paint_grey", 0, 0.25, 0);
    b.root.userData.standIn = true;
    return b.root;
  }

  /** a fresh copy of a kit node (the real one once it exists) */
  async node(name: string): Promise<THREE.Object3D> {
    const proto = await this.proto(name);
    if (proto.userData.standIn) return this.standInClone(proto);
    const c = proto.clone(true);
    // signs and screens show different content per instance (Object3D.clone shares materials)
    c.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const own = (mat: THREE.Material) => (/^(sign_face|emit_screen)/.test(mat.name) ? mat.clone() : mat);
      m.material = Array.isArray(m.material) ? m.material.map(own) : own(m.material);
    });
    return c;
  }

  private standInClone(proto: THREE.Object3D): THREE.Object3D {
    const c = proto.clone(true);
    // per-instance emissive / sign materials (bulbs flicker individually, signs differ)
    c.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = m.material as THREE.MeshStandardMaterial;
      if (/^(emit_|sign_face)/.test(mat.name)) m.material = mat.clone();
    });
    c.userData.standIn = true;
    return c;
  }

  proto(name: string): Promise<THREE.Object3D> {
    let p = this.protos.get(name);
    if (!p) {
      p = this.ctx.assets.model(`${this.file}#${name}`).then((o) => {
        if (o.userData.placeholder) return this.standIn(name);
        this.real.add(name);
        o.traverse((c) => {
          const m = c as THREE.Mesh;
          if (m.isMesh) {
            m.castShadow = true;
            m.receiveShadow = true;
            if (!Array.isArray(m.material) && m.material?.name === "wood_planks") m.geometry = grainAlongV(m.geometry);
          }
        });
        return o;
      });
      this.protos.set(name, p);
    }
    return p;
  }

  /**
   * One InstancedMesh per mesh of the node, placed by `matrices`. Returns the group (+ an empty group if
   * there is nothing to place).
   */
  async instanced(name: string, matrices: THREE.Matrix4[], opts?: { shadows?: boolean }): Promise<THREE.Group> {
    const g = new THREE.Group();
    g.name = `inst:${name}`;
    if (!matrices.length) return g;
    const proto = await this.proto(name);
    proto.updateWorldMatrix(true, true);
    const rootInv = new THREE.Matrix4().copy(proto.matrixWorld).invert();
    const local = new THREE.Matrix4();
    const m4 = new THREE.Matrix4();
    proto.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || (mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh) return;
      local.multiplyMatrices(rootInv, mesh.matrixWorld);
      const im = new THREE.InstancedMesh(mesh.geometry, mesh.material, matrices.length);
      for (let i = 0; i < matrices.length; i++) im.setMatrixAt(i, m4.multiplyMatrices(matrices[i], local));
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = opts?.shadows ?? true;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      im.name = mesh.name;
      g.add(im);
    });
    return g;
  }
}

/**
 * The kit lays every wooden board's long axis along U, but the `planks` texture runs its boards along V, so
 * lagging, crates and pallets rendered as a grid of short tiles with the same knot repeated down each board.
 * A copy of the geometry with its UVs turned 90° (the shared asset geometry is left alone: the mine is rebuilt
 * on every visit).
 */
export function grainAlongV(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const uv = src.getAttribute("uv") as THREE.BufferAttribute | undefined;
  if (!uv) return src;
  const g = src.clone();
  const a = g.getAttribute("uv") as THREE.BufferAttribute;
  for (let i = 0; i < a.count; i++) {
    const u = a.getX(i), v = a.getY(i);
    a.setXY(i, v + 0.37, -u);
  }
  a.needsUpdate = true;
  return g;
}

/** world position of a named descendant relative to `root` (root's own transform excluded) */
export function localPosOf(root: THREE.Object3D, name: string): THREE.Vector3 | null {
  const o = root.getObjectByName(name);
  if (!o) return null;
  root.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  return new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(inv);
}

/** every emissive material under a node (bulbs) */
export function emissiveMats(root: THREE.Object3D, filter = /^emit_(warm|white)/): THREE.MeshStandardMaterial[] {
  const out: THREE.MeshStandardMaterial[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as THREE.MeshStandardMaterial;
      if (mat?.emissive && filter.test(mat.name)) {
        // make it ours (the library shares bulbs between every lamp)
        const own = mat.userData.mineOwn ? mat : mat.clone();
        own.userData.mineOwn = true;
        if (Array.isArray(m.material)) (m.material as THREE.Material[])[i] = own;
        else m.material = own;
        out.push(own);
      }
    }
  });
  return out;
}
