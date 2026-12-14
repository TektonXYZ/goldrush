// Mine lighting. A fixed set of real lights (never added/removed, so shaders never recompile):
//  · N point lights (quality.dynamicLights) reassigned every frame to the lamps nearest the camera, fading
//    in/out so nothing pops; every other lamp shows through its emissive bulb + the baked rock light
//  · 3 pooled spot lights for machine work lights (powered) or rotating amber beacons (power out)
//  · the player's headlamp (cold white, cookie + soft penumbra, shadows on high quality)
//  · the portal daylight, and a whisper of cool ambient so pure black never happens
// Power: a 0..1 lamp level that coughs out / flickers back, an emergency level for the red fixtures.
import * as THREE from "three";
import type { MineLevel, Quality } from "../../core/types";
import { BEACON_COLOR, EMERG_COLOR } from "./levels";

export interface LiveLamp {
  pos: THREE.Vector3;
  color: THREE.Color;
  intensity: number;
  range: number;
  level: MineLevel | "shaft";
  /** 0..1 multiplier: drift opened, excavation wave, broken bulb... */
  on: number;
  /** follows the main power (false: battery lights, the blast flash) */
  powered: boolean;
  /** independent flicker amount (a tired bulb) */
  flicker: number;
  phase: number;
  /** emissive materials to drive with this lamp's brightness */
  bulbs: THREE.MeshStandardMaterial[];
  bulbBase: number;
  /** emergency fixture (lit only when the power is out) */
  emergency?: boolean;
  /** priority boost (blast flash) */
  priority?: number;
  /** current brightness after power + flicker (read by others) */
  level01?: number;
  /** lighting-upgrade tier this lamp belongs to (its brightness follows that tier's weight) */
  tier?: number;
  /** only gets a real light when nothing more important wants it (string bulbs) */
  lowPriority?: boolean;
}

export interface WorkLight {
  obj: THREE.Object3D;
  /** beam direction in `frame`'s local space (the machine), independent of how the empty was rotated */
  localDir: THREE.Vector3;
  frame?: THREE.Object3D;
  color: THREE.Color;
  intensity: number;
  active: boolean;
  level: MineLevel;
}

export interface Beacon {
  pos: THREE.Vector3;
  level: MineLevel;
  angle: number;
  rotor: THREE.Object3D;
  beam: THREE.Mesh;
  dome: THREE.MeshStandardMaterial;
  enabled: boolean;
}

/**
 * Pre-compile `scene`'s shaders exactly as the post-processing composer will use them: frames render into a
 * float render target (linear output), so programs compiled with no target bound (sRGB output) would all be
 * compiled again on first use. `target` adds lights that are about to join the scene.
 */
let scratchRT: THREE.WebGLRenderTarget | null = null;
export async function compileLikeComposer(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target?: THREE.Scene) {
  scratchRT ??= new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
  const prev = renderer.getRenderTarget();
  try {
    renderer.setRenderTarget(scratchRT);
    const r = renderer as THREE.WebGLRenderer & { compileAsync?: (s: THREE.Object3D, c: THREE.Camera, t?: THREE.Scene | null) => Promise<unknown> };
    const p = r.compileAsync ? r.compileAsync(scene, camera, target ?? null) : (renderer.compile(scene, camera, target ?? null), Promise.resolve());
    renderer.setRenderTarget(prev);
    await p;
  } catch (e) {
    renderer.setRenderTarget(prev);
    console.warn("[mine] shader precompile failed", e);
  }
}

function cookieTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.22, "rgba(250,252,255,0.96)");
  grd.addColorStop(0.42, "rgba(205,215,235,0.62)");
  grd.addColorStop(0.47, "rgba(225,232,250,0.7)");
  grd.addColorStop(0.62, "rgba(150,160,182,0.36)");
  grd.addColorStop(1, "rgba(60,64,72,0.0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  // faint reflector rings
  g.globalCompositeOperation = "multiply";
  for (let r = 18; r < 120; r += 13) {
    g.strokeStyle = `rgba(200,205,215,${0.12 * (1 - r / 128)})`;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(128, 128, r, 0, Math.PI * 2);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class MineLights {
  readonly group = new THREE.Group();
  readonly points: THREE.PointLight[] = [];
  private pointLamp: Array<LiveLamp | null> = [];
  readonly spots: THREE.SpotLight[] = [];
  readonly headlamp: THREE.SpotLight;
  readonly daylight: THREE.SpotLight;
  readonly hemi: THREE.HemisphereLight;
  readonly lamps: LiveLamp[] = [];
  readonly work: WorkLight[] = [];
  readonly beacons: Beacon[] = [];
  /** 0..1 main lamp level (animated) */
  power = 1;
  /** 0..1 emergency lighting level (animated) */
  emerg = 0;
  /** desired state */
  powered = true;
  private seq: Array<[number, number]> | null = null;
  private seqT = 0;
  private emergTarget = 0;
  headlampOn = true;
  /** 0..1 weight of each lighting tier (index 0 = the base lanterns, always 1) */
  tierW = [1, 0, 0, 0];
  /** the headlamp's spill bouncing off the rock around you: walls read a few metres past the beam */
  readonly fill: THREE.PointLight;
  /** props/machines stand-in for the bake: nearby lamps without a real light, projected to SH */
  readonly probe: THREE.LightProbe;
  private probeT = 0;
  private sh = new THREE.SphericalHarmonics3();
  private basis = Array.from({ length: 9 }, () => 0);
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private spotTarget: THREE.Object3D[] = [];

  constructor(quality: Quality, pool = quality.dynamicLights) {
    const n = Math.max(3, pool);
    for (let i = 0; i < n; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 10, 2);
      l.castShadow = false;
      this.points.push(l);
      this.pointLamp.push(null);
      this.group.add(l);
    }
    for (let i = 0; i < 3; i++) {
      const s = new THREE.SpotLight(0xffffff, 0, 18, 0.6, 0.55, 2);
      const t = new THREE.Object3D();
      s.target = t;
      this.spotTarget.push(t);
      this.spots.push(s);
      this.group.add(s, t);
    }
    const head = new THREE.SpotLight(new THREE.Color().setStyle("#e2ebff", THREE.SRGBColorSpace), 44, 34, 0.5, 0.6, 2);
    head.castShadow = quality.shadows && (quality.level === "high" || quality.level === "ultra");
    if (head.castShadow) {
      head.map = cookieTexture();
      head.shadow.mapSize.set(quality.level === "ultra" ? 2048 : 1024, quality.level === "ultra" ? 2048 : 1024);
      head.shadow.camera.near = 0.4;
      head.shadow.camera.far = 30;
      head.shadow.bias = -0.00025;
      head.shadow.normalBias = 0.035;
      head.shadow.radius = 2;
    }
    head.target = new THREE.Object3D();
    this.headlamp = head;
    this.group.add(head, head.target);
    const day = new THREE.SpotLight(new THREE.Color().setStyle("#ffd2a0", THREE.SRGBColorSpace), 0, 60, 0.36, 0.85, 1.6);
    day.position.set(0, 4.6, 58);
    day.target = new THREE.Object3D();
    day.target.position.set(0, 0.2, 30);
    this.daylight = day;
    this.group.add(day, day.target);
    this.hemi = new THREE.HemisphereLight(new THREE.Color().setStyle("#4a5466", THREE.SRGBColorSpace), new THREE.Color().setStyle("#2a2018", THREE.SRGBColorSpace), 0.12);
    this.group.add(this.hemi);
    this.fill = new THREE.PointLight(new THREE.Color().setStyle("#e6e0d6", THREE.SRGBColorSpace), 2.2, 11, 2);
    this.group.add(this.fill);
    this.probe = new THREE.LightProbe(undefined, 1);
    this.group.add(this.probe);
  }

  addLamp(l: Omit<LiveLamp, "phase" | "level01">): LiveLamp {
    const lamp: LiveLamp = { ...l, phase: Math.random() * 100, level01: 0 };
    this.lamps.push(lamp);
    return lamp;
  }

  addBeacon(pos: THREE.Vector3, level: MineLevel, lib: { dome: THREE.MeshStandardMaterial; beamMat: THREE.Material; parent: THREE.Object3D }): Beacon {
    const rotor = new THREE.Group();
    rotor.position.copy(pos);
    const beamGeo = new THREE.ConeGeometry(1.25, 7, 24, 1, true).translate(0, -3.5, 0).rotateZ(Math.PI / 2);
    const beam = new THREE.Mesh(beamGeo, lib.beamMat);
    beam.position.x = 0.1;
    beam.visible = false;
    beam.renderOrder = 12;
    rotor.add(beam);
    lib.parent.add(rotor);
    const b: Beacon = { pos: pos.clone(), level, angle: Math.random() * 6, rotor, beam, dome: lib.dome, enabled: true };
    this.beacons.push(b);
    return b;
  }

  /** start the power-out or power-up sequence */
  setPowered(on: boolean, animate: boolean) {
    this.powered = on;
    if (!animate) {
      this.seq = null;
      this.power = on ? 1 : 0;
      this.emerg = on ? 0 : 1;
      this.emergTarget = this.emerg;
      return;
    }
    this.seqT = 0;
    if (on) {
      // generator cranks (dark), catches, lights stutter on
      this.seq = [[0, this.power], [1.35, 0], [1.42, 0.35], [1.5, 0.05], [1.62, 0.7], [1.7, 0.15], [1.9, 0.55], [2.0, 0.3], [2.25, 1]];
      this.emergTarget = 0;
    } else {
      // generator coughs: brownouts, then dark
      this.seq = [[0, this.power], [0.25, 0.45], [0.42, 0.95], [0.7, 0.25], [0.85, 0.7], [1.1, 0.12], [1.3, 0.4], [1.75, 0.0]];
      this.emergTarget = 1;
    }
  }

  private sampleSeq(): number {
    const s = this.seq!;
    const t = this.seqT;
    if (t >= s[s.length - 1][0]) {
      const v = s[s.length - 1][1];
      this.seq = null;
      return v;
    }
    for (let i = 1; i < s.length; i++) {
      if (t < s[i][0]) {
        const [t0, v0] = s[i - 1], [t1, v1] = s[i];
        const k = (t - t0) / (t1 - t0);
        return v0 + (v1 - v0) * k;
      }
    }
    return s[s.length - 1][1];
  }

  update(dt: number, time: number, camera: THREE.PerspectiveCamera, visible: (lvl: MineLevel | "shaft") => boolean, camLevel: MineLevel) {
    if (this.seq) {
      this.seqT += dt;
      this.power = this.sampleSeq();
      if (!this.powered && this.seqT > 1.6) this.emerg += (this.emergTarget - this.emerg) * Math.min(1, dt * 6);
      if (this.powered && this.seqT > 1.4) this.emerg += (this.emergTarget - this.emerg) * Math.min(1, dt * 4);
    } else {
      this.emerg += (this.emergTarget - this.emerg) * Math.min(1, dt * 5);
    }
    camera.getWorldDirection(this.fwd);
    const cam = camera.position;

    // ---- lamp brightness (power, per-lamp flicker) → bulbs
    for (const l of this.lamps) {
      let v = l.on * (l.emergency ? this.emerg : l.powered ? this.power : 1) * (l.tier ? this.tierW[l.tier] : 1);
      if (l.flicker > 0 && v > 0) {
        const f = Math.sin(time * 23 + l.phase) * Math.sin(time * 7.3 + l.phase * 2) + Math.sin(time * 61 + l.phase);
        if (f > 1.15) v *= 1 - l.flicker;
      }
      l.level01 = v;
      for (const m of l.bulbs) m.emissiveIntensity = l.bulbBase * v;
    }

    // ---- point pool: nearest lamps (with a bias toward what's in front of the camera)
    const cand: Array<{ l: LiveLamp; score: number }> = [];
    for (const l of this.lamps) {
      if ((l.level01 ?? 0) < 0.01 || !visible(l.level)) continue;
      this.tmp.subVectors(l.pos, cam);
      const d = this.tmp.length();
      if (d > l.range + 16) continue;
      const front = d > 0.01 ? this.tmp.dot(this.fwd) / d : 1;
      cand.push({ l, score: d * (1.25 - 0.35 * front) - (l.priority ?? 0) * 100 + (l.lowPriority ? 8 : 0) - (l.tier === 2 ? 3 : 0) });
    }
    cand.sort((a, b) => a.score - b.score);
    const want = new Set(cand.slice(0, this.points.length).map((c) => c.l));
    const k = Math.min(1, dt * 9);
    // fade out lights whose lamp is no longer wanted
    for (let i = 0; i < this.points.length; i++) {
      const pl = this.points[i];
      const cur = this.pointLamp[i];
      if (cur && want.has(cur)) {
        want.delete(cur);
        const target = cur.intensity * (cur.level01 ?? 0);
        pl.intensity += (target - pl.intensity) * k;
        pl.position.copy(cur.pos);
        pl.color.copy(cur.color);
        pl.distance = cur.range;
      } else if (cur) {
        pl.intensity *= 1 - k;
        if (pl.intensity < 0.02) {
          pl.intensity = 0;
          this.pointLamp[i] = null;
        }
      }
    }
    // hand free lights to newly wanted lamps
    for (const l of want) {
      const i = this.pointLamp.indexOf(null);
      if (i < 0) break;
      this.pointLamp[i] = l;
      const pl = this.points[i];
      pl.position.copy(l.pos);
      pl.color.copy(l.color);
      pl.distance = l.range;
      pl.intensity = 0;
    }

    // ---- headlamp bounce fill: rides a little above/behind the eye so walls keep some modelling
    this.tmp.set(0, 0.7, 0.45).applyQuaternion(camera.quaternion);
    this.fill.position.copy(cam).add(this.tmp);
    this.fill.intensity = this.headlampOn ? 2.2 : 0.6;

    // ---- SH fill for props: every nearby lamp that has no real light (and a share of the ones that do)
    this.probeT -= dt;
    if (this.probeT <= 0) {
      this.probeT = 0.1;
      this.updateProbe(cam, visible);
    }

    // ---- beacons spin while the power is out
    const beaconsOn = this.emerg > 0.05;
    for (const b of this.beacons) {
      const on = beaconsOn && b.enabled;
      b.angle += dt * 4.2;
      b.rotor.rotation.y = b.angle;
      b.beam.visible = on && visible(b.level);
      b.dome.emissiveIntensity = on ? 3 + 4 * Math.max(0, Math.sin(b.angle * 2)) : 0.15;
      (b.beam.material as THREE.MeshBasicMaterial).opacity = 0.16 * this.emerg;
    }

    // ---- spot pool: work lights (powered) or beacons (dark)
    const spotCand: Array<{ score: number; apply: (s: THREE.SpotLight, t: THREE.Object3D) => void }> = [];
    if (this.power > 0.02) {
      for (const w of this.work) {
        if (!w.active || w.level !== camLevel) continue;
        w.obj.getWorldPosition(this.tmp);
        const d = this.tmp.distanceTo(cam);
        if (d > 34) continue;
        const pos = this.tmp.clone();
        spotCand.push({
          score: d,
          apply: (s, t) => {
            s.position.copy(pos);
            this.tmp2.copy(w.localDir).transformDirection((w.frame ?? w.obj).matrixWorld);
            t.position.copy(pos).addScaledVector(this.tmp2, 6);
            s.color.copy(w.color);
            s.intensity = w.intensity * this.power;
            s.angle = 0.62;
            s.penumbra = 0.55;
            s.distance = 20;
          },
        });
      }
    }
    if (beaconsOn) {
      for (const b of this.beacons) {
        if (!b.enabled || b.level !== camLevel) continue;
        const d = b.pos.distanceTo(cam);
        if (d > 30) continue;
        spotCand.push({
          score: d - 50,
          apply: (s, t) => {
            s.position.copy(b.pos);
            t.position.set(b.pos.x + Math.cos(b.angle) * 5, b.pos.y - 1.1, b.pos.z - Math.sin(b.angle) * 5);
            s.color.copy(BEACON_COLOR);
            s.intensity = 70 * this.emerg;
            s.angle = 0.3;
            s.penumbra = 0.35;
            s.distance = 18;
          },
        });
      }
    }
    spotCand.sort((a, b) => a.score - b.score);
    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i];
      const c = spotCand[i];
      if (c) c.apply(s, this.spotTarget[i]);
      else s.intensity = 0;
    }

    // ---- headlamp: rides on the helmet, a hair above and right of the eye
    const head = this.headlamp;
    this.tmp.set(0.12, 0.16, 0.55).applyQuaternion(camera.quaternion);
    head.position.copy(cam).add(this.tmp);
    head.target.position.copy(head.position).addScaledVector(this.fwd, 10);
    head.intensity = this.headlampOn ? 44 : 0;
    head.target.updateMatrixWorld();

    // ---- daylight only matters near the portal
    const nearPortal = camLevel === 0 && cam.z > 4;
    this.daylight.intensity = nearPortal ? 1700 : 0;
    // emergency red and the dim ambient
    const w = this.tierW;
    this.hemi.intensity = (0.12 + 0.07 * w[1] + 0.08 * w[2] + 0.14 * w[3]) * (0.25 + 0.75 * this.power) + 0.03 * this.emerg;
    void EMERG_COLOR;
  }

  private updateProbe(cam: THREE.Vector3, visible: (lvl: MineLevel | "shaft") => boolean) {
    const coef = this.sh.coefficients;
    for (const c of coef) c.set(0, 0, 0);
    const pooled = new Set(this.pointLamp);
    for (const l of this.lamps) {
      const v = l.level01 ?? 0;
      if (v < 0.01 || !visible(l.level)) continue;
      this.tmp.subVectors(l.pos, cam);
      const d2 = this.tmp.lengthSq();
      const r = Math.min(l.range * 1.4, 18);
      if (d2 > r * r) continue;
      const d = Math.sqrt(d2);
      const win = 1 - Math.pow(d / r, 4);
      const e = (l.intensity * v * win * win) / Math.max(d2, 1.5);
      const share = pooled.has(l) ? 0.18 : 0.8;
      this.tmp.divideScalar(Math.max(d, 1e-3));
      THREE.SphericalHarmonics3.getBasisAt(this.tmp, this.basis);
      const cr = l.color.r * e * share, cg = l.color.g * e * share, cb = l.color.b * e * share;
      for (let i = 0; i < 9; i++) coef[i].x += cr * this.basis[i], coef[i].y += cg * this.basis[i], coef[i].z += cb * this.basis[i];
      // light bouncing around a rock tunnel arrives from everywhere: an omnidirectional share
      coef[0].x += cr * 0.35;
      coef[0].y += cg * 0.35;
      coef[0].z += cb * 0.35;
    }
    this.probe.sh.copy(this.sh);
  }



}
