// Static collision for the first-person body: every mesh a world adds is baked (world transform applied,
// position only) into one geometry with a BVH. Plus a short list of dynamic boxes (gates, the cage floor).
// Worlds should add simplified invisible proxies for complex things (tree trunks, machines) rather than
// their render meshes.
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { DynamicBox, PhysicsWorld, RayHit } from "./types";

const tmpMat = new THREE.Matrix4();

function positionOnly(src: THREE.BufferGeometry, matrix: THREE.Matrix4): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", src.attributes.position.clone());
  if (src.index) g.setIndex(src.index.clone());
  else {
    const n = src.attributes.position.count;
    const idx = new (n > 65535 ? Uint32Array : Uint16Array)(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  g.applyMatrix4(matrix);
  return g;
}

export class Physics implements PhysicsWorld {
  bvh: MeshBVH | null = null;
  dynamic: DynamicBox[] = [];
  private parts: THREE.BufferGeometry[] = [];
  private ray = new THREE.Ray();
  private box = new THREE.Box3();
  private triPt = new THREE.Vector3();
  private capPt = new THREE.Vector3();
  private dir = new THREE.Vector3();

  add(obj: THREE.Object3D) {
    obj.updateWorldMatrix(true, true);
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry?.attributes?.position || o.userData.noCollide) return;
      if ((m as unknown as THREE.SkinnedMesh).isSkinnedMesh) return;
      const inst = m as unknown as THREE.InstancedMesh;
      if (inst.isInstancedMesh) {
        for (let i = 0; i < inst.count; i++) {
          inst.getMatrixAt(i, tmpMat);
          this.parts.push(positionOnly(m.geometry, tmpMat.premultiply(m.matrixWorld)));
        }
      } else this.parts.push(positionOnly(m.geometry, m.matrixWorld));
    });
  }

  build() {
    if (!this.parts.length) {
      this.bvh = null;
      return;
    }
    const merged = mergeGeometries(this.parts, false);
    this.bvh = merged ? new MeshBVH(merged, { targetLeafSize: 8 } as never) : null;
  }

  /** forget everything (a world rebuilt from scratch) */
  clear() {
    this.parts = [];
    this.bvh = null;
    this.dynamic = [];
  }

  raycast(origin: THREE.Vector3, dir: THREE.Vector3, far: number): RayHit | null {
    let best: RayHit | null = null;
    if (this.bvh) {
      this.ray.origin.copy(origin);
      this.ray.direction.copy(dir).normalize();
      const hit = this.bvh.raycastFirst(this.ray, THREE.DoubleSide, 0, far);
      if (hit && hit.distance <= far) {
        best = { point: hit.point.clone(), normal: (hit.face?.normal ?? new THREE.Vector3(0, 1, 0)).clone(), distance: hit.distance };
      }
    }
    for (const d of this.dynamic) {
      if (!d.enabled) continue;
      this.ray.origin.copy(origin);
      this.ray.direction.copy(dir).normalize();
      const p = this.ray.intersectBox(d.box, new THREE.Vector3());
      if (p) {
        const dist = p.distanceTo(origin);
        if (dist <= far && (!best || dist < best.distance)) best = { point: p, normal: new THREE.Vector3(0, 1, 0), distance: dist };
      }
    }
    return best;
  }

  groundAt(x: number, z: number, fromY: number): number | null {
    const h = this.raycast(new THREE.Vector3(x, fromY, z), new THREE.Vector3(0, -1, 0), 2000);
    return h ? h.point.y : null;
  }

  /**
   * Push a capsule (segment `seg`, radius `r`) out of everything it overlaps. Mutates `seg`. Returns true if
   * something pushed it upward (= standing on it).
   */
  collideCapsule(seg: THREE.Line3, r: number): boolean {
    let up = false;
    if (this.bvh) {
      this.box.makeEmpty();
      this.box.expandByPoint(seg.start);
      this.box.expandByPoint(seg.end);
      this.box.min.addScalar(-r);
      this.box.max.addScalar(r);
      this.bvh.shapecast({
        intersectsBounds: (b) => b.intersectsBox(this.box),
        intersectsTriangle: (tri) => {
          const d = tri.closestPointToSegment(seg, this.triPt, this.capPt);
          if (d < r) {
            this.dir.subVectors(this.capPt, this.triPt).normalize();
            if (this.dir.y > 0.5) up = true;
            seg.start.addScaledVector(this.dir, r - d);
            seg.end.addScaledVector(this.dir, r - d);
          }
          return false;
        },
      });
    }
    // dynamic boxes: test a few spheres along the capsule
    for (const d of this.dynamic) {
      if (!d.enabled) continue;
      for (let i = 0; i <= 3; i++) {
        const t = i / 3;
        const c = new THREE.Vector3().lerpVectors(seg.start, seg.end, t);
        const q = c.clone().clamp(d.box.min, d.box.max);
        const dist = q.distanceTo(c);
        if (dist < r) {
          let push: THREE.Vector3;
          let depth: number;
          if (dist > 1e-5) {
            push = c.clone().sub(q).normalize();
            depth = r - dist;
          } else {
            // the sphere's centre is inside the box (a gate closed on us, a teleport into a wall): leave by the
            // nearest face rather than always upward, or the player climbs out through the cage roof
            const b = d.box;
            const exits = [
              { v: new THREE.Vector3(-1, 0, 0), d: c.x - b.min.x }, { v: new THREE.Vector3(1, 0, 0), d: b.max.x - c.x },
              { v: new THREE.Vector3(0, -1, 0), d: c.y - b.min.y }, { v: new THREE.Vector3(0, 1, 0), d: b.max.y - c.y },
              { v: new THREE.Vector3(0, 0, -1), d: c.z - b.min.z }, { v: new THREE.Vector3(0, 0, 1), d: b.max.z - c.z },
            ];
            exits.sort((a, e) => a.d - e.d);
            push = exits[0].v;
            depth = exits[0].d + r;
          }
          if (push.y > 0.5) up = true;
          seg.start.addScaledVector(push, depth);
          seg.end.addScaledVector(push, depth);
        }
      }
    }
    return up;
  }
}
