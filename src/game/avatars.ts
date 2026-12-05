// Other players, seen in third person. Each remote peer gets characters/miner.glb (skinned, shirt tinted from
// their profile colour) or, until that file exists, a tidy articulated placeholder miner with procedural
// animation. Poses come from presence at ~10 Hz and are rendered ~110 ms in the past so we can interpolate
// between real samples (short extrapolation when one is late, snap on teleports). Clips crossfade by anim
// state; the held tool sits at the `grip_r` empty under hand.R (GLTFLoader names it "handR"); a headlamp glow
// sprite faces the camera; the nearest one or two get a real spotlight in the mine; a nameplate (username,
// company, level badge) fades with distance.
//
//   const avatars = new AvatarManager(scene, ctx.assets);   // implements AvatarsLike (src/game/game.ts)
//   avatars.add(id, profile); avatars.setState(id, presenceState, t); avatars.update(dt, camera);
import * as THREE from "three";
/** tools a miner can carry (nobody mines by hand any more, so presence never sends one; kept for props) */
type ToolId = "pickaxe" | "steelpick" | "jackhammer" | "diamonddrill";
/** presence anims plus the old hand-mining ones the body can still play */
type BodyAnim = AnimState | "swing" | "drill";
import type { Assets } from "../core/types";
import type { AvatarsLike } from "./game";
import type { AnimState, PresenceProfile } from "./ports";

const MINER = "characters/miner.glb";
/** render this far behind the newest samples (ms): one 10 Hz gap + jitter */
const INTERP_MS = 110;
/** keep moving along the last velocity for at most this long when samples are late (ms) */
const EXTRAP_MS = 220;
/** a jump bigger than this between samples is a teleport (cage ride, portal): snap, don't slide */
const SNAP_M = 6;
/** authored speeds of the Walk / Run clips (m/s), for foot-sync time scaling */
const WALK_CLIP_SPEED = 1.55;
const RUN_CLIP_SPEED = 4.4;
const PLATE_W = 512;
const PLATE_H = 136;

const CLIP_FOR: Record<BodyAnim, string> = { idle: "Idle", walk: "Walk", run: "Run", swing: "Swing", drill: "Drill", sit: "Sit", operate: "Operate" };
const PROP_FOR: Partial<Record<ToolId, string>> = { pickaxe: "held_pickaxe", steelpick: "held_pickaxe", jackhammer: "held_jackhammer", diamonddrill: "held_jackhammer" };
const PROP_NODES = ["held_pickaxe", "held_jackhammer", "held_shovel"];
const ANIMS = new Set<BodyAnim>(["idle", "walk", "run", "swing", "drill", "sit", "operate"]);
const TOOLS = new Set<ToolId>(["pickaxe", "steelpick", "jackhammer", "diamonddrill"]);

interface Sample {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  anim: BodyAnim;
  tool: ToolId | null;
}

interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  anim: BodyAnim;
  tool: ToolId | null;
}

/** What both bodies (skinned + placeholder) offer the avatar. */
interface Body {
  root: THREE.Object3D;
  /** headlamp position marker (follows the head) */
  lamp: THREE.Object3D;
  setColor(css: string): void;
  setTool(tool: ToolId | null): void;
  /** speed = metres per second along the ground */
  setAnim(anim: BodyAnim, speed: number): void;
  emote(name: string): void;
  update(dt: number, pitch: number): void;
  dispose(): void;
}

const X_AXIS = new THREE.Vector3(1, 0, 0);
const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function cloneMat(src: THREE.Material): THREE.Material {
  const c = src.clone();
  // library materials may inject shader code (grime, triplanar): keep it on the copy
  c.onBeforeCompile = src.onBeforeCompile;
  c.customProgramCacheKey = src.customProgramCacheKey;
  return c;
}

function findNode(root: THREE.Object3D, name: string): THREE.Object3D | null {
  return root.getObjectByName(name) ?? root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name)) ?? null;
}

function isUnder(o: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let p = o.parent; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

/** "Armature|Walk", "walk", "Walk.001" → "walk" */
const clipKey = (n: string) => n.split("|").pop()!.replace(/\.\d+$/, "").trim().toLowerCase();

// ------------------------------------------------------------------ shared textures

let glowTex: THREE.Texture | null = null;
function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.12, "rgba(235,242,255,0.85)");
  grad.addColorStop(0.35, "rgba(190,210,255,0.22)");
  grad.addColorStop(1, "rgba(160,190,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function drawPlate(c: HTMLCanvasElement, p: PresenceProfile) {
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, PLATE_W, PLATE_H);
  const nameFont = "600 42px 'Barlow Condensed', 'Arial Narrow', 'Helvetica Neue', sans-serif";
  const subFont = "500 25px 'Barlow', 'Helvetica Neue', Arial, sans-serif";
  const sub = p.duel ? p.duel : p.guest ? "Guest · spectating" : p.company || (p.wallet ? p.wallet : "Prospector");
  g.font = nameFont;
  const nameW = Math.min(g.measureText(p.name).width, 330);
  g.font = subFont;
  const subW = Math.min(g.measureText(sub).width, 330);
  const badge = 78;
  const w = Math.min(PLATE_W - 8, badge + 22 + Math.max(nameW, subW) + 26);
  const x = (PLATE_W - w) / 2;
  const y = 14;
  const h = PLATE_H - 28;
  // panel
  roundRect(g, x, y, w, h, 16);
  g.fillStyle = "rgba(13,14,16,0.80)";
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = "rgba(255,255,255,0.10)";
  g.stroke();
  // level badge: a safety-yellow hexagon (grey for guests)
  const cx = x + 14 + badge / 2;
  const cy = y + h / 2;
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    const px = cx + Math.cos(a) * 34;
    const py = cy + Math.sin(a) * 34;
    if (i === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  }
  g.closePath();
  g.fillStyle = p.guest ? "#7d838b" : "#F2B705";
  g.fill();
  g.fillStyle = "#121314";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "700 34px 'Barlow Condensed', 'Arial Narrow', sans-serif";
  g.fillText(p.guest ? "G" : String(p.level || 1), cx, cy + 2);
  // name + company
  g.textAlign = "left";
  g.textBaseline = "alphabetic";
  const tx = x + badge + 22;
  g.font = nameFont;
  g.fillStyle = "#f1efe9";
  g.fillText(p.name, tx, y + 50, 330);
  g.font = subFont;
  g.fillStyle = p.guest ? "#9aa0a8" : "#c9c2b2";
  g.fillText(sub, tx, y + 84, 330);
}

// ------------------------------------------------------------------ placeholder body

const PH = (() => {
  let geo: Record<string, THREE.BufferGeometry> | null = null;
  return () => {
    if (geo) return geo;
    geo = {
      torso: new THREE.CapsuleGeometry(0.165, 0.36, 6, 14),
      vest: new THREE.CylinderGeometry(0.182, 0.176, 0.4, 16, 1, true),
      stripe: new THREE.CylinderGeometry(0.184, 0.184, 0.035, 16, 1, true),
      head: new THREE.SphereGeometry(0.105, 18, 14),
      helmet: new THREE.SphereGeometry(0.128, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      brim: new THREE.CylinderGeometry(0.16, 0.16, 0.014, 22),
      lamp: new THREE.CylinderGeometry(0.026, 0.03, 0.035, 12).rotateX(Math.PI / 2),
      upperArm: new THREE.CapsuleGeometry(0.052, 0.24, 4, 10).translate(0, -0.16, 0),
      foreArm: new THREE.CapsuleGeometry(0.046, 0.22, 4, 10).translate(0, -0.14, 0),
      hand: new THREE.SphereGeometry(0.048, 10, 8),
      thigh: new THREE.CapsuleGeometry(0.075, 0.34, 4, 10).translate(0, -0.22, 0),
      shin: new THREE.CapsuleGeometry(0.062, 0.32, 4, 10).translate(0, -0.21, 0),
      boot: new THREE.BoxGeometry(0.12, 0.09, 0.26).translate(0, -0.04, 0.045),
      handle: new THREE.CylinderGeometry(0.016, 0.018, 0.86, 8).translate(0, 0.25, 0),
      pickHead: new THREE.BoxGeometry(0.05, 0.05, 0.5).translate(0, 0.66, 0),
      hammerBody: new THREE.CylinderGeometry(0.055, 0.06, 0.55, 12).translate(0, -0.1, 0),
      hammerBar: new THREE.CylinderGeometry(0.018, 0.018, 0.42, 8).rotateZ(Math.PI / 2).translate(0, 0.2, 0),
      bit: new THREE.CylinderGeometry(0.014, 0.008, 0.3, 6).translate(0, -0.52, 0),
    };
    return geo;
  };
})();

class PlaceholderBody implements Body {
  root = new THREE.Group();
  lamp = new THREE.Object3D();
  private hips = new THREE.Group();
  private chest = new THREE.Group();
  private head = new THREE.Group();
  private arm: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private elbow: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private leg: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private knee: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private pick = new THREE.Group();
  private hammer = new THREE.Group();
  private shirt: THREE.MeshStandardMaterial;
  private mats: THREE.Material[] = [];
  private anim: BodyAnim = "idle";
  private speed = 0;
  private phase = Math.random() * 10;
  private t = Math.random() * 10;
  private waveT = 0;

  constructor() {
    const g = PH();
    const mat = (color: string, rough: number, metal = 0, emissive?: string) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
      if (emissive) {
        m.emissive.set(emissive);
        m.emissiveIntensity = 3;
      }
      this.mats.push(m);
      return m;
    };
    this.shirt = mat("#5c6f86", 0.85);
    const vest = mat("#f26b1d", 0.75);
    const tape = mat("#d9dde0", 0.3, 0.6);
    const skin = mat("#c69476", 0.6);
    const denim = mat("#33465e", 0.85);
    const boot = mat("#3d2a1d", 0.65);
    const helmet = mat("#f2c200", 0.35);
    const lampMat = mat("#dfe8ff", 0.3, 0, "#dfe8ff");
    const wood = mat("#8a6a45", 0.8);
    const steel = mat("#8c9196", 0.4, 1);
    const yellow = mat("#e8b400", 0.5);
    const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
      const o = new THREE.Mesh(geo, m);
      o.position.set(x, y, z);
      o.castShadow = true;
      o.receiveShadow = true;
      parent.add(o);
      return o;
    };
    this.root.add(this.hips);
    this.hips.position.y = 0.93;
    this.hips.add(this.chest);
    this.chest.position.y = 0.04;
    mesh(g.torso, this.shirt, this.chest, 0, 0.3, 0);
    mesh(g.vest, vest, this.chest, 0, 0.3, 0);
    mesh(g.stripe, tape, this.chest, 0, 0.26, 0);
    mesh(g.stripe, tape, this.chest, 0, 0.38, 0);
    this.chest.add(this.head);
    this.head.position.y = 0.62;
    mesh(g.head, skin, this.head, 0, 0.06, 0);
    mesh(g.helmet, helmet, this.head, 0, 0.1, 0);
    mesh(g.brim, helmet, this.head, 0, 0.105, 0.015);
    mesh(g.lamp, lampMat, this.head, 0, 0.16, 0.125);
    this.lamp.position.set(0, 0.16, 0.15);
    this.head.add(this.lamp);
    for (const s of [0, 1] as const) {
      const sx = s === 0 ? -1 : 1;
      const a = this.arm[s];
      a.position.set(0.22 * sx, 0.52, 0);
      this.chest.add(a);
      mesh(g.upperArm, this.shirt, a);
      const e = this.elbow[s];
      e.position.y = -0.32;
      a.add(e);
      mesh(g.foreArm, this.shirt, e);
      mesh(g.hand, skin, e, 0, -0.3, 0);
      const l = this.leg[s];
      l.position.set(0.1 * sx, 0, 0);
      this.hips.add(l);
      mesh(g.thigh, denim, l);
      const k = this.knee[s];
      k.position.y = -0.44;
      l.add(k);
      mesh(g.shin, denim, k);
      mesh(g.boot, boot, k, 0, -0.44, 0);
    }
    // tools in the right hand
    this.pick.position.set(0, -0.3, 0);
    this.pick.rotation.x = Math.PI / 2;
    mesh(g.handle, wood, this.pick);
    mesh(g.pickHead, steel, this.pick);
    this.hammer.position.set(0, -0.3, 0.08);
    mesh(g.hammerBody, yellow, this.hammer);
    mesh(g.hammerBar, steel, this.hammer);
    mesh(g.bit, steel, this.hammer);
    this.elbow[1].add(this.pick, this.hammer);
    this.pick.visible = this.hammer.visible = false;
  }

  setColor(css: string) {
    this.shirt.color.set(css);
  }

  setTool(tool: ToolId | null) {
    const prop = tool ? PROP_FOR[tool] : undefined;
    this.pick.visible = prop === "held_pickaxe";
    this.hammer.visible = prop === "held_jackhammer";
  }

  setAnim(anim: BodyAnim, speed: number) {
    this.anim = anim;
    this.speed = speed;
  }

  emote(name: string) {
    if (name === "wave" || name === "Wave") this.waveT = 2.2;
  }

  update(dt: number, pitch: number) {
    this.t += dt;
    this.waveT = Math.max(0, this.waveT - dt);
    const a = this.anim;
    const sp = this.speed;
    const moving = a === "walk" || a === "run";
    if (moving) this.phase += dt * (2.4 + sp * 1.9);
    const s = Math.sin(this.phase);
    const amp = a === "run" ? 0.8 : 0.5;
    const [la, ra] = this.arm;
    const [le, re] = this.elbow;
    const [ll, rl] = this.leg;
    const [lk, rk] = this.knee;
    // defaults: standing
    let hipsY = 0.93, lean = 0, armL = 0.08, armR = 0.08, elbowL = -0.15, elbowR = -0.15, legL = 0, legR = 0, kneeL = 0, kneeR = 0;
    let armLz = 0.08, armRz = -0.08;
    if (moving) {
      legL = -s * amp;
      legR = s * amp;
      kneeL = Math.max(0, -Math.cos(this.phase)) * amp * 1.2;
      kneeR = Math.max(0, Math.cos(this.phase)) * amp * 1.2;
      armL = s * amp * 0.85;
      armR = -s * amp * 0.85;
      elbowL = elbowR = a === "run" ? -1.2 : -0.35;
      hipsY = 0.93 - (a === "run" ? 0.05 : 0.02) + Math.abs(Math.cos(this.phase)) * (a === "run" ? 0.05 : 0.025);
      lean = a === "run" ? 0.16 : 0.04;
    } else if (a === "swing") {
      // a pick swing every 0.75 s: wind up overhead, strike down-forward
      const c = (this.t % 0.75) / 0.75;
      const up = c < 0.55 ? c / 0.55 : 1 - (c - 0.55) / 0.12;
      const k = clamp(up, 0, 1);
      armR = -2.7 * k - 0.6 * (1 - k);
      armL = -2.4 * k - 0.8 * (1 - k);
      elbowR = elbowL = -0.5 * k - 0.1;
      lean = 0.22 * (1 - k);
      legL = -0.25;
      legR = 0.15;
      kneeL = 0.2;
    } else if (a === "drill") {
      const j = Math.sin(this.t * 90) * 0.015;
      armR = -0.75 + j;
      armL = -0.7 - j;
      elbowR = elbowL = -0.9;
      lean = 0.25;
      hipsY = 0.9 + j;
      legL = -0.3;
      legR = 0.2;
      kneeL = kneeR = 0.25;
    } else if (a === "sit") {
      hipsY = 0.5;
      legL = legR = -1.5;
      kneeL = kneeR = 1.5;
      armL = armR = -0.5;
      elbowL = elbowR = -0.9;
    } else if (a === "operate") {
      const w = Math.sin(this.t * 1.7) * 0.08;
      armL = -0.85 + w;
      armR = -0.9 - w;
      elbowL = elbowR = -0.8;
      lean = 0.08;
    } else {
      // idle: breathe
      const b = Math.sin(this.t * 1.6);
      hipsY = 0.93 + b * 0.004;
      armL = 0.06 + b * 0.02;
      armR = 0.06 - b * 0.02;
    }
    if (this.waveT > 0) {
      armR = -2.9;
      armRz = -0.25 + Math.sin(this.t * 9) * 0.35;
      elbowR = -0.35;
    }
    const k = 1 - Math.pow(0.0005, dt);
    const ease = (o: THREE.Object3D, ax: "x" | "z", v: number) => (o.rotation[ax] += (v - o.rotation[ax]) * k);
    ease(la, "x", armL);
    ease(ra, "x", armR);
    ease(la, "z", armLz);
    ease(ra, "z", armRz);
    ease(le, "x", elbowL);
    ease(re, "x", elbowR);
    ease(ll, "x", legL);
    ease(rl, "x", legR);
    ease(lk, "x", kneeL);
    ease(rk, "x", kneeR);
    ease(this.chest, "x", lean);
    this.hips.position.y += (hipsY - this.hips.position.y) * k;
    this.head.rotation.x += (-pitch * 0.6 - this.head.rotation.x) * k;
  }

  dispose() {
    for (const m of this.mats) m.dispose();
  }
}

// ------------------------------------------------------------------ skinned body (characters/miner.glb)

interface Kit {
  clips: Map<string, THREE.AnimationClip>;
}

class SkinnedBody implements Body {
  root = new THREE.Group();
  lamp: THREE.Object3D;
  private mixer: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private current: THREE.AnimationAction | null = null;
  private currentKey = "";
  private props = new Map<string, THREE.Object3D>();
  private shirts: THREE.Material[] = [];
  private head: THREE.Object3D | null;
  private once: THREE.AnimationAction | null = null;
  private baseQ = new THREE.Quaternion();
  private tmpQ = new THREE.Quaternion();
  private pitched = false;

  constructor(model: THREE.Object3D, kit: Kit) {
    this.root.add(model);
    model.traverse((o) => {
      const sm = o as THREE.SkinnedMesh;
      if (sm.isSkinnedMesh) sm.frustumCulled = false; // skinned bounds don't follow the pose
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const swap = (mat: THREE.Material) => {
        if (!/^fabric_shirt/.test(mat.name)) return mat;
        const c = cloneMat(mat);
        this.shirts.push(c);
        return c;
      };
      m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
    });
    // held props live at the grip_r empty under hand.R
    const grip = findNode(model, "grip_r") ?? findNode(model, "hand.R");
    for (const n of PROP_NODES) {
      const p = findNode(model, n);
      if (!p) continue;
      if (grip && !isUnder(p, grip)) {
        grip.add(p);
        p.position.set(0, 0, 0);
        p.quaternion.identity();
      }
      p.visible = false;
      this.props.set(n, p);
    }
    this.lamp = findNode(model, "lamp") ?? (() => {
      const o = new THREE.Object3D();
      o.position.set(0, 1.74, 0.13);
      model.add(o);
      return o;
    })();
    this.head = findNode(model, "head") ?? findNode(model, "Head") ?? findNode(model, "neck");
    this.mixer = new THREE.AnimationMixer(model);
    for (const [k, clip] of kit.clips) this.actions.set(k, this.mixer.clipAction(clip));
    this.play("idle", 1, 0);
  }

  private play(key: string, timeScale: number, fade = 0.25) {
    const a = this.actions.get(key) ?? this.actions.get("idle");
    if (!a) return;
    a.setEffectiveTimeScale(timeScale);
    if (a === this.current) return;
    a.reset().setLoop(THREE.LoopRepeat, Infinity).setEffectiveWeight(1).fadeIn(fade).play();
    if (this.current && !this.once) this.current.fadeOut(fade);
    this.current = a;
    this.currentKey = key;
  }

  setColor(css: string) {
    for (const m of this.shirts) (m as THREE.MeshStandardMaterial).color?.set(css);
  }

  setTool(tool: ToolId | null) {
    const want = tool ? PROP_FOR[tool] : undefined;
    for (const [n, p] of this.props) p.visible = n === want;
  }

  setAnim(anim: BodyAnim, speed: number) {
    const key = CLIP_FOR[anim].toLowerCase();
    let ts = 1;
    if (anim === "walk") ts = clamp(speed / WALK_CLIP_SPEED, 0.6, 2.6);
    else if (anim === "run") ts = clamp(speed / RUN_CLIP_SPEED, 0.7, 1.8);
    if (key !== this.currentKey || anim === "walk" || anim === "run") this.play(key, ts);
  }

  emote(name: string) {
    const a = this.actions.get(clipKey(name));
    if (!a) return;
    this.once?.stop();
    this.once = a;
    a.reset().setLoop(THREE.LoopOnce, 1).setEffectiveWeight(1).fadeIn(0.2).play();
    a.clampWhenFinished = false;
    this.current?.fadeOut(0.2);
  }

  update(dt: number, pitch: number) {
    // undo last frame's look offset first: if no clip animates the head it would otherwise pile up
    if (this.head && this.pitched) this.head.quaternion.copy(this.baseQ);
    this.mixer.update(dt);
    if (this.once && !this.once.isRunning()) {
      this.once.fadeOut(0.25);
      this.once = null;
      this.current?.reset().fadeIn(0.25).play();
    }
    // look up / down on top of the clip
    if (this.head) {
      this.baseQ.copy(this.head.quaternion);
      this.tmpQ.setFromAxisAngle(X_AXIS, -pitch * 0.55);
      this.head.quaternion.multiply(this.tmpQ);
      this.pitched = true;
    }
  }

  dispose() {
    this.mixer.stopAllAction();
    for (const m of this.shirts) m.dispose();
  }
}

// ------------------------------------------------------------------ one remote player

class RemoteAvatar {
  readonly root = new THREE.Group();
  body: Body;
  profile: PresenceProfile;
  buf: Sample[] = [];
  pose: Pose | null = null;
  speed = 0;
  distance = Infinity;
  private plate: THREE.Sprite;
  private plateCanvas: HTMLCanvasElement;
  private plateTex: THREE.CanvasTexture;
  private glow: THREE.Sprite;
  private lastPos = new THREE.Vector3();
  private hasLast = false;
  private stillFor = 0;
  private tool: ToolId | null = null;
  private anim: BodyAnim = "idle";

  constructor(readonly id: string, profile: PresenceProfile) {
    this.profile = profile;
    this.body = new PlaceholderBody();
    this.root.add(this.body.root);
    this.root.visible = false; // until the first pose
    this.plateCanvas = document.createElement("canvas");
    this.plateCanvas.width = PLATE_W;
    this.plateCanvas.height = PLATE_H;
    drawPlate(this.plateCanvas, profile);
    this.plateTex = new THREE.CanvasTexture(this.plateCanvas);
    this.plateTex.colorSpace = THREE.SRGBColorSpace;
    this.plateTex.anisotropy = 4;
    this.plate = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.plateTex, transparent: true, depthWrite: false, color: new THREE.Color(0.82, 0.82, 0.82) }));
    this.plate.center.set(0.5, 0);
    this.plate.position.y = 2.06;
    this.plate.renderOrder = 10;
    this.root.add(this.plate);
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: new THREE.Color(1.45, 1.5, 1.62) }));
    this.glow.scale.setScalar(0.42);
    this.glow.renderOrder = 9;
    this.body.lamp.add(this.glow);
    this.body.setColor(profile.color);
  }

  setProfile(p: PresenceProfile) {
    const old = this.profile;
    this.profile = p;
    if (old.color !== p.color) this.body.setColor(p.color);
    if (old.name !== p.name || old.company !== p.company || old.level !== p.level || old.guest !== p.guest || old.wallet !== p.wallet || old.duel !== p.duel) this.redrawPlate();
  }

  redrawPlate() {
    drawPlate(this.plateCanvas, this.profile);
    this.plateTex.needsUpdate = true;
  }

  /** swap the placeholder for the real skinned miner */
  setBody(b: Body) {
    this.glow.removeFromParent();
    this.body.root.removeFromParent();
    this.body.dispose();
    this.body = b;
    this.root.add(b.root);
    b.lamp.add(this.glow);
    b.setColor(this.profile.color);
    b.setTool(this.tool);
    b.setAnim(this.anim, this.speed);
  }

  push(s: Sample) {
    const b = this.buf;
    if (b.length && s.t <= b[b.length - 1].t) {
      // out of order or duplicate time: insert in place
      let i = b.length - 1;
      while (i >= 0 && b[i].t > s.t) i--;
      if (i >= 0 && b[i].t === s.t) b[i] = s;
      else b.splice(i + 1, 0, s);
    } else b.push(s);
    if (b.length > 40) b.splice(0, b.length - 40);
  }

  /** interpolated pose at local time rt (ms) */
  sample(rt: number): Pose | null {
    const b = this.buf;
    if (!b.length) return null;
    // drop what we're well past (keep two for velocity)
    while (b.length > 2 && b[1].t < rt - 1000) b.shift();
    if (rt <= b[0].t) return { ...b[0] };
    for (let i = 0; i < b.length - 1; i++) {
      const s0 = b[i], s1 = b[i + 1];
      if (rt >= s0.t && rt < s1.t) {
        const jump = Math.hypot(s1.x - s0.x, s1.y - s0.y, s1.z - s0.z);
        const a = jump > SNAP_M ? (rt - s0.t > (s1.t - s0.t) / 2 ? 1 : 0) : (rt - s0.t) / Math.max(1, s1.t - s0.t);
        const near = a < 0.5 ? s0 : s1;
        return {
          x: s0.x + (s1.x - s0.x) * a,
          y: s0.y + (s1.y - s0.y) * a,
          z: s0.z + (s1.z - s0.z) * a,
          yaw: lerpAngle(s0.yaw, s1.yaw, a),
          pitch: s0.pitch + (s1.pitch - s0.pitch) * a,
          anim: near.anim,
          tool: near.tool,
        };
      }
    }
    // past the newest sample: extrapolate a little, then hold
    const last = b[b.length - 1];
    const prev = b.length > 1 ? b[b.length - 2] : null;
    const over = Math.min(rt - last.t, EXTRAP_MS);
    if (prev && last.t > prev.t && over > 0 && last.anim !== "sit") {
      const k = over / (last.t - prev.t);
      if (Math.hypot(last.x - prev.x, last.z - prev.z) < SNAP_M) {
        return { ...last, x: last.x + (last.x - prev.x) * k, y: last.y + (last.y - prev.y) * Math.min(k, 1), z: last.z + (last.z - prev.z) * k };
      }
    }
    return { ...last };
  }

  update(dt: number, rt: number, camPos: THREE.Vector3, inMine: boolean) {
    const p = this.sample(rt);
    if (!p) return;
    this.pose = p;
    this.root.visible = true;
    this.root.position.set(p.x, p.y, p.z);
    this.root.rotation.y = p.yaw + Math.PI; // camera yaw → object yaw (model front is +Z)
    // ground speed from the rendered motion (smoothed): drives walk/run foot sync
    const pos = this.root.position;
    if (this.hasLast && dt > 0) {
      const v = Math.hypot(pos.x - this.lastPos.x, pos.z - this.lastPos.z) / dt;
      this.speed += (Math.min(v, 12) - this.speed) * Math.min(1, dt * 8);
    }
    this.lastPos.copy(pos);
    this.hasLast = true;
    let anim = p.anim;
    if ((anim === "walk" || anim === "run") && this.speed < 0.25) {
      this.stillFor += dt;
      if (this.stillFor > 0.18) anim = "idle";
    } else this.stillFor = 0;
    if (anim !== this.anim || anim === "walk" || anim === "run") this.body.setAnim(anim, this.speed);
    this.anim = anim;
    if (p.tool !== this.tool) {
      this.tool = p.tool;
      this.body.setTool(p.tool);
    }
    this.distance = pos.distanceTo(camPos);
    if (this.distance < 140) this.body.update(dt, p.pitch);
    // nameplate: readable size, fades out with distance
    const near = inMine ? 9 : 14, far = inMine ? 22 : 34;
    const op = clamp((far - this.distance) / (far - near), 0, 1);
    const pm = this.plate.material as THREE.SpriteMaterial;
    pm.opacity = op;
    this.plate.visible = op > 0.01;
    const s = 1.05 * clamp(this.distance / 9, 1, 2.2);
    this.plate.scale.set(s, s * (PLATE_H / PLATE_W), 1);
    // headlamp glare: strong when they look at you
    const yaw = p.yaw, pitch = p.pitch;
    const fx = -Math.sin(yaw) * Math.cos(pitch), fy = Math.sin(pitch), fz = -Math.cos(yaw) * Math.cos(pitch);
    const lw = this.body.lamp.getWorldPosition(tmpV);
    const dx = camPos.x - lw.x, dy = camPos.y - lw.y, dz = camPos.z - lw.z;
    const dl = Math.hypot(dx, dy, dz) || 1;
    const facing = Math.max(0, (fx * dx + fy * dy + fz * dz) / dl);
    const gm = this.glow.material as THREE.SpriteMaterial;
    const f = Math.pow(facing, 3);
    gm.opacity = (inMine ? 0.1 + 0.9 * f : 0.04 + 0.26 * f) * clamp(1.4 - this.distance / 60, 0, 1);
    this.glow.scale.setScalar((inMine ? 0.14 + 0.24 * f : 0.1 + 0.08 * f) * clamp(this.distance / 8, 1, 4));
    this.glow.visible = gm.opacity > 0.01;
  }

  dispose() {
    this.root.removeFromParent();
    this.body.dispose();
    this.plateTex.dispose();
    (this.plate.material as THREE.Material).dispose();
    (this.glow.material as THREE.Material).dispose();
  }
}

const tmpV = new THREE.Vector3();
const camPos = new THREE.Vector3();

// ------------------------------------------------------------------ manager

const DEFAULT_PROFILE: PresenceProfile = { name: "Miner", company: "", level: 1, guest: false, color: "#5c6f86", wallet: "" };

export class AvatarManager implements AvatarsLike {
  readonly avatars = new Map<string, RemoteAvatar>();
  /** number of real spotlights handed to the nearest avatars in the mine */
  maxLamps = 2;
  private inMine = false;
  private kit: Kit | null = null;
  private spots: THREE.SpotLight[] = [];
  private disposed = false;
  private group = new THREE.Group();

  constructor(private scene: THREE.Scene, private assets: Assets) {
    this.group.name = "remote-players";
    scene.add(this.group);
    void this.loadKit();
    // the UI fonts may land after the first nameplates were drawn
    document.fonts?.ready.then(() => {
      if (!this.disposed) for (const a of this.avatars.values()) a.redrawPlate();
    }).catch(() => {});
  }

  private async loadKit() {
    let clips: THREE.AnimationClip[];
    try {
      await this.assets.glb(MINER);
      clips = await this.assets.clips(MINER);
    } catch {
      return; // no miner.glb yet: placeholders stay
    }
    if (this.disposed) return;
    const map = new Map<string, THREE.AnimationClip>();
    for (const c of clips) map.set(clipKey(c.name), c);
    this.kit = { clips: map };
    for (const a of this.avatars.values()) void this.upgrade(a);
  }

  private async upgrade(a: RemoteAvatar) {
    if (!this.kit) return;
    const model = await this.assets.model(MINER);
    if (this.disposed || this.avatars.get(a.id) !== a || model.userData.placeholder) return;
    a.setBody(new SkinnedBody(model, this.kit));
  }

  get count(): number {
    return this.avatars.size;
  }

  add(id: string, profile: PresenceProfile): void {
    const existing = this.avatars.get(id);
    if (existing) {
      existing.setProfile(profile);
      return;
    }
    const a = new RemoteAvatar(id, { ...DEFAULT_PROFILE, ...profile });
    this.avatars.set(id, a);
    this.group.add(a.root);
    if (this.kit) void this.upgrade(a);
  }

  setProfile(id: string, profile: PresenceProfile): void {
    const a = this.avatars.get(id);
    if (a) a.setProfile({ ...DEFAULT_PROFILE, ...profile });
    else this.add(id, profile);
  }

  /**
   * A pose from presence: { pos: [x,y,z] (feet), yaw (camera yaw), pitch, anim, tool, t? }. `state.t` (local
   * performance.now() ms, jitter-corrected by Presence) wins; otherwise the sample is stamped on arrival. The
   * `t` argument is accepted for the AvatarsLike contract (callers pass their own game clock).
   */
  setState(id: string, state: unknown, t?: number): void {
    const s = parseState(state);
    if (!s) return;
    void t;
    if (!this.avatars.has(id)) this.add(id, DEFAULT_PROFILE);
    this.avatars.get(id)!.push(s);
  }

  /** play an emote (e.g. "wave") on a remote avatar */
  emote(id: string, name: string): void {
    this.avatars.get(id)?.body.emote(name);
  }

  remove(id: string): void {
    const a = this.avatars.get(id);
    if (!a) return;
    a.dispose();
    this.avatars.delete(id);
  }

  setInMine(inMine: boolean): void {
    this.inMine = inMine;
    if (inMine && !this.spots.length) {
      for (let i = 0; i < this.maxLamps; i++) {
        const s = new THREE.SpotLight(0xe4ecff, 0, 26, 0.42, 0.6, 2);
        s.castShadow = false;
        this.group.add(s, s.target);
        this.spots.push(s);
      }
    }
    for (const s of this.spots) s.visible = inMine;
  }

  /** move every avatar into another scene (world switch without a new manager) */
  setScene(scene: THREE.Scene): void {
    this.scene.remove(this.group);
    this.scene = scene;
    scene.add(this.group);
  }

  update(dt: number, camera: THREE.Camera): void {
    const rt = performance.now() - INTERP_MS;
    camera.getWorldPosition(camPos);
    for (const a of this.avatars.values()) a.update(dt, rt, camPos, this.inMine);
    if (this.inMine && this.spots.length) {
      const near = [...this.avatars.values()].filter((a) => a.pose && a.distance < 40).sort((a, b) => a.distance - b.distance);
      this.spots.forEach((s, i) => {
        const a = near[i];
        if (!a || !a.pose) {
          s.intensity = 0;
          return;
        }
        a.body.lamp.getWorldPosition(s.position);
        const { yaw, pitch } = a.pose;
        s.target.position.set(
          s.position.x - Math.sin(yaw) * Math.cos(pitch) * 5,
          s.position.y + Math.sin(pitch) * 5 - 0.6,
          s.position.z - Math.cos(yaw) * Math.cos(pitch) * 5,
        );
        s.target.updateMatrixWorld();
        s.intensity = 38 * clamp(1.3 - a.distance / 40, 0, 1);
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const a of this.avatars.values()) a.dispose();
    this.avatars.clear();
    for (const s of this.spots) s.dispose();
    this.spots = [];
    this.group.removeFromParent();
  }
}

function parseState(v: unknown): Sample | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  let x: unknown, y: unknown, z: unknown;
  if (Array.isArray(o.pos)) [x, y, z] = o.pos as unknown[];
  else if (o.pos && typeof o.pos === "object") ({ x, y, z } = o.pos as Record<string, unknown>);
  else ({ x, y, z } = o);
  const yaw = o.yaw, pitch = o.pitch ?? 0;
  if (![x, y, z, yaw, pitch].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const anim = ANIMS.has(o.anim as BodyAnim) ? (o.anim as BodyAnim) : "idle";
  const tool = TOOLS.has(o.tool as ToolId) ? (o.tool as ToolId) : null;
  const t = typeof o.t === "number" && Number.isFinite(o.t) ? o.t : performance.now();
  return { t, x: x as number, y: y as number, z: z as number, yaw: yaw as number, pitch: clamp(pitch as number, -1.6, 1.6), anim, tool };
}
