// Hand-painted signs and boards, drawn on canvases and mapped onto the models' sign_face meshes.
// Company signs: cream boards with oxblood slab-serif lettering, a sign-painter's shade, plank seams and
// weathering. Plaques, FOR SALE signs, the gas station's price board (7-segment digits), the monument's
// leaderboard and the waypoint label.
import "@fontsource/saira-stencil-one/400.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/800.css";
import * as THREE from "three";
import { CLAIM_PRICE, GAME } from "../../../shared/catalog";
import type { LeaderRow } from "../../../shared/types";
import type { GasBoard } from "../../core/types";
import serifUrl from "./fonts/DejaVuSerif-Bold.ttf?url";
import { mulberry32 } from "./noise";

const SERIF = '"MLSerif", "DejaVu Serif", Georgia, "Times New Roman", serif';
const STENCIL = '"Saira Stencil One", "Impact", sans-serif';
const COND = '"Barlow Condensed", "Arial Narrow", sans-serif';

let fontsReady: Promise<void> | null = null;
export function loadFonts(): Promise<void> {
  fontsReady ??= (async () => {
    try {
      const ff = new FontFace("MLSerif", `url(${serifUrl})`, { weight: "700" });
      await ff.load();
      document.fonts.add(ff);
    } catch (e) {
      console.warn("[surface] sign serif font failed to load", e);
    }
    await Promise.all([
      document.fonts.load(`400 64px ${STENCIL}`),
      document.fonts.load(`800 64px ${COND}`),
      document.fonts.load(`600 64px ${COND}`),
    ]).catch(() => undefined);
  })();
  return fontsReady;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

export function canvasTexture(c: HTMLCanvasElement, anisotropy = 8): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false; // glTF UVs
  t.anisotropy = anisotropy;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

/** fit text into a width: shrink the font (down to `min`), then condense horizontally */
function fitText(ctx: CanvasRenderingContext2D, text: string, font: (px: number) => string, size: number, min: number, maxW: number): { px: number; sx: number } {
  let px = size;
  ctx.font = font(px);
  let w = ctx.measureText(text).width;
  while (w > maxW && px > min) {
    px -= 2;
    ctx.font = font(px);
    w = ctx.measureText(text).width;
  }
  return { px, sx: w > maxW ? maxW / w : 1 };
}

function drawShadedText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, sx: number, fill: string, shade: string, off: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, 1);
  ctx.fillStyle = shade;
  ctx.fillText(text, off, off);
  ctx.fillStyle = fill;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

/** painted planks: base paint, seams, grain showing through, chipped paint, grime toward the edges */
function paintBoard(ctx: CanvasRenderingContext2D, w: number, h: number, planks: number, paint: string, seed: number, wear = 1) {
  const rnd = mulberry32(seed);
  ctx.fillStyle = paint;
  ctx.fillRect(0, 0, w, h);
  // wood grain through thin paint
  for (let i = 0; i < 140 * wear; i++) {
    const y = rnd() * h;
    ctx.strokeStyle = `rgba(90, 64, 40, ${0.03 + rnd() * 0.06})`;
    ctx.lineWidth = 1 + rnd() * 2.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= w; x += 64) ctx.lineTo(x, y + Math.sin(x * 0.01 + i) * 2.5 + (rnd() - 0.5) * 2);
    ctx.stroke();
  }
  // seams
  const ph = h / planks;
  for (let p = 1; p < planks; p++) {
    const y = Math.round(p * ph);
    ctx.fillStyle = "rgba(40, 28, 18, 0.55)";
    ctx.fillRect(0, y - 2, w, 3);
    ctx.fillStyle = "rgba(255, 245, 225, 0.18)";
    ctx.fillRect(0, y + 1, w, 1);
  }
  // nails
  for (let p = 0; p < planks; p++) {
    for (const nx of [w * 0.025, w * 0.975]) {
      const ny = p * ph + ph / 2;
      ctx.fillStyle = "rgba(60, 40, 28, 0.8)";
      ctx.beginPath();
      ctx.arc(nx, ny, Math.max(2, h * 0.012), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(120, 60, 30, 0.25)";
      ctx.fillRect(nx - 1, ny, 3, ph * 0.3 * rnd());
    }
  }
}

function weather(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number, amount = 1) {
  const rnd = mulberry32(seed + 7);
  // chipped paint: small irregular flecks of bare grey wood
  for (let i = 0; i < 260 * amount; i++) {
    const x = rnd() * w, y = rnd() * h;
    const r = (0.6 + rnd() * 2.6) * (h / 300);
    ctx.fillStyle = rnd() < 0.5 ? "rgba(150, 128, 98, 0.75)" : "rgba(110, 88, 64, 0.6)";
    ctx.beginPath();
    ctx.ellipse(x, y, r * (1 + rnd() * 2), r, rnd() * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  // grime: darker toward the bottom and the edges, rain streaks from the top
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "rgba(40, 30, 20, 0.16)");
  g.addColorStop(0.25, "rgba(40, 30, 20, 0)");
  g.addColorStop(0.75, "rgba(40, 30, 20, 0.02)");
  g.addColorStop(1, "rgba(40, 30, 20, 0.28)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 28 * amount; i++) {
    const x = rnd() * w;
    const len = h * (0.15 + rnd() * 0.5);
    const sg = ctx.createLinearGradient(0, 0, 0, len);
    sg.addColorStop(0, "rgba(60, 45, 30, 0.12)");
    sg.addColorStop(1, "rgba(60, 45, 30, 0)");
    ctx.fillStyle = sg;
    ctx.fillRect(x, 0, 2 + rnd() * 5, len);
  }
  const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.62);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(30, 20, 10, 0.3)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** split a long name into two balanced lines at a space */
function splitLines(text: string): [string, string] | null {
  const words = text.split(/\s+/);
  if (words.length < 2) return null;
  let best: [string, string] | null = null, bestD = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" "), b = words.slice(i).join(" ");
    const d = Math.abs(a.length - b.length);
    if (d < bestD) {
      bestD = d;
      best = [a, b];
    }
  }
  return best;
}

// ------------------------------------------------------------------ company sign (4.72 × 1.345 m)

export function paintCompanySign(company: string, w = 1024): HTMLCanvasElement {
  const h = Math.round(w / 3.51);
  const [c, ctx] = canvas(w, h);
  const seed = hashStr(company);
  paintBoard(ctx, w, h, 5, "#e8dcbf", seed);
  // border: oxblood rule + fine inner line
  const red = "#7a1c13";
  ctx.strokeStyle = red;
  ctx.lineWidth = h * 0.028;
  const m = h * 0.07;
  ctx.strokeRect(m, m, w - m * 2, h - m * 2);
  ctx.lineWidth = h * 0.008;
  const m2 = m + h * 0.045;
  ctx.strokeRect(m2, m2, w - m2 * 2, h - m2 * 2);
  // corner diamonds
  ctx.fillStyle = red;
  for (const [x, y] of [[m, m], [w - m, m], [m, h - m], [w - m, h - m]]) {
    ctx.beginPath();
    ctx.moveTo(x, y - h * 0.05);
    ctx.lineTo(x + h * 0.05, y);
    ctx.lineTo(x, y + h * 0.05);
    ctx.lineTo(x - h * 0.05, y);
    ctx.fill();
  }
  const name = company.trim().toUpperCase() || "UNNAMED MINING CO.";
  const inner = w - m2 * 2 - h * 0.28;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const font = (px: number) => `700 ${px}px ${SERIF}`;
  const one = fitText(ctx, name, font, Math.round(h * 0.42), Math.round(h * 0.26), inner);
  const lines = one.sx < 0.82 ? splitLines(name) : null;
  if (lines) {
    const a = fitText(ctx, lines[0], font, Math.round(h * 0.3), Math.round(h * 0.18), inner);
    const b = fitText(ctx, lines[1], font, Math.round(h * 0.3), Math.round(h * 0.18), inner);
    const px = Math.min(a.px, b.px);
    ctx.font = font(px);
    drawShadedText(ctx, lines[0], w / 2, h * 0.36, a.px === px ? a.sx : Math.min(1, inner / ctx.measureText(lines[0]).width), red, "rgba(20, 12, 8, 0.85)", px * 0.05);
    drawShadedText(ctx, lines[1], w / 2, h * 0.67, b.px === px ? b.sx : Math.min(1, inner / ctx.measureText(lines[1]).width), red, "rgba(20, 12, 8, 0.85)", px * 0.05);
  } else {
    ctx.font = font(one.px);
    drawShadedText(ctx, name, w / 2, h * 0.53, one.sx, red, "rgba(20, 12, 8, 0.85)", one.px * 0.05);
  }
  // small flourishes either side of the rule
  ctx.fillStyle = "rgba(30, 20, 14, 0.9)";
  ctx.font = `700 ${Math.round(h * 0.07)}px ${SERIF}`;
  ctx.fillText("· EST. 2026 ·", w / 2, h - m2 - h * 0.045);
  weather(ctx, w, h, seed, 1);
  return c;
}

// ------------------------------------------------------------------ plaque (2.21 × 0.45 m)

export function paintPlaque(username: string, level: number, w = 512): HTMLCanvasElement {
  const h = Math.round(w / 4.91);
  const [c, ctx] = canvas(w, h);
  const seed = hashStr(username) + 3;
  paintBoard(ctx, w, h, 2, "#2c2b26", seed, 0.6);
  ctx.strokeStyle = "rgba(214, 190, 140, 0.8)";
  ctx.lineWidth = h * 0.04;
  ctx.strokeRect(h * 0.09, h * 0.09, w - h * 0.18, h - h * 0.18);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const text = `${(username || "PROSPECTOR").toUpperCase()}   ·   LVL ${Math.max(1, Math.round(level))}`;
  const f = fitText(ctx, text, (px) => `800 ${px}px ${COND}`, Math.round(h * 0.56), Math.round(h * 0.34), w * 0.86);
  ctx.font = `800 ${f.px}px ${COND}`;
  drawShadedText(ctx, text, w / 2, h * 0.53, f.sx, "#efe2c4", "rgba(0,0,0,0.6)", f.px * 0.04);
  weather(ctx, w, h, seed, 0.5);
  return c;
}

// ------------------------------------------------------------------ FOR SALE (1.30 × 0.79 m)

export function paintForSale(plotId: number, w = 512): HTMLCanvasElement {
  const h = Math.round(w / 1.646);
  const [c, ctx] = canvas(w, h);
  const seed = 900 + plotId * 13;
  paintBoard(ctx, w, h, 3, "#ebe3cf", seed);
  const red = "#9b1f16";
  ctx.strokeStyle = red;
  ctx.lineWidth = h * 0.022;
  ctx.strokeRect(h * 0.05, h * 0.05, w - h * 0.1, h - h * 0.1);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${Math.round(h * 0.25)}px ${SERIF}`;
  const fs = fitText(ctx, "FOR SALE", (px) => `700 ${px}px ${SERIF}`, Math.round(h * 0.27), Math.round(h * 0.18), w * 0.84);
  ctx.font = `700 ${fs.px}px ${SERIF}`;
  drawShadedText(ctx, "FOR SALE", w / 2, h * 0.4, fs.sx, red, "rgba(20,10,6,0.8)", fs.px * 0.05);
  ctx.font = `800 ${Math.round(h * 0.15)}px ${COND}`;
  ctx.fillStyle = "#1d1a16";
  ctx.fillText(`CLAIM No. ${plotId}`, w / 2, h * 0.18);
  // price ribbon
  ctx.fillStyle = "#1d1a16";
  const price = `$${(CLAIM_PRICE / 100).toLocaleString("en-US")}`;
  ctx.font = `800 ${Math.round(h * 0.2)}px ${COND}`;
  ctx.fillText(price, w / 2, h * 0.64);
  ctx.font = `600 ${Math.round(h * 0.085)}px ${COND}`;
  ctx.fillStyle = "#3b332a";
  ctx.fillText("INQUIRE AT THE LAND OFFICE", w / 2, h * 0.83);
  weather(ctx, w, h, seed, 0.8);
  return c;
}

// ------------------------------------------------------------------ gas price board

const SEG: Record<string, string> = {
  "0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc", "5": "afgcd", "6": "afgedc", "7": "abc", "8": "abcdefg", "9": "abcdfg", "-": "g", " ": "",
};

/** a 7-segment digit, lit segments glowing, unlit ones faintly visible */
function sevenSeg(ctx: CanvasRenderingContext2D, ch: string, x: number, y: number, w: number, h: number, on: string, off: string) {
  const t = w * 0.17; // segment thickness
  const lit = SEG[ch] ?? "";
  const seg = (id: string, ax: number, ay: number, horizontal: boolean, len: number) => {
    ctx.fillStyle = lit.includes(id) ? on : off;
    ctx.beginPath();
    if (horizontal) {
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax + t / 2, ay - t / 2);
      ctx.lineTo(ax + len - t / 2, ay - t / 2);
      ctx.lineTo(ax + len, ay);
      ctx.lineTo(ax + len - t / 2, ay + t / 2);
      ctx.lineTo(ax + t / 2, ay + t / 2);
    } else {
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax + t / 2, ay + t / 2);
      ctx.lineTo(ax + t / 2, ay + len - t / 2);
      ctx.lineTo(ax, ay + len);
      ctx.lineTo(ax - t / 2, ay + len - t / 2);
      ctx.lineTo(ax - t / 2, ay + t / 2);
    }
    ctx.closePath();
    ctx.fill();
  };
  const g = t * 0.18;
  const hh = h / 2;
  // slight italic like real price signs
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, 0, -0.08, 1, h * 0.04, 0);
  seg("a", g, 0, true, w - 2 * g);
  seg("g", g, hh, true, w - 2 * g);
  seg("d", g, h, true, w - 2 * g);
  seg("f", 0, g, false, hh - 2 * g);
  seg("b", w, g, false, hh - 2 * g);
  seg("e", 0, hh + g, false, hh - 2 * g);
  seg("c", w, hh + g, false, hh - 2 * g);
  ctx.restore();
}

/** a gas price for the LED digits: at most ~6 characters ("1000", "2.5", "12.5K", "3M") */
function ledPrice(v: number): string {
  const trim = (x: string) => (x.includes(".") ? x.replace(/\.?0+$/, "") : x);
  if (v >= 1e9) return `${trim((v / 1e9).toFixed(1))}B`;
  if (v >= 1e6) return `${trim((v / 1e6).toFixed(1))}M`;
  if (v >= 1e5) return `${trim((v / 1e3).toFixed(0))}K`;
  if (v >= 100) return `${Math.round(v)}`;
  return trim(v.toFixed(v >= 10 ? 1 : v >= 1 ? 2 : 4));
}

/**
 * The gas station's price board (the pylon already carries a red GAS header above it). `aspect` = height / width
 * of the face (the real one is 3.2 × 2.4 m). Big amber 7-segment price per gallon, then what you pay with + the tank.
 */
export function paintGasBoard(g: GasBoard, aspect: number, w = 2048): HTMLCanvasElement {
  const h = Math.max(256, Math.round(w * aspect));
  const [c, ctx] = canvas(w, h);
  // black enamel panel with a thin cream border
  ctx.fillStyle = "#0c0e0f";
  ctx.fillRect(0, 0, w, h);
  const pad = Math.round(h * 0.035);
  ctx.strokeStyle = "#e9e1cf";
  ctx.lineWidth = pad * 0.45;
  ctx.strokeRect(pad * 0.6, pad * 0.6, w - pad * 1.2, h - pad * 1.2);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const sym = g.symbol ? `$${g.symbol}` : "GAS TOKENS";
  // label
  const labH = h * 0.12;
  ctx.fillStyle = "#e9e3d6";
  const label = `PRICE PER GALLON · ${sym}`;
  const lab = fitText(ctx, label, (px) => `800 ${px}px ${COND}`, Math.round(labH * 0.62), Math.round(labH * 0.4), w * 0.86);
  ctx.font = `800 ${lab.px}px ${COND}`;
  ctx.save();
  ctx.translate(w / 2, pad + labH * 0.6);
  ctx.scale(lab.sx, 1);
  ctx.fillText(label, 0, 0);
  ctx.restore();
  // big LED digits (letters K/M/B are drawn as text), then "/GAL"
  const chars = ledPrice(g.tokensPerGallon).split("");
  const on = "#ffb21a", off = "rgba(255, 178, 26, 0.06)";
  const ledTop = pad + labH * 1.15;
  const ledH = h * 0.47;
  let dh = ledH * 0.86;
  const unit = "/GAL";
  const width = (d: number) => {
    const dw = d * 0.5, gap = dw * 0.3;
    let t = 0;
    for (const ch of chars) t += ch === "." ? gap * 0.6 : dw + gap;
    ctx.font = `800 ${Math.round(d * 0.42)}px ${COND}`;
    return t + gap * 0.4 + ctx.measureText(unit).width;
  };
  while (width(dh) > w * 0.86 && dh > 10) dh *= 0.94;
  const dw = dh * 0.5, gap = dw * 0.3;
  let x = (w - width(dh)) / 2;
  const y = ledTop + (ledH - dh) / 2;
  ctx.shadowColor = "rgba(255, 160, 20, 0.9)";
  ctx.shadowBlur = dw * 0.16;
  for (const ch of chars) {
    if (ch === ".") {
      ctx.fillStyle = on;
      ctx.beginPath();
      ctx.arc(x - gap * 0.35, y + dh * 0.97, dw * 0.09, 0, Math.PI * 2);
      ctx.fill();
      x += gap * 0.6;
      continue;
    }
    if (/[0-9]/.test(ch)) sevenSeg(ctx, ch, x, y, dw, dh, on, off);
    else {
      ctx.fillStyle = on;
      ctx.font = `800 ${Math.round(dh * 0.9)}px ${COND}`;
      ctx.textAlign = "left";
      ctx.fillText(ch, x, y + dh * 0.53);
    }
    x += dw + gap;
  }
  ctx.fillStyle = on;
  ctx.font = `800 ${Math.round(dh * 0.42)}px ${COND}`;
  ctx.textAlign = "left";
  ctx.fillText(unit, x + gap * 0.4, y + dh * 0.78);
  ctx.shadowBlur = 0;
  ctx.textAlign = "center";
  // rows
  const rowsTop = ledTop + ledH + h * 0.02;
  const rowH = (h - rowsTop - pad * 1.4) / 2;
  const row = (yy: number, label: string, value: string, col: string) => {
    ctx.fillStyle = "#1a1d1f";
    ctx.fillRect(pad * 1.6, yy + rowH * 0.06, w - pad * 3.2, rowH * 0.88);
    ctx.textAlign = "left";
    ctx.fillStyle = "#cfc8b8";
    ctx.font = `700 ${Math.round(rowH * 0.42)}px ${COND}`;
    ctx.fillText(label, pad * 2.6, yy + rowH * 0.52);
    ctx.textAlign = "right";
    ctx.fillStyle = col;
    const f = fitText(ctx, value, (px) => `800 ${px}px ${COND}`, Math.round(rowH * 0.72), Math.round(rowH * 0.36), w * 0.55);
    ctx.font = `800 ${f.px}px ${COND}`;
    ctx.save();
    ctx.translate(w - pad * 2.6, yy + rowH * 0.53);
    ctx.scale(f.sx, 1);
    ctx.fillText(value, 0, 0);
    ctx.restore();
    ctx.textAlign = "center";
  };
  if (g.launched) {
    row(rowsTop, "PAY WITH", sym, "#f4efe4");
    row(rowsTop + rowH, "TANK", `${g.tankMax} GAL MAX`, "#f2b705");
  } else {
    ctx.fillStyle = "#1a1d1f";
    ctx.fillRect(pad * 1.6, rowsTop + rowH * 0.06, w - pad * 3.2, rowH * 1.88);
    ctx.fillStyle = "#f2b705";
    const f = fitText(ctx, "GAS COIN LAUNCHING SOON", (px) => `400 ${px}px ${STENCIL}`, Math.round(rowH * 0.82), Math.round(rowH * 0.4), w * 0.84);
    ctx.font = `400 ${f.px}px ${STENCIL}`;
    ctx.save();
    ctx.translate(w / 2, rowsTop + rowH * 0.78);
    ctx.scale(f.sx, 1);
    ctx.fillText("GAS COIN LAUNCHING SOON", 0, 0);
    ctx.restore();
    ctx.fillStyle = "#cfc8b8";
    ctx.font = `700 ${Math.round(rowH * 0.34)}px ${COND}`;
    ctx.fillText(`BUY GAS BY THE GALLON · ${g.tankMax} GAL TANK`, w / 2, rowsTop + rowH * 1.5);
  }
  return c;
}

// ------------------------------------------------------------------ leaderboard

export function paintLeaderboard(rows: LeaderRow[], aspect: number, w = 2048): HTMLCanvasElement {
  const h = Math.max(512, Math.round(w * aspect));
  const [c, ctx] = canvas(w, h);
  // black slate with a bronze frame
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#1a1c1c");
  bg.addColorStop(1, "#101212");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  const rnd = mulberry32(77);
  for (let i = 0; i < 2500; i++) {
    ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.025})`;
    ctx.fillRect(rnd() * w, rnd() * h, 2, 2);
  }
  const pad = w * 0.035;
  ctx.strokeStyle = "#9c7a3c";
  ctx.lineWidth = pad * 0.35;
  ctx.strokeRect(pad * 0.6, pad * 0.6, w - pad * 1.2, h - pad * 1.2);
  ctx.strokeStyle = "rgba(220, 180, 100, 0.5)";
  ctx.lineWidth = pad * 0.06;
  ctx.strokeRect(pad * 1.05, pad * 1.05, w - pad * 2.1, h - pad * 2.1);
  const gold = (y0: number, y1: number) => {
    const gg = ctx.createLinearGradient(0, y0, 0, y1);
    gg.addColorStop(0, "#fbe7a1");
    gg.addColorStop(0.45, "#d7a94a");
    gg.addColorStop(0.55, "#b8862c");
    gg.addColorStop(1, "#f0cf78");
    return gg;
  };
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const titleH = h * 0.13;
  ctx.font = `700 ${Math.round(titleH * 0.62)}px ${SERIF}`;
  ctx.fillStyle = "rgba(0,0,0,0.7)";
  ctx.fillText("TOP PRODUCERS", w / 2 + 4, pad * 1.6 + titleH * 0.5 + 4);
  ctx.fillStyle = gold(pad * 1.6, pad * 1.6 + titleH);
  ctx.fillText("TOP PRODUCERS", w / 2, pad * 1.6 + titleH * 0.5);
  ctx.font = `600 ${Math.round(titleH * 0.24)}px ${COND}`;
  ctx.fillStyle = "#cdb98a";
  ctx.fillText(`${GAME.place.toUpperCase()}  ·  $${GAME.ticker} MINED`, w / 2, pad * 1.6 + titleH * 1.02);
  const top = pad * 1.6 + titleH * 1.32;
  const rowH = (h - top - pad * 1.6) / 10;
  const list = rows.slice(0, 10);
  for (let i = 0; i < 10; i++) {
    const r = list[i];
    const y = top + rowH * (i + 0.5);
    if (i % 2 === 0) {
      ctx.fillStyle = "rgba(255, 230, 170, 0.035)";
      ctx.fillRect(pad * 1.4, y - rowH / 2, w - pad * 2.8, rowH);
    }
    ctx.textAlign = "left";
    ctx.fillStyle = i < 3 ? gold(y - rowH * 0.4, y + rowH * 0.4) : "#d9c9a3";
    ctx.font = `800 ${Math.round(rowH * 0.58)}px ${COND}`;
    ctx.fillText(`${i + 1}`, pad * 1.9, y + rowH * 0.02);
    if (!r) {
      ctx.fillStyle = "rgba(217, 201, 163, 0.25)";
      ctx.fillText("—", pad * 3.6, y);
      continue;
    }
    const name = r.company.toUpperCase();
    const f = fitText(ctx, name, (px) => `700 ${px}px ${SERIF}`, Math.round(rowH * 0.5), Math.round(rowH * 0.3), w * 0.56);
    ctx.font = `700 ${f.px}px ${SERIF}`;
    ctx.fillStyle = i < 3 ? gold(y - rowH * 0.4, y + rowH * 0.4) : "#eadcb8";
    ctx.save();
    ctx.translate(pad * 3.6, y + rowH * 0.03);
    ctx.scale(f.sx, 1);
    ctx.fillText(name, 0, 0);
    ctx.restore();
    ctx.textAlign = "right";
    ctx.font = `800 ${Math.round(rowH * 0.5)}px ${COND}`;
    ctx.fillStyle = i < 3 ? gold(y - rowH * 0.4, y + rowH * 0.4) : "#eadcb8";
    const mined = r.minedMicro / 1e6;
    ctx.fillText(`${mined >= 1e6 ? (mined / 1e6).toFixed(2) + "M" : Math.round(mined).toLocaleString("en-US")}`, w - pad * 1.9, y + rowH * 0.02);
  }
  return c;
}

// ------------------------------------------------------------------ waypoint label

export function paintLabel(text: string): HTMLCanvasElement {
  const [c, ctx] = canvas(1024, 192);
  ctx.font = `800 104px ${COND}`;
  const tw = Math.min(980, ctx.measureText(text.toUpperCase()).width + 120);
  const x0 = (1024 - tw) / 2;
  ctx.fillStyle = "rgba(12, 13, 15, 0.82)";
  const r = 34;
  ctx.beginPath();
  ctx.moveTo(x0 + r, 20);
  ctx.arcTo(x0 + tw, 20, x0 + tw, 172, r);
  ctx.arcTo(x0 + tw, 172, x0, 172, r);
  ctx.arcTo(x0, 172, x0, 20, r);
  ctx.arcTo(x0, 20, x0 + tw, 20, r);
  ctx.fill();
  ctx.strokeStyle = "#f2b705";
  ctx.lineWidth = 8;
  ctx.stroke();
  ctx.fillStyle = "#f2b705";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text.toUpperCase(), 512, 100, 940);
  return c;
}

// ------------------------------------------------------------------ developer plaque (monument west face) + statue nameplate

/** the X logo, 24 × 24 viewBox */
const X_LOGO = "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z";

/** one plaque as four aligned maps: raised polished-gold lettering on dark bronze patina, the handle in ivory enamel */
export interface DevPlaqueMaps {
  /** albedo */
  color: HTMLCanvasElement;
  /** white where the lettering glows when the crosshair is on it (emissive map) */
  glow: HTMLCanvasElement;
  /** height of the raised lettering and frame (bump map) */
  bump: HTMLCanvasElement;
  /** G = roughness, B = metalness (glTF / three.js channel layout) */
  orm: HTMLCanvasElement;
}

type DevMode = "color" | "glow" | "bump" | "orm";
type DevPart = "bg" | "gold" | "ivory" | "ink";
type DevKind = "plaque" | "nameplate";

function devFill(ctx: CanvasRenderingContext2D, mode: DevMode, part: DevPart, y0 = 0, y1 = 1): string | CanvasGradient {
  if (mode === "color") {
    if (part === "gold") {
      const g = ctx.createLinearGradient(0, y0, 0, y1);
      g.addColorStop(0, "#fff1bd");
      g.addColorStop(0.45, "#e2b24e");
      g.addColorStop(0.6, "#b4842a");
      g.addColorStop(1, "#f3d27c");
      return g;
    }
    return part === "ivory" ? "#f5ebd2" : part === "ink" ? "#1b140e" : "#2a2016";
  }
  if (mode === "glow") return part === "gold" || part === "ivory" ? "#ffffff" : "#000000";
  if (mode === "bump") return part === "gold" ? "#ffffff" : part === "ivory" ? "#d0d0d0" : part === "ink" ? "#505050" : "#000000";
  // satin gold (not a mirror: polished metal facing the sky already reads as lit, and the hover glow must stand out)
  return part === "gold" ? "rgb(255,110,215)" : part === "ivory" ? "rgb(255,130,0)" : part === "ink" ? "rgb(255,170,40)" : "rgb(255,195,36)";
}

/**
 * Draw one layer of the developer plaque / nameplate. The layout is always computed in full-size units (w × h) and
 * drawn scaled by `s`, so the half-size glow / bump / roughness maps line up exactly with the colour map.
 */
function paintDevLayer(mode: DevMode, kind: DevKind, dev: { name: string; handle: string }, caption: string, w: number, h: number, s: number): HTMLCanvasElement {
  const [c, ctx] = canvas(Math.round(w * s), Math.round(h * s));
  ctx.scale(s, s);
  const color = mode === "color";
  const shadow = (on: boolean, k = 1) => {
    if (!color) return;
    ctx.shadowColor = on ? "rgba(0, 0, 0, 0.62)" : "transparent";
    ctx.shadowOffsetX = on ? h * 0.006 * k : 0;
    ctx.shadowOffsetY = on ? h * 0.009 * k : 0;
    ctx.shadowBlur = on ? h * 0.012 * k : 0;
  };
  // ground: dark bronze patina
  ctx.fillStyle = devFill(ctx, mode, "bg");
  ctx.fillRect(0, 0, w, h);
  if (color) {
    const g = ctx.createRadialGradient(w * 0.5, h * 0.45, h * 0.1, w * 0.5, h * 0.5, w * 0.6);
    g.addColorStop(0, "#3d2e1e");
    g.addColorStop(1, "#19120c");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const rnd = mulberry32(hashStr(dev.name) + (kind === "plaque" ? 11 : 12));
    for (let i = 0; i < (w * h) / 700; i++) {
      ctx.fillStyle = rnd() < 0.08 ? `rgba(84, 148, 116, ${0.05 + rnd() * 0.08})` : `rgba(255, 220, 160, ${rnd() * 0.035})`;
      ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2.5, 1 + rnd() * 2.5);
    }
  }
  const plaque = kind === "plaque";
  const m = h * (plaque ? 0.05 : 0.085);
  const band = h * (plaque ? 0.032 : 0.055);
  shadow(true);
  ctx.strokeStyle = devFill(ctx, mode, "gold", 0, h);
  ctx.lineWidth = band;
  ctx.strokeRect(m, m, w - 2 * m, h - 2 * m);
  if (plaque) {
    const m2 = m + band * 1.6;
    ctx.lineWidth = band * 0.25;
    ctx.strokeRect(m2, m2, w - 2 * m2, h - 2 * m2);
    for (const [x, y] of [[m2, m2], [w - m2, m2], [m2, h - m2], [w - m2, h - m2]]) {
      ctx.fillStyle = devFill(ctx, mode, "gold", y - h * 0.035, y + h * 0.035);
      ctx.beginPath();
      ctx.arc(x, y, h * 0.03, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lsCtx = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  // caption with flanking rules (plaque only)
  if (plaque && caption) {
    const cy = h * 0.2, cs = h * 0.068;
    ctx.font = `600 ${Math.round(cs)}px ${COND}`;
    lsCtx.letterSpacing = `${Math.round(cs * 0.3)}px`;
    const cw = ctx.measureText(caption).width;
    shadow(true, 0.6);
    ctx.fillStyle = devFill(ctx, mode, "gold", cy - cs / 2, cy + cs / 2);
    ctx.fillText(caption, w / 2 + cs * 0.15, cy);
    lsCtx.letterSpacing = "0px";
    for (const sx of [-1, 1]) {
      const x0 = w / 2 + sx * (cw / 2 + h * 0.05), x1 = x0 + sx * w * 0.09;
      ctx.fillRect(Math.min(x0, x1), cy - h * 0.004, Math.abs(x1 - x0), h * 0.008);
    }
  }
  // the name: big raised gold serif
  const ny = h * (plaque ? 0.445 : 0.41);
  const nf = (px: number) => `700 ${px}px ${SERIF}`;
  const nfit = fitText(ctx, dev.name, nf, Math.round(h * (plaque ? 0.29 : 0.43)), Math.round(h * 0.15), w * (plaque ? 0.8 : 0.86));
  ctx.font = nf(nfit.px);
  ctx.save();
  ctx.translate(w / 2, ny);
  ctx.scale(nfit.sx, 1);
  shadow(true);
  ctx.fillStyle = devFill(ctx, mode, "gold", -nfit.px * 0.42, nfit.px * 0.42);
  ctx.fillText(dev.name, 0, 0);
  if (color) {
    shadow(false);
    ctx.strokeStyle = "rgba(92, 60, 18, 0.85)";
    ctx.lineWidth = h * 0.0035;
    ctx.strokeText(dev.name, 0, 0);
  }
  ctx.restore();
  // divider: two rules and a diamond (plaque only)
  if (plaque) {
    const dy = h * 0.625, dd = h * 0.024;
    shadow(true, 0.5);
    ctx.fillStyle = devFill(ctx, mode, "gold", dy - dd, dy + dd);
    ctx.fillRect(w * 0.33, dy - h * 0.004, w * 0.13, h * 0.008);
    ctx.fillRect(w * 0.54, dy - h * 0.004, w * 0.13, h * 0.008);
    ctx.beginPath();
    ctx.moveTo(w / 2, dy - dd);
    ctx.lineTo(w / 2 + dd, dy);
    ctx.lineTo(w / 2, dy + dd);
    ctx.lineTo(w / 2 - dd, dy);
    ctx.closePath();
    ctx.fill();
  }
  // the handle, styled as a link: X badge, ivory enamel text, underline, ↗
  const hy = h * (plaque ? 0.79 : 0.775);
  const hs = h * (plaque ? 0.145 : 0.235);
  const hf = (px: number) => `800 ${px}px ${COND}`;
  const badge = hs * 1.05, gap = hs * 0.28, arrow = hs * 0.5;
  const hfit = fitText(ctx, dev.handle, hf, Math.round(hs), Math.round(hs * 0.6), w * 0.8 - badge - arrow - 2 * gap);
  ctx.font = hf(hfit.px);
  const tw = ctx.measureText(dev.handle).width * hfit.sx;
  const total = badge + gap + tw + gap + arrow;
  let x = (w - total) / 2;
  shadow(true, 0.8);
  ctx.fillStyle = devFill(ctx, mode, "gold", hy - badge / 2, hy + badge / 2);
  ctx.beginPath();
  ctx.arc(x + badge / 2, hy, badge / 2, 0, Math.PI * 2);
  ctx.fill();
  shadow(false);
  ctx.save();
  const xs = badge * 0.56;
  ctx.translate(x + badge / 2 - xs / 2, hy - xs / 2);
  ctx.scale(xs / 24, xs / 24);
  ctx.fillStyle = devFill(ctx, mode, "ink");
  ctx.fill(new Path2D(X_LOGO));
  ctx.restore();
  x += badge + gap;
  shadow(true, 0.8);
  ctx.fillStyle = devFill(ctx, mode, "ivory");
  ctx.textAlign = "left";
  ctx.save();
  ctx.translate(x, hy);
  ctx.scale(hfit.sx, 1);
  ctx.fillText(dev.handle, 0, 0);
  ctx.restore();
  ctx.fillRect(x, hy + hfit.px * 0.43, tw, Math.max(2, hfit.px * 0.065));
  x += tw + gap;
  ctx.strokeStyle = devFill(ctx, mode, "ivory");
  ctx.lineWidth = hfit.px * 0.095;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const ay = hy + arrow * 0.15;
  ctx.beginPath();
  ctx.moveTo(x, ay + arrow / 2);
  ctx.lineTo(x + arrow, ay - arrow / 2);
  ctx.moveTo(x + arrow * 0.3, ay - arrow / 2);
  ctx.lineTo(x + arrow, ay - arrow / 2);
  ctx.lineTo(x + arrow, ay + arrow * 0.2);
  ctx.stroke();
  shadow(false);
  if (mode === "bump") {
    const [c2, x2] = canvas(c.width, c.height);
    x2.filter = `blur(${Math.max(1, h * s * 0.004).toFixed(1)}px)`;
    x2.drawImage(c, 0, 0);
    return c2;
  }
  return c;
}

function paintDev(kind: DevKind, dev: { name: string; handle: string }, aspect: number, w: number): DevPlaqueMaps {
  const h = Math.max(64, Math.round(w * aspect));
  const caption = `${GAME.name.toUpperCase()} · DEVELOPER`;
  return {
    color: paintDevLayer("color", kind, dev, caption, w, h, 1),
    glow: paintDevLayer("glow", kind, dev, caption, w, h, 0.5),
    bump: paintDevLayer("bump", kind, dev, caption, w, h, 0.5),
    orm: paintDevLayer("orm", kind, dev, caption, w, h, 0.5),
  };
}

/** the bronze plaque on the monument's west face: caption, the developer's name, his X handle as a link. aspect = h / w */
export function paintDevPlaque(dev: { name: string; handle: string }, aspect: number, w = 2048): DevPlaqueMaps {
  return paintDev("plaque", dev, aspect, w);
}

/** the small nameplate on the statue's own base: name + handle. aspect = h / w */
export function paintDevNameplate(dev: { name: string; handle: string }, aspect: number, w = 1536): DevPlaqueMaps {
  return paintDev("nameplate", dev, aspect, w);
}
