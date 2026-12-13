// Locked drifts: a rubble wall blocks the drift right outside the station. playExcavation() wires charges to
// it, beeps a countdown, blows it (flash, blast cloud, sparks, debris, shake), lets the dust settle and lights
// the drift up lamp by lamp.
import * as THREE from "three";
import type { Depth } from "../../../shared/catalog";
import type { DynamicBox, WorldContext } from "../../core/types";
import type { Kit } from "./kit";
import { LEVEL_DEFS, LEVEL_Y } from "./layout";
import type { LiveLamp, MineLights } from "./lights";
import { Tweens } from "./tween";

export interface Rubble {
  depth: Depth;
  obj: THREE.Object3D;
  box: DynamicBox;
  front: THREE.Vector3;
  normal: THREE.Vector3;
  present: boolean;
}

export class Excavation {
  readonly rubble: Partial<Record<Depth, Rubble>> = {};

  static async build(ctx: WorldContext, kit: Kit, groups: THREE.Group[]): Promise<Excavation> {
    const ex = new Excavation(ctx);
    for (const d of [1, 2, 3, 4] as Depth[]) {
      const def = LEVEL_DEFS[d];
      const s = 2.0;
      const p = def.path.at(s), t = def.path.tangent(s);
      const obj = await kit.node("rubble_wall");
      obj.position.set(p.x, LEVEL_Y[d], p.z);
      obj.rotation.y = Math.atan2(t.x, t.z);
      obj.scale.set(1.3, 1.22, 1.1);
      obj.visible = false;
      groups[d].add(obj);
      const box: DynamicBox = { box: new THREE.Box3(new THREE.Vector3(p.x - 3.0, LEVEL_Y[d] - 0.2, p.z - 0.25), new THREE.Vector3(p.x + 3.0, LEVEL_Y[d] + 4.8, p.z + 2.9)), enabled: false };
      const normal = t.clone().negate();
      ex.rubble[d] = { depth: d, obj, box, front: new THREE.Vector3(p.x, LEVEL_Y[d] + 1.45, p.z).addScaledVector(normal, 0.55), normal, present: false };
    }
    return ex;
  }

  constructor(private ctx: WorldContext) {}

  get boxes(): DynamicBox[] {
    return Object.values(this.rubble).map((r) => r!.box);
  }

  setLocked(d: Depth, locked: boolean) {
    const r = this.rubble[d]!;
    r.present = locked;
    r.obj.visible = locked;
    r.box.enabled = locked;
  }

  /** the full blast; `reveal(k)` lights the drift (0..1), `shake` shakes the camera */
  async blast(d: Depth, tweens: Tweens, lights: MineLights, shake: (s: number) => void, reveal: (k: number) => void): Promise<void> {
    const r = this.rubble[d]!;
    const { ctx } = this;
    const fx = ctx.fx;
    const centre = r.front.clone().addScaledVector(r.normal, -0.8);
    // charges: five sticks pushed into the rubble, wired together
    const charges = new THREE.Group();
    const stickMat = (ctx.materials.get("emit_red") as THREE.MeshStandardMaterial).clone();
    stickMat.emissiveIntensity = 0.4;
    const paper = ctx.materials.get("paint_red");
    const right = new THREE.Vector3().crossVectors(r.normal, new THREE.Vector3(0, 1, 0)).normalize();
    for (let i = 0; i < 5; i++) {
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.28, 8), paper);
      const p = r.front.clone().addScaledVector(right, (i - 2) * 0.75).add(new THREE.Vector3(0, (i % 2) * 0.7 - 0.2, 0)).addScaledVector(r.normal, -0.15);
      stick.position.copy(p);
      stick.lookAt(p.clone().add(r.normal));
      stick.rotateX(Math.PI / 2);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), stickMat);
      cap.position.copy(p).addScaledVector(r.normal, 0.16);
      charges.add(stick, cap);
    }
    r.obj.parent!.add(charges);
    ctx.audio.play("install", { pos: r.front });
    await tweens.wait(0.7);
    // countdown
    for (let i = 3; i >= 1; i--) {
      ctx.audio.play("notify", { pos: r.front, rate: 1.0 + (3 - i) * 0.18, volume: 0.9 });
      stickMat.emissiveIntensity = 8;
      await tweens.wait(0.18);
      stickMat.emissiveIntensity = 0.4;
      await tweens.wait(0.82);
    }
    // BOOM
    ctx.audio.play("blast", { pos: centre, volume: 1 });
    const flash: LiveLamp = lights.addLamp({ pos: centre.clone().addScaledVector(r.normal, 0.8), color: new THREE.Color(1, 0.72, 0.4), intensity: 900, range: 26, level: d, on: 1, powered: false, flicker: 0, bulbs: [], bulbBase: 0, priority: 5 });
    fx.burst("blast", centre, { normal: r.normal, count: 110, scale: 1.7 });
    fx.burst("sparks", centre, { normal: r.normal, count: 60, color: "#ffcf7a", scale: 1.6 });
    fx.burst("debris", centre, { normal: r.normal, count: 70, scale: 2.2 });
    fx.burst("smoke", centre, { normal: r.normal, count: 24, scale: 1.4 });
    shake(1);
    charges.removeFromParent();
    r.obj.visible = false;
    r.box.enabled = false;
    r.present = false;
    void tweens.run(0.9, (k) => (flash.intensity = 900 * Math.pow(1 - k, 3))).then(() => {
      const i = lights.lamps.indexOf(flash);
      if (i >= 0) lights.lamps.splice(i, 1);
    });
    // rubble left at the sides of the drift
    const g = new THREE.Group();
    const lump = new THREE.DodecahedronGeometry(1, 0);
    const rock = ctx.materials.get("rock");
    for (let i = 0; i < 22; i++) {
      const m = new THREE.Mesh(lump, rock);
      const side = i % 2 ? 1 : -1;
      m.position.copy(centre).addScaledVector(right, side * (1.4 + Math.random() * 0.7)).addScaledVector(r.normal, -1.5 + Math.random() * 3.5).setY(LEVEL_Y[d] + 0.1);
      m.scale.setScalar(0.12 + Math.random() * 0.25);
      m.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    }
    r.obj.parent!.add(g);
    // dust rolls out and settles
    const dust = fx.emitter("dust", centre, { rate: 26, scale: 2.4, dir: r.normal });
    await tweens.wait(0.7);
    shake(0.35);
    ctx.audio.play("rumble", { pos: centre });
    await tweens.wait(1.6);
    dust.rate = 8;
    // the drift lights up, lamp after lamp
    await tweens.run(2.6, (k) => reveal(k));
    dust.stop();
  }
}
