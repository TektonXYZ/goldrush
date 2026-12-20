// The creek: a water ribbon laid in the carved channel (always flowing downhill toward the pass), rippled by
// a scrolling normal map so it mirrors the golden sky, plus a timber bridge wherever a road crosses it.
import * as THREE from "three";
import type { Material } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { WorldContext } from "../../core/types";
import { CREEK, ROADS, type Path } from "./layout";
import { mulberry32 } from "./noise";
import type { TerrainField } from "./terrain";

export interface Creek {
  group: THREE.Group;
  colliders: THREE.Object3D;
  update(t: number): void;
}

function rippleNormals(size = 256): THREE.DataTexture {
  // sum of a few tiling sine waves → height; normals by finite differences
  const rnd = mulberry32(17);
  const waves = Array.from({ length: 9 }, () => ({ kx: Math.round((rnd() - 0.5) * 14), ky: Math.round(2 + rnd() * 9), a: 0.4 + rnd(), p: rnd() * 6.28 }));
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (const w of waves) v += Math.sin(((w.kx * x + w.ky * y) / size) * Math.PI * 2 + w.p) * w.a / Math.hypot(w.kx, w.ky);
      h[y * size + x] = v;
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = h[y * size + ((x + 1) % size)] - h[y * size + ((x - 1 + size) % size)];
      const dy = h[((y + 1) % size) * size + x] - h[((y - 1 + size) % size) * size + x];
      const n = new THREE.Vector3(-dx * 6, -dy * 6, 1).normalize();
      const i = (y * size + x) * 4;
      data[i] = (n.x * 0.5 + 0.5) * 255;
      data[i + 1] = (n.y * 0.5 + 0.5) * 255;
      data[i + 2] = (n.z * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

function segIntersect(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): { x: number; z: number; dirX: number; dirZ: number } | null {
  const rX = bx - ax, rZ = bz - az, sX = dx - cx, sZ = dz - cz;
  const den = rX * sZ - rZ * sX;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((cx - ax) * sZ - (cz - az) * sX) / den;
  const u = ((cx - ax) * rZ - (cz - az) * rX) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  const l = Math.hypot(rX, rZ);
  return { x: ax + rX * t, z: az + rZ * t, dirX: rX / l, dirZ: rZ / l };
}

/** bridge deck length along the road: long enough that both ends land on the road beyond the cut banks */
const BRIDGE_L = 11.5;

export function createCreek(ctx: WorldContext, field: TerrainField): Creek {
  const group = new THREE.Group();
  group.name = "creek";
  const colliders = new THREE.Group();
  const pts = CREEK.pts;
  // the same monotone water level the terrain carved the channel to
  const ys: number[] = Array.from(field.creekLevel);
  const half = CREEK.half + 0.35;
  const pos: number[] = [];
  const uv: number[] = [];
  let along = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b.x - a.x, dz = b.z - a.z;
    const l = Math.hypot(dx, dz) || 1;
    const nx = -dz / l, nz = dx / l;
    if (i > 0) along += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    pos.push(pts[i].x + nx * half, ys[i], pts[i].z + nz * half, pts[i].x - nx * half, ys[i], pts[i].z - nz * half);
    uv.push(0, along / 1.7, 1, along / 1.7);
  }
  const idx: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const normal = rippleNormals();
  normal.repeat.set(2.2, 1);
  const mat = new THREE.MeshStandardMaterial({
    name: "creek_water",
    color: new THREE.Color(0.06, 0.09, 0.08),
    roughness: 0.04,
    metalness: 0.0,
    normalMap: normal,
    normalScale: new THREE.Vector2(0.14, 0.14),
    transparent: true,
    opacity: 0.74,
    depthWrite: false,
  });
  const water = new THREE.Mesh(g, mat);
  water.receiveShadow = true;
  water.renderOrder = 2;
  group.add(water);

  // ---------------- bridges where roads cross
  const deckMat: Material = ctx.materials.get("wood_planks");
  const beamMat: Material = ctx.materials.get("wood_timber");
  const crossings: Array<{ x: number; z: number; dirX: number; dirZ: number; y: number; yA: number; yB: number }> = [];
  const roads: Path[] = ROADS.filter((r) => r.kind === "road" || r.kind === "street");
  for (const r of roads) {
    for (let i = 0; i < r.pts.length - 1; i++) {
      for (let j = 0; j < pts.length - 1; j++) {
        const hit = segIntersect(r.pts[i].x, r.pts[i].z, r.pts[i + 1].x, r.pts[i + 1].z, pts[j].x, pts[j].z, pts[j + 1].x, pts[j + 1].z);
        if (!hit) continue;
        if (crossings.some((c) => Math.hypot(c.x - hit.x, c.z - hit.z) < 8)) continue;
        // the deck's ends sit on the road itself (walk straight on), its middle clears the water: an arched deck
        const half = BRIDGE_L / 2;
        const yA = field.height(hit.x - hit.dirX * half, hit.z - hit.dirZ * half);
        const yB = field.height(hit.x + hit.dirX * half, hit.z + hit.dirZ * half);
        crossings.push({ ...hit, y: Math.max(ys[j] + 0.4, Math.max(yA, yB) + 0.08), yA, yB });
      }
    }
  }
  for (const c of crossings) {
    const b = new THREE.Group();
    const L = BRIDGE_L, W = 4.6;
    /** deck height (relative to c.y) at local z along the road: the road at each end, c.y in the middle */
    const arch = (z: number) => {
      const t = Math.min(1, Math.max(0, (z + L / 2) / L));
      const end = c.yA + (c.yB - c.yA) * t - c.y;
      return end * (1 - Math.sin(Math.PI * t));
    };
    const slope = (z: number) => (arch(z + 0.05) - arch(z - 0.05)) / 0.1;
    /** a timber laid along the arch from z0 to z1 at height dy above the deck line */
    const along = (geoW: number, geoH: number, x: number, dy: number, z0: number, z1: number, mat: Material) => {
      const zc = (z0 + z1) / 2;
      const m = new THREE.Mesh(new THREE.BoxGeometry(geoW, geoH, z1 - z0 + 0.04), mat);
      m.position.set(x, arch(zc) + dy, zc);
      m.rotation.x = -Math.atan(slope(zc));
      return m;
    };
    const SEG = 8;
    // deck planks across the road direction
    const planks = Math.round((L - 0.32) / 0.32) + 1;
    for (let k = 0; k < planks; k++) {
      const z = -L / 2 + 0.16 + k * 0.32;
      const plank = new THREE.Mesh(new THREE.BoxGeometry(W, 0.09, 0.28), deckMat);
      plank.position.set(0, arch(z) + Math.sin(k * 7.1) * 0.01, z);
      plank.rotation.set(-Math.atan(slope(z)), (Math.sin(k * 12.3) * 0.5) * 0.03, 0, "YXZ");
      b.add(plank);
    }
    // stringers, rails, posts: all follow the arch
    for (const sx of [-1, 1]) {
      for (let k = 0; k < SEG; k++) {
        const z0 = -L / 2 + (k * L) / SEG, z1 = z0 + L / SEG;
        b.add(along(0.3, 0.4, sx * (W / 2 - 0.4), -0.25, z0, z1, beamMat));
        b.add(along(0.14, 0.14, sx * (W / 2 + 0.05), 1.0, z0, z1, beamMat));
      }
      for (let k = 0; k < 5; k++) {
        const z = -L / 2 + 0.4 + k * ((L - 0.8) / 4);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.1, 0.18), beamMat);
        post.position.set(sx * (W / 2 + 0.05), arch(z) + 0.5, z);
        b.add(post);
      }
      // abutment cribs under the deck where it meets the banks
      for (const ez of [-1, 1]) {
        const crib = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.6, 0.35), beamMat);
        crib.position.set(sx * (W / 2 - 0.4), arch(ez * (L / 2 - 1.6)) - 1.0, ez * (L / 2 - 1.6));
        b.add(crib);
      }
    }
    b.position.set(c.x, c.y, c.z);
    b.rotation.y = Math.atan2(c.dirX, c.dirZ);
    b.updateMatrixWorld(true);
    // one mesh per material (planks / timbers), world transforms baked
    const byMat = new Map<Material, THREE.BufferGeometry[]>();
    b.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
      // metric UVs for the library's tiling
      const pp = g.attributes.position as THREE.BufferAttribute, nn = g.attributes.normal as THREE.BufferAttribute;
      const uvA = new Float32Array(pp.count * 2);
      for (let i = 0; i < pp.count; i++) {
        const ax = Math.abs(nn.getX(i)), ay = Math.abs(nn.getY(i));
        uvA[i * 2] = ay > 0.7 ? pp.getX(i) : ax > 0.7 ? pp.getZ(i) : pp.getX(i);
        uvA[i * 2 + 1] = ay > 0.7 ? pp.getZ(i) : pp.getY(i);
      }
      g.setAttribute("uv", new THREE.BufferAttribute(uvA, 2));
      const mat = m.material as Material;
      if (!byMat.has(mat)) byMat.set(mat, []);
      byMat.get(mat)!.push(g);
    });
    for (const [mat, list] of byMat) {
      const merged = mergeGeometries(list, false);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    // walkable deck + rails as collision, in segments along the arch
    const holder = new THREE.Group();
    holder.position.copy(b.position);
    holder.rotation.copy(b.rotation);
    colliders.add(holder);
    for (let k = 0; k < SEG * 2; k++) {
      const z0 = -L / 2 + (k * L) / (SEG * 2), z1 = z0 + L / (SEG * 2);
      holder.add(along(W, 0.12, 0, 0, z0, z1, beamMat));
      for (const sx of [-1, 1]) holder.add(along(0.2, 1.1, sx * (W / 2 + 0.05), 0.55, z0, z1, beamMat));
    }
  }
  colliders.updateMatrixWorld(true);
  return {
    group,
    colliders,
    update(t) {
      normal.offset.set(Math.sin(t * 0.13) * 0.02, -t * 0.09);
    },
  };
}
