// The broadcast graphics over the race picture: the GoldRush Downs bug, the clock / countdown, the running-order
// bar with silks, number tags over the horses, runner cards in the post parade, the field, the photo-finish
// strip, the replay bug and the official result. Drawn on a 2D canvas (the Races app draws it straight over
// the picture; the Saloon screen gets it composited in the finishing pass).
import { HORSES, HORSE_COUNT, RACE_PAYOUT } from "../../shared/race";
import type { ShotPlan } from "./director";
import { CLOTH, COAT_NAMES, paintSilks } from "./horses";
import type { Phase } from "./timeline";

const SERIF = '"MLSerif", "DejaVu Serif", Georgia, serif';
const COND = '"Barlow Condensed", "Arial Narrow", sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';
const GOLD = "#f2b705";
const CREAM = "#f4ead2";
const PANEL = "rgba(22,13,7,.82)";
const PLACES = ["1ST", "2ND", "3RD", "4TH", "5TH"];
const SILK_TEXT = ["red, white hoops", "gold, black diamonds", "black, white chevrons", "cream, sky-blue stripes", "blue, white stars"];

export interface Tag {
  h: number;
  /** 0..1 screen coords (top-left origin) */
  x: number;
  y: number;
  dist: number;
  visible: boolean;
}

export interface BroadcastInfo {
  phase: Phase;
  raceId: number;
  plan: ShotPlan;
  /** ms to the off (parade / post) */
  toOff: number;
  /** ms since the off at the shown moment (null outside a race) */
  raceT: number | null;
  /** running order at the shown moment */
  order: number[];
  /** finishing order (once the race has a reveal) and the winning margin in lengths */
  result: { order: number[]; margin: number } | null;
  togo: number | null;
  tags: Tag[];
  myHorse: number | null;
  recent: Array<{ id: number; winner: number }>;
  /** ms until the next race starts */
  nextIn: number;
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const clock = (ms: number) => {
  const s = Math.max(0, ms) / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};

export function marginText(lengths: number) {
  if (lengths < 0.06) return "a nose";
  if (lengths < 0.15) return "a short head";
  if (lengths < 0.28) return "a head";
  if (lengths < 0.45) return "a neck";
  if (lengths < 0.8) return "½ length";
  if (lengths < 1.25) return "a length";
  return `${Math.round(lengths * 2) / 2} lengths`;
}

function rr(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function panel(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, u: number, accent = GOLD) {
  g.save();
  g.shadowColor = "rgba(0,0,0,.45)";
  g.shadowBlur = 14 * u;
  g.fillStyle = PANEL;
  rr(g, x, y, w, h, 7 * u);
  g.fill();
  g.restore();
  g.fillStyle = accent;
  g.fillRect(x, y + 6 * u, 3.5 * u, h - 12 * u);
}

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, font: string, color: string, align: CanvasTextAlign = "left", maxW?: number) {
  g.font = font;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = "middle";
  const tw = g.measureText(s).width;
  if (maxW && tw > maxW) {
    g.save();
    g.translate(x, y);
    g.scale(maxW / tw, 1);
    g.fillText(s, 0, 0);
    g.restore();
    return;
  }
  g.fillText(s, x, y);
}

function silks(g: CanvasRenderingContext2D, h: number, x: number, y: number, w: number, hh: number, u: number) {
  g.save();
  rr(g, x, y, w, hh, 3 * u);
  g.clip();
  g.translate(x, y);
  paintSilks(g, h, w, hh);
  g.restore();
  g.strokeStyle = "rgba(0,0,0,.6)";
  g.lineWidth = 1.2 * u;
  rr(g, x, y, w, hh, 3 * u);
  g.stroke();
}

function cloth(g: CanvasRenderingContext2D, h: number, x: number, y: number, s: number, u: number) {
  g.fillStyle = CLOTH[h].bg;
  rr(g, x, y, s, s, 4 * u);
  g.fill();
  g.strokeStyle = "rgba(0,0,0,.45)";
  g.lineWidth = 1 * u;
  g.stroke();
  text(g, String(h + 1), x + s / 2, y + s / 2 + 1 * u, `800 ${s * 0.72}px ${COND}`, CLOTH[h].ink, "center");
}

const winsOf = (recent: BroadcastInfo["recent"], h: number) => recent.filter((r) => r.winner === h).length;

export function paintBroadcast(g: CanvasRenderingContext2D, w: number, h: number, b: BroadcastInfo) {
  const u = w / 1280;
  g.save();
  const kind = b.plan.kind;

  // ---------------- photo finish: the sepia is in the picture; here the line + the verdict
  if (kind === "photo") {
    g.fillStyle = "rgba(255,255,255,.85)";
    g.fillRect(w / 2 - 1 * u, 0, 2 * u, h);
    if (b.result) {
      const win = b.result.order[0];
      panel(g, w / 2 - 260 * u, h - 128 * u, 520 * u, 92 * u, u);
      text(g, "PHOTO FINISH", w / 2, h - 106 * u, `700 ${20 * u}px ${COND}`, GOLD, "center");
      text(g, `#${win + 1} ${HORSES[win].name.toUpperCase()}`, w / 2, h - 75 * u, `700 ${30 * u}px ${SERIF}`, CREAM, "center", 480 * u);
      text(g, `wins by ${marginText(b.result.margin)}`, w / 2, h - 48 * u, `600 ${18 * u}px ${COND}`, "rgba(244,234,210,.8)", "center");
    }
  }

  // ---------------- the bug (top left)
  panel(g, 22 * u, 20 * u, 300 * u, 62 * u, u);
  text(g, "GOLDRUSH DOWNS", 38 * u, 41 * u, `700 ${22 * u}px ${SERIF}`, GOLD);
  text(g, `RACE ${b.raceId % 1000} · 600 M · DIRT · WIN PAYS ${RACE_PAYOUT}×`, 38 * u, 65 * u, `600 ${14 * u}px ${COND}`, "rgba(244,234,210,.85)", "left", 270 * u);

  // ---------------- top right: the clock / countdown / labels
  const tr = (title: string, big: string, accent = GOLD) => {
    panel(g, w - 232 * u, 20 * u, 210 * u, 62 * u, u, accent);
    text(g, title, w - 216 * u, 38 * u, `700 ${14 * u}px ${COND}`, accent, "left", 180 * u);
    text(g, big, w - 36 * u, 58 * u, `700 ${28 * u}px ${MONO}`, CREAM, "right");
  };
  if (b.plan.label === "REPLAY") {
    panel(g, w - 232 * u, 20 * u, 210 * u, 62 * u, u, "#d94b3a");
    g.fillStyle = "#d94b3a";
    g.beginPath();
    g.moveTo(w - 212 * u, 38 * u);
    g.lineTo(w - 194 * u, 51 * u);
    g.lineTo(w - 212 * u, 64 * u);
    g.fill();
    text(g, "REPLAY", w - 184 * u, 52 * u, `700 ${30 * u}px ${COND}`, CREAM);
    text(g, "SLOW-MO", w - 36 * u, 52 * u, `600 ${13 * u}px ${COND}`, "rgba(244,234,210,.7)", "right");
  } else if (b.phase === "parade") tr("POST TIME", mmss(b.toOff));
  else if (b.phase === "post") tr(b.toOff > 0 ? "AT THE POST · OFF IN" : "AT THE POST · LOADING", mmss(b.toOff));
  else if (b.phase === "running") tr(b.togo !== null && b.togo > 0 ? `${Math.ceil(b.togo)} M TO GO` : "AT THE LINE", clock(b.raceT ?? 0));
  else if (kind !== "photo") tr("NEXT RACE IN", mmss(b.nextIn));

  // ---------------- number tags over the horses
  const tagged = ["pullup", "back-track", "turn", "headon", "stretch", "replay", "gate-front", "finish", "drone", "wide", "headon-walk"].includes(kind);
  if (tagged && b.phase !== "post") {
    for (const t of b.tags) {
      if (!t.visible) continue;
      const s = Math.max(16, Math.min(30, 900 / Math.max(10, t.dist))) * u;
      const x = t.x * w, y = t.y * h;
      g.fillStyle = "rgba(0,0,0,.35)";
      g.beginPath();
      g.moveTo(x - 5 * u, y - 4 * u);
      g.lineTo(x + 5 * u, y - 4 * u);
      g.lineTo(x, y + 3 * u);
      g.fill();
      cloth(g, t.h, x - s / 2, y - s - 4 * u, s, u);
      if (b.myHorse === t.h) {
        g.strokeStyle = GOLD;
        g.lineWidth = 2.5 * u;
        rr(g, x - s / 2 - 3 * u, y - s - 7 * u, s + 6 * u, s + 6 * u, 6 * u);
        g.stroke();
      }
    }
  }

  // ---------------- running order (the race, the replay, the finish)
  if (b.phase === "running" || b.plan.label === "REPLAY" || (b.phase === "results" && kind === "finish")) {
    const n = HORSE_COUNT;
    const cw = Math.min(232 * u, (w - 44 * u - (n - 1) * 8 * u) / n);
    const ch = 54 * u, y = h - ch - 20 * u;
    b.order.forEach((hh, i) => {
      const x = 22 * u + i * (cw + 8 * u);
      panel(g, x, y, cw, ch, u, b.myHorse === hh ? GOLD : "rgba(242,183,5,.35)");
      if (b.myHorse === hh) {
        g.strokeStyle = GOLD;
        g.lineWidth = 2 * u;
        rr(g, x, y, cw, ch, 7 * u);
        g.stroke();
      }
      text(g, PLACES[i], x + 12 * u, y + ch / 2, `800 ${17 * u}px ${COND}`, i === 0 ? GOLD : CREAM);
      silks(g, hh, x + 48 * u, y + 10 * u, 26 * u, ch - 20 * u, u);
      cloth(g, hh, x + 80 * u, y + ch / 2 - 12 * u, 24 * u, u);
      text(g, HORSES[hh].name.toUpperCase(), x + 112 * u, y + ch / 2, `700 ${15 * u}px ${SERIF}`, CREAM, "left", cw - 120 * u);
    });
  }

  // ---------------- post parade: runner card
  if (kind === "card" && b.plan.card !== null) {
    const hh = b.plan.card;
    const x = 22 * u, y = h - 150 * u, cw = 540 * u, ch = 124 * u;
    panel(g, x, y, cw, ch, u);
    cloth(g, hh, x + 20 * u, y + 16 * u, 52 * u, u);
    silks(g, hh, x + 20 * u, y + 76 * u, 52 * u, 32 * u, u);
    text(g, HORSES[hh].name.toUpperCase(), x + 90 * u, y + 40 * u, `700 ${34 * u}px ${SERIF}`, CREAM, "left", cw - 200 * u);
    text(g, `${COAT_NAMES[hh]} · silks: ${SILK_TEXT[hh]}`, x + 90 * u, y + 74 * u, `600 ${17 * u}px ${COND}`, "rgba(244,234,210,.82)", "left", cw - 110 * u);
    const wins = winsOf(b.recent, hh);
    text(g, `${wins} win${wins === 1 ? "" : "s"} in the last ${b.recent.length} · a win pays ${RACE_PAYOUT}×`, x + 90 * u, y + 100 * u, `600 ${17 * u}px ${COND}`, GOLD, "left", cw - 110 * u);
    if (b.myHorse === hh) text(g, "★ YOUR PICK", x + cw - 18 * u, y + 22 * u, `800 ${16 * u}px ${COND}`, GOLD, "right");
  }

  // ---------------- the field (parade wide shots and at the post)
  if ((b.phase === "parade" && kind !== "card") || b.phase === "post") {
    const cw = 300 * u, rh = 40 * u, x = w - cw - 22 * u, y = 100 * u;
    panel(g, x, y, cw, 52 * u + rh * HORSE_COUNT, u);
    text(g, "THE FIELD", x + 18 * u, y + 24 * u, `700 ${16 * u}px ${COND}`, GOLD);
    text(g, `WINS · LAST ${b.recent.length}`, x + cw - 16 * u, y + 24 * u, `600 ${13 * u}px ${COND}`, "rgba(244,234,210,.6)", "right");
    for (let i = 0; i < HORSE_COUNT; i++) {
      const ry = y + 44 * u + i * rh;
      cloth(g, i, x + 16 * u, ry + 6 * u, 26 * u, u);
      silks(g, i, x + 48 * u, ry + 7 * u, 20 * u, 24 * u, u);
      text(g, `${HORSES[i].name}${b.myHorse === i ? "  ★" : ""}`, x + 78 * u, ry + 19 * u, `700 ${17 * u}px ${SERIF}`, b.myHorse === i ? GOLD : CREAM, "left", 160 * u);
      const wins = winsOf(b.recent, i);
      text(g, wins ? "●".repeat(wins) : "–", x + cw - 16 * u, ry + 19 * u, `600 ${13 * u}px ${COND}`, GOLD, "right");
    }
  }

  // ---------------- official result (after the replay)
  if (b.phase === "results" && (kind === "winner" || kind === "wide") && b.result) {
    const cw = 400 * u, rh = 44 * u;
    const x = 22 * u, y = h - 62 * u - rh * HORSE_COUNT - 20 * u;
    panel(g, x, y, cw, 62 * u + rh * HORSE_COUNT, u);
    text(g, "OFFICIAL RESULT", x + 18 * u, y + 26 * u, `700 ${17 * u}px ${COND}`, GOLD);
    text(g, `won by ${marginText(b.result.margin)}`, x + cw - 16 * u, y + 26 * u, `600 ${14 * u}px ${COND}`, "rgba(244,234,210,.7)", "right");
    b.result.order.forEach((hh, i) => {
      const ry = y + 50 * u + i * rh;
      if (i === 0) {
        g.fillStyle = "rgba(242,183,5,.16)";
        g.fillRect(x + 6 * u, ry - 2 * u, cw - 12 * u, rh);
      }
      text(g, PLACES[i], x + 18 * u, ry + rh / 2 - 2 * u, `800 ${18 * u}px ${COND}`, i === 0 ? GOLD : CREAM);
      cloth(g, hh, x + 64 * u, ry + 6 * u, 28 * u, u);
      silks(g, hh, x + 98 * u, ry + 6 * u, 22 * u, 28 * u, u);
      text(g, HORSES[hh].name.toUpperCase(), x + 132 * u, ry + rh / 2 - 2 * u, `700 ${(i === 0 ? 21 : 17) * u}px ${SERIF}`, i === 0 ? GOLD : CREAM, "left", cw - 150 * u);
    });
    if (b.myHorse !== null) {
      const won = b.result.order[0] === b.myHorse;
      const msg = won ? `★ YOUR PICK #${b.myHorse + 1} WON · PAYS ${RACE_PAYOUT}×` : `YOUR PICK #${b.myHorse + 1} ${HORSES[b.myHorse].name.toUpperCase()} FINISHED ${PLACES[b.result.order.indexOf(b.myHorse)]}`;
      panel(g, x, y - 52 * u, cw, 42 * u, u, won ? GOLD : "rgba(244,234,210,.4)");
      text(g, msg, x + 18 * u, y - 31 * u, `700 ${17 * u}px ${COND}`, won ? GOLD : CREAM, "left", cw - 30 * u);
    }
  }
  g.restore();
}
