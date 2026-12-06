// Drawn art for the UI: gold lumps, tool icons, blueprint line drawings of every machine (spec sheets), wallet
// tiles and the MineOS mark. All static SVG strings authored here (no external images).
import type { Depth, MachineId } from "../../shared/catalog";

/** the old hand tools (nobody mines by hand any more; the drawings stay for decoration) */
export type ToolId = "pickaxe" | "steelpick" | "jackhammer" | "diamonddrill";
import { fromHTML } from "./dom";

let uid = 0;
/** wrap an SVG body; every id (and its url(#id) / href references) gets a per-instance suffix so copies never collide */
const SV = (vb: string, body: string, cls = "") => {
  const sfx = `_${(++uid).toString(36)}`;
  const b = body.replace(/id="([^"]+)"/g, `id="$1${sfx}"`).replace(/url\(#([^)]+)\)/g, `url(#$1${sfx})`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" class="${cls}" aria-hidden="true">${b}</svg>`;
};

// ------------------------------------------------------------------ gold lumps (one per level: richer deeper)

const LUMP_TONES: Record<Depth, { base: string; hi: string; lo: string; edge: string; gold: string }> = {
  // Level 1: grey quartz with a few specks of gold
  1: { base: "#a9a296", hi: "#e9e3d6", lo: "#6c665c", edge: "#f4efe4", gold: `<path d="M9.2 9.6l1 .5-.6.8z M14.6 13.4l1 .2-.6.9z" fill="#f2c14e"/>` },
  // Level 2: white quartz with a gold veinlet
  2: { base: "#d3ccbe", hi: "#fbf7ee", lo: "#958d7f", edge: "#ffffff", gold: `<path d="M7 14.2c2.6-1.4 5-1.2 7.6-3.4 1.2-1 2.6-1.5 4-1.4" stroke="#e8b419" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M9.4 8.8l1 .5-.6.8z M15.4 15.6l1.1.3-.7.9z" fill="#ffd34d"/>` },
  // Level 3: half quartz, half gold
  3: { base: "#cf9d2c", hi: "#ffe48a", lo: "#7a5410", edge: "#ffe27a", gold: `<path d="M6.8 13.6l3.4-1.6 1.6 3.4-3.2 2z M14.8 7.2l2.6 1.2-1.4 2.2z" fill="#efe9dd" opacity=".85"/>` },
  // Level 4: a solid nugget
  4: { base: "#e0a600", hi: "#fff0a6", lo: "#8f5e00", edge: "#ffe27a", gold: `<path d="M9.2 9.6l.9.4-.5.8z M14.3 13.2l1 .2-.6.9z M7.4 14.6l.8.5-.7.5z" fill="#fff8d6"/>` },
};

/** a hand-mined gold lump as found on `depth` (Level 1 is mostly quartz, Level 4 a solid nugget) */
export function goldLump(depth: Depth, cls = ""): SVGSVGElement {
  const t = LUMP_TONES[depth] ?? LUMP_TONES[1];
  return fromHTML<SVGSVGElement>(
    SV(
      "0 0 24 24",
      `<path d="M4 13.2 6.6 6.9l6-2.6 6.6 2.9 1.4 6.4-3.6 5.5-7.3 1.1z" fill="${t.base}" stroke="${t.edge}" stroke-opacity=".55" stroke-width=".9" stroke-linejoin="round"/>` +
        `<path d="M6.6 6.9l6-2.6 6.6 2.9-5.4 2.6z" fill="${t.hi}" opacity=".85"/>` +
        `<path d="M4 13.2l9.8-3.4 6.8 3.8-3.6 5.5-7.3 1.1z" fill="${t.lo}" opacity=".7"/>` +
        `<path d="M13.8 9.8l5.4-2.6 1.4 6.4z" fill="${t.base}" opacity=".9"/>` +
        t.gold,
      cls,
    ),
  );
}

// ------------------------------------------------------------------ tools (48x48, coloured)

const TOOL_ART: Record<ToolId, string> = {
  pickaxe:
    `<defs><linearGradient id="tw" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c58b52"/><stop offset="1" stop-color="#7a4b25"/></linearGradient>` +
    `<linearGradient id="th" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8d949c"/><stop offset="1" stop-color="#3d434a"/></linearGradient></defs>` +
    `<path d="M9 42.5 31.5 20" stroke="#2a1a0d" stroke-width="6" stroke-linecap="round"/>` +
    `<path d="M9 42.5 31.5 20" stroke="url(#tw)" stroke-width="4" stroke-linecap="round"/>` +
    `<path d="M15 9.5c9.6-3.3 20-1.3 26.8 7.6-7.6-3.3-14.8-3.2-21.3.4z" fill="url(#th)" stroke="#16181b" stroke-width="1.2" stroke-linejoin="round"/>` +
    `<path d="M28 14.5l6 6-3.2 3.2-6-6z" fill="#2c3136" stroke="#111" stroke-width="1"/>` +
    `<path d="M17.5 10.3c6.4-1.6 13.3-.6 19 3.4" stroke="#c9d0d6" stroke-width="1" fill="none" opacity=".7"/>`,
  steelpick:
    `<defs><linearGradient id="sh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f7fa"/><stop offset=".5" stop-color="#aeb8c2"/><stop offset="1" stop-color="#5d6772"/></linearGradient></defs>` +
    `<path d="M9 42.5 31.5 20" stroke="#0e0f11" stroke-width="6" stroke-linecap="round"/>` +
    `<path d="M9 42.5 31.5 20" stroke="#3b4148" stroke-width="4" stroke-linecap="round"/>` +
    `<path d="M9.5 42 17 34.5" stroke="#f2b705" stroke-width="4.2" stroke-linecap="round"/>` +
    `<path d="M10.5 41l1.8-1.8M13 38.5l1.8-1.8M15.5 36l1.6-1.6" stroke="#6b5200" stroke-width="1"/>` +
    `<path d="M12.5 10.5c10.5-4.5 22-2.4 30 7.5l-2 .8C33.2 13.5 25 12 18.6 13.5z" fill="url(#sh)" stroke="#16181b" stroke-width="1.2" stroke-linejoin="round"/>` +
    `<path d="M28 14.5l6 6-3.2 3.2-6-6z" fill="#7d8792" stroke="#111" stroke-width="1"/>`,
  jackhammer:
    `<defs><linearGradient id="jy" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b98a00"/><stop offset=".45" stop-color="#ffd23f"/><stop offset="1" stop-color="#c99500"/></linearGradient></defs>` +
    `<path d="M9 8.5h30" stroke="#16181b" stroke-width="5.5" stroke-linecap="round"/>` +
    `<path d="M9 8.5h30" stroke="#3a3f46" stroke-width="3.5" stroke-linecap="round"/>` +
    `<rect x="18" y="9.5" width="12" height="20" rx="2" fill="url(#jy)" stroke="#16181b" stroke-width="1.2"/>` +
    `<path d="M18 15h12M18 19h12" stroke="#6b5200" stroke-width="1"/>` +
    `<rect x="20.5" y="29.5" width="7" height="5" fill="#4a5059" stroke="#16181b" stroke-width="1"/>` +
    `<path d="M22.6 34.5h2.8v7.2L24 45l-1.4-3.3z" fill="#c4ccd4" stroke="#16181b" stroke-width="1" stroke-linejoin="round"/>` +
    `<path d="M30 13c6 0 9 3 9 8s-3 7-6 9" stroke="#1d1f23" stroke-width="2.6" fill="none" stroke-linecap="round"/>`,
  diamonddrill:
    `<defs><linearGradient id="dd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd23f"/><stop offset="1" stop-color="#b98a00"/></linearGradient>` +
    `<linearGradient id="dg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#9fe7ff"/><stop offset="1" stop-color="#3fa9d6"/></linearGradient></defs>` +
    `<rect x="6" y="17" width="19" height="13" rx="2.5" fill="url(#dd)" stroke="#16181b" stroke-width="1.2"/>` +
    `<path d="M10 30l-2 10h7l2-10" fill="#2c3136" stroke="#16181b" stroke-width="1.2" stroke-linejoin="round"/>` +
    `<rect x="25" y="20.5" width="5" height="6" fill="#4a5059" stroke="#16181b" stroke-width="1"/>` +
    `<rect x="30" y="21.7" width="11" height="3.6" fill="#aeb8c2" stroke="#16181b" stroke-width="1"/>` +
    `<path d="M41 20.5l4.5 3-4.5 3z" fill="url(#dg)" stroke="#0c3c52" stroke-width="1" stroke-linejoin="round"/>` +
    `<path d="M9.5 21h12" stroke="#6b5200" stroke-width="1"/><circle cx="21" cy="26" r="1.4" fill="#ef4b4b"/>`,
};

export function toolArt(tool: ToolId, cls = ""): SVGSVGElement {
  return fromHTML<SVGSVGElement>(SV("0 0 48 48", TOOL_ART[tool], cls));
}

// ------------------------------------------------------------------ machine blueprints (240x120 line drawings)
// classes: l = main line, f = body fill, t = thin detail, a = accent (cutting parts), d = dimension, g = ground

const n2 = (v: number) => +v.toFixed(1);

function wheel(cx: number, cy: number, r: number): string {
  let lugs = "";
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    lugs += `<circle cx="${n2(cx + Math.cos(a) * r * 0.62)}" cy="${n2(cy + Math.sin(a) * r * 0.62)}" r="${n2(r * 0.07)}" class="t"/>`;
  }
  return `<circle cx="${cx}" cy="${cy}" r="${r}" class="l f"/><circle cx="${cx}" cy="${cy}" r="${n2(r * 0.78)}" class="t"/><circle cx="${cx}" cy="${cy}" r="${n2(r * 0.32)}" class="l"/>${lugs}`;
}

function track(x: number, y: number, w: number, h: number): string {
  const r = h / 2;
  let rollers = "";
  const n = Math.max(3, Math.round(w / (h * 0.95)));
  for (let i = 0; i < n; i++) {
    const cx = x + r + ((w - h) * i) / (n - 1);
    rollers += `<circle cx="${n2(cx)}" cy="${n2(y + r)}" r="${n2(r * (i === 0 || i === n - 1 ? 0.72 : 0.42))}" class="t"/>`;
  }
  let pads = "";
  for (let px = x + 3; px < x + w - 2; px += 5) pads += `M${n2(px)} ${y + h}v2.2`;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" class="l f"/>${rollers}<path d="${pads}" class="t"/>`;
}

function rockFace(x: number, top = 8, bottom = 104): string {
  // jagged face + hatching to the right of it
  const pts: string[] = [];
  const steps = 9;
  for (let i = 0; i <= steps; i++) {
    const y = top + ((bottom - top) * i) / steps;
    const jx = x + (i % 2 ? 4 : 0) + (i % 3 === 0 ? 2 : 0);
    pts.push(`${n2(jx)} ${n2(y)}`);
  }
  let hatch = "";
  for (let y = top - 10; y < bottom; y += 7) hatch += `M${x + 4} ${n2(y + 14)}L${x + 22} ${n2(y - 4)}`;
  return `<path d="M${pts.join("L")}" class="l"/><clipPath id="rc${x}"><path d="M${pts.join("L")}L240 ${bottom}L240 ${top}Z"/></clipPath><path d="${hatch}" class="t" clip-path="url(#rc${x})"/>`;
}

function ground(y = 104, from = 6, to = 234): string {
  let hatch = "";
  for (let x = from + 4; x < to; x += 9) hatch += `M${x} ${y + 1}l-5 6`;
  return `<path d="M${from} ${y}H${to}" class="g"/><path d="${hatch}" class="t g2"/>`;
}

function pickHead(x1: number, y1: number, x2: number, y2: number, size = 9): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const L = Math.hypot(dx, dy);
  const ux = dx / L;
  const uy = dy / L;
  const nx = -uy;
  const ny = ux;
  const ax = x2 + nx * size;
  const ay = y2 + ny * size;
  const bx = x2 - nx * size;
  const by = y2 - ny * size;
  const cx = x2 + ux * 5;
  const cy = y2 + uy * 5;
  return `<path d="M${n2(x1)} ${n2(y1)}L${n2(x2)} ${n2(y2)}" class="l wood"/><path d="M${n2(ax)} ${n2(ay)}Q${n2(cx)} ${n2(cy)} ${n2(bx)} ${n2(by)}Q${n2(x2 + ux * 1.5)} ${n2(y2 + uy * 1.5)} ${n2(ax)} ${n2(ay)}Z" class="a"/>`;
}

function miner(x: number, f: 1 | -1, swing: number): string {
  // a worker in line art facing f; `swing` 0 = pick raised overhead .. 1 = striking forward-low
  const helmet = `<path d="M${x - 6.5} 31a6.5 5.5 0 0 1 13 0z" class="l a2"/><path d="M${x - 8} 31h16" class="l"/>`;
  const head = `<circle cx="${x}" cy="35.5" r="4" class="l"/>`;
  const hip = x + 2 * f;
  const body = `<path d="M${x} 40L${hip} 66" class="l"/>`;
  const legs = `<path d="M${hip} 66L${hip - 7 * f} 84L${hip - 9 * f} 104M${hip} 66L${hip + 6 * f} 84L${hip + 9 * f} 104" class="l"/>`;
  const shx = x + f;
  const shy = 45;
  const ang = ((-70 + swing * 95) * Math.PI) / 180; // from forward-horizontal, negative = up
  const dx = Math.cos(ang) * f;
  const dy = Math.sin(ang);
  const hx = shx + dx * 13;
  const hy = shy + dy * 13;
  const arms = `<path d="M${shx} ${shy}L${n2(hx)} ${n2(hy)}" class="l"/>`;
  return helmet + head + body + legs + arms + pickHead(hx - dx * 5, hy - dy * 5, hx + dx * 16, hy + dy * 16, 8);
}

const BP: Record<MachineId, () => string> = {
  pick_crew: () =>
    ground() +
    rockFace(214) +
    // wheelbarrow, parked, full of ore
    `<path d="M20 70H72L65 86H31Z" class="l f"/><path d="M26 70l-4-6h52l-2 6" class="t"/>` +
    `<path d="M30 69l6-8 7 3 6-6 7 5 6-2 6 8" class="a"/>` +
    wheel(24, 94, 9) +
    `<path d="M65 86L68 104M62 86l12-4 18 0" class="l"/><path d="M92 82h6" class="l"/>` +
    miner(122, 1, 0.15) +
    miner(178, 1, 0.85),
  sluice: () =>
    ground() +
    // gravel pile + shovel
    `<path d="M2 104Q12 82 28 104Z" class="l f"/><path d="M20 78L32 98" class="l wood"/><path d="M30 95l6 6-4 3-5-6z" class="a"/>` +
    // head box with grizzly bars
    `<path d="M30 28H60V56H30Z" class="l f"/><path d="M34 28V22M41 28V22M48 28V22M55 28V22M30 22H60" class="t"/>` +
    // the sloped riffle trough on trestles
    `<path d="M58 44L218 68V78L58 54Z" class="l f"/>` +
    Array.from({ length: 10 }, (_, i) => {
      const x = 72 + i * 14.5;
      const y = 44 + (x - 58) * 0.15;
      return `<path d="M${n2(x)} ${n2(y + 1.5)}l3 6.5" class="t"/>`;
    }).join("") +
    `<path d="M62 47Q140 55 216 70" class="t a3"/>` +
    `<path d="M70 104L78 56L86 104M150 104L156 67L162 104M198 104L202 74L206 104" class="l wood"/>` +
    `<path d="M218 74c6 4 10 12 12 30" class="t a3"/><path d="M212 104q8-3 22 0" class="t"/>` +
    // little gas pump + hose up into the head box
    `<rect x="92" y="86" width="34" height="18" rx="2" class="l f"/><circle cx="102" cy="95" r="5" class="t"/><path d="M114 86v-5h8v5" class="t"/>` +
    `<path d="M126 92C150 92 150 80 132 62C118 48 74 30 46 26" class="a"/>`,
  jackleg: () =>
    ground() +
    rockFace(208) +
    // towable compressor
    `<rect x="14" y="56" width="66" height="34" rx="3" class="l f"/>` +
    `<path d="M22 62v22M27 62v22M32 62v22M37 62v22M42 62v22" class="t"/><rect x="52" y="62" width="20" height="12" class="t"/>` +
    `<path d="M14 84L4 92" class="l"/><circle cx="4" cy="92" r="2" class="l"/>` +
    wheel(34, 94, 10) +
    wheel(62, 94, 10) +
    // air hose
    `<path d="M80 66C104 64 98 40 122 52" class="a"/>` +
    // air leg (telescopic) + drill
    `<path d="M106 104L126 76" class="l" stroke-width="5"/><path d="M106 104L126 76" class="f2" stroke-width="3"/>` +
    `<path d="M126 76L142 58" class="l"/><circle cx="106" cy="103" r="2.4" class="l"/>` +
    `<rect x="122" y="48" width="56" height="12" rx="5" class="l f"/><path d="M132 48v12M168 48v12" class="t"/>` +
    `<path d="M120 50l-6-6M120 58l-6 6" class="l"/>` +
    `<path d="M178 54H212" class="a"/><path d="M212 51l5 3-5 3z" class="a"/>`,
  cm12: () =>
    ground() +
    rockFace(212) +
    track(40, 88, 134, 14) +
    `<path d="M34 88V68L58 60H150L166 70L172 88Z" class="l f"/>` +
    `<path d="M70 60l6-10h22l6 10" class="l"/><path d="M80 52h14" class="t"/>` +
    `<path d="M34 72L6 56M34 80L8 64" class="l"/><path d="M12 59l2 4M18 62l2 4M24 66l2 4" class="t"/>` +
    `<path d="M150 64L190 52M156 74L194 68" class="l"/>` +
    `<circle cx="198" cy="60" r="17" class="a f"/><circle cx="198" cy="60" r="6" class="a"/>` +
    Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2;
      const x1 = 198 + Math.cos(a) * 17;
      const y1 = 60 + Math.sin(a) * 17;
      const x2 = 198 + Math.cos(a + 0.18) * 22;
      const y2 = 60 + Math.sin(a + 0.18) * 22;
      return `<path d="M${n2(x1)} ${n2(y1)}L${n2(x2)} ${n2(y2)}" class="a"/>`;
    }).join("") +
    `<path d="M170 96L208 98L210 104H172" class="l"/><circle cx="60" cy="66" r="2" class="t"/><circle cx="140" cy="66" r="2" class="t"/>`,
  lhd: () =>
    ground() +
    `<path d="M10 90V62L20 56H70L92 62V90Z" class="l f"/>` +
    `<path d="M16 64v18M21 64v18M26 64v18M31 64v18" class="t"/>` +
    `<path d="M64 56V40H96V62" class="l"/><path d="M68 44h24v12H68z" class="t"/>` +
    `<circle cx="100" cy="78" r="5" class="l"/>` +
    `<path d="M104 90V66L114 62H150V90Z" class="l f"/>` +
    `<path d="M118 66L180 54M122 76L184 64" class="l"/><path d="M128 84L172 60" class="t" stroke-dasharray="3 2"/>` +
    `<path d="M178 46L218 50L230 98L184 102L172 80Z" class="l f"/>` +
    `<path d="M186 102l3 3M196 102l3 3M206 101l3 3M216 100l3 3M226 99l3 3" class="a"/><path d="M184 102L230 98" class="a"/>` +
    wheel(40, 90, 15) +
    wheel(130, 90, 15),
  roadheader: () =>
    ground() +
    rockFace(216) +
    track(34, 90, 120, 13) +
    `<path d="M28 90V72L40 66H128L134 90Z" class="l f"/>` +
    `<path d="M124 90V60H156V90" class="l f"/><circle cx="142" cy="70" r="5" class="l"/>` +
    `<path d="M56 66V52h22v14" class="l"/><path d="M52 52h30" class="l"/>` +
    `<path d="M28 76L4 64M28 84L6 72" class="l"/>` +
    `<path d="M146 64L190 40M152 74L194 52" class="l"/><path d="M160 66L184 50" class="t" stroke-dasharray="3 2"/>` +
    `<path d="M188 34L214 38V56L190 60Z" class="a f"/>` +
    `<path d="M194 36l-2-4M200 37l-1-4M206 38l0-4M212 40l2-3M198 60l-1 4M206 58l1 4M212 54l3 3" class="a"/>` +
    `<path d="M156 96L198 98L202 104H158" class="l"/><circle cx="172" cy="98" r="4" class="t"/><circle cx="186" cy="99" r="4" class="t"/>`,
  jumbo: () =>
    ground() +
    rockFace(222) +
    `<path d="M18 92V70H130V92Z" class="l f"/><path d="M18 70V58H54V70" class="l f"/>` +
    `<path d="M24 62h24M24 66h24" class="t"/>` +
    `<path d="M62 70V44M98 70V44M56 44H104" class="l"/><path d="M58 40h48v4H58z" class="l f"/>` +
    `<path d="M74 70V58h16v12" class="t"/>` +
    wheel(42, 94, 11) +
    wheel(108, 94, 11) +
    `<path d="M130 74L172 50M130 86L172 82" class="l"/><circle cx="130" cy="74" r="3" class="l"/><circle cx="130" cy="86" r="3" class="l"/>` +
    `<rect x="166" y="44" width="54" height="7" class="l f"/><rect x="166" y="78" width="54" height="7" class="l f"/>` +
    `<rect x="172" y="42" width="14" height="11" class="a"/><rect x="190" y="76" width="14" height="11" class="a"/>` +
    `<path d="M220 47.5H232M220 81.5H232" class="a"/>` +
    `<path d="M134 70C150 60 156 70 168 52M134 90C150 92 160 92 168 86" class="t a3"/>`,
  powder: () =>
    ground() +
    rockFace(206) +
    // the drilled round, each hole wired up
    Array.from({ length: 12 }, (_, i) => {
      const cx = 214 + (i % 3) * 7;
      const cy = 26 + Math.floor(i / 3) * 18;
      return `<circle cx="${cx}" cy="${cy}" r="1.8" class="a"/>`;
    }).join("") +
    `<path d="M214 26C204 44 210 70 200 92M221 44C206 60 212 84 202 96M228 80C214 88 210 94 204 98" class="t a3"/>` +
    `<path d="M200 92Q196 100 186 100L66 100" class="a"/>` +
    // plunger detonator on a crate
    `<rect x="24" y="82" width="42" height="22" class="l f"/><path d="M24 93H66M45 82V104" class="t"/>` +
    `<rect x="32" y="66" width="26" height="16" rx="2" class="l f"/><path d="M45 66V48M36 48H54" class="l"/><circle cx="45" cy="48" r="1.6" class="a"/>` +
    // open crate of dynamite
    `<rect x="94" y="84" width="40" height="20" class="l f"/><path d="M94 90H134" class="t"/>` +
    `<rect x="99" y="74" width="5" height="12" rx="1" class="a"/><rect x="107" y="72" width="5" height="14" rx="1" class="a"/><rect x="115" y="75" width="5" height="11" rx="1" class="a"/><rect x="123" y="73" width="5" height="13" rx="1" class="a"/>` +
    // red flag + a miner at the face
    `<path d="M150 104V36" class="l"/><path d="M150 36l22 7-22 7z" class="a"/>` +
    miner(186, 1, 0.55),
  stampmill: () =>
    ground() +
    // little engine, flywheel and the belt up to the cam shaft
    `<rect x="6" y="82" width="38" height="22" rx="2" class="l f"/><rect x="12" y="70" width="12" height="12" class="l f"/><path d="M18 70v-6" class="t"/>` +
    wheel(34, 44, 18) +
    `<path d="M34 26L62 22M34 62L62 26" class="t"/>` +
    // timber battery frame
    `<path d="M62 104V12M150 104V12M56 12H156M62 32H150M62 76H150" class="l wood"/>` +
    `<path d="M62 22H150" class="l"/>` +
    `<path d="M82 24V62" class="l"/><rect x="79" y="32" width="6" height="4" class="t"/><rect x="78.5" y="58" width="7" height="6" class="l f"/><ellipse cx="85" cy="24" rx="3" ry="2" class="a"/>` +
    `<path d="M94 24V68" class="l"/><rect x="91" y="38" width="6" height="4" class="t"/><rect x="90.5" y="64" width="7" height="6" class="l f"/><ellipse cx="97" cy="24" rx="3" ry="2" class="a"/>` +
    `<path d="M106 24V60" class="l"/><rect x="103" y="30" width="6" height="4" class="t"/><rect x="102.5" y="56" width="7" height="6" class="l f"/><ellipse cx="109" cy="24" rx="3" ry="2" class="a"/>` +
    `<path d="M118 24V70" class="l"/><rect x="115" y="40" width="6" height="4" class="t"/><rect x="114.5" y="66" width="7" height="6" class="l f"/><ellipse cx="121" cy="24" rx="3" ry="2" class="a"/>` +
    `<path d="M130 24V65" class="l"/><rect x="127" y="35" width="6" height="4" class="t"/><rect x="126.5" y="61" width="7" height="6" class="l f"/><ellipse cx="133" cy="24" rx="3" ry="2" class="a"/>` +
    // mortar box, feed chute behind, copper apron in front
    `<rect x="74" y="72" width="62" height="18" class="l f"/>` +
    `<path d="M150 46L196 26L204 36L156 60" class="l f"/>` +
    `<path d="M136 86L216 100V104L136 92Z" class="a f"/><path d="M140 88L214 101" class="t a3"/>`,
  raiseborer: () =>
    `<path d="M6 80H112M128 80H234" class="g"/>` +
    Array.from({ length: 24 }, (_, i) => {
      const x = 10 + i * 9.5;
      return x > 108 && x < 134 ? "" : `<path d="M${n2(x)} 81l-5 6" class="t g2"/>`;
    }).join("") +
    `<path d="M112 80V120M128 80V120" class="l"/>` +
    `<path d="M120 80V104" class="l" stroke-dasharray="4 2"/>` +
    `<path d="M98 116L104 104H136L142 116Z" class="a f"/><path d="M104 116v-4M112 116v-5M120 116v-6M128 116v-5M136 116v-4" class="a"/>` +
    `<rect x="72" y="72" width="96" height="8" class="l f"/>` +
    `<rect x="84" y="20" width="8" height="52" class="l f"/><rect x="148" y="20" width="8" height="52" class="l f"/>` +
    `<path d="M88 26V66M152 26V66" class="a"/>` +
    `<rect x="78" y="12" width="84" height="9" class="l f"/>` +
    `<rect x="100" y="36" width="40" height="20" rx="2" class="l f"/><path d="M106 42h28M106 48h28" class="t"/>` +
    `<path d="M120 56V72" class="l"/><path d="M92 46h8M140 46h8" class="t"/>` +
    `<rect x="14" y="48" width="48" height="32" rx="2" class="l f"/><path d="M20 54v20M25 54v20M30 54v20" class="t"/>` +
    `<path d="M62 60C74 60 72 44 84 44" class="t a3"/>`,
  longwall: () =>
    ground() +
    // roof shields (background)
    Array.from({ length: 5 }, (_, i) => {
      const x = 14 + i * 44;
      return `<path d="M${x} 22L${x + 40} 18V24L${x} 28Z" class="l f"/>` +
        `<path d="M${x + 10} 98L${x + 14} 28M${x + 30} 98L${x + 28} 26" class="t" stroke-width="2.2"/>` +
        `<path d="M${x + 4} 98H${x + 38}V104H${x + 4}Z" class="t"/>`;
    }).join("") +
    `<path d="M8 86H232V96H8Z" class="l f"/><path d="${Array.from({ length: 28 }, (_, i) => `M${12 + i * 8} 86v10`).join("")}" class="t"/>` +
    `<path d="M84 86V70H158V86Z" class="l f"/><path d="M92 76h58" class="t"/>` +
    `<path d="M88 74L62 54M92 80L66 60" class="l"/>` +
    `<circle cx="54" cy="50" r="15" class="a f"/><path d="M42 44q12 6 24 0M42 52q12 6 24 0M44 58q10 4 20 0" class="a"/>` +
    `<path d="M154 74L182 70M154 80L182 80" class="l"/>` +
    `<circle cx="192" cy="76" r="13" class="a f"/><path d="M181 71q11 5 22 0M181 78q11 5 22 0" class="a"/>`,
  longhole: () =>
    ground() +
    track(26, 90, 118, 13) +
    `<path d="M22 90V68L34 62H136V90Z" class="l f"/>` +
    `<path d="M36 62V44H76V62" class="l"/><path d="M40 48h32v10H40z" class="t"/>` +
    `<path d="M136 70L150 82M136 78L148 90" class="l"/>` +
    `<rect x="146" y="6" width="14" height="96" class="l f"/>` +
    `<path d="${Array.from({ length: 12 }, (_, i) => `M146 ${10 + i * 8}l14 4`).join("")}" class="t"/>` +
    `<rect x="143" y="44" width="20" height="16" class="a f"/><path d="M153 6V0" class="a" stroke-dasharray="3 2"/>` +
    `<circle cx="182" cy="34" r="12" class="l f"/><circle cx="182" cy="34" r="4" class="t"/>` +
    Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return `<circle cx="${n2(182 + Math.cos(a) * 8)}" cy="${n2(34 + Math.sin(a) * 8)}" r="1.4" class="t"/>`;
    }).join("") +
    `<path d="M160 34H170" class="l"/>`,
  tbm: () =>
    ground() +
    `<path d="M200 8V104" class="l"/>` +
    `<clipPath id="tbmrock"><rect x="200" y="0" width="40" height="120"/></clipPath>` +
    `<path d="${Array.from({ length: 18 }, (_, i) => `M200 ${i * 7}l26 -20`).join("")}" class="t" clip-path="url(#tbmrock)"/>` +
    `<rect x="44" y="26" width="146" height="76" rx="6" class="l f"/>` +
    `<path d="M60 26V102M120 26V102" class="t"/><path d="M72 26v-6h20v6M140 26v-6h20v6" class="l"/>` +
    `<ellipse cx="190" cy="64" rx="10" ry="40" class="a f"/>` +
    `<path d="M190 24V104M180 64H200M183 36l14 56M197 36l-14 56" class="a"/>` +
    Array.from({ length: 10 }, (_, i) => {
      const a = (i / 10) * Math.PI * 2;
      return `<circle cx="${n2(190 + Math.cos(a) * 7)}" cy="${n2(64 + Math.sin(a) * 30)}" r="2" class="a"/>`;
    }).join("") +
    `<path d="M44 50H8M44 56H8" class="l"/><path d="M8 62H40V96H8" class="l f"/>` +
    wheel(16, 98, 5) +
    wheel(32, 98, 5) +
    `<path d="M82 40h24v14H82z" class="t"/><circle cx="160" cy="80" r="6" class="t"/>`,
  washplant: () =>
    ground() +
    `<path d="M16 20H74L62 50H28Z" class="l f"/><path d="M20 20l6-6M30 20l6-6M40 20l6-6M50 20l6-6M60 20l6-6" class="a"/>` +
    `<rect x="26" y="50" width="38" height="22" class="l f"/><path d="M32 56l8 10M58 56l-8 10" class="t"/>` +
    `<path d="M30 72V104M60 72V104" class="l"/>` +
    `<path d="M70 56L152 72V78L70 62Z" class="l f"/>` +
    `<path d="M78 64l2 4-2 4 2 4M140 76l2 4-2 4 2 4" class="t"/><path d="M80 76V104M142 88V104" class="l"/>` +
    `<path d="M74 46L150 62" class="t"/>` +
    `<path d="${Array.from({ length: 9 }, (_, i) => `M${80 + i * 8} ${n2(48 + i * 1.6)}l0 5`).join("")}" class="a3 t"/>` +
    `<path d="M150 80L234 96V104L150 88Z" class="l f"/>` +
    `<path d="${Array.from({ length: 9 }, (_, i) => `M${158 + i * 8.5} ${n2(82 + i * 1.6)}v6`).join("")}" class="t"/>` +
    `<path d="M156 85q8-2 16 1t16 2 16 3 16 3" class="a"/>` +
    `<circle cx="176" cy="88" r="1.3" class="a"/><circle cx="198" cy="92" r="1.3" class="a"/><circle cx="214" cy="95" r="1.3" class="a"/>` +
    `<path d="M168 92V104M220 100V104" class="l"/>`,
  motherlode: () =>
    ground() +
    `<path d="M14 104L32 12L50 104" class="l"/><path d="M18 84H46M22 64H42M26 44H38M29 28H35" class="l"/>` +
    `<path d="M18 84L42 64M22 64L38 44M26 44L35 28M46 84L22 64M42 64L26 44" class="t"/>` +
    `<rect x="26" y="6" width="12" height="7" class="l f"/><path d="M32 13V104" class="a" stroke-dasharray="4 2"/>` +
    `<path d="M60 40H120L112 58H68Z" class="l f"/><rect x="64" y="58" width="52" height="46" class="l f"/>` +
    `<path d="M76 70l10 14M104 70l-10 14" class="t"/><path d="M70 96h40" class="t"/>` +
    `<path d="M116 74L150 54M116 80L150 60" class="l"/>` +
    `<rect x="148" y="40" width="54" height="64" rx="2" class="l f"/>` +
    `<rect x="176" y="6" width="14" height="34" class="l f"/><path d="M176 12h14" class="t"/>` +
    `<circle cx="186" cy="2" r="3" class="t"/><circle cx="194" cy="-2" r="4" class="t"/>` +
    `<rect x="160" y="62" width="30" height="18" rx="2" class="glow"/><path d="M160 62h30v18h-30z" class="a"/>` +
    `<path d="M202 96L208 90H222L228 96Z" class="a f"/><path d="M206 102L212 96H226L232 102Z" class="a f"/>`,
};

export function machineArt(id: MachineId, cls = ""): SVGSVGElement {
  return fromHTML<SVGSVGElement>(SV("0 0 240 120", BP[id](), `ml-bp ${cls}`));
}

// ------------------------------------------------------------------ wallets (monogram tiles: no brand logos)

const WALLET_TONES: Record<string, [string, string, string]> = {
  phantom: ["#ab9ff2", "#7b6be0", "#ffffff"],
  solflare: ["#ffd23f", "#fc7227", "#1b1205"],
  backpack: ["#ff6b6b", "#e33e3f", "#ffffff"],
  glow: ["#c5a8ff", "#7d5cf0", "#ffffff"],
  coinbase: ["#5b8cff", "#1652f0", "#ffffff"],
};

export function walletTile(id: string, name: string, cls = ""): SVGSVGElement {
  const key = id.toLowerCase().replace(/[^a-z]/g, "");
  const tone = WALLET_TONES[key] ?? ["#59616b", "#353a42", "#ece7dc"];
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  const gid = `wg${key || "x"}`;
  return fromHTML<SVGSVGElement>(
    SV(
      "0 0 40 40",
      `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${tone[0]}"/><stop offset="1" stop-color="${tone[1]}"/></linearGradient></defs>` +
        `<rect x="1" y="1" width="38" height="38" rx="9" fill="url(#${gid})"/>` +
        `<rect x="1.5" y="1.5" width="37" height="37" rx="8.5" fill="none" stroke="#fff" stroke-opacity=".28"/>` +
        `<text x="20" y="27.5" text-anchor="middle" font-family="Barlow Condensed, sans-serif" font-weight="700" font-size="21" fill="${tone[2]}">${letter.replace(/[<&>"']/g, "")}</text>`,
      cls,
    ),
  );
}

// ------------------------------------------------------------------ MineOS mark

export function mineosMark(cls = ""): SVGSVGElement {
  return fromHTML<SVGSVGElement>(
    SV(
      "0 0 32 32",
      `<defs><linearGradient id="mo" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd23f"/><stop offset="1" stop-color="#c99500"/></linearGradient></defs>` +
        `<path d="M16 2.5 27.7 9.2v13.6L16 29.5 4.3 22.8V9.2z" fill="#16181c" stroke="url(#mo)" stroke-width="2"/>` +
        `<path d="M9.5 21.5 19 12" stroke="#ece7dc" stroke-width="2.2" stroke-linecap="round"/>` +
        `<path d="M13.3 8.6c4.4-1.6 8.6-.6 11.4 2.7-3.1-1-6.1-.8-8.7.6z" fill="url(#mo)"/>` +
        `<path d="M22.5 21.5 13 12" stroke="#ece7dc" stroke-width="2.2" stroke-linecap="round" opacity=".55"/>`,
      cls,
    ),
  );
}

/** a 3-bar "depth" glyph per ore level (operations + supply rails) */
export function depthGlyph(depth: number, cls = ""): SVGSVGElement {
  let bars = "";
  for (let i = 1; i <= 4; i++) bars += `<rect x="3" y="${2 + (i - 1) * 5}" width="18" height="3.4" rx="1" fill="currentColor" opacity="${i <= depth ? 1 : 0.18}"/>`;
  return fromHTML<SVGSVGElement>(SV("0 0 24 24", bars, cls));
}
