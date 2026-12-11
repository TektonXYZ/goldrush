// Ore carts shuttling on each drift's rails: roll out to a running face, wait while it's loaded, roll back to
// the station, tip, repeat. Parked at the station when nothing is running or the power is out.
import * as THREE from "three";
import type { Depth } from "../../../shared/catalog";
import type { DynamicBox, MineLevel, WorldContext } from "../../core/types";
import type { Kit } from "./kit";
import { LEVEL_DEFS } from "./layout";

interface Cart {
  depth: Depth;
  obj: THREE.Object3D;
  body: THREE.Object3D;
  wheels: THREE.Object3D[];
  heap: THREE.Mesh;
  s: number;
  target: number;
  phase: "park" | "out" | "load" | "back" | "dump";
  t: number;
  load: number;
  next: number;
  speed: number;
  /** you walk into a cart, not through it (follows the cart on the rails) */
  solid: DynamicBox;
}

const DUMP_S = 0.9;

/** a heap of broken ore: a lumpy dome (unit radius, flat bottom), lumpier for coarser deep-level ore */
function heapGeo(seed: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2);
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const h = Math.sin(v.x * 9.1 + seed) * Math.sin(v.z * 7.3 - seed) + Math.sin(v.x * 17.7 + v.z * 13.1) * 0.5;
    const k = v.y > 0.02 ? 1 + 0.12 * h : 1;
    p.setXYZ(i, v.x * k, Math.max(0, v.y * (1 + 0.18 * h)), v.z * k);
  }
  g.computeVertexNormals();
  return g;
}

export class Carts {
  private carts: Cart[] = [];
  /** the cart parked in the portal tunnel (a static box) */
  parkedBox = new THREE.Box3();

  /** the moving carts' boxes (add to physics.dynamic) */
  get boxes(): DynamicBox[] {
    return this.carts.map((c) => c.solid);
  }
  private running: Record<Depth, number[]> = { 1: [], 2: [], 3: [], 4: [] };
  private tmp = new THREE.Vector3();

  static async build(ctx: WorldContext, kit: Kit, groups: THREE.Group[]): Promise<Carts> {
    const c = new Carts();
    // every heap is gold ore; deeper levels look richer (warmer ore, more nuggets riding on top)
    const tint: Record<Depth, string> = { 1: "#b8ac9c", 2: "#d6cec2", 3: "#efe0c4", 4: "#ffe6b0" };
    const nuggets: Record<Depth, number> = { 1: 2, 2: 4, 3: 7, 4: 12 };
    const goldMat = new THREE.MeshStandardMaterial({ color: new THREE.Color().setStyle("#ffc649", THREE.SRGBColorSpace), metalness: 1, roughness: 0.32, emissive: new THREE.Color().setStyle("#6a4000", THREE.SRGBColorSpace), emissiveIntensity: 0.5, flatShading: true });
    const nugGeo = new THREE.DodecahedronGeometry(1, 0);
    for (const d of [1, 2, 3, 4] as Depth[]) {
      const obj = await kit.node("ore_cart");
      const body = obj.getObjectByName("body") ?? obj;
      const wheels = [0, 1, 2, 3].map((i) => obj.getObjectByName(`wheel_${i}`)).filter((w): w is THREE.Object3D => !!w);
      const box = new THREE.Box3().setFromObject(obj);
      const heap = new THREE.Mesh(heapGeo(d), ctx.materials.get("rock", { tint: tint[d] }));
      heap.scale.set(0.42, 0.001, 0.62);
      heap.position.y = box.max.y - 0.16 - (body === obj ? 0 : body.position.y);
      heap.castShadow = true;
      body.add(heap);
      // nuggets on the heap's dome (the group is squashed with the load like the heap)
      const nug = new THREE.Group();
      nug.position.copy(heap.position);
      for (let i = 0; i < nuggets[d]; i++) {
        const a = (i / nuggets[d]) * Math.PI * 2 + i * 1.7, rr = 0.15 + ((i * 37) % 10) / 10 * 0.75;
        const x = Math.cos(a) * rr * 0.42, z = Math.sin(a) * rr * 0.62;
        const n = new THREE.Mesh(nugGeo, goldMat);
        n.position.set(x, 0.3 * Math.sqrt(Math.max(0, 1 - rr * rr)) + 0.01, z);
        n.scale.setScalar(0.02 + ((i * 53) % 10) / 10 * (0.012 + 0.006 * d));
        n.rotation.set(i, i * 2.1, i * 0.7);
        nug.add(n);
      }
      body.add(nug);
      heap.userData.nuggets = nug;
      groups[d].add(obj);
      c.carts.push({ depth: d, obj, body, wheels, heap, s: DUMP_S, target: DUMP_S, phase: "park", t: 0, load: 0, next: 0, speed: 0, solid: { box: new THREE.Box3(), enabled: false } });
    }
    // a loaded cart parked in the portal tunnel
    const parked = await kit.node("ore_cart");
    parked.position.set(0, 0.2, 36.5);
    parked.rotation.y = 0.04;
    const heap = new THREE.Mesh(heapGeo(0), ctx.materials.get("rock", { tint: "#c8bcaa" }));
    const bb = new THREE.Box3().setFromObject(parked);
    heap.scale.set(0.42, 0.3, 0.62);
    heap.position.y = bb.max.y - 0.16;
    parked.add(heap);
    groups[0].add(parked);
    parked.updateMatrixWorld(true);
    c.parkedBox = cartBox(new THREE.Box3(), parked.position, parked.rotation.y);
    for (const cart of c.carts) c.place(cart);
    return c;
  }

  /** faces (rail positions) with a running machine, per depth */
  setRunning(depth: Depth, railS: number[]) {
    this.running[depth] = railS;
  }

  /** carts only exist in drifts that have been opened */
  setOpen(depths: Depth[]) {
    for (const c of this.carts) {
      c.obj.visible = depths.includes(c.depth);
      c.solid.enabled = c.obj.visible;
    }
  }

  private place(c: Cart) {
    const path = LEVEL_DEFS[c.depth].path;
    const p = path.at(c.s, this.tmp), t = path.tangent(c.s);
    c.obj.position.copy(p);
    c.obj.position.y += 0.2;
    c.obj.rotation.y = Math.atan2(t.x, t.z);
    cartBox(c.solid.box, c.obj.position, c.obj.rotation.y);
  }

  update(dt: number, powered: boolean, camLevel: MineLevel, onDump?: (pos: THREE.Vector3, depth: Depth) => void) {
    for (const c of this.carts) {
      const runs = this.running[c.depth];
      const path = LEVEL_DEFS[c.depth].path;
      const visible = camLevel === c.depth;
      if (!powered) {
        c.speed = Math.max(0, c.speed - dt * 2);
      }
      c.t += dt;
      switch (c.phase) {
        case "park":
          if (powered && runs.length) {
            c.next = (c.next + 1) % runs.length;
            c.target = Math.min(path.length - 3, runs[c.next] - 1.5);
            c.phase = "out";
          }
          break;
        case "out":
        case "back": {
          const dir = Math.sign(c.target - c.s);
          const remain = Math.abs(c.target - c.s);
          const vmax = powered ? 2.3 : 0;
          const want = Math.min(vmax, Math.sqrt(2 * 0.9 * remain) + 0.05);
          c.speed += Math.max(-dt * 1.6, Math.min(dt * 0.9, want - c.speed));
          const step = Math.min(remain, c.speed * dt);
          c.s += dir * step;
          for (const w of c.wheels) w.rotation.x += (dir * step) / 0.16;
          if (remain < 0.02 && powered) {
            c.speed = 0;
            c.t = 0;
            c.phase = c.phase === "out" ? "load" : "dump";
          }
          break;
        }
        case "load":
          if (powered) c.load = Math.min(1, c.load + dt / 3.5);
          if (c.load >= 1) {
            c.phase = "back";
            c.target = DUMP_S;
          }
          break;
        case "dump": {
          const k = Math.min(1, c.t / 2.2);
          const tip = Math.sin(k * Math.PI) * 0.65;
          if (c.body !== c.obj) c.body.rotation.z = tip;
          if (k > 0.35 && c.load > 0) {
            if (c.load >= 1 && visible) onDump?.(c.obj.position, c.depth);
            c.load = Math.max(0, c.load - dt * 1.4);
          }
          if (k >= 1) {
            if (c.body !== c.obj) c.body.rotation.z = 0;
            c.load = 0;
            c.phase = "park";
          }
          break;
        }
      }
      c.heap.scale.y = 0.001 + 0.3 * c.load;
      c.heap.visible = c.load > 0.02;
      const nug = c.heap.userData.nuggets as THREE.Group | undefined;
      if (nug) {
        nug.scale.set(1, Math.max(0.001, c.load), 1);
        nug.visible = c.load > 0.3;
      }
      if (visible) this.place(c);
    }
  }
}

/** world box around a cart standing on the rails at `pos` (rail top) turned by `yaw` (a little inset) */
function cartBox(out: THREE.Box3, pos: THREE.Vector3, yaw: number): THREE.Box3 {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  out.makeEmpty();
  for (const x of [-0.45, 0.45]) for (const z of [-0.92, 0.92]) out.expandByPoint(new THREE.Vector3(pos.x + x * c + z * s, pos.y - 0.2, pos.z - x * s + z * c));
  out.max.y = pos.y + 0.9;
  return out;
}
