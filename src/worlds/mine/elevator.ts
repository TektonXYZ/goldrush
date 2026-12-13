// The shaft and the cage. Lining segments between stations, a steel collar + guillotine safety gate + call
// panel + level sign at every station, the sheave and hoist ropes at the top, and the cage itself: closes its
// gate, accelerates on a smooth profile to ~6 m/s, sways and rattles, stops with a cable bounce, opens.
// Physics: the cage floor/walls/gate and every station gate are DynamicBoxes (gates block the shaft whenever
// the cage isn't parked at that station).
import * as THREE from "three";
import type { AudioEngine, DynamicBox, LoopHandle, MineLevel, WorldContext } from "../../core/types";
import { drawLevelSign, drawPanel, paint } from "./boards";
import { Kit, boxGeo, emissiveMats, localPosOf } from "./kit";
import { CAGE, LEVEL_Y, LEVELS, SHAFT, SHAFT_EDGE_Z } from "./layout";
import type { LiveLamp, MineLights } from "./lights";
import { Tweens, ease } from "./tween";

/** the cage's walking surface sits this far above its origin */
const CAGE_FLOOR = 0.18;

interface Station {
  level: MineLevel;
  gate: THREE.Object3D;
  gateBox: DynamicBox;
  open: number;
  panelCanvas: HTMLCanvasElement;
  panelTex: THREE.CanvasTexture;
  buttons: THREE.MeshStandardMaterial[];
  panelPos: THREE.Vector3;
}

export class Elevator {
  readonly cage: THREE.Object3D;
  /** current cage floor height (world y) */
  y = LEVEL_Y[0];
  level: MineLevel = 0;
  target: MineLevel = 0;
  moving = false;
  private gate: THREE.Object3D | null = null;
  private gateBase = new THREE.Vector3();
  private gateOpen = 1;
  private stations: Station[] = [];
  private floorBox: DynamicBox;
  private wallBoxes: DynamicBox[] = [];
  private frontBox: DynamicBox;
  private fixedFront: DynamicBox = { box: new THREE.Box3(), enabled: true };
  private sheave: THREE.Object3D;
  private ropes: THREE.Mesh[] = [];
  private queue: Promise<void> = Promise.resolve();
  private loop: LoopHandle | null = null;
  private sway = 0;
  private bounceT = -1;
  private cageLamp: LiveLamp;
  private cageLightLocal = new THREE.Vector3(0, 2.86, 0);
  private panelDirty = true;
  private panelT = 0;
  private t = 0;
  open: MineLevel[] = [0, 1];
  /** the in-cage panel (moves with the cage) */
  readonly innerPanel = new THREE.Vector3();

  constructor(readonly ctx: WorldContext, private audio: AudioEngine, private tweens: Tweens, cage: THREE.Object3D, sheave: THREE.Object3D, lights: MineLights) {
    this.cage = cage;
    this.sheave = sheave;
    this.floorBox = { box: new THREE.Box3(), enabled: true };
    this.frontBox = { box: new THREE.Box3(), enabled: false };
    for (let i = 0; i < 3; i++) this.wallBoxes.push({ box: new THREE.Box3(), enabled: true });
    this.cageLamp = lights.addLamp({ pos: new THREE.Vector3(), color: new THREE.Color().setStyle("#ffd2a0", THREE.SRGBColorSpace), intensity: 2.2, range: 6, level: "shaft", on: 1, powered: true, flicker: 0, bulbs: emissiveMats(cage), bulbBase: 5 });
    const cl = localPosOf(cage, "cage_light");
    if (cl) this.cageLightLocal.copy(cl);
    this.gate = cage.getObjectByName("gate") ?? null;
    if (this.gate) this.gateBase.copy(this.gate.position);
  }

  get dynamicBoxes(): DynamicBox[] {
    return [this.floorBox, this.frontBox, this.fixedFront, ...this.wallBoxes, ...this.stations.map((s) => s.gateBox)];
  }

  static async build(ctx: WorldContext, kit: Kit, tweens: Tweens, lights: MineLights, shaftGroup: THREE.Group, levelGroups: THREE.Group[], staticPhysics: { add(o: THREE.Object3D): void }): Promise<Elevator> {
    const lib = ctx.materials;
    // ---- lining between stations
    const segs: THREE.Matrix4[] = [];
    const tops = LEVELS.map((l) => LEVEL_Y[l]);
    const landings: THREE.Matrix4[] = [];
    for (const t of tops) landings.push(new THREE.Matrix4().makeTranslation(SHAFT.x, t, SHAFT.z));
    for (let y = SHAFT.bottom + 2; y + 4 <= SHAFT.top; y += 4) {
      const station = tops.some((t) => y < t + 4 && y + 4 > t);
      if (!station) segs.push(new THREE.Matrix4().makeTranslation(SHAFT.x, y, SHAFT.z));
    }
    shaftGroup.add(await kit.instanced("shaft_frame", segs));
    shaftGroup.add(await kit.instanced("shaft_frame_landing", landings));
    // ---- the head: sheave wheel on a steel frame over the shaft
    const head = new THREE.Group();
    const steel = lib.get("steel_dark");
    const topY = SHAFT.top - 1.0;
    for (const s of [-1, 1]) {
      const b = new THREE.Mesh(boxGeo(3.6, 0.3, 0.25), steel);
      b.position.set(SHAFT.x, topY - 1.1, SHAFT.z + s * 0.6);
      head.add(b);
    }
    const sheave = new THREE.Group();
    sheave.position.set(SHAFT.x, topY, SHAFT.z);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.07, 10, 40), lib.get("paint_red"));
    rim.rotation.y = Math.PI / 2;
    sheave.add(rim);
    for (let i = 0; i < 6; i++) {
      const sp = new THREE.Mesh(boxGeo(0.05, 1.66, 0.05), steel);
      sp.rotation.x = (i / 6) * Math.PI;
      sheave.add(sp);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.3, 14).rotateZ(Math.PI / 2), steel);
    sheave.add(hub);
    head.add(sheave);
    shaftGroup.add(head);
    // ---- the cage
    const cage = await kit.node("elevator_cage");
    cage.position.set(SHAFT.x, LEVEL_Y[0] - CAGE_FLOOR, SHAFT.z);
    shaftGroup.add(cage);
    const el = new Elevator(ctx, ctx.audio, tweens, cage, sheave, lights);
    // ---- hoist ropes
    const ropeMat = lib.get("steel");
    for (const dz of [-0.12, 0.12]) {
      const r = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1, 6).translate(0, 0.5, 0), ropeMat);
      r.position.set(SHAFT.x + 0.0, 0, SHAFT.z + dz);
      r.castShadow = false;
      shaftGroup.add(r);
      el.ropes.push(r);
    }
    // ---- stations
    for (const level of LEVELS) {
      const y0 = LEVEL_Y[level];
      const g = levelGroups[level];
      const collar = new THREE.Group();
      const yellow = lib.get("paint_yellow");
      for (const s of [-1, 1]) {
        const post = new THREE.Mesh(boxGeo(0.22, 3.5, 0.24), steel);
        post.position.set(SHAFT.x + s * 2.0, y0 + 1.75, SHAFT_EDGE_Z + 0.08);
        collar.add(post);
        // fixed mesh side panels between the gate and the posts
        const side = new THREE.Mesh(boxGeo(0.6, 2.3, 0.04), lib.get("galvanized"));
        side.position.set(SHAFT.x + s * 1.63, y0 + 1.15, SHAFT_EDGE_Z - 0.02);
        collar.add(side);
        const sb = new THREE.Mesh(new THREE.BoxGeometry(0.66, 2.4, 0.2));
        sb.position.set(SHAFT.x + s * 1.65, y0 + 1.2, SHAFT_EDGE_Z - 0.02);
        sb.updateMatrixWorld();
        staticPhysics.add(sb);
      }
      const header = new THREE.Mesh(boxGeo(4.3, 0.3, 0.26), yellow);
      header.position.set(SHAFT.x, y0 + 3.5, SHAFT_EDGE_Z + 0.08);
      collar.add(header);
      // sill plate with hazard stripes
      const stripes = new THREE.CanvasTexture(hazardCanvas());
      stripes.colorSpace = THREE.SRGBColorSpace;
      stripes.wrapS = THREE.RepeatWrapping;
      stripes.repeat.set(4, 1);
      const sill = new THREE.Mesh(boxGeo(3.9, 0.06, 0.55), new THREE.MeshStandardMaterial({ map: stripes, roughness: 0.6, metalness: 0.3, name: "label_sill" }));
      sill.position.set(SHAFT.x, y0 + 0.0, SHAFT_EDGE_Z + 0.24);
      collar.add(sill);
      const sillCol = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.1, 0.6));
      sillCol.position.set(SHAFT.x, y0 - 0.03, SHAFT_EDGE_Z + 0.25);
      sillCol.updateMatrixWorld();
      staticPhysics.add(sillCol);
      for (const m of collar.children) (m as THREE.Mesh).castShadow = (m as THREE.Mesh).receiveShadow = true;
      g.add(collar);
      // guillotine gate (lifts up into the header)
      const gate = new THREE.Group();
      gate.position.set(SHAFT.x, y0, SHAFT_EDGE_Z - 0.06);
      const frame = [new THREE.Mesh(boxGeo(2.7, 0.08, 0.06), yellow), new THREE.Mesh(boxGeo(2.7, 0.08, 0.06), yellow), new THREE.Mesh(boxGeo(0.08, 2.3, 0.06), yellow), new THREE.Mesh(boxGeo(0.08, 2.3, 0.06), yellow)];
      frame[0].position.set(0, 0.12, 0);
      frame[1].position.set(0, 2.38, 0);
      frame[2].position.set(-1.31, 1.25, 0);
      frame[3].position.set(1.31, 1.25, 0);
      gate.add(...frame);
      for (let i = 1; i < 13; i++) {
        const bar = new THREE.Mesh(boxGeo(0.025, 2.2, 0.025), lib.get("galvanized"));
        bar.position.set(-1.31 + i * (2.62 / 13), 1.25, 0);
        gate.add(bar);
      }
      const mid = new THREE.Mesh(boxGeo(2.6, 0.05, 0.04), yellow);
      mid.position.set(0, 1.2, 0);
      gate.add(mid);
      g.add(gate);
      const gateBox: DynamicBox = { box: new THREE.Box3(new THREE.Vector3(SHAFT.x - 2.0, y0 - 0.1, SHAFT_EDGE_Z - 0.2), new THREE.Vector3(SHAFT.x + 2.0, y0 + 2.6, SHAFT_EDGE_Z + 0.05)), enabled: true };
      // call panel
      const panel = await kit.node("call_panel");
      panel.position.set(SHAFT.x + 2.0, y0 + 1.42, SHAFT_EDGE_Z + 0.2);
      g.add(panel);
      const scr = panel.getObjectByName("panel_screen") as THREE.Mesh | undefined;
      const pc = document.createElement("canvas");
      pc.width = 256;
      pc.height = 160;
      const pt = new THREE.CanvasTexture(pc);
      pt.colorSpace = THREE.SRGBColorSpace;
      scr?.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) paint(m.material as THREE.Material, pt, 1.4);
      });
      const buttons: THREE.MeshStandardMaterial[] = [];
      for (let b = 1; b <= 4; b++) {
        const bn = panel.getObjectByName(`btn_${b}`);
        if (!bn) continue;
        bn.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const mat = (m.material as THREE.MeshStandardMaterial).clone();
          mat.emissive = new THREE.Color(0.2, 1, 0.45);
          mat.emissiveIntensity = 0;
          m.material = mat;
          buttons[b - 1] = mat;
        });
      }
      panel.updateMatrixWorld(true);
      const panelPos = new THREE.Box3().setFromObject(panel).getCenter(new THREE.Vector3()).add(new THREE.Vector3(0, 0.05, 0.12));
      // level sign
      if (level !== 0) {
        const sign = await kit.node("sign_level");
        // hung right under the collar header
        sign.position.set(SHAFT.x - 1.15, y0 + 3.08, SHAFT_EDGE_Z + 0.24);
        g.add(sign);
        const face = sign.getObjectByName("face");
        face?.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) paint(m.material as THREE.Material, drawLevelSign(level), 0.06);
        });
      }
      el.stations.push({ level, gate, gateBox, open: level === 0 ? 1 : 0, panelCanvas: pc, panelTex: pt, buttons, panelPos });
    }
    el.applyGates();
    el.syncCage(0);
    return el;
  }

  station(level: MineLevel) {
    return this.stations[level];
  }

  panelPos(level: MineLevel) {
    return this.stations[level].panelPos;
  }

  rideTo(level: MineLevel): Promise<void> {
    this.queue = this.queue.then(() => this.ride(level));
    return this.queue;
  }

  private async ride(level: MineLevel) {
    if (level === this.level && !this.moving) {
      await this.setGates(true);
      return;
    }
    this.target = level;
    this.panelDirty = true;
    await this.setGates(false);
    const from = this.y, to = LEVEL_Y[level];
    const D = Math.abs(to - from);
    const dir = Math.sign(to - from);
    const aAvg = 1.9;
    let vp = Math.min(6.4, 4.8 + D / 40);
    let ta = vp / aAvg;
    if (D < vp * ta) {
      vp = Math.sqrt(aAvg * D);
      ta = vp / aAvg;
    }
    const tc = Math.max(0, (D - vp * ta) / vp);
    const T = 2 * ta + tc;
    const pos = this.cage.position;
    this.audio.play("elevator_start", { pos });
    this.loop = this.audio.loop("elevator", { pos, volume: 0.9 });
    this.moving = true;
    await this.tweens.run(T, (k) => {
      const t = k * T;
      let s: number;
      if (t < ta) s = (vp / 2) * (t - (ta / Math.PI) * Math.sin((Math.PI * t) / ta));
      else if (t < ta + tc) s = (vp * ta) / 2 + vp * (t - ta);
      else {
        const u = t - ta - tc;
        s = (vp * ta) / 2 + vp * tc + (vp / 2) * (u + (ta / Math.PI) * Math.sin((Math.PI * u) / ta));
      }
      const v = t < ta ? (vp * (1 - Math.cos((Math.PI * t) / ta))) / 2 : t < ta + tc ? vp : (vp * (1 + Math.cos((Math.PI * (t - ta - tc)) / ta))) / 2;
      this.sway = v / 6.4;
      this.loop?.setRate(0.8 + 0.4 * this.sway);
      this.loop?.setPos(this.cage.position);
      this.setY(from + dir * Math.min(s, D));
    });
    this.setY(to);
    this.moving = false;
    this.sway = 0;
    this.level = level;
    this.panelDirty = true;
    this.loop?.stop(0.35);
    this.loop = null;
    this.audio.play("elevator_stop", { pos: this.cage.position });
    this.bounceT = 0;
    await this.tweens.wait(0.35);
    await this.setGates(true);
  }

  private setY(y: number) {
    const dy = y - this.y;
    this.y = y;
    this.sheave.rotation.x += dy / 0.85;
  }

  /** open/close the cage gate + the gate of the station the cage is at */
  private async setGates(open: boolean) {
    const st = this.stations[this.level];
    const g0 = this.gateOpen, s0 = st.open;
    if (Math.abs(g0 - (open ? 1 : 0)) < 0.01 && Math.abs(s0 - (open ? 1 : 0)) < 0.01) return;
    this.audio.play("gate", { pos: this.cage.position });
    await this.tweens.run(0.85, (k) => {
      const e = ease.inOut(k);
      this.gateOpen = g0 + ((open ? 1 : 0) - g0) * e;
      st.open = s0 + ((open ? 1 : 0) - s0) * e;
      this.applyGates();
    });
  }

  private applyGates() {
    if (this.gate) this.gate.position.set(this.gateBase.x + this.gateOpen * 1.12, this.gateBase.y, this.gateBase.z);
    this.frontBox.enabled = this.gateOpen < 0.6;
    for (const s of this.stations) {
      s.gate.position.y = LEVEL_Y[s.level] + s.open * 2.45;
      s.gateBox.enabled = s.open < 0.6 || this.level !== s.level || this.moving;
    }
  }

  /** where the cage visually is (sway applied); physics boxes follow the floor height only */
  private syncCage(dt: number) {
    this.t += dt;
    let bounce = 0;
    if (this.bounceT >= 0) {
      this.bounceT += dt;
      bounce = 0.055 * Math.exp(-this.bounceT * 4.5) * Math.sin(this.bounceT * 15);
      if (this.bounceT > 1.6) this.bounceT = -1;
    }
    const sw = this.sway;
    const t = this.t;
    this.cage.position.set(
      SHAFT.x + (Math.sin(t * 1.7) * 0.022 + Math.sin(t * 5.3) * 0.007) * sw,
      this.y - CAGE_FLOOR + bounce + (sw > 0.05 ? (Math.random() - 0.5) * 0.006 * sw : 0),
      SHAFT.z + (Math.sin(t * 1.3 + 1) * 0.018 + Math.sin(t * 4.1) * 0.006) * sw,
    );
    this.cage.rotation.z = Math.sin(t * 1.1) * 0.006 * sw;
    this.cage.rotation.x = Math.sin(t * 0.9 + 2) * 0.005 * sw;
    this.floorY = this.y + bounce;
    const y = this.floorY;
    const h = CAGE.half;
    this.floorBox.box.min.set(SHAFT.x - h, y - 0.3, SHAFT.z - h);
    this.floorBox.box.max.set(SHAFT.x + h, y, SHAFT_EDGE_Z + 0.02);
    this.wallBoxes[0].box.set(new THREE.Vector3(SHAFT.x - h - 0.1, y, SHAFT.z - h), new THREE.Vector3(SHAFT.x - h + 0.02, y + 2.7, SHAFT.z + h));
    this.wallBoxes[1].box.set(new THREE.Vector3(SHAFT.x + h - 0.02, y, SHAFT.z - h), new THREE.Vector3(SHAFT.x + h + 0.1, y + 2.7, SHAFT.z + h));
    this.wallBoxes[2].box.set(new THREE.Vector3(SHAFT.x - h, y, SHAFT.z - h - 0.1), new THREE.Vector3(SHAFT.x + h, y + 2.7, SHAFT.z - h + 0.02));
    // the front: a fixed panel on the +X half, the sliding gate over the −X half (door x −1.12..0)
    this.frontBox.box.set(new THREE.Vector3(SHAFT.x - h, y, SHAFT.z + h - 0.02), new THREE.Vector3(SHAFT.x + 0.02, y + 2.7, SHAFT.z + h + 0.1));
    this.fixedFront.box.set(new THREE.Vector3(SHAFT.x + 0.02, y, SHAFT.z + h - 0.02), new THREE.Vector3(SHAFT.x + h, y + 2.7, SHAFT.z + h + 0.1));
    // ropes from the cage head to the sheave
    const topY = SHAFT.top - 1.0 - 0.85;
    for (const r of this.ropes) {
      const y0 = this.cage.position.y + CAGE.height + 0.25;
      r.position.y = y0;
      r.scale.y = Math.max(0.01, topY - y0);
    }
    this.cageLamp.pos.copy(this.cageLightLocal).applyMatrix4(this.cage.matrixWorld);
    this.innerPanel.set(SHAFT.x + h - 0.15, y + 1.3, SHAFT.z + 0.3);
  }

  floorY = LEVEL_Y[0];

  /**
   * True where a standing player (capsule radius 0.34) can actually be inside the cage: the walls' inner faces
   * sit at ±1.28, so capsule centres stay within ±0.94. Points closer to the walls than that would put a
   * capsule inside a wall box, which the physics resolves by lifting the player onto the cage roof.
   */
  isInCage(p: THREE.Vector3) {
    const lim = CAGE.half - 0.35;
    return Math.abs(p.x - SHAFT.x) < lim && Math.abs(p.z - SHAFT.z) < lim && p.y > this.floorY - 0.6 && p.y < this.floorY + 2.6;
  }

  update(dt: number, visibleLevel: MineLevel) {
    this.syncCage(dt);
    this.panelT -= dt;
    if (this.panelDirty || (this.moving && this.panelT <= 0)) {
      this.panelDirty = false;
      this.panelT = 0.25;
      const at = this.moving ? nearestLevel(this.y) : this.level;
      for (const s of this.stations) {
        if (s.level !== visibleLevel && !this.moving) continue;
        const g = s.panelCanvas.getContext("2d")!;
        drawPanel(g, s.panelCanvas.width, s.panelCanvas.height, s.level, at, this.moving, this.target, this.open);
        s.panelTex.needsUpdate = true;
        s.buttons.forEach((b, i) => {
          if (b) b.emissiveIntensity = this.moving && this.target === i + 1 ? 3 : this.open.includes((i + 1) as MineLevel) ? 0.4 : 0;
        });
      }
    }
  }
}

function nearestLevel(y: number): MineLevel {
  let best: MineLevel = 0, bd = 1e9;
  for (const l of LEVELS) {
    const d = Math.abs(LEVEL_Y[l] - y);
    if (d < bd) {
      bd = d;
      best = l;
    }
  }
  return best;
}

function hazardCanvas(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = "#151515";
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = "#e8b400";
  for (let x = -64; x < 320; x += 64) {
    g.beginPath();
    g.moveTo(x, 64);
    g.lineTo(x + 32, 64);
    g.lineTo(x + 64, 0);
    g.lineTo(x + 32, 0);
    g.closePath();
    g.fill();
  }
  return c;
}
