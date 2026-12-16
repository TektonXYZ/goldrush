// Gold veins: clusters of gold-bearing quartz set into the actual rock of each level (placed by marching the
// cave field), instanced per level. They're the gold the machines are digging; nobody mines them by hand any
// more, so the game never calls hit() now (it's kept, with its crack decal and regrow, for future use).
// Everything is gold; each level down is richer:
//   L1 thin quartz stringers with a few small gold flecks · L2 chunkier white quartz, more gold ·
//   L3 a rich reef with fat gold veinlets and some nuggets · L4 big glittering veins full of nuggets.
import * as THREE from "three";
import { GOLD, type Depth } from "../../../shared/catalog";
import type { VeinHit, WorldContext } from "../../core/types";
import type { CaveField } from "./cave";
import { canvasTex, lumpGeo } from "./kit";
import { LEVEL_DEFS, LEVEL_Y } from "./layout";
import { mulberry32 } from "./noise";

/** hit() tuning: a vein's hit points per level, lumps it drops, ms until it regrows */
const VEIN_HP: Record<Depth, number> = { 1: 6, 2: 8, 3: 10, 4: 12 };
const DROP: [number, number] = [3, 5];
const REGROW_MS = 150_000;

/** how a level's veins are built: quartz lumps per vein, their size, and how much gold rides on them */
interface Richness {
  /** quartz lumps per vein */
  lumps: number;
  /** lump radius [min, max] (metres) */
  r: [number, number];
  /** vertical squash of the quartz lumps (stringers are flat) */
  squash: number;
  /** vein length along the wall + width across it (metres) */
  len: number;
  width: number;
  /** chance a lump carries a nugget, a second nugget, and the nugget radius [min, max] */
  nugget: number;
  nugget2: number;
  nr: [number, number];
  /** gold flecks speckled into the quartz itself (shader) */
  fleck: number;
  /** quartz tint (sRGB): stained + glassy on L1, milky white on L2, warm and gold-soaked deeper */
  quartz: string;
}

const RICH: Record<Depth, Richness> = {
  1: { lumps: 9, r: [0.06, 0.11], squash: 0.45, len: 1.5, width: 0.22, nugget: 0.28, nugget2: 0, nr: [0.018, 0.03], fleck: 0.05, quartz: "#a59d8f" },
  2: { lumps: 10, r: [0.09, 0.16], squash: 0.75, len: 1.25, width: 0.45, nugget: 0.5, nugget2: 0.1, nr: [0.025, 0.045], fleck: 0.1, quartz: "#b3b2ad" },
  3: { lumps: 11, r: [0.1, 0.18], squash: 0.85, len: 1.35, width: 0.55, nugget: 0.75, nugget2: 0.3, nr: [0.032, 0.058], fleck: 0.18, quartz: "#b2aa96" },
  4: { lumps: 12, r: [0.12, 0.21], squash: 0.9, len: 1.5, width: 0.6, nugget: 1, nugget2: 0.65, nr: [0.04, 0.075], fleck: 0.3, quartz: "#b6a888" },
};

/** gold-bearing quartz: milky, a little glassy, with gold flecks set into it (density = richness) */
function quartzMaterial(rich: Richness, depth: Depth): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    name: `vein_quartz_${depth}`,
    color: new THREE.Color().setStyle(rich.quartz, THREE.SRGBColorSpace),
    roughness: 0.48,
    metalness: 0,
    flatShading: true,
  });
  const uniforms = { uFleck: { value: rich.fleck } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vQPos;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvec4 qwp = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nqwp = instanceMatrix * qwp;\n#endif\nvQPos = (modelMatrix * qwp).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vQPos;
uniform float uFleck;
float qh(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }`)
      .replace("#include <map_fragment>", `#include <map_fragment>
vec3 qc = floor(vQPos * 38.0);
vec3 qo = fract(vQPos * 38.0) - 0.5;
float qGold = step(1.0 - uFleck, qh(qc)) * (1.0 - smoothstep(0.16, 0.3, length(qo)));
// milky veil: quartz is never one flat colour
diffuseColor.rgb *= 0.86 + 0.18 * qh(floor(vQPos * 9.0));
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.71, 0.25), qGold);`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.22, qGold);")
      .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor = max(metalnessFactor, qGold);");
  };
  m.customProgramCacheKey = () => "vein_quartz";
  return m;
}

interface Nodule {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: THREE.Vector3;
  accent: boolean;
  index: number;
  /** knocked off at this damage level */
  dropAt: number;
}

interface Vein {
  id: string;
  depth: Depth;
  center: THREE.Vector3;
  normal: THREE.Vector3;
  radius: number;
  nodules: Nodule[];
  hp: number;
  maxHp: number;
  broken: boolean;
  respawnAt: number;
  grow: number;
  jolt: number;
  crack: THREE.Mesh;
  crackMat: THREE.MeshStandardMaterial;
}

let crackTexture: THREE.CanvasTexture | null = null;
function crackTex(): THREE.CanvasTexture {
  if (crackTexture) return crackTexture;
  crackTexture = canvasTex(256, 256, (g) => {
    g.clearRect(0, 0, 256, 256);
    const rnd = mulberry32(77);
    const branch = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
      g.strokeStyle = `rgba(8,6,5,${0.55 + 0.4 * rnd()})`;
      g.lineWidth = w;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(x, y);
      let cx = x, cy = y;
      const steps = 6;
      for (let i = 0; i < steps; i++) {
        a += (rnd() - 0.5) * 0.9;
        cx += Math.cos(a) * (len / steps);
        cy += Math.sin(a) * (len / steps);
        g.lineTo(cx, cy);
      }
      g.stroke();
      if (depth > 0) for (let k = 0; k < 2; k++) if (rnd() < 0.7) branch(cx, cy, a + (rnd() - 0.5) * 1.6, len * 0.6, w * 0.6, depth - 1);
    };
    for (let i = 0; i < 7; i++) branch(128, 128, (i / 7) * Math.PI * 2 + rnd() * 0.5, 70 + rnd() * 40, 4.5, 3);
  });
  return crackTexture;
}

export class Veins {
  readonly veins: Vein[] = [];
  private host: Partial<Record<Depth, THREE.InstancedMesh>> = {};
  private accent: Partial<Record<Depth, THREE.InstancedMesh>> = {};
  private open = new Set<Depth>();
  private m4 = new THREE.Matrix4();
  private hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  private dirty = new Set<Depth>();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3();

  constructor(private ctx: WorldContext, field: CaveField, groups: THREE.Group[]) {
    for (const def of LEVEL_DEFS) {
      if (def.level === 0) continue;
      const d = def.level as Depth;
      const rich = RICH[d];
      const rnd = mulberry32(1000 + d * 17);
      const spots: Array<{ p: THREE.Vector3; n: THREE.Vector3 }> = [];
      const tryAt = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) => {
        const hit = field.surfaceAlong(ox, oy, oz, dx, dy, dz, 16);
        if (!hit || hit.n.y > 0.55 || hit.n.y < -0.5) return;
        if (spots.some((s) => s.p.distanceTo(hit.p) < 3.2)) return;
        spots.push({ p: hit.p, n: hit.n });
      };
      if (!def.cavern) {
        const path = def.path;
        // the −X rib only: the kit's water/air pipes run low along the +X rib
        for (let s = 5; s < path.length - 3 && spots.length < 11; s += 3.4) {
          // only alcoves on this (−X) rib are in the way; across from a face mouth is a great spot
          if (def.faces.some((f) => f.side === -1 && Math.abs(f.railS - s) < f.width / 2 + 1.0)) continue;
          const p = path.at(s), n = path.normal(s, -1);
          // (L1's timber sets carry wall lagging around 1.2–1.6 m: keep its stringers clear of the boards)
          tryAt(p.x, def.y + (d === 1 ? 1.75 + rnd() * 0.25 : 0.95 + rnd() * 0.7), p.z, n.x, 0, n.z);
        }
        // the dead-end face always has one
        const pe = path.at(path.length - 2.5), te = path.tangent(path.length - 2.5);
        tryAt(pe.x, def.y + 1.3, pe.z, te.x, 0, te.z);
      } else {
        const c = def.cavern;
        for (let i = 0; i < 26 && spots.length < 10; i++) {
          const a = (i / 26) * Math.PI * 2 + 0.3;
          const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
          const h = def.y + 1.0 + rnd() * 0.8;
          const hit = field.surfaceAlong(c.cx, h, c.cz, dir.x, 0, dir.z, 30);
          if (!hit) continue;
          // stay clear of the alcove mouths and the station drift
          if (def.faces.some((f) => Math.abs(hit.p.z - f.anchor.z) < f.width / 2 + 1.5 && Math.sign(hit.p.x) === Math.sign(f.dir.x) && Math.abs(hit.p.x) > c.hx - 2)) continue;
          if (hit.p.z < c.cz - c.hz + 3) continue;
          tryAt(c.cx, h, c.cz, dir.x, 0, dir.z);
        }
        for (const pl of def.pillars) {
          for (const a of [0.4, 2.6, 4.4]) {
            const o = new THREE.Vector3(pl.x + Math.cos(a) * (pl.r + 3), def.y + 1.2 + rnd() * 0.5, pl.z + Math.sin(a) * (pl.r + 3));
            tryAt(o.x, o.y, o.z, -Math.cos(a), 0, -Math.sin(a));
          }
        }
      }
      // build the clusters: quartz lumps (flat stringers on L1, chunky deeper) with gold nuggets riding on them
      const hostGeo = lumpGeo(11 + d * 7, 1, 1);
      const accGeo = lumpGeo(31, 1, 0.7);
      const nodules: Array<{ v: number; n: Nodule }> = [];
      spots.forEach((sp, vi) => {
        const n = sp.n.clone().normalize();
        const t1 = new THREE.Vector3().crossVectors(n, new THREE.Vector3(0, 1, 0));
        if (t1.lengthSq() < 1e-3) t1.set(1, 0, 0);
        t1.normalize();
        const t2 = new THREE.Vector3().crossVectors(t1, n).normalize();
        // stringers follow the rock's grain (near-horizontal on L1), reefs dip at any angle
        const tilt = d === 1 ? (rnd() - 0.5) * 0.35 : (rnd() - 0.5) * 1.6;
        const u = t1.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(t2, Math.sin(tilt));
        const v = new THREE.Vector3().crossVectors(n, u).normalize();
        const list: Nodule[] = [];
        const len = rich.len;
        for (let k = 0; k < rich.lumps; k++) {
          // lump 0 sits dead centre and stays until the vein breaks (aim at the middle always connects, and a
          // vein can never lose every lump while it still has HP left)
          const a = k === 0 ? 0 : (rnd() - 0.5) * len, b = k === 0 ? 0 : (rnd() - 0.5) * rich.width;
          const r = rich.r[0] + rnd() * (rich.r[1] - rich.r[0]);
          const base = sp.p.clone().addScaledVector(u, a).addScaledVector(v, b);
          const s = field.surfaceAlong(base.x + n.x * 0.6, base.y + n.y * 0.6, base.z + n.z * 0.6, -n.x, -n.y, -n.z, 1.4);
          const surf = s ? base.copy(sp.p).addScaledVector(u, a).addScaledVector(v, b).addScaledVector(n, 0.6 - s.t) : base;
          const pos = surf.clone().addScaledVector(n, -r * 0.35);
          // lumps lie in the vein plane: local y = the wall normal, squashed for the thin stringers
          const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6));
          const sc = new THREE.Vector3(r * (1.1 + rnd() * 0.5), r * rich.squash * (0.8 + rnd() * 0.4), r * (0.9 + rnd() * 0.4));
          list.push({ pos, quat: q, scale: k === 0 ? sc.multiplyScalar(1.25) : sc, accent: false, index: -1, dropAt: k === 0 ? 9 : 0.35 + rnd() * 0.6 });
          const nug = (chance: number) => {
            if (rnd() >= chance) return;
            const ar = rich.nr[0] + rnd() * (rich.nr[1] - rich.nr[0]);
            const ap = pos.clone().addScaledVector(n, r * rich.squash * 0.62).addScaledVector(u, (rnd() - 0.5) * r * 1.2).addScaledVector(v, (rnd() - 0.5) * r);
            list.push({ pos: ap, quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() * 6, rnd() * 6, rnd() * 6)), scale: new THREE.Vector3(ar, ar * 0.8, ar), accent: true, index: -1, dropAt: 0.5 + rnd() * 0.45 });
          };
          nug(rich.nugget);
          nug(rich.nugget2);
        }
        for (const nd of list) nodules.push({ v: vi, n: nd });
        const crackMat = new THREE.MeshStandardMaterial({ map: crackTex(), transparent: true, opacity: 0, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, name: "label_crack" });
        const crack = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), crackMat);
        crack.position.copy(sp.p).addScaledVector(n, 0.03);
        crack.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
        crack.scale.setScalar(0.6);
        crack.visible = false;
        crack.renderOrder = 3;
        groups[d].add(crack);
        this.veins.push({ id: `d${d}v${vi}`, depth: d, center: sp.p.clone(), normal: n, radius: len * 0.6 + 0.25, nodules: list, hp: VEIN_HP[d], maxHp: VEIN_HP[d], broken: false, respawnAt: 0, grow: 1, jolt: 0, crack, crackMat });
      });
      const hostN = nodules.filter((x) => !x.n.accent).length;
      const accN = nodules.filter((x) => x.n.accent).length;
      // nuggets get their own bright gold (polished metal in a dark mine only mirrors darkness, so it's a little
      // rougher than real gold and carries a faint glow of its own, stronger the richer the level)
      const hostMat = quartzMaterial(rich, d);
      const accMat = new THREE.MeshStandardMaterial({
        name: `vein_gold_${d}`,
        color: new THREE.Color().setStyle("#ffc649", THREE.SRGBColorSpace),
        metalness: 1,
        roughness: 0.32,
        emissive: new THREE.Color().setStyle("#7a4a00", THREE.SRGBColorSpace),
        emissiveIntensity: 0.4 + 0.12 * d,
        flatShading: true,
      });
      const host = new THREE.InstancedMesh(hostGeo, hostMat, Math.max(1, hostN));
      host.count = hostN;
      host.castShadow = true;
      host.receiveShadow = true;
      host.name = `veins:${d}`;
      let hi = 0, ai = 0;
      const acc = accN ? new THREE.InstancedMesh(accGeo, accMat, accN) : null;
      for (const { n: nd } of nodules) nd.index = nd.accent ? ai++ : hi++;
      groups[d].add(host);
      this.host[d] = host;
      if (acc) {
        acc.castShadow = true;
        acc.name = `veins:${d}:gold`;
        groups[d].add(acc);
        this.accent[d] = acc;
      }
      this.dirty.add(d);
    }
    this.refreshAll();
  }

  setOpen(depths: Depth[]) {
    this.open = new Set(depths);
    for (const d of [1, 2, 3, 4] as Depth[]) {
      const on = this.open.has(d);
      if (this.host[d]) this.host[d]!.visible = on;
      if (this.accent[d]) this.accent[d]!.visible = on;
      for (const v of this.veins) if (v.depth === d && !on) v.crack.visible = false;
    }
  }

  private writeVein(v: Vein) {
    const host = this.host[v.depth]!, acc = this.accent[v.depth];
    const dmg = 1 - v.hp / v.maxHp;
    for (const nd of v.nodules) {
      const mesh = nd.accent ? acc : host;
      if (!mesh) continue;
      const gone = v.broken || (dmg > 0 && dmg >= nd.dropAt);
      if (gone || v.grow <= 0.001) {
        mesh.setMatrixAt(nd.index, this.hidden);
        continue;
      }
      const shrink = (1 - dmg * 0.22) * v.grow;
      this.tmpS.copy(nd.scale).multiplyScalar(shrink);
      this.tmpV.copy(nd.pos).addScaledVector(v.normal, -v.jolt * 0.035 - (1 - v.grow) * 0.12);
      this.m4.compose(this.tmpV, nd.quat, this.tmpS);
      mesh.setMatrixAt(nd.index, this.m4);
    }
    host.instanceMatrix.needsUpdate = true;
    if (acc) acc.instanceMatrix.needsUpdate = true;
    v.crack.visible = dmg > 0.01 && !v.broken && this.open.has(v.depth);
    v.crackMat.opacity = Math.min(0.95, 0.25 + dmg * 0.8);
    v.crack.scale.setScalar(0.45 + dmg * 1.1);
  }

  private refreshAll() {
    for (const v of this.veins) this.writeVein(v);
    for (const d of [1, 2, 3, 4] as Depth[]) {
      this.host[d]?.computeBoundingSphere();
      this.accent[d]?.computeBoundingSphere();
    }
  }

  hit(ray: THREE.Ray, power: number, maxDist: number, rockDist: number): VeinHit | null {
    let best: { v: Vein; t: number; nd: Nodule } | null = null;
    const oc = new THREE.Vector3();
    for (const v of this.veins) {
      if (v.broken || !this.open.has(v.depth)) continue;
      oc.subVectors(v.center, ray.origin);
      const along = oc.dot(ray.direction);
      if (along < -v.radius || along > maxDist + v.radius) continue;
      if (oc.lengthSq() - along * along > v.radius * v.radius) continue;
      const dmg = 1 - v.hp / v.maxHp;
      for (const nd of v.nodules) {
        if (dmg >= nd.dropAt) continue;
        const r = Math.max(nd.scale.x, nd.scale.y, nd.scale.z) * 1.05 + 0.04;
        oc.subVectors(nd.pos, ray.origin);
        const b = oc.dot(ray.direction);
        const c = oc.lengthSq() - r * r;
        const disc = b * b - c;
        if (disc < 0) continue;
        const t = b - Math.sqrt(disc);
        if (t < 0 || t > maxDist) continue;
        if (!best || t < best.t) best = { v, t, nd };
      }
    }
    if (!best || best.t > rockDist + 0.3) return null;
    const v = best.v;
    const point = ray.at(best.t, new THREE.Vector3());
    const normal = point.clone().sub(best.nd.pos).normalize().lerp(v.normal, 0.5).normalize();
    // power 0 = a probe (aim assist, tests): report what's there, change nothing
    if (power <= 0) return { veinId: v.id, depth: v.depth, point, normal, broken: false, lumps: 0, damage: Math.min(1, 1 - v.hp / v.maxHp) };
    v.hp = Math.max(0, v.hp - power);
    v.jolt = 1;
    const fx = this.ctx.fx;
    const d = v.depth;
    // steel on quartz: bright gold-white sparks (more the richer the level), quartz chips, a glint of gold dust
    fx.burst("sparks", point, { normal, count: 12 + d * 3, color: "#ffd27a" });
    fx.burst("debris", point, { normal, count: 5, color: RICH[d].quartz });
    fx.burst("debris", point, { normal, count: 1 + d, color: GOLD.color });
    fx.burst("dust", point, { normal, count: 3, scale: 0.45 });
    let broken = false, lumps = 0;
    if (v.hp <= 0) {
      broken = true;
      v.broken = true;
      const [lo, hi] = DROP;
      lumps = lo + Math.floor(Math.random() * (hi - lo + 1));
      fx.burst("ore", v.center.clone().addScaledVector(v.normal, 0.25), { normal: v.normal, count: lumps, color: GOLD.color, scale: 1.2 });
      fx.burst("debris", v.center, { normal: v.normal, count: 14, color: RICH[d].quartz });
      fx.burst("sparks", v.center, { normal: v.normal, count: 10 + d * 6, color: "#ffe39a" });
      fx.burst("dust", v.center, { normal: v.normal, count: 8, scale: 1.0 });
      v.respawnAt = performance.now() + REGROW_MS;
      this.ctx.audio.play("vein_break", { pos: v.center });
    } else {
      this.ctx.audio.play("pick_hit_ore", { pos: point });
      // a chip of quartz knocked loose falls out
      fx.burst("debris", point, { normal, count: 2, color: RICH[d].quartz, scale: 1.8 });
    }
    this.writeVein(v);
    return { veinId: v.id, depth: v.depth, point, normal, broken, lumps, damage: Math.min(1, 1 - v.hp / v.maxHp) };
  }

  update(dt: number, visibleDepth: number) {
    const now = performance.now();
    for (const v of this.veins) {
      if (!this.open.has(v.depth)) continue;
      let changed = false;
      if (v.jolt > 0) {
        v.jolt = Math.max(0, v.jolt - dt * 9);
        changed = true;
      }
      if (v.broken && now >= v.respawnAt) {
        v.broken = false;
        v.hp = v.maxHp;
        v.grow = 0;
        changed = true;
      }
      if (!v.broken && v.grow < 1) {
        v.grow = Math.min(1, v.grow + dt / 1.6);
        if (v.depth === visibleDepth && Math.random() < dt * 6) this.ctx.fx.burst("dust", v.center, { normal: v.normal, count: 1, scale: 0.5 });
        changed = true;
      }
      if (changed) this.writeVein(v);
    }
  }

  /** debug / tests: every vein's anchor */
  list() {
    return this.veins.map((v) => ({ id: v.id, depth: v.depth, pos: v.center.clone(), normal: v.normal.clone(), hp: v.hp, broken: v.broken, y: LEVEL_Y[v.depth] }));
  }
}
