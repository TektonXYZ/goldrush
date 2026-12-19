// Vegetation: pines, boulders, bushes and grass, scattered from the terrain field's own masks (no trees on
// roads, pads, rails, the creek or the town; forests on the slopes and the rim, a few lone pines on the floor).
//
// Trees have two representations. Near the camera: the real nature.glb meshes, instanced per 64 m chunk.
// Everywhere: a camera-facing impostor card (atlas rendered from the model at load). The impostors collapse
// inside the near range, the meshes collapse outside it (per instance, in the vertex shader), so there is
// exactly one tree drawn per tree. Shadows come from the impostors only: in a shadow pass they face the light,
// which is exactly the silhouette a conifer casts.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Quality, WorldContext } from "../../core/types";
import { applySurfacePatch, markPatched, patchMaterial, type AtmoUniforms } from "./atmosphere";
import { hash2, mulberry32 } from "./noise";
import type { TerrainField } from "./terrain";

const TREE_NEAR = 70; // metres: mesh ↔ impostor switch

/** canopies never go pitch black: a little sky lift, and light through the needles when the sun is behind them */
const CANOPY_GLSL = /* glsl */ `
#include <emissivemap_fragment>
{
  vec3 canopyView = normalize( transpose( mat3( viewMatrix ) ) * ( - vViewPosition ) );
  float canopyBack = pow( max( dot( canopyView, uSunDir ), 0.0 ), 3.0 );
  totalEmissiveRadiance += diffuseColor.rgb * ( CANOPY_LIFT + 0.95 * canopyBack );
}`;
const CHUNK = 64;

interface Part {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

/** bake a model's meshes (relative to its root) into parts, merged per material where possible */
export function flatten(root: THREE.Object3D): Part[] {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    const g = m.geometry.clone();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    if (mats.length > 1 && g.groups.length) {
      for (const grp of g.groups) {
        const sub = extractGroup(g, grp.start, grp.count);
        const mat = mats[grp.materialIndex ?? 0];
        if (!byMat.has(mat)) byMat.set(mat, []);
        byMat.get(mat)!.push(sub);
      }
    } else {
      if (!byMat.has(mats[0])) byMat.set(mats[0], []);
      byMat.get(mats[0])!.push(g);
    }
  });
  const parts: Part[] = [];
  for (const [material, geos] of byMat) {
    let geometry: THREE.BufferGeometry | null = null;
    if (geos.length > 1) {
      const norm = normalizeAttributes(geos);
      geometry = norm ? mergeGeometries(norm, false) : null;
    }
    if (geometry) parts.push({ geometry, material });
    else for (const g of geos) parts.push({ geometry: g, material });
  }
  return parts;
}

function extractGroup(g: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry {
  const out = g.clone();
  if (g.index) {
    const idx = g.index.array.slice(start, start + count);
    out.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  out.clearGroups();
  return out;
}

/** make every geometry carry the same attribute set (needed to merge) */
function normalizeAttributes(geos: THREE.BufferGeometry[]): THREE.BufferGeometry[] | null {
  const names = new Set<string>();
  for (const g of geos) for (const n of Object.keys(g.attributes)) names.add(n);
  const out: THREE.BufferGeometry[] = [];
  for (const g0 of geos) {
    const g = g0.index ? g0 : g0;
    for (const n of names) {
      if (g.attributes[n]) continue;
      const ref = geos.find((x) => x.attributes[n])!.attributes[n];
      const count = g.attributes.position.count;
      const arr = new Float32Array(count * ref.itemSize);
      if (n === "color") arr.fill(1);
      g.setAttribute(n, new THREE.BufferAttribute(arr, ref.itemSize));
    }
    // dequantize (meshopt) attributes so merges don't mix types
    for (const n of Object.keys(g.attributes)) {
      const a = g.attributes[n] as THREE.BufferAttribute;
      if (!(a.array instanceof Float32Array) || a.normalized || (a as unknown as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) {
        const f = new Float32Array(a.count * a.itemSize);
        for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) f[i * a.itemSize + c] = a.getComponent(i, c);
        g.setAttribute(n, new THREE.BufferAttribute(f, a.itemSize));
      }
    }
    if (!g.index) {
      const n = g.attributes.position.count;
      const idx = new Uint32Array(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      g.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    out.push(g);
  }
  return out;
}

// ------------------------------------------------------------------ procedural stand-ins (until nature.glb lands)

/** a believable conifer: tapered trunk + drooping, ragged tiers; vertex colours carry AO and tip highlights */
function proceduralPine(seed: number, height: number, dead = false): THREE.Object3D {
  const rnd = mulberry32(seed);
  const root = new THREE.Group();
  const trunk = new THREE.CylinderGeometry(0.035 * height * 0.35, 0.03 * height, height * (dead ? 0.98 : 0.9), 7, 4).translate(0, height * 0.45, 0);
  const bark = new THREE.MeshStandardMaterial({ name: "bark", color: new THREE.Color(0.2, 0.14, 0.1), roughness: 0.95 });
  root.add(new THREE.Mesh(trunk, bark));
  if (dead) {
    const branches: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const y = height * (0.3 + rnd() * 0.6);
      const len = height * (0.08 + rnd() * 0.12) * (1 - y / height + 0.3);
      const b = new THREE.CylinderGeometry(0.01 * height, 0.02 * height, len, 4).translate(0, len / 2, 0);
      b.rotateZ(Math.PI / 2 - 0.3 - rnd() * 0.4);
      b.rotateY(rnd() * Math.PI * 2);
      b.translate(0, y, 0);
      branches.push(b);
    }
    const merged = mergeGeometries(branches.map((b) => (b.index ? b.toNonIndexed() : b)), false);
    if (merged) root.add(new THREE.Mesh(merged, bark));
    return root;
  }
  const pos: number[] = [];
  const col: number[] = [];
  const tiers = 8 + Math.floor(rnd() * 3);
  const segs = 11;
  const base = new THREE.Color(0.018, 0.034, 0.016);
  const tip = new THREE.Color(0.055, 0.085, 0.032);
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1);
    const y0 = height * (0.2 + f * 0.74);
    const rad = height * 0.2 * Math.pow(1 - f, 0.85) + 0.25;
    const droop = rad * (0.55 + rnd() * 0.25);
    const ring: Array<[number, number, number]> = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2 + rnd() * 0.25;
      const rr = rad * (0.75 + rnd() * 0.45);
      ring.push([Math.cos(a) * rr, y0 - droop * (0.8 + rnd() * 0.4), Math.sin(a) * rr]);
    }
    const apex: [number, number, number] = [0, y0 + rad * 0.35, 0];
    const under: [number, number, number] = [0, y0 - droop * 0.55, 0];
    for (let s = 0; s < segs; s++) {
      const a = ring[s], b = ring[(s + 1) % segs];
      // top skirt
      pos.push(...apex, ...b, ...a);
      const shade = 0.8 + f * 0.35;
      col.push(tip.r * shade * 1.1, tip.g * shade * 1.1, tip.b * shade * 1.1, base.r * 1.2, base.g * 1.2, base.b * 1.2, base.r * 1.2, base.g * 1.2, base.b * 1.2);
      // underside (dark)
      pos.push(...under, ...a, ...b);
      col.push(base.r * 0.4, base.g * 0.4, base.b * 0.4, base.r * 0.7, base.g * 0.7, base.b * 0.7, base.r * 0.7, base.g * 0.7, base.b * 0.7);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  // bias normals outward/up for a softer, fuller canopy shading
  const n = g.attributes.normal as THREE.BufferAttribute;
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < n.count; i++) {
    const ox = p.getX(i), oz = p.getZ(i);
    const l = Math.hypot(ox, oz) || 1;
    const v = new THREE.Vector3(n.getX(i) * 0.4 + (ox / l) * 0.6, n.getY(i) * 0.4 + 0.45, n.getZ(i) * 0.4 + (oz / l) * 0.6).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
  const needles = new THREE.MeshStandardMaterial({ name: "needles", vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  root.add(new THREE.Mesh(g, needles));
  return root;
}

function proceduralBoulder(seed: number): THREE.Object3D {
  const rnd = mulberry32(seed);
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position as THREE.BufferAttribute;
  const off = [rnd() * 10, rnd() * 10, rnd() * 10];
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(p, i);
    const k = 0.75 + 0.35 * Math.sin(v.x * 2.1 + off[0]) * Math.cos(v.y * 1.7 + off[1]) + 0.15 * Math.sin(v.z * 4.3 + off[2]);
    v.multiplyScalar(k);
    v.y = v.y * 0.62;
    p.setXYZ(i, v.x, v.y + 0.35, v.z);
  }
  g.computeVertexNormals();
  return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name: "rock", color: 0x6a645c, roughness: 0.92, flatShading: true }));
}

function proceduralBush(seed: number): THREE.Object3D {
  const rnd = mulberry32(seed);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const s = new THREE.IcosahedronGeometry(0.5 + rnd() * 0.35, 1);
    s.scale(1, 0.7, 1).translate((rnd() - 0.5) * 0.9, 0.35 + rnd() * 0.25, (rnd() - 0.5) * 0.9);
    parts.push(s.index ? s.toNonIndexed() : s);
  }
  const g = mergeGeometries(parts, false)!;
  g.computeVertexNormals();
  return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name: "bush", color: new THREE.Color(0.07, 0.1, 0.04), roughness: 0.95, flatShading: true }));
}

/** grass tuft: crossed blades with vertex colours (dark root → light tip), normals up */
function proceduralTuft(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const rnd = mulberry32(99);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rnd() * 0.6;
    const r = 0.04 + rnd() * 0.12;
    const cx = Math.cos(a) * r, cz = Math.sin(a) * r;
    const h = 0.32 + rnd() * 0.38;
    const w = 0.03 + rnd() * 0.025;
    const px = -Math.sin(a) * w, pz = Math.cos(a) * w;
    const lean = 0.06 + rnd() * 0.16;
    const mx = cx + Math.cos(a) * lean * 0.45, mz = cz + Math.sin(a) * lean * 0.45;
    // two-segment blade
    pos.push(cx - px, 0, cz - pz, cx + px, 0, cz + pz, mx + px * 0.6, h * 0.55, mz + pz * 0.6);
    pos.push(cx - px, 0, cz - pz, mx + px * 0.6, h * 0.55, mz + pz * 0.6, mx - px * 0.6, h * 0.55, mz - pz * 0.6);
    pos.push(mx - px * 0.6, h * 0.55, mz - pz * 0.6, mx + px * 0.6, h * 0.55, mz + pz * 0.6, cx + Math.cos(a) * lean, h, cz + Math.sin(a) * lean);
    const b = 0.45, m = 0.8, t = 1.15;
    col.push(b, b, b, b, b, b, m, m, m, b, b, b, m, m, m, m, m, m, m, m, m, m, m, m, t, t, t);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  const nrm = new Float32Array(pos.length);
  for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  return g;
}

function isPlaceholder(o: THREE.Object3D): boolean {
  let p = false;
  o.traverse((c) => {
    if (c.userData?.placeholder || c.name.startsWith("missing:")) p = true;
  });
  return p;
}

// ------------------------------------------------------------------ impostor atlas

interface Atlas {
  texture: THREE.Texture;
  /** per variant: [u0, width, aspect (h/w of the tree box), height in metres] */
  cells: Array<{ u0: number; uw: number; h: number; w: number }>;
}

function renderAtlas(renderer: THREE.WebGLRenderer, models: THREE.Object3D[]): Atlas {
  const cellW = 256, cellH = 512;
  const rt = new THREE.WebGLRenderTarget(cellW * models.length, cellH, { type: THREE.HalfFloatType, samples: 4 });
  rt.texture.generateMipmaps = true;
  rt.texture.minFilter = THREE.LinearMipmapLinearFilter;
  rt.texture.magFilter = THREE.LinearFilter;
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, Math.PI));
  const prevTarget = renderer.getRenderTarget();
  const prevClear = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  const prevAuto = renderer.autoClear;
  renderer.setRenderTarget(rt);
  // dark green clear so mip-blended fringes don't go black or white
  renderer.setClearColor(new THREE.Color(0.04, 0.06, 0.03), 0);
  renderer.clear();
  renderer.autoClear = false;
  const cells: Atlas["cells"] = [];
  models.forEach((m, i) => {
    const box = new THREE.Box3().setFromObject(m);
    const size = box.getSize(new THREE.Vector3());
    const h = size.y;
    const w = Math.max(size.x, size.z);
    const halfW = Math.max(w / 2, (h * cellW) / cellH / 2);
    const cam = new THREE.OrthographicCamera(-halfW, halfW, h, 0, -100, 100);
    cam.position.set(0, box.min.y, 0);
    cam.lookAt(0, box.min.y, -1);
    const holder = new THREE.Group();
    holder.add(m);
    scene.add(holder);
    renderer.setViewport(i * cellW, 0, cellW, cellH);
    renderer.render(scene, cam);
    scene.remove(holder);
    cells.push({ u0: i / models.length, uw: 1 / models.length, h, w: halfW * 2 });
  });
  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClear, prevAlpha);
  renderer.autoClear = prevAuto;
  renderer.setViewport(0, 0, renderer.domElement.width / renderer.getPixelRatio(), renderer.domElement.height / renderer.getPixelRatio());
  return { texture: rt.texture, cells };
}

// ------------------------------------------------------------------ the scatter

export interface Vegetation {
  group: THREE.Group;
  /** invisible trunk/boulder proxies for the physics BVH */
  colliders: THREE.Object3D;
  update(camera: THREE.Camera, t: number): void;
  stats: { trees: number; boulders: number; bushes: number; grass: number; ms: number };
  /** dev: the scatter (placement checks) */
  debug: { trees: TreeInst[]; rocks: TreeInst[]; bushes: TreeInst[] };
}

interface TreeInst {
  x: number;
  y: number;
  z: number;
  s: number;
  rot: number;
  variant: number;
}

const TREE_REFS = ["nature.glb#pine_a", "nature.glb#pine_b", "nature.glb#pine_c", "nature.glb#pine_dead"];

export async function buildVegetation(ctx: WorldContext, field: TerrainField, atmo: AtmoUniforms, noiseTex: THREE.Texture): Promise<Vegetation> {
  const t0 = performance.now();
  const q: Quality = ctx.quality;
  const dens = Math.max(0.2, q.vegetation);
  const group = new THREE.Group();
  group.name = "vegetation";
  const colliders = new THREE.Group();

  // ---------------- models (real or stand-in)
  const loaded = await Promise.all(TREE_REFS.map((r) => ctx.assets.model(r)));
  const treeModels: THREE.Object3D[] = loaded.map((m, i) => (isPlaceholder(m) ? proceduralPine(11 + i * 7, i === 3 ? 13 : [15, 12, 17][i], i === 3) : m));
  for (const m of treeModels) normaliseTree(m);
  // conifers read dark and cool against golden light (the exported needle cards are a touch bright)
  const tinted = new Set<THREE.Material>();
  for (const m of treeModels) {
    m.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (tinted.has(mat) || !/needle/i.test(mat.name)) continue;
        tinted.add(mat);
        (mat as THREE.MeshStandardMaterial).color?.multiply(new THREE.Color(0.62, 0.74, 0.6));
      }
    });
  }

  /** the lowest + highest terrain on a ring of radius R round (x, z) and its centre (h0) */
  const under = (x: number, z: number, R: number, h0: number) => {
    let lo = h0, hi = h0;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const g = field.height(x + Math.cos(a) * R, z + Math.sin(a) * R);
      if (g < lo) lo = g;
      if (g > hi) hi = g;
    }
    return { lo, hi };
  };

  // ---------------- tree placement
  const trees: TreeInst[] = [];
  const cell = 4.6 / Math.sqrt(dens);
  const R = 1050;
  const n = Math.ceil(R / cell);
  for (let ix = -n; ix <= n; ix++) {
    for (let iz = -n; iz <= n; iz++) {
      const jx = hash2(ix, iz, 1), jz = hash2(ix, iz, 2);
      const x = (ix + jx) * cell, z = (iz + jz) * cell;
      const r = Math.hypot(x, z);
      if (r > R) continue;
      // coarser beyond the playable valley
      if (r > 420 && ((ix & 1) || (iz & 1))) continue;
      const coarse = r > 420 ? 4 : 1;
      const s = field.sample(x, z);
      if (s.road > 0.12 || s.gravel > 0.2 || s.wet > 0.05 || s.creekD < 6) continue;
      const h = s.h;
      const hx = field.height(x + 1.5, z) - h, hz = field.height(x, z + 1.5) - h;
      const slopeY = 1.5 / Math.sqrt(2.25 + hx * hx + hz * hz);
      const f = field.forest(x, z, h, slopeY);
      const lone = r < 100 ? 0.012 : 0; // a few lone pines on the valley floor
      const p = Math.min(1, (f + lone) * coarse);
      if (hash2(ix, iz, 3) > p) continue;
      // keep clear of roads: probe around the trunk
      let clear = true;
      for (let k = 0; k < 4 && clear; k++) {
        const a = (k / 4) * Math.PI * 2;
        const ss = field.sample(x + Math.cos(a) * 2.6, z + Math.sin(a) * 2.6);
        if (ss.road > 0.3 || ss.gravel > 0.35 || ss.wet > 0.1) clear = false;
      }
      if (!clear) continue;
      const dead = hash2(ix, iz, 4) < 0.05;
      const variant = dead ? 3 : Math.floor(hash2(ix, iz, 5) * 3);
      const sc = (0.75 + hash2(ix, iz, 6) * 0.6) * (r > 420 ? 1.1 : 1);
      // the trunk base reaches the ground on its downhill side (the uphill side is buried a little): near the
      // valley from a ring of samples round the trunk, beyond it from the slope
      const trunkR = 0.5 * sc;
      const y = r < 320 ? under(x, z, trunkR, h).lo - 0.1 : h - (Math.hypot(hx, hz) / 1.5) * trunkR - 0.1;
      trees.push({ x, y, z, s: sc, rot: hash2(ix, iz, 7) * Math.PI * 2, variant });
    }
  }

  // ---------------- impostors (every tree)
  const atlas = renderAtlas(ctx.renderer, treeModels.map((m) => m.clone(true)));
  const imp = buildImpostors(trees, atlas, atmo, noiseTex);
  group.add(imp);

  // ---------------- near meshes, per chunk
  const nearTrees = trees.filter((t) => Math.hypot(t.x, t.z) < 430);
  const parts = treeModels.map((m) => flatten(m));
  const chunks = new Map<string, TreeInst[]>();
  for (const t of nearTrees) {
    const key = `${Math.floor(t.x / CHUNK)},${Math.floor(t.z / CHUNK)}`;
    if (!chunks.has(key)) chunks.set(key, []);
    chunks.get(key)!.push(t);
  }
  const nearMats = new Map<THREE.Material, THREE.Material>();
  const nearMat = (m: THREE.Material) => {
    let mm = nearMats.get(m);
    if (!mm) {
      mm = m.clone();
      const std = mm as THREE.MeshStandardMaterial;
      if (std.map && (std.alphaTest ?? 0) === 0 && (std.transparent || m.name.includes("needle"))) {
        std.alphaTest = 0.45;
        std.transparent = false;
        std.side = THREE.DoubleSide;
      }
      markPatched(mm);
      const prevHook = m.onBeforeCompile;
      const prevKey = m.customProgramCacheKey();
      mm.onBeforeCompile = (shader, renderer) => {
        prevHook.call(mm, shader, renderer);
        shader.uniforms.uNear = { value: TREE_NEAR };
        shader.vertexShader = "uniform float uNear;\n" + shader.vertexShader.replace(
          "#include <project_vertex>",
          /* glsl */ `
          #ifdef USE_INSTANCING
            vec3 ipos = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
            float idist = distance( ipos, cameraPosition );
            if ( idist > uNear ) transformed *= 0.0;
            // a little wind in the crowns
            float wv = sin( uTimeV * 0.9 + ipos.x * 0.07 + ipos.z * 0.05 ) * 0.5 + 0.5;
            transformed.x += position.y * position.y * 0.0009 * wv;
          #endif
          #include <project_vertex>`,
        );
        shader.vertexShader = "uniform float uTimeV;\n" + shader.vertexShader;
        shader.uniforms.uTimeV = timeU;
        if (/needle/i.test(m.name)) shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", CANOPY_GLSL.replace("CANOPY_LIFT", "0.12"));
        applySurfacePatch(shader, atmo, { fog: true });
      };
      mm.customProgramCacheKey = () => `${prevKey}|veg_near_v2`;
      nearMats.set(m, mm);
    }
    return mm;
  };
  const timeU = { value: 0 };
  const nearGroups: Array<{ cx: number; cz: number; meshes: THREE.InstancedMesh[] }> = [];
  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (const [key, list] of chunks) {
    const [cx, cz] = key.split(",").map(Number);
    const meshes: THREE.InstancedMesh[] = [];
    for (let v = 0; v < 4; v++) {
      const inst = list.filter((t) => t.variant === v);
      if (!inst.length) continue;
      for (const part of parts[v]) {
        const im = new THREE.InstancedMesh(part.geometry, nearMat(part.material), inst.length);
        inst.forEach((t, i) => {
          tmpM.compose(tmpP.set(t.x, t.y, t.z), tmpQ.setFromAxisAngle(up, t.rot), tmpS.setScalar(t.s));
          im.setMatrixAt(i, tmpM);
        });
        im.castShadow = false;
        im.receiveShadow = true;
        im.computeBoundingSphere();
        im.visible = false;
        meshes.push(im);
        group.add(im);
      }
    }
    nearGroups.push({ cx: (cx + 0.5) * CHUNK, cz: (cz + 0.5) * CHUNK, meshes });
  }

  // trunk colliders (playable area only)
  const trunkGeo = new THREE.CylinderGeometry(0.32, 0.4, 3.2, 6).translate(0, 1.6, 0);
  const playable = trees.filter((t) => Math.hypot(t.x, t.z) < 240);
  if (playable.length) {
    const tc = new THREE.InstancedMesh(trunkGeo, new THREE.MeshBasicMaterial(), playable.length);
    playable.forEach((t, i) => {
      tmpM.compose(tmpP.set(t.x, t.y, t.z), tmpQ.identity(), tmpS.set(t.s, 1, t.s));
      tc.setMatrixAt(i, tmpM);
    });
    colliders.add(tc);
  }

  // ---------------- boulders + bushes
  const rockRefs = ["nature.glb#boulder_a", "nature.glb#boulder_b", "nature.glb#boulder_c", "nature.glb#rock_cluster"];
  const rockModels = (await Promise.all(rockRefs.map((r) => ctx.assets.model(r)))).map((m, i) => (isPlaceholder(m) ? proceduralBoulder(31 + i) : m));
  const bushModels = (await Promise.all(["nature.glb#bush_a", "nature.glb#bush_b"].map((r) => ctx.assets.model(r)))).map((m, i) => (isPlaceholder(m) ? proceduralBush(51 + i) : m));
  // boulder LOD: real meshes inside LOD_R, a faceted stand-in outside (per instance, in the vertex shader)
  const LOD_R = 95;
  const fade = (m: THREE.Material, keepNear: boolean): THREE.Material => {
    const c = m.clone();
    const prevHook = m.onBeforeCompile;
    const prevKey = m.customProgramCacheKey();
    markPatched(c);
    c.onBeforeCompile = (shader, renderer) => {
      prevHook.call(c, shader, renderer);
      shader.uniforms.uLodR = { value: LOD_R };
      shader.vertexShader = "uniform float uLodR;\n" + shader.vertexShader.replace(
        "#include <project_vertex>",
        `#ifdef USE_INSTANCING
          vec3 lodP = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
          if ( ${keepNear ? "distance( lodP, cameraPosition ) > uLodR" : "distance( lodP, cameraPosition ) <= uLodR"} ) transformed *= 0.0;
        #endif
        #include <project_vertex>`,
      );
      applySurfacePatch(shader, atmo, { fog: true });
    };
    c.customProgramCacheKey = () => `${prevKey}|lod_${keepNear ? "near" : "far"}`;
    return c;
  };
  rockModels.forEach((m) => ctx.materials.apply(m));
  const rockBox = rockModels.map((m) => new THREE.Box3().setFromObject(m));
  const bushBox = bushModels.map((m) => new THREE.Box3().setFromObject(m));
  const fadeMats = new Map<THREE.Material, THREE.Material>();
  const fadeCache = (m: THREE.Material) => {
    let f = fadeMats.get(m);
    if (!f) fadeMats.set(m, (f = fade(m, true)));
    return f;
  };
  bushModels.forEach((m) => patchTreeMats(m, atmo));
  const rockParts = rockModels.map((m) => flatten(m).map((pt) => ({ geometry: pt.geometry, material: fadeCache(pt.material) })));
  const bushParts = bushModels.map((m) => flatten(m));
  void 0;
  const rocks: TreeInst[] = [];
  const bushes: TreeInst[] = [];
  const rc = 7;
  const rn = Math.ceil(520 / rc);
  for (let ix = -rn; ix <= rn; ix++) {
    for (let iz = -rn; iz <= rn; iz++) {
      const x = (ix + hash2(ix, iz, 11)) * rc, z = (iz + hash2(ix, iz, 12)) * rc;
      const r = Math.hypot(x, z);
      if (r > 520) continue;
      const s = field.sample(x, z);
      if (s.road > 0.15 || s.gravel > 0.3 || s.wet > 0.2) continue;
      const h = s.h;
      const hx = field.height(x + 1, z) - h, hz = field.height(x, z + 1) - h;
      const slopeY = 1 / Math.sqrt(1 + hx * hx + hz * hz);
      // boulders: wall feet (scree), rock slopes, scattered on meadows
      const pr = s.scree * 0.4 + (slopeY < 0.8 ? 0.06 : 0) + (r < 100 ? 0.008 : 0.012) + (s.creekD < 9 ? 0.06 : 0);
      if (hash2(ix, iz, 13) < pr * dens) {
        const sc = 0.55 + Math.pow(hash2(ix, iz, 14), 2.2) * 2.2;
        const variant = Math.floor(hash2(ix, iz, 16) * rockParts.length);
        // the base sits on the lowest ground under the rock (no edge hanging in the air) and the uphill side digs
        // in like an outcrop. On a face too steep for that the rock rolls downhill to the foot of it (scree), and
        // if there is no foot within reach it doesn't go at all.
        const b = rockBox[variant];
        const rr = 0.42 * Math.max(b.max.x - b.min.x, b.max.z - b.min.z) * sc;
        const lim = 1.7 * b.max.y * sc + 0.4;
        const gl = Math.hypot(hx, hz) || 1;
        let px = x, pz = z;
        let u = under(px, pz, rr, h);
        for (let k = 1; k <= 4 && u.hi - u.lo > lim; k++) {
          px = x - (hx / gl) * rr * 0.75 * k;
          pz = z - (hz / gl) * rr * 0.75 * k;
          const ps = field.sample(px, pz);
          if (ps.road > 0.15 || ps.gravel > 0.3 || ps.wet > 0.2) break;
          u = under(px, pz, rr, ps.h);
        }
        if (u.hi - u.lo > lim) continue;
        rocks.push({ x: px, y: u.lo - 0.04 * sc, z: pz, s: sc, rot: hash2(ix, iz, 15) * 6.283, variant });
        continue;
      }
      // bushes: forest edges, the creek, under the slopes
      const f = field.forest(x, z, h, slopeY);
      const pb = (f > 0.08 && f < 0.6 ? 0.22 : 0.02) + (s.creekD < 8 ? 0.35 : 0);
      if (slopeY > 0.72 && hash2(ix, iz, 17) < pb * dens) {
        const bs = 0.7 + hash2(ix, iz, 18) * 0.7;
        const variant = Math.floor(hash2(ix, iz, 20) * bushParts.length);
        const b = bushBox[variant];
        const u = under(x, z, 0.35 * Math.max(b.max.x - b.min.x, b.max.z - b.min.z) * bs, h);
        if (u.hi - u.lo > b.max.y * bs) continue;
        bushes.push({ x, y: u.lo - 0.05, z, s: bs, rot: hash2(ix, iz, 19) * 6.283, variant });
      }
    }
  }
  const culled: Array<{ cx: number; cz: number; r: number; meshes: THREE.InstancedMesh[] }> = [];
  const loRock = proceduralBoulder(77) as THREE.Mesh;
  const loParts: Part[] = [{ geometry: (loRock.geometry as THREE.BufferGeometry).clone(), material: fade(ctx.materials.get("rock"), false) }];
  const scatter = (list: TreeInst[], partsByVariant: Part[][], shadows: boolean, collide: boolean, viewR: number, CH = 160, lod: Part[] | null = null) => {
    for (let v = 0; v < partsByVariant.length; v++) {
      const inst = list.filter((t) => t.variant === v);
      if (!inst.length) continue;
      // 80 m chunks so far ones can be switched off
      const byChunk = new Map<string, TreeInst[]>();
      for (const t of inst) {
        const key = `${Math.floor(t.x / CH)},${Math.floor(t.z / CH)}`;
        if (!byChunk.has(key)) byChunk.set(key, []);
        byChunk.get(key)!.push(t);
      }
      for (const [key, chunk] of byChunk) {
        const [cx, cz] = key.split(",").map(Number);
        const meshes: THREE.InstancedMesh[] = [];
        for (const part of partsByVariant[v]) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, chunk.length);
          chunk.forEach((t, i) => {
            tmpM.compose(tmpP.set(t.x, t.y, t.z), tmpQ.setFromAxisAngle(up, t.rot), tmpS.setScalar(t.s));
            im.setMatrixAt(i, tmpM);
          });
          im.castShadow = shadows;
          im.receiveShadow = true;
          im.computeBoundingSphere();
          group.add(im);
          meshes.push(im);
        }
        culled.push({ cx: (cx + 0.5) * CH, cz: (cz + 0.5) * CH, r: lod ? LOD_R + CH * 0.75 : viewR + CH * 0.3, meshes });
      }
      if (lod) {
        // far version: every boulder of this variant in one instanced mesh of a cheap faceted stand-in
        for (const part of lod) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, inst.length);
          inst.forEach((t, i) => {
            tmpM.compose(tmpP.set(t.x, t.y + 0.1 * t.s, t.z), tmpQ.setFromAxisAngle(up, t.rot), tmpS.set(t.s * 0.75, t.s * 0.55, t.s * 0.75));
            im.setMatrixAt(i, tmpM);
          });
          im.castShadow = false;
          im.receiveShadow = true;
          im.computeBoundingSphere();
          group.add(im);
        }
      }
      if (collide) {
        // an ellipsoid the size of the rock (its own box, turned with it) for every rock taller than a step
        const b = rockBox[v];
        const size = b.getSize(new THREE.Vector3()), ctr = b.getCenter(new THREE.Vector3());
        const big = inst.filter((t) => b.max.y * t.s > 0.45 && Math.hypot(t.x, t.z) < 240);
        if (big.length) {
          const proxy = new THREE.InstancedMesh(new THREE.SphereGeometry(0.5, 10, 7), new THREE.MeshBasicMaterial(), big.length);
          big.forEach((t, i) => {
            tmpQ.setFromAxisAngle(up, t.rot);
            tmpP.copy(ctr).multiplyScalar(t.s).applyQuaternion(tmpQ);
            tmpP.x += t.x;
            tmpP.y += t.y;
            tmpP.z += t.z;
            tmpM.compose(tmpP, tmpQ, tmpS.copy(size).multiplyScalar(t.s * 0.92));
            proxy.setMatrixAt(i, tmpM);
          });
          colliders.add(proxy);
        }
      }
    }
  };
  scatter(rocks, rockParts, true, true, 300, 80, loParts);
  scatter(bushes, bushParts, false, false, 5000, 5000);

  // ---------------- grass near the player
  const grass = await buildGrass(ctx, field, atmo, noiseTex, dens);
  group.add(grass.mesh);

  const camPos = new THREE.Vector3();
  return {
    group,
    colliders,
    stats: { trees: trees.length, boulders: rocks.length, bushes: bushes.length, grass: grass.capacity, ms: Math.round(performance.now() - t0) },
    debug: { trees, rocks, bushes },
    update(camera, t) {
      camPos.setFromMatrixPosition(camera.matrixWorld);
      timeU.value = t;
      (imp.material as THREE.Material & { userData: { t: { value: number } } }).userData.t.value = t;
      const lim = (TREE_NEAR + CHUNK * 0.75) ** 2;
      for (const g of nearGroups) {
        const dx = g.cx - camPos.x, dz = g.cz - camPos.z;
        const vis = dx * dx + dz * dz < lim;
        for (const m of g.meshes) m.visible = vis;
      }
      grass.update(camPos, t);
      for (const c of culled) {
        const dx = c.cx - camPos.x, dz = c.cz - camPos.z;
        const d2 = dx * dx + dz * dz;
        const vis = d2 < (c.r + 57) ** 2;
        for (const m of c.meshes) m.visible = vis;
      }
    },
  };
}

function patchTreeMats(root: THREE.Object3D, atmo: AtmoUniforms) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) (Array.isArray(m.material) ? m.material : [m.material]).forEach((mm) => patchMaterial(mm, atmo));
  });
}

/** origin at the trunk base, front +Z: nothing to do for real models; make sure bounds start at y = 0 */
function normaliseTree(m: THREE.Object3D) {
  const box = new THREE.Box3().setFromObject(m);
  if (Math.abs(box.min.y) > 0.5) m.position.y -= box.min.y;
  m.updateMatrixWorld(true);
}

// ------------------------------------------------------------------ impostor cards

function buildImpostors(trees: TreeInst[], atlas: Atlas, atmo: AtmoUniforms, noiseTex: THREE.Texture): THREE.InstancedMesh {
  const geo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
  const inst = new THREE.InstancedMesh(geo, undefined as unknown as THREE.Material, trees.length);
  const cellAttr = new Float32Array(trees.length * 4);
  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3();
  trees.forEach((t, i) => {
    const c = atlas.cells[t.variant];
    tmpM.compose(tmpP.set(t.x, t.y, t.z), tmpQ.identity(), tmpS.set(c.w * t.s, c.h * t.s, 1));
    inst.setMatrixAt(i, tmpM);
    cellAttr.set([c.u0, c.uw, hash2(i, 7, 1), t.rot], i * 4);
  });
  geo.setAttribute("aCell", new THREE.InstancedBufferAttribute(cellAttr, 4));
  const tU = { value: 0 };
  const vertPatch = (isDepth: boolean) => (shader: THREE.WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uNear = { value: TREE_NEAR };
    shader.uniforms.uT = tU;
    shader.vertexShader =
      "attribute vec4 aCell;\nuniform float uNear;\nuniform float uT;\nvarying vec2 vCellUv;\nvarying float vShade;\n" +
      shader.vertexShader
        .replace(
          "#include <uv_vertex>",
          `#include <uv_vertex>
          vCellUv = vec2( aCell.x + uv.x * aCell.y, uv.y );`,
        )
        .replace(
          "#include <beginnormal_vertex>",
          `vec3 objectNormal = vec3( 0.0, 0.0, 1.0 );`,
        )
        .replace(
          "#include <project_vertex>",
          /* glsl */ `
          vec3 ipos = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
          float sx = length( instanceMatrix[ 0 ].xyz );
          float sy = length( instanceMatrix[ 1 ].xyz );
          vec3 toCam = isOrthographic ? -vec3( viewMatrix[ 0 ][ 2 ], viewMatrix[ 1 ][ 2 ], viewMatrix[ 2 ][ 2 ] ) : cameraPosition - ipos;
          toCam.y = 0.0;
          vec3 fwd = normalize( toCam + vec3( 1e-4, 0.0, 0.0 ) );
          vec3 right = vec3( fwd.z, 0.0, -fwd.x );
          float idist = distance( ipos, cameraPosition );
          float keep = ${isDepth ? "1.0" : "step( uNear, idist )"};
          float sway = sin( uT * 0.8 + ipos.x * 0.05 + ipos.z * 0.04 ) * 0.012 * position.y * sy;
          vec3 wp = ipos + right * ( position.x * sx + sway ) + vec3( 0.0, position.y * sy, 0.0 );
          wp = mix( ipos, wp, keep );
          vShade = aCell.z;
          vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
          gl_Position = projectionMatrix * mvPosition;`,
        )
        .replace(
          "#include <worldpos_vertex>",
          `#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
            vec4 worldPosition = vec4( wp, 1.0 );
          #endif`,
        );
    if (!isDepth) {
      // a rounded normal: the card shades like a cone, not a sheet
      shader.vertexShader = shader.vertexShader.replace(
        "#include <defaultnormal_vertex>",
        `#include <defaultnormal_vertex>
        {
          vec3 ip = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
          vec3 tc = cameraPosition - ip; tc.y = 0.0;
          vec3 f = normalize( tc + vec3( 1e-4, 0.0, 0.0 ) );
          vec3 r = vec3( f.z, 0.0, -f.x );
          vec3 wn = normalize( f * 0.75 + r * position.x * 1.5 + vec3( 0.0, 0.35 + position.y * 0.3, 0.0 ) );
          transformedNormal = normalize( mat3( viewMatrix ) * wn );
        }`,
      );
    }
    shader.fragmentShader = "varying vec2 vCellUv;\nvarying float vShade;\n" + shader.fragmentShader.replace(
      "#include <map_fragment>",
      `vec4 texelColor = texture2D( map, vCellUv );
       diffuseColor *= texelColor;
       ${isDepth ? "" : "diffuseColor.rgb *= ( 0.85 + 0.3 * vShade ) * mix( 0.36, 0.56, vCellUv.y );"}`,
    );
    if (!isDepth) {
      shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", CANOPY_GLSL.replace("CANOPY_LIFT", "0.16"));
      applySurfacePatch(shader, atmo, { fog: true });
    }
  };
  const mat = new THREE.MeshStandardMaterial({ map: atlas.texture, alphaTest: 0.42, roughness: 0.92, side: THREE.DoubleSide, name: "tree_impostor" });
  mat.userData.t = tU;
  markPatched(mat);
  mat.onBeforeCompile = vertPatch(false);
  mat.customProgramCacheKey = () => "tree_impostor_v2";
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: atlas.texture, alphaTest: 0.42, side: THREE.DoubleSide });
  depth.onBeforeCompile = vertPatch(true);
  depth.customProgramCacheKey = () => "tree_impostor_depth_v1";
  inst.material = mat;
  inst.customDepthMaterial = depth;
  inst.castShadow = true;
  inst.receiveShadow = true;
  inst.frustumCulled = false;
  void noiseTex;
  return inst;
}

// ------------------------------------------------------------------ grass

async function buildGrass(ctx: WorldContext, field: TerrainField, atmo: AtmoUniforms, noiseTex: THREE.Texture, dens: number) {
  const tuftModel = await ctx.assets.model("nature.glb#grass_tuft");
  let geo: THREE.BufferGeometry;
  let baseMat: THREE.MeshStandardMaterial;
  if (isPlaceholder(tuftModel)) {
    geo = proceduralTuft();
    baseMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide });
  } else {
    const parts = flatten(tuftModel);
    geo = parts[0].geometry.clone();
    // light the blades like the ground under them
    const nrm = new Float32Array(geo.attributes.position.count * 3);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
    geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
    baseMat = (parts[0].material as THREE.MeshStandardMaterial).clone();
    baseMat.alphaTest = Math.max(0.4, baseMat.alphaTest);
    baseMat.side = THREE.DoubleSide;
    baseMat.transparent = false;
  }
  const realTuft = !isPlaceholder(tuftModel);
  const RADIUS = 46;
  const CELL = 0.62 / Math.sqrt(dens);
  const side = Math.ceil((RADIUS * 2) / CELL);
  const capacity = side * side;
  const mesh = new THREE.InstancedMesh(geo, baseMat, capacity);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.count = 0;
  const tint = new Float32Array(capacity * 3);
  geo.setAttribute("aTint", new THREE.InstancedBufferAttribute(tint, 3));
  const tU = { value: 0 };
  markPatched(baseMat);
  baseMat.onBeforeCompile = (shader) => {
    shader.uniforms.uT = tU;
    shader.uniforms.uNoise = { value: noiseTex };
    shader.vertexShader =
      "attribute vec3 aTint;\nuniform float uT;\nuniform sampler2D uNoise;\nvarying vec3 vTint;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        /* glsl */ `#include <begin_vertex>
        vec3 ip = instanceMatrix[ 3 ].xyz;
        vec2 gust = texture2D( uNoise, ip.xz / 61.0 + vec2( uT * 0.021, uT * 0.013 ) ).rg - 0.5;
        float sway = sin( uT * 1.9 + ip.x * 0.37 + ip.z * 0.29 ) * 0.5 + gust.x * 1.6;
        float h = position.y;
        transformed.x += ( sway * 0.09 + 0.04 ) * h;
        transformed.z += ( cos( uT * 1.4 + ip.z * 0.31 ) * 0.05 + gust.y * 0.14 ) * h;
        vTint = aTint;`,
      );
    shader.fragmentShader = "varying vec3 vTint;\n" + shader.fragmentShader.replace("#include <color_fragment>", "#include <color_fragment>\n diffuseColor.rgb *= vTint;");
    applySurfacePatch(shader, atmo, { fog: true });
  };
  baseMat.customProgramCacheKey = () => "grass_v1";

  // filled lazily per 12 m chunk, kept in a cache; the visible set is rebuilt when the camera moves 6 m
  const CH = 12;
  const cache = new Map<string, Float32Array>();
  const gen = (cx: number, cz: number): Float32Array => {
    const out: number[] = [];
    const x0 = cx * CH, z0 = cz * CH;
    // 7x7 field probes, interpolated
    const P = 7;
    const H = new Float32Array(P * P), G = new Float32Array(P * P);
    for (let j = 0; j < P; j++) {
      for (let i = 0; i < P; i++) {
        const x = x0 + (i / (P - 1)) * CH, z = z0 + (j / (P - 1)) * CH;
        const s = field.sample(x, z);
        H[j * P + i] = s.h;
        let g = 1 - Math.max(s.road * 1.4, s.gravel * 1.6, s.wet * 3, s.scree * 1.4, s.wall * 1.2);
        if (s.creekD < 3.2) g = 0;
        G[j * P + i] = Math.max(0, g);
      }
    }
    const bil = (A: Float32Array, u: number, v: number) => {
      const fx = u * (P - 1), fz = v * (P - 1);
      const i = Math.min(P - 2, Math.floor(fx)), j = Math.min(P - 2, Math.floor(fz));
      const tx = fx - i, tz = fz - j;
      return (A[j * P + i] * (1 - tx) + A[j * P + i + 1] * tx) * (1 - tz) + (A[(j + 1) * P + i] * (1 - tx) + A[(j + 1) * P + i + 1] * tx) * tz;
    };
    const per = Math.ceil(CH / CELL);
    for (let j = 0; j < per; j++) {
      for (let i = 0; i < per; i++) {
        const gx = Math.floor(x0 / CELL) + i, gz = Math.floor(z0 / CELL) + j;
        const u = (i + hash2(gx, gz, 21)) / per, v = (j + hash2(gx, gz, 22)) / per;
        const g = bil(G, u, v);
        // slope from the probes
        const hu = bil(H, Math.min(1, u + 0.08), v) - bil(H, Math.max(0, u - 0.08), v);
        const hv = bil(H, u, Math.min(1, v + 0.08)) - bil(H, u, Math.max(0, v - 0.08));
        const slope = Math.hypot(hu, hv) / (0.16 * CH);
        const keep = g * (slope < 0.75 ? 1 : 0) * (0.55 + 0.45 * hash2(gx, gz, 23));
        if (hash2(gx, gz, 24) > keep * 0.95) continue;
        const x = x0 + u * CH, z = z0 + v * CH;
        out.push(x, bil(H, u, v) - 0.04, z, 0.7 + hash2(gx, gz, 25) * 0.8, hash2(gx, gz, 26) * 6.283);
      }
    }
    return new Float32Array(out);
  };
  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const tmpC = new THREE.Color();
  let lastX = 1e9, lastZ = 1e9;
  let pending: string[] = [];
  const rebuild = (cam: THREE.Vector3) => {
    const r = Math.ceil(RADIUS / CH);
    const ccx = Math.floor(cam.x / CH), ccz = Math.floor(cam.z / CH);
    let n = 0;
    pending = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = ccx + dx, cz = ccz + dz;
        const ddx = (cx + 0.5) * CH - cam.x, ddz = (cz + 0.5) * CH - cam.z;
        if (ddx * ddx + ddz * ddz > (RADIUS + CH) ** 2) continue;
        const key = `${cx},${cz}`;
        const data = cache.get(key);
        if (!data) {
          pending.push(key);
          continue;
        }
        for (let k = 0; k < data.length && n < capacity; k += 5) {
          const x = data[k], z = data[k + 2];
          const d2 = (x - cam.x) ** 2 + (z - cam.z) ** 2;
          if (d2 > RADIUS * RADIUS) continue;
          const fade = 1 - Math.max(0, (Math.sqrt(d2) - RADIUS * 0.7) / (RADIUS * 0.3));
          tmpM.compose(tmpP.set(x, data[k + 1], z), tmpQ.setFromAxisAngle(up, data[k + 4]), tmpS.set(data[k + 3], data[k + 3] * fade, data[k + 3]));
          mesh.setMatrixAt(n, tmpM);
          // colour: dry/green variation like the terrain's macro noise
          const dry = 0.5 + 0.5 * field.n1.noise(x / 160, z / 160);
          const v = 0.82 + 0.3 * ((k * 7919) % 97) / 97;
          if (realTuft) tmpC.setRGB((0.8 + dry * 0.45) * v, (0.95 + dry * 0.12) * v, (0.75 - dry * 0.15) * v);
          else tmpC.setRGB((0.55 + dry * 0.45) * 0.36, (0.62 + dry * 0.12) * 0.42, (0.3 + dry * 0.05) * 0.3);
          tint[n * 3] = tmpC.r;
          tint[n * 3 + 1] = tmpC.g;
          tint[n * 3 + 2] = tmpC.b;
          n++;
        }
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    (geo.attributes.aTint as THREE.InstancedBufferAttribute).needsUpdate = true;
  };
  return {
    mesh,
    capacity,
    update(cam: THREE.Vector3, t: number) {
      tU.value = t;
      // generate a couple of missing chunks per frame, then refresh
      let made = 0;
      while (pending.length && made < 3) {
        const key = pending.shift()!;
        if (!cache.has(key)) {
          const [cx, cz] = key.split(",").map(Number);
          cache.set(key, gen(cx, cz));
          made++;
        }
      }
      if (made || Math.hypot(cam.x - lastX, cam.z - lastZ) > 5) {
        lastX = cam.x;
        lastZ = cam.z;
        rebuild(cam);
      }
      if (cache.size > 400) {
        // forget far chunks
        for (const k of cache.keys()) {
          const [cx, cz] = k.split(",").map(Number);
          if (Math.hypot((cx + 0.5) * CH - cam.x, (cz + 0.5) * CH - cam.z) > RADIUS * 3) cache.delete(k);
        }
      }
    },
  };
}
