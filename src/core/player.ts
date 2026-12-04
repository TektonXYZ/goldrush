// First-person body: a capsule that walks on the world's BVH, sprints, jumps, plus mouse look, head bob and
// footsteps. `fly` is a noclip camera for dev tools. Yaw convention here = camera yaw (0 looks along −Z);
// shared data uses OBJECT yaw, so use setFacing(objectYaw).
import * as THREE from "three";
import type { Input } from "./input";
import type { Physics } from "./physics";

export class Player {
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  onGround = false;
  sprinting = false;
  readonly radius = 0.34;
  readonly height = 1.78;
  eyeHeight = 1.66;
  sensitivity = 0.0022;
  invertY = false;
  bob = 0;
  /** no walking (seated, riding the cage, in menus); looking still works unless lookLocked */
  frozen = false;
  lookLocked = false;
  fly = false;
  speedMul = 1;
  /** camera shake (decays) */
  shake = 0;
  onFootstep: (() => void) | null = null;
  private bobPhase = 0;
  private lastStep = 0;
  private seg = new THREE.Line3();
  private wish = new THREE.Vector3();
  private next = new THREE.Vector3();
  private delta = new THREE.Vector3();

  constructor(public physics: Physics) {}

  /** place the player; `objectYaw` = the direction to face, in the shared OBJECT yaw convention */
  teleport(p: THREE.Vector3, objectYaw?: number) {
    this.pos.copy(p);
    this.vel.set(0, 0, 0);
    if (objectYaw !== undefined) this.setFacing(objectYaw);
    this.pitch = 0;
  }

  setFacing(objectYaw: number) {
    this.yaw = objectYaw + Math.PI;
  }

  forward(out = new THREE.Vector3()): THREE.Vector3 {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  eyePos(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(this.pos.x, this.pos.y + this.eyeHeight + this.bob, this.pos.z);
  }

  look(input: Input, scale = 1) {
    if (this.lookLocked) return;
    this.yaw -= input.lookX * this.sensitivity * scale;
    this.pitch = THREE.MathUtils.clamp(this.pitch - input.lookY * this.sensitivity * scale * (this.invertY ? -1 : 1), -1.52, 1.52);
  }

  step(dt: number, input: Input) {
    if (this.fly) return this.flyStep(dt, input);
    if (this.frozen) {
      this.vel.set(0, 0, 0);
      this.bob *= Math.pow(0.001, dt);
      return;
    }
    const m = input.move();
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    this.sprinting = (input.down("ShiftLeft") || input.down("ShiftRight")) && m.z > 0;
    const speed = (this.sprinting ? 9.5 : 4.1) * this.speedMul;
    this.wish.set(fx * m.z + rx * m.x, 0, fz * m.z + rz * m.x).multiplyScalar(speed);
    const v = this.vel;
    if (input.hit("Space") && this.onGround) {
      v.y = 5.6;
      this.onGround = false;
    }
    v.y -= 20 * dt;
    const k = this.onGround ? 11 : 2;
    v.x += (this.wish.x - v.x) * Math.min(1, k * dt);
    v.z += (this.wish.z - v.z) * Math.min(1, k * dt);
    // sub-step fast falls so we never tunnel through thin floors
    const steps = Math.max(1, Math.ceil((Math.abs(v.y) * dt) / 0.25));
    for (let i = 0; i < steps; i++) {
      this.pos.addScaledVector(v, dt / steps);
      this.collide(dt / steps);
    }
    // head bob + footsteps
    const hs = Math.hypot(v.x, v.z);
    if (this.onGround && hs > 0.5) {
      this.bobPhase += dt * hs * 1.7;
      this.bob = Math.sin(this.bobPhase * 2) * 0.032;
      const stepAt = Math.floor(this.bobPhase / Math.PI);
      if (stepAt !== this.lastStep) {
        this.lastStep = stepAt;
        this.onFootstep?.();
      }
    } else this.bob *= Math.pow(0.001, dt);
    this.shake *= Math.pow(0.02, dt);
  }

  private flyStep(dt: number, input: Input) {
    const m = input.move();
    const f = this.forward(new THREE.Vector3());
    const r = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const up = (input.down("Space") ? 1 : 0) - (input.down("KeyC") || input.down("ControlLeft") ? 1 : 0);
    const speed = (input.down("ShiftLeft") ? 40 : 12) * this.speedMul;
    this.pos.addScaledVector(f, m.z * speed * dt).addScaledVector(r, m.x * speed * dt);
    this.pos.y += up * speed * dt;
    this.vel.set(0, 0, 0);
    this.bob = 0;
  }

  private collide(dt: number) {
    const r = this.radius;
    const v = this.vel;
    this.seg.start.set(this.pos.x, this.pos.y + r, this.pos.z);
    this.seg.end.set(this.pos.x, this.pos.y + this.height - r, this.pos.z);
    const pushedUp = this.physics.collideCapsule(this.seg, r);
    this.next.set(this.seg.start.x, this.seg.start.y - r, this.seg.start.z);
    this.delta.subVectors(this.next, this.pos);
    this.onGround = pushedUp && this.delta.y > Math.abs(dt * v.y * 0.25) - 1e-4;
    const off = Math.max(0, this.delta.length() - 1e-5);
    this.delta.normalize().multiplyScalar(off);
    this.pos.add(this.delta);
    if (this.onGround) v.y = Math.max(0, v.y);
    else if (off > 0) {
      this.delta.normalize();
      v.addScaledVector(this.delta, -this.delta.dot(v));
    }
  }

  applyCamera(cam: THREE.PerspectiveCamera, t = 0) {
    this.eyePos(cam.position);
    const s = this.shake;
    cam.rotation.set(this.pitch + (s ? Math.sin(t * 67) * s * 0.02 : 0), this.yaw + (s ? Math.sin(t * 53) * s * 0.02 : 0), 0, "YXZ");
  }
}
