// Where GoldRush Downs gets shown: the Saloon projector (rendered into a texture while it's near and in view,
// 15–30 fps) and the Races app (rendered with the game's own renderer into a corner of the canvas each frame,
// then copied onto the app's canvas before the world is drawn over it: one WebGL context, shared textures).
// The stage is built the first time anyone looks. The sound (sound.ts) plays whenever the race is heard: the app is
// open, or you're within earshot of the projector (looking at it or not).
import * as THREE from "three";
import type { AudioEngine } from "../core/types";
import { raceFeed } from "../ui/race";
import { paintBroadcast } from "./overlay";
import { RaceSound, type RaceSoundMode } from "./sound";
import { RaceStage, type StageDeps } from "./stage";

/** the projector is heard from this close (m), and stops being heard past HEAR_OFF */
const HEAR_ON = 75;
const HEAR_OFF = 85;

const SERIF = '"MLSerif", "DejaVu Serif", Georgia, serif';
const COND = '"Barlow Condensed", "Arial Narrow", sans-serif';

/** what's on before the stage is ready */
export function paintTuningIn(g: CanvasRenderingContext2D, w: number, h: number) {
  const u = w / 1280;
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, "#2b1b12");
  sky.addColorStop(1, "#140d08");
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "#f2b705";
  g.font = `700 ${64 * u}px ${SERIF}`;
  g.fillText("GOLDRUSH DOWNS", w / 2, h / 2 - 20 * u);
  g.fillStyle = "rgba(244,234,210,.75)";
  g.font = `600 ${26 * u}px ${COND}`;
  g.fillText("TUNING IN…", w / 2, h / 2 + 40 * u);
}

class RaceView {
  private deps: (StageDeps & { gl: THREE.WebGLRenderer; audio?: AudioEngine }) | null = null;
  private sound: RaceSound | null = null;
  private speaker = new THREE.Vector3();
  private refresh: () => void = () => {};
  private stage: RaceStage | null = null;
  private loading = false;
  private proj: { mesh: THREE.Mesh; rt: THREE.WebGLRenderTarget; ov: HTMLCanvasElement; og: CanvasRenderingContext2D; tex: THREE.CanvasTexture } | null = null;
  private app: { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D } | null = null;
  private last = 0;
  private lastKick = 0;
  private frustum = new THREE.Frustum();
  private m4 = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  private v = new THREE.Vector3();
  private buf = new THREE.Vector2();

  init(d: StageDeps & { gl: THREE.WebGLRenderer; audio?: AudioEngine }) {
    this.deps = d;
    if (d.audio && !this.sound) this.sound = new RaceSound(d.audio);
  }

  /** called when the board is stale at a race start (the reveal is due) */
  onStale(fn: () => void) {
    this.refresh = fn;
  }

  /** the projector's picture mesh (its material's map is swapped to the race once the stage is up) */
  attachProjector(mesh: THREE.Mesh) {
    const low = this.deps?.quality.level === "low";
    const w = low ? 768 : 1024, h = low ? 432 : 576;
    const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    const ov = document.createElement("canvas");
    ov.width = w;
    ov.height = h;
    const og = ov.getContext("2d")!;
    const tex = new THREE.CanvasTexture(ov);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    this.proj = { mesh, rt, ov, og, tex };
    // until the stage is ready the screen shows the station card
    paintTuningIn(og, w, h);
    tex.needsUpdate = true;
    const mat = mesh.material as THREE.MeshBasicMaterial;
    mat.map = tex;
    mat.needsUpdate = true;
  }

  attachApp(canvas: HTMLCanvasElement) {
    this.app = { canvas, g: canvas.getContext("2d")! };
    paintTuningIn(this.app.g, canvas.width, canvas.height);
  }

  detachApp(canvas: HTMLCanvasElement) {
    if (this.app?.canvas === canvas) this.app = null;
  }

  private ensure() {
    if (this.stage || this.loading || !this.deps) return;
    this.loading = true;
    RaceStage.create(this.deps)
      .then((s) => {
        this.stage = s;
        if (this.proj) {
          const mat = this.proj.mesh.material as THREE.MeshBasicMaterial;
          mat.map = this.proj.rt.texture;
          mat.needsUpdate = true;
        }
      })
      .catch((e) => {
        console.warn("[race] couldn't build GoldRush Downs", e);
        this.loading = false;
      });
  }

  private projectorFps(camera: THREE.Camera, scene: THREE.Scene): number {
    const p = this.proj;
    if (!p) return 0;
    camera.updateMatrixWorld();
    let root: THREE.Object3D = p.mesh;
    while (root.parent) root = root.parent;
    if (root !== scene) return 0;
    const dist = p.mesh.getWorldPosition(this.v).distanceTo(camera.position);
    if (dist > 90) return 0;
    if (!p.mesh.geometry.boundingSphere) p.mesh.geometry.computeBoundingSphere();
    this.sphere.copy(p.mesh.geometry.boundingSphere!).applyMatrix4(p.mesh.matrixWorld);
    this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    if (!this.frustum.intersectsSphere(this.sphere)) return 0;
    return dist < 35 ? 30 : 15;
  }

  /** the race's sound: in the app, near the projector (whether you look at it or not), or off */
  private hear(app: boolean, camera: THREE.Camera, scene: THREE.Scene) {
    const s = this.sound;
    if (!s) return;
    let mode: RaceSoundMode = "off";
    const p = this.proj;
    if (app) mode = "app";
    else if (p) {
      let root: THREE.Object3D = p.mesh;
      while (root.parent) root = root.parent;
      if (root === scene) {
        p.mesh.getWorldPosition(this.speaker);
        const dist = this.speaker.distanceTo(camera.position);
        if (dist < (s.active === "screen" ? HEAR_OFF : HEAR_ON)) mode = "screen";
      }
    }
    s.setMode(mode, mode === "screen" ? this.speaker : null);
    if (mode === "off") return;
    const now = Date.now() + raceFeed.offset;
    s.update(raceFeed.board, now, (id) => raceFeed.bets?.find((b) => b.race === id)?.horse ?? null);
    // heard but not drawn (facing away): still ask for the reveal when a race starts
    const b = raceFeed.board, t = performance.now();
    if (b && now >= b.next.startAt && t - this.lastKick > 1500) {
      this.lastKick = t;
      this.refresh();
    }
  }

  /** once per game frame, before the world is rendered */
  frame(camera: THREE.Camera, scene: THREE.Scene) {
    const d = this.deps;
    if (!d) return;
    const app = this.app && this.app.canvas.isConnected && this.app.canvas.getClientRects().length ? this.app : null;
    this.hear(!!app, camera, scene);
    const projFps = app ? 0 : this.projectorFps(camera, scene);
    if (!app && !projFps) return;
    this.ensure();
    const stage = this.stage;
    if (!stage) return;
    const t = performance.now();
    if (!app && t - this.last < 1000 / projFps - 2) return;
    const dt = this.last ? Math.min(0.1, (t - this.last) / 1000) : 0;
    this.last = t;
    const now = Date.now() + raceFeed.offset;
    const info = stage.update(raceFeed.board, now, raceFeed.myHorse, dt);
    // a race just started and we don't have its reveal yet: ask now, not at the next 10 s poll
    const b = raceFeed.board;
    if (b && now >= b.next.startAt && t - this.lastKick > 1500) {
      this.lastKick = t;
      this.refresh();
    }
    const gl = d.gl;
    if (app) {
      gl.getDrawingBufferSize(this.buf);
      const r = app.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      let W = Math.max(64, Math.round(r.width * dpr)), H = Math.max(36, Math.round(r.height * dpr));
      const k = Math.min(1, this.buf.x / W, this.buf.y / H);
      W = Math.floor(W * k);
      H = Math.floor(H * k);
      if (app.canvas.width !== W || app.canvas.height !== H) {
        app.canvas.width = W;
        app.canvas.height = H;
      }
      stage.render(gl, { target: null, x: 0, y: this.buf.y - H, w: W, h: H, overlay: null });
      app.g.drawImage(gl.domElement, 0, 0, W, H, 0, 0, W, H);
      paintBroadcast(app.g, W, H, info);
      return;
    }
    const p = this.proj!;
    p.og.clearRect(0, 0, p.ov.width, p.ov.height);
    paintBroadcast(p.og, p.ov.width, p.ov.height, info);
    p.tex.needsUpdate = true;
    stage.render(gl, { target: p.rt, x: 0, y: 0, w: p.rt.width, h: p.rt.height, overlay: p.tex });
  }
}

export const raceView = new RaceView();
