// Everything in the mine that's painted with a canvas: the per-face LED status boards, the wall map of
// your mine, level signs, stencilled "UNSHORED" boards, the cage call-panel screens and floating payouts.
import * as THREE from "three";
import { CYCLE_MS, DEPTH_DEFS, GAME, MACHINES, MICRO, yieldAt, type Depth, type MachineId } from "../../../shared/catalog";
import type { MineView } from "../../../shared/types";
import { FONT_COND, FONT_MONO, FONT_STENCIL, boxGeo } from "./kit";

const YELLOW = "#F2B705";

export function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

function grime(g: CanvasRenderingContext2D, w: number, h: number, amt = 0.08, seed = 1) {
  let s = seed * 9301 + 49297;
  const r = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < 160; i++) {
    g.fillStyle = `rgba(20,16,12,${r() * amt})`;
    const x = r() * w, y = r() * h, rr = 4 + r() * 40;
    g.beginPath();
    g.ellipse(x, y, rr, rr * (0.3 + r()), r() * 3, 0, Math.PI * 2);
    g.fill();
  }
}

/** a face's LED status board on a post (machine, yield, live cycle bar, state) */
/** height of the face status board's screen centre */
export const BOARD_Y = 1.42;

export class StatusBoard {
  readonly mesh: THREE.Group;
  private c: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private mat: THREE.MeshStandardMaterial;
  private last = "";

  constructor(lib: { get(n: string): THREE.Material }, readonly depth: Depth, readonly face: number) {
    [this.c, this.g] = canvas(512, 288);
    this.tex = new THREE.CanvasTexture(this.c);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    this.mat = new THREE.MeshStandardMaterial({ map: this.tex, emissiveMap: this.tex, emissive: new THREE.Color(1, 1, 1), emissiveIntensity: 0.9, roughness: 0.55, name: "label_status" });
    this.mesh = new THREE.Group();
    // at eye level, and under the drift's air duct / cable hooks (it used to stand 2.05 m up, through the duct)
    const frame = new THREE.Mesh(boxGeo(1.16, 0.7, 0.07), lib.get("steel_dark"));
    frame.position.y = BOARD_Y;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.06, 0.6), this.mat);
    screen.position.set(0, BOARD_Y, 0.037);
    const post = new THREE.Mesh(boxGeo(0.08, BOARD_Y + 0.3, 0.08), lib.get("paint_yellow"));
    post.position.set(0, (BOARD_Y + 0.3) / 2, -0.06);
    const foot = new THREE.Mesh(boxGeo(0.4, 0.05, 0.4), lib.get("steel_dark"));
    foot.position.set(0, 0.025, -0.06);
    for (const m of [frame, post, foot]) m.castShadow = m.receiveShadow = true;
    this.mesh.add(frame, screen, post, foot);
  }

  /** state: "running" | "nogas" | "empty" | "unshored"; progress 0..1 */
  draw(machine: MachineId | null, state: "running" | "nogas" | "empty" | "unshored", progress: number, power: number) {
    const pct = Math.floor(progress * 200);
    const key = `${machine}|${state}|${pct}|${power > 0.5 ? 1 : 0}`;
    if (key === this.last) return;
    this.last = key;
    const g = this.g, W = 512, H = 288;
    g.fillStyle = "#07090a";
    g.fillRect(0, 0, W, H);
    // header strip
    g.fillStyle = state === "running" ? YELLOW : state === "nogas" ? "#b3261e" : "#3c4146";
    g.fillRect(0, 0, W, 54);
    g.fillStyle = state === "running" ? "#111" : "#f4f1e8";
    g.font = `36px ${FONT_STENCIL}`;
    g.textBaseline = "middle";
    g.fillText(`FACE ${this.face + 1}`, 18, 29);
    g.textAlign = "right";
    g.font = `600 26px ${FONT_COND}`;
    g.fillText(DEPTH_DEFS[this.depth].name.toUpperCase(), W - 18, 29);
    g.textAlign = "left";
    const def = machine ? MACHINES[machine] : null;
    g.fillStyle = "#e9e6dd";
    g.font = `700 40px ${FONT_COND}`;
    g.fillText(def ? def.name : state === "unshored" ? "UNSHORED" : "EMPTY", 18, 92);
    g.font = `500 24px ${FONT_COND}`;
    g.fillStyle = "#9aa0a6";
    g.fillText(def ? `${def.maker} ${def.model}` : state === "unshored" ? "Shore this face to install a machine" : "Ready for a machine", 18, 128);
    if (def) {
      // what it mines HERE: the base yield times this level's richness
      const mult = DEPTH_DEFS[this.depth].mult;
      g.fillStyle = YELLOW;
      g.font = `700 30px ${FONT_MONO}`;
      g.fillText(`${fmtLode(yieldAt(def.id, this.depth))} $${GAME.ticker} / 5 min`, 18, 168);
      if (mult > 1) {
        const tw = g.measureText(`${fmtLode(yieldAt(def.id, this.depth))} $${GAME.ticker} / 5 min`).width;
        g.fillStyle = "#ffd76a";
        g.font = `700 26px ${FONT_COND}`;
        g.fillText(`(×${mult})`, 18 + tw + 12, 168);
      }
      // cycle bar
      const x = 18, y = 196, w = W - 36, h = 26;
      g.fillStyle = "#1b1f22";
      g.fillRect(x, y, w, h);
      g.fillStyle = state === "running" ? "#38d16a" : "#5b2420";
      g.fillRect(x + 3, y + 3, (w - 6) * Math.max(0, Math.min(1, progress)), h - 6);
      for (let i = 1; i < 10; i++) {
        g.fillStyle = "rgba(0,0,0,0.5)";
        g.fillRect(x + (w * i) / 10, y + 3, 2, h - 6);
      }
      const left = Math.max(0, CYCLE_MS * (1 - progress));
      g.fillStyle = "#c9cdd1";
      g.font = `600 24px ${FONT_MONO}`;
      g.fillText(state === "running" ? `next in ${fmtTime(left)}` : "cycle paused", x, 250);
    }
    // status pill
    const label = state === "running" ? "RUNNING" : state === "nogas" ? "NO GAS" : state === "empty" ? "READY FOR A MACHINE" : "UNSHORED";
    g.font = `700 24px ${FONT_COND}`;
    const tw = g.measureText(label).width + 28;
    const px = W - tw - 18, py = 236;
    g.fillStyle = state === "running" ? "#1f7a3a" : state === "nogas" ? "#b3261e" : state === "empty" ? "#7a5d05" : "#3c4146";
    g.fillRect(px, py, tw, 34);
    g.fillStyle = "#fff";
    g.fillText(label, px + 14, py + 18);
    // scanlines
    g.fillStyle = "rgba(0,0,0,0.18)";
    for (let yy = 0; yy < H; yy += 3) g.fillRect(0, yy, W, 1);
    this.tex.needsUpdate = true;
    this.mat.emissiveIntensity = state === "nogas" ? 0.55 : 0.4 + 0.6 * power;
  }

  dispose() {
    this.tex.dispose();
    this.mat.dispose();
  }
}

export function fmtLode(micro: number): string {
  const v = micro / MICRO;
  return v >= 10 ? v.toFixed(v % 1 ? 1 : 0) : v.toFixed(2).replace(/\.?0+$/, (m) => (m.includes(".") ? (m === ".00" ? "" : m) : m));
}

function fmtTime(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** paint a texture onto a kit sign_face / emit_screen material */
export function paint(mat: THREE.Material, tex: THREE.Texture, emissive = 0) {
  // kit faces use the glTF UV convention (uv 0,0 = top-left seen from the front)
  tex.flipY = false;
  tex.needsUpdate = true;
  const m = mat as THREE.MeshStandardMaterial;
  m.map = tex;
  m.color?.set(0xffffff);
  if (emissive > 0) {
    m.emissiveMap = tex;
    m.emissive?.set(0xffffff);
    m.emissiveIntensity = emissive;
  }
  m.needsUpdate = true;
}

/** the wall map in the control room: a section through YOUR mine */
export function drawMineMap(view: MineView): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 704);
  const W = 1024, H = 704;
  g.fillStyle = "#e9e0c8";
  g.fillRect(0, 0, W, H);
  grime(g, W, H, 0.09, 3);
  g.strokeStyle = "rgba(60,50,30,0.15)";
  g.lineWidth = 1;
  for (let x = 0; x < W; x += 32) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, H);
    g.stroke();
  }
  for (let y = 0; y < H; y += 32) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(W, y);
    g.stroke();
  }
  g.fillStyle = "#1d1b17";
  g.font = `56px ${FONT_STENCIL}`;
  g.fillText((view.owner.company || GAME.name).toUpperCase(), 40, 80);
  g.font = `600 26px ${FONT_COND}`;
  g.fillStyle = "#4a443a";
  g.fillText(`MINE SECTION · CLAIM #${view.owner.plotId} · OWNER ${view.owner.username}`, 42, 118);
  // surface line + adit
  const sx = 210;
  g.strokeStyle = "#3d7a3a";
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(40, 168);
  g.lineTo(W - 40, 168);
  g.stroke();
  g.strokeStyle = "#1d1b17";
  g.lineWidth = 10;
  g.beginPath();
  g.moveTo(sx, 210);
  g.lineTo(W - 120, 210);
  g.stroke();
  g.font = `600 22px ${FONT_COND}`;
  g.fillStyle = "#1d1b17";
  g.fillText("ADIT · CONTROL ROOM", sx + 30, 200);
  g.fillStyle = "#b3261e";
  g.beginPath();
  g.arc(sx + 120, 210, 12, 0, Math.PI * 2);
  g.fill();
  g.font = `700 20px ${FONT_COND}`;
  g.fillText("YOU ARE HERE", sx + 140, 240);
  // the shaft
  g.strokeStyle = "#1d1b17";
  g.lineWidth = 16;
  g.beginPath();
  g.moveTo(sx, 200);
  g.lineTo(sx, 660);
  g.stroke();
  const ys: Record<Depth, number> = { 1: 300, 2: 410, 3: 520, 4: 630 };
  for (const d of [1, 2, 3, 4] as Depth[]) {
    const dd = DEPTH_DEFS[d];
    const open = view.depthsOpen.includes(d);
    const y = ys[d];
    g.strokeStyle = open ? "#1d1b17" : "rgba(29,27,23,0.35)";
    g.setLineDash(open ? [] : [14, 10]);
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(sx, y);
    g.lineTo(W - 220, y);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = open ? "#1d1b17" : "rgba(29,27,23,0.5)";
    g.font = `700 26px ${FONT_COND}`;
    g.textAlign = "right";
    g.fillText(`L${d}  ${dd.depthLabel}`, sx - 22, y + 9);
    g.textAlign = "left";
    g.fillText(dd.name.toUpperCase(), W - 205, y - 4);
    g.font = `500 20px ${FONT_COND}`;
    g.fillText(open ? `GOLD ×${dd.mult} · OPEN` : `GOLD ×${dd.mult} · LOCKED`, W - 205, y + 22);
    const faces = view.faces[d] ?? [];
    for (let f = 0; f < 4; f++) {
      const fx = sx + 110 + f * 130;
      const st = faces[f];
      const up = f % 2 === 0;
      g.strokeStyle = open ? "#1d1b17" : "rgba(29,27,23,0.35)";
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(fx, y);
      g.lineTo(fx, y + (up ? -34 : 34));
      g.stroke();
      g.fillStyle = !open ? "rgba(29,27,23,0.15)" : st?.machine ? "#F2B705" : st?.shored ? "#9a8a64" : "#d6ccb0";
      g.fillRect(fx - 24, y + (up ? -60 : 34), 48, 26);
      g.strokeRect(fx - 24, y + (up ? -60 : 34), 48, 26);
      g.fillStyle = "#1d1b17";
      g.font = `700 16px ${FONT_COND}`;
      g.textAlign = "center";
      g.fillText(st?.machine ? MACHINES[st.machine].name.split(" ")[0].toUpperCase().slice(0, 6) : `F${f + 1}`, fx, y + (up ? -42 : 52));
      g.textAlign = "left";
    }
  }
  g.fillStyle = view.powered ? "#1f7a3a" : "#b3261e";
  g.font = `700 28px ${FONT_COND}`;
  g.fillText(view.powered ? "POWER ON" : "POWER OFF · NO GAS", 42, H - 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** "LEVEL 2 · QUARTZ DRIFT · GOLD ×2" */
export function drawLevelSign(level: number): THREE.CanvasTexture {
  const [c, g] = canvas(768, 296);
  g.fillStyle = YELLOW;
  g.fillRect(0, 0, 768, 296);
  grime(g, 768, 296, 0.12, level + 5);
  g.fillStyle = "#111";
  g.fillRect(16, 16, 736, 264);
  g.fillStyle = YELLOW;
  g.fillRect(28, 28, 712, 240);
  g.fillStyle = "#111";
  g.textBaseline = "middle";
  if (level === 0) {
    g.font = `96px ${FONT_STENCIL}`;
    g.fillText("COLLAR", 52, 118);
    g.font = `700 52px ${FONT_COND}`;
    g.fillText("CONTROL ROOM · ADIT", 56, 210);
  } else {
    const d = DEPTH_DEFS[level as Depth];
    g.font = `100px ${FONT_STENCIL}`;
    g.fillText(`LEVEL ${level}`, 52, 112);
    // the richness badge: black plate, yellow text, top right
    g.font = `700 54px ${FONT_COND}`;
    const badge = `GOLD ×${d.mult}`;
    const bw = g.measureText(badge).width + 36;
    g.fillStyle = "#111";
    g.fillRect(716 - bw, 58, bw, 74);
    g.fillStyle = YELLOW;
    g.fillText(badge, 716 - bw + 18, 97);
    g.fillStyle = "#111";
    g.font = `700 50px ${FONT_COND}`;
    g.fillText(`${d.name.toUpperCase()} · ${d.depthLabel}`, 56, 210);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** small stencilled board for raw faces: "FACE 2 · UNSHORED" */
export function stencilBoard(lib: { get(n: string): THREE.Material }, text: string, sub: string): THREE.Group {
  const [c, g] = canvas(512, 256);
  g.fillStyle = "#c9b48a";
  g.fillRect(0, 0, 512, 256);
  grime(g, 512, 256, 0.18, text.length);
  g.fillStyle = "#1b1a17";
  g.font = `64px ${FONT_STENCIL}`;
  g.textAlign = "center";
  g.fillText(text, 256, 110);
  g.font = `700 38px ${FONT_COND}`;
  g.fillStyle = "#8a1d16";
  g.fillText(sub, 256, 188);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const grp = new THREE.Group();
  const board = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.45), new THREE.MeshStandardMaterial({ map: t, roughness: 0.85, name: "label_stencil" }));
  board.position.set(0, 1.25, 0.03);
  const back = new THREE.Mesh(boxGeo(0.94, 0.49, 0.04), lib.get("wood_planks"));
  back.position.set(0, 1.25, 0);
  const stake = new THREE.Mesh(boxGeo(0.07, 1.3, 0.07), lib.get("wood_timber"));
  stake.position.set(0, 0.65, -0.05);
  for (const m of [board, back, stake]) m.castShadow = m.receiveShadow = true;
  grp.add(board, back, stake);
  return grp;
}

/** the cage call-panel screen */
export function drawPanel(g: CanvasRenderingContext2D, w: number, h: number, here: number, cageAt: number, moving: boolean, target: number, open: number[]) {
  g.fillStyle = "#03110c";
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#3dff9a";
  g.font = `700 ${Math.round(h * 0.34)}px ${FONT_MONO}`;
  g.textBaseline = "middle";
  const arrow = moving ? (target > cageAt ? "▼" : "▲") : "■";
  g.fillText(`CAGE ${cageAt === 0 ? "C" : `L${cageAt}`} ${arrow}`, w * 0.06, h * 0.3);
  g.font = `600 ${Math.round(h * 0.2)}px ${FONT_MONO}`;
  g.fillStyle = "#1fbf6e";
  g.fillText(here === cageAt && !moving ? "AT THIS LEVEL" : moving ? `TO ${target === 0 ? "COLLAR" : `L${target}`}` : "PRESS TO CALL", w * 0.06, h * 0.66);
  g.fillStyle = "#1fbf6e";
  let x = w * 0.06;
  for (let l = 1; l <= 4; l++) {
    g.fillStyle = open.includes(l) ? "#1fbf6e" : "#5a2a22";
    g.fillText(open.includes(l) ? `${l}` : `${l}🔒`.slice(0, 2), x, h * 0.88);
    x += w * 0.2;
  }
}

/** floating "+2.50 $RUSH" sprite */
export function floatText(text: string): THREE.Sprite {
  const [c, g] = canvas(512, 128);
  g.font = `800 76px ${FONT_COND}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.lineWidth = 10;
  g.strokeStyle = "rgba(20,12,0,0.85)";
  g.strokeText(text, 256, 66);
  const grd = g.createLinearGradient(0, 20, 0, 110);
  grd.addColorStop(0, "#fff2b0");
  grd.addColorStop(0.5, "#ffd23a");
  grd.addColorStop(1, "#e09a00");
  g.fillStyle = grd;
  g.fillText(text, 256, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, fog: false });
  m.color.setScalar(2.2);
  const s = new THREE.Sprite(m);
  s.scale.set(1.6, 0.4, 1);
  s.renderOrder = 20;
  return s;
}
