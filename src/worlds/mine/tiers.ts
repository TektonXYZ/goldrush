// Lighting upgrades (LIGHTING in shared/catalog.ts), built once and switched on by tier:
//   1 String lights: a sagging cable with small caged bulbs down every drift, around the control room and
//     the shaft stations
//   2 Work floodlights: tripod floods (mine-kit light_stand) at every work face and station, aimed at the work
//   3 LED high-bays: cold-white round fixtures on rods along the crowns, over every face, a grid in the rooms
// Each tier's rock light is baked (aTier); this module owns the fixtures, their emissive materials and the
// live lamps the light pool may pick from.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { DynamicBox, MineLevel, WorldContext } from "../../core/types";
import { Kit } from "./kit";
import { LEVELS } from "./layout";
import { STRING_DROP, STRING_RUNS, TIER_COLOR, TIER_LAMPS, type TierLampDef } from "./levels";
import type { LiveLamp, MineLights } from "./lights";

type Tier = 1 | 2 | 3;

interface Slot {
  /** fixtures that are always reachable (control room, stations) */
  always: THREE.Group;
  /** fixtures inside a drift: only once that drift has been blasted open */
  drift: THREE.Group;
}

const UP = new THREE.Vector3(0, 1, 0);

export class LightTiers {
  readonly slots: Record<Tier, Slot[]> = { 1: [], 2: [], 3: [] };
  /** emissive materials per tier (bulbs, flood heads, LED lenses) driven together */
  readonly mats: Record<Tier, Array<{ m: THREE.MeshStandardMaterial; base: number }>> = { 1: [], 2: [], 3: [] };
  readonly live: Array<{ def: TierLampDef; lamp: LiveLamp }> = [];
  /** the tripod floods are solid where they stand (on when their tier is bought and their drift is open) */
  private stands: Array<{ def: TierLampDef; solid: DynamicBox }> = [];
  get boxes(): DynamicBox[] {
    return this.stands.map((s) => s.solid);
  }
  private shown = 0;

  static async build(ctx: WorldContext, kit: Kit, lights: MineLights, groups: THREE.Group[]): Promise<LightTiers> {
    const t = new LightTiers();
    for (const tier of [1, 2, 3] as Tier[]) {
      for (const lvl of LEVELS) {
        const always = new THREE.Group(), drift = new THREE.Group();
        always.name = `lights${tier}:${lvl}`;
        drift.name = `lights${tier}:${lvl}:drift`;
        always.visible = drift.visible = false;
        groups[lvl].add(always, drift);
        t.slots[tier].push({ always, drift });
      }
    }
    t.buildStrings(ctx);
    await t.buildFloods(ctx, kit);
    t.buildLeds(ctx);
    // live lamps: the pool picks floods and high-bays first; string bulbs only fill free slots
    for (const def of TIER_LAMPS) {
      const pos = def.tier === 2 && def.dir ? def.pos.clone().addScaledVector(def.dir, 1.5) : def.pos.clone();
      const lamp = lights.addLamp({
        pos, color: TIER_COLOR[def.tier].clone(), intensity: def.tier === 2 ? def.intensity * 0.6 : def.intensity, range: def.range,
        level: def.level, on: def.drift ? 0 : 1, powered: true, flicker: 0, bulbs: [], bulbBase: 0, tier: def.tier, lowPriority: def.tier === 1,
      });
      t.live.push({ def, lamp });
    }
    return t;
  }

  private slot(tier: Tier, level: MineLevel, drift?: number) {
    const s = this.slots[tier][level];
    return drift ? s.drift : s.always;
  }

  private emissive(ctx: WorldContext, tier: Tier, name: string, base: number): THREE.MeshStandardMaterial {
    const m = (ctx.materials.get(name) as THREE.MeshStandardMaterial).clone();
    m.emissive.copy(TIER_COLOR[tier]).multiplyScalar(1 / Math.max(TIER_COLOR[tier].r, TIER_COLOR[tier].g, TIER_COLOR[tier].b));
    m.emissiveIntensity = 0;
    this.mats[tier].push({ m, base });
    return m;
  }

  // ------------------------------------------------------------ tier 1
  private buildStrings(ctx: WorldContext) {
    // the fixture: socket + wire guard (one geometry), the glass bulb (emissive)
    const guard = mergeGeometries([
      new THREE.CylinderGeometry(0.02, 0.024, 0.05, 8).translate(0, -0.025, 0),
      new THREE.TorusGeometry(0.042, 0.0035, 4, 12).rotateX(Math.PI / 2).translate(0, -STRING_DROP, 0),
      ...[0, 1, 2, 3].map((i) => {
        const a = (i / 4) * Math.PI * 2;
        return new THREE.BoxGeometry(0.004, 0.085, 0.004).translate(Math.cos(a) * 0.04, -STRING_DROP + 0.005, Math.sin(a) * 0.04);
      }),
      new THREE.SphereGeometry(0.008, 6, 4).translate(0, -STRING_DROP - 0.045, 0),
    ].map((g) => g.toNonIndexed()))!;
    const bulb = new THREE.SphereGeometry(0.031, 12, 8).scale(1, 1.15, 1).translate(0, -STRING_DROP, 0);
    const guardMat = ctx.materials.get("steel_dark");
    const bulbMat = this.emissive(ctx, 1, "emit_warm", 5.5);
    const cableMat = ctx.materials.get("cable");
    const byGroup = new Map<THREE.Group, THREE.Matrix4[]>();
    const hangers = new Map<THREE.Group, THREE.Matrix4[]>();
    for (const run of STRING_RUNS) {
      const g = this.slot(1, run.level, run.drift);
      // a wire from every attachment point up to whatever the cable is hung from (rock, cap, beam)
      const hl = hangers.get(g) ?? [];
      run.pts.forEach((p, i) => {
        const top = run.mounts?.[i];
        if (top === undefined || top - p.y < 0.03) return;
        hl.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y, p.z), new THREE.Quaternion(), new THREE.Vector3(1, top - p.y + 0.03, 1)));
      });
      hangers.set(g, hl);
      // the cable sags between attachment points (a little catenary per span)
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < run.pts.length - 1; i++) {
        const a = run.pts[i], b = run.pts[i + 1];
        const sag = 0.045 * a.distanceTo(b);
        for (let k = 0; k < 6; k++) {
          const u = k / 6;
          pts.push(new THREE.Vector3().lerpVectors(a, b, u).add(new THREE.Vector3(0, -4 * sag * u * (1 - u), 0)));
        }
      }
      pts.push(run.pts[run.pts.length - 1].clone());
      if (pts.length >= 2) {
        const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.1);
        const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 2, 0.0075, 4, false), cableMat);
        tube.castShadow = false;
        tube.receiveShadow = true;
        tube.userData.noCollide = true;
        g.add(tube);
      }
      const list = byGroup.get(g) ?? [];
      for (const p of run.pts) list.push(new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromAxisAngle(UP, (p.x + p.z) * 3.1), new THREE.Vector3(1, 1, 1)));
      byGroup.set(g, list);
    }
    const wire = new THREE.CylinderGeometry(0.0035, 0.0035, 1, 4).translate(0, 0.5, 0);
    for (const [g, list] of hangers) {
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(wire, guardMat, list.length);
      list.forEach((m, i) => im.setMatrixAt(i, m));
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = false;
      im.computeBoundingSphere();
      im.userData.noCollide = true;
      g.add(im);
    }
    for (const [g, list] of byGroup) {
      for (const [geo, mat] of [[guard, guardMat], [bulb, bulbMat]] as Array<[THREE.BufferGeometry, THREE.Material]>) {
        const im = new THREE.InstancedMesh(geo, mat, list.length);
        list.forEach((m, i) => im.setMatrixAt(i, m));
        im.instanceMatrix.needsUpdate = true;
        im.castShadow = false;
        im.computeBoundingSphere();
        im.userData.noCollide = true;
        g.add(im);
      }
    }
  }

  // ------------------------------------------------------------ tier 2
  private async buildFloods(ctx: WorldContext, kit: Kit) {
    const byGroup = new Map<THREE.Group, THREE.Matrix4[]>();
    for (const def of TIER_LAMPS) {
      if (def.tier !== 2 || !def.base) continue;
      const g = this.slot(2, def.level, def.drift);
      const list = byGroup.get(g) ?? [];
      list.push(new THREE.Matrix4().compose(def.base, new THREE.Quaternion().setFromAxisAngle(UP, def.yaw ?? 0), new THREE.Vector3(1, 1, 1)));
      byGroup.set(g, list);
      // the tripod's footprint (light_stand: legs x −0.46..0.5, z −0.6..0.28), a little inset
      const yaw = def.yaw ?? 0, c = Math.cos(yaw), sn = Math.sin(yaw);
      const box = new THREE.Box3();
      for (const x of [-0.36, 0.4]) for (const z of [-0.48, 0.18]) box.expandByPoint(new THREE.Vector3(def.base.x + x * c + z * sn, def.base.y, def.base.z - x * sn + z * c));
      box.max.y = def.base.y + 2.3;
      this.stands.push({ def, solid: { box, enabled: false } });
    }
    const head = this.emissive(ctx, 2, "emit_white", 7);
    for (const [g, list] of byGroup) {
      const inst = await kit.instanced("light_stand", list);
      inst.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mat = m.material as THREE.MeshStandardMaterial;
        if (/^emit_/.test(mat.name ?? "")) m.material = head;
        m.userData.noCollide = true;
      });
      g.add(inst);
    }
  }

  // ------------------------------------------------------------ tier 3
  private buildLeds(ctx: WorldContext) {
    const housing = mergeGeometries([
      new THREE.CylinderGeometry(0.17, 0.235, 0.09, 20).translate(0, 0.055, 0),
      new THREE.CylinderGeometry(0.12, 0.12, 0.012, 20).translate(0, 0.106, 0),
      new THREE.CylinderGeometry(0.1, 0.1, 0.07, 14).translate(0, 0.145, 0),
      new THREE.CylinderGeometry(0.03, 0.03, 0.06, 8).translate(0, 0.2, 0),
    ].map((g) => g.toNonIndexed()))!;
    const lens = new THREE.CircleGeometry(0.205, 24).rotateX(Math.PI / 2).translate(0, 0.008, 0);
    const rod = new THREE.CylinderGeometry(0.007, 0.007, 1, 5).translate(0, 0.5, 0);
    const housingMat = ctx.materials.get("paint_grey");
    const lensMat = this.emissive(ctx, 3, "emit_white", 9);
    const rodMat = ctx.materials.get("steel");
    const byGroup = new Map<THREE.Group, Array<{ fix: THREE.Matrix4; rod: THREE.Matrix4 }>>();
    for (const def of TIER_LAMPS) {
      if (def.tier !== 3) continue;
      const g = this.slot(3, def.level, def.drift);
      const list = byGroup.get(g) ?? [];
      const top = def.base ? def.base.y : def.pos.y + 0.6;
      const len = Math.max(0.05, top - (def.pos.y + 0.23));
      list.push({
        fix: new THREE.Matrix4().makeTranslation(def.pos.x, def.pos.y, def.pos.z),
        rod: new THREE.Matrix4().compose(new THREE.Vector3(def.pos.x, def.pos.y + 0.23, def.pos.z), new THREE.Quaternion(), new THREE.Vector3(1, len, 1)),
      });
      byGroup.set(g, list);
    }
    for (const [g, list] of byGroup) {
      const add = (geo: THREE.BufferGeometry, mat: THREE.Material, key: "fix" | "rod", shadow: boolean) => {
        const im = new THREE.InstancedMesh(geo, mat, list.length);
        list.forEach((e, i) => im.setMatrixAt(i, e[key]));
        im.instanceMatrix.needsUpdate = true;
        im.castShadow = shadow;
        im.receiveShadow = true;
        im.computeBoundingSphere();
        im.userData.noCollide = true;
        g.add(im);
      };
      add(housing, housingMat, "fix", true);
      add(lens, lensMat, "fix", false);
      add(rod, rodMat, "rod", false);
    }
  }

  /** which fixtures exist: tiers ≤ `tier`, drift fixtures only in open drifts */
  setVisible(tier: number, open: Set<number>) {
    this.shown = tier;
    for (const t of [1, 2, 3] as Tier[])
      this.slots[t].forEach((s, lvl) => {
        s.always.visible = tier >= t;
        s.drift.visible = tier >= t && open.has(lvl);
      });
    for (const { def, lamp } of this.live) lamp.on = def.drift && !open.has(def.drift) ? 0 : 1;
    for (const st of this.stands) st.solid.enabled = tier >= 2 && (!st.def.drift || open.has(st.def.drift));
  }

  /** emissive brightness per tier (w = 0..1 incl. its flicker-on), following the main power */
  drive(w: number[], power: number) {
    for (const t of [1, 2, 3] as Tier[]) for (const e of this.mats[t]) e.m.emissiveIntensity = e.base * w[t] * power;
  }

  get tier() {
    return this.shown;
  }
}
