// Fake interiors behind the town's lit windows: the custom_interior emissive atlas (2048 x 1024, 4 x 2 cells of 512).
//   [0] land office  [1] general store  [2] saloon bar  [3] lamp-lit bedroom
//   [4] curtained room  [5] station waiting room  [6] dim storeroom  [7] parlor
// arch.interior_box() unfolds a shallow room box onto one cell: back wall x 51..461 / y 26..450, side walls
// x 0..51 and 461..512 (the outer edge is the window side), floor strip y 450..512 (bottom row = by the window),
// ceiling strip y 0..26. So each cell is painted as one continuous room: wallpaper and wainscot run round the
// walls, the floor boards run toward the window, and the side walls fall into shade.
// Painted, not flat: wallpaper patterns, grained wood, panelled wainscot, objects with light and shadow sides.

const C = 512;
const BACK = { x0: 51, x1: 461, y0: 26, y1: 450 };

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ------------------------------------------------------------------ surfaces
function grainDefs(id, seed, { fx = 0.006, fy = 0.09, dark = 0.55, tint = [0.08, 0.05, 0.02] } = {}) {
  return `<filter id="${id}" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="${fx} ${fy}" numOctaves="4" seed="${seed}"/><feColorMatrix type="matrix" values="0 0 0 0 ${tint[0]}  0 0 0 0 ${tint[1]}  0 0 0 0 ${tint[2]}  ${dark * 2.2} 0 0 0 ${-dark * 0.75}"/></filter>`;
}
const grained = (x, y, w, h, fill, gid, op = 1) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/><rect x="${x}" y="${y}" width="${w}" height="${h}" filter="url(#${gid})" opacity="${op}"/>`;

/** wallpaper pattern defs: damask diamonds / stripes / sprig */
function paperDefs(id, kind, base, ink, s = 1) {
  if (kind === "stripe") {
    return `<pattern id="${id}" width="${26 * s}" height="40" patternUnits="userSpaceOnUse"><rect width="${26 * s}" height="40" fill="${base}"/><rect x="0" width="${7 * s}" height="40" fill="${ink}" opacity="0.55"/><rect x="${11 * s}" width="${2 * s}" height="40" fill="${ink}" opacity="0.35"/></pattern>`;
  }
  if (kind === "sprig") {
    return `<pattern id="${id}" width="${36 * s}" height="${36 * s}" patternUnits="userSpaceOnUse"><rect width="${36 * s}" height="${36 * s}" fill="${base}"/><circle cx="${9 * s}" cy="${9 * s}" r="${3 * s}" fill="${ink}" opacity="0.6"/><path d="M${9 * s},${12 * s} q${3 * s},${5 * s} 0,${9 * s}" stroke="${ink}" stroke-width="${1.2 * s}" fill="none" opacity="0.45"/><circle cx="${27 * s}" cy="${27 * s}" r="${3 * s}" fill="${ink}" opacity="0.6"/><path d="M${27 * s},${30 * s} q${-3 * s},${4 * s} 0,${6 * s}" stroke="${ink}" stroke-width="${1.2 * s}" fill="none" opacity="0.45"/></pattern>`;
  }
  // damask: lozenge + fleuron
  const w = 44 * s, h = 56 * s;
  return `<pattern id="${id}" width="${w}" height="${h}" patternUnits="userSpaceOnUse"><rect width="${w}" height="${h}" fill="${base}"/>
    <path d="M${w / 2},${h * 0.1} C${w * 0.72},${h * 0.3} ${w * 0.72},${h * 0.7} ${w / 2},${h * 0.9} C${w * 0.28},${h * 0.7} ${w * 0.28},${h * 0.3} ${w / 2},${h * 0.1} Z" fill="${ink}" opacity="0.42"/>
    <circle cx="${w / 2}" cy="${h / 2}" r="${4 * s}" fill="${base}" opacity="0.8"/>
    <path d="M0,0 l${4 * s},${7 * s} l${-4 * s},${7 * s} l${-4 * s},${-7 * s} Z M${w},0 l${4 * s},${7 * s} l${-4 * s},${7 * s} l${-4 * s},${-7 * s} Z M0,${h} l${4 * s},${-7 * s} l${-4 * s},${-7 * s} l${-4 * s},${7 * s} Z M${w},${h} l${4 * s},${-7 * s} l${-4 * s},${-7 * s} l${-4 * s},${7 * s} Z" fill="${ink}" opacity="0.35"/></pattern>`;
}

/** panelled wainscot from y0 to the floor line (450) across the whole cell */
function wainscot(y0, wood, gid, { panel = 64, dark = "#000", light = "#fff" } = {}) {
  let s = grained(0, y0, C, 450 - y0, wood, gid);
  const top = y0 + 14, bot = 450 - 22;
  for (let x = 6; x < C - 20; x += panel) {
    const pw = panel - 14;
    s += `<rect x="${x + 7}" y="${top + 6}" width="${pw}" height="${bot - top - 12}" fill="${dark}" opacity="0.18"/>`;
    s += `<rect x="${x + 9}" y="${top + 8}" width="${pw - 4}" height="${bot - top - 16}" fill="${wood}" opacity="0.5"/>`;
    s += `<rect x="${x + 7}" y="${bot - 7}" width="${pw}" height="2" fill="${light}" opacity="0.22"/>`;
    s += `<rect x="${x + 7}" y="${top + 6}" width="2" height="${bot - top - 12}" fill="${light}" opacity="0.14"/>`;
  }
  // chair rail + baseboard
  s += `<rect x="0" y="${y0 - 4}" width="${C}" height="12" fill="${wood}"/><rect x="0" y="${y0 - 4}" width="${C}" height="3" fill="${light}" opacity="0.3"/><rect x="0" y="${y0 + 8}" width="${C}" height="3" fill="${dark}" opacity="0.4"/>`;
  s += `<rect x="0" y="${450 - 20}" width="${C}" height="20" fill="${wood}"/><rect x="0" y="${450 - 20}" width="${C}" height="2" fill="${light}" opacity="0.25"/><rect x="0" y="${448}" width="${C}" height="2" fill="${dark}" opacity="0.5"/>`;
  return s;
}

/** floor strip (boards run toward the window) + ceiling strip */
function floorCeil(floor, gid, ceil = "#2a1c12", rug = null) {
  let s = grained(0, 450, C, 62, floor, gid);
  for (let x = 0; x <= C; x += 22) s += `<line x1="${x}" y1="450" x2="${256 + (x - 256) * 1.18}" y2="512" stroke="#0e0804" stroke-width="2" opacity="0.6"/>`;
  if (rug) s += `<path d="M120,456 L392,456 L420,512 L92,512 Z" fill="${rug}"/><path d="M128,460 L384,460 L408,508 L104,508 Z" fill="none" stroke="#d9b870" stroke-width="2" opacity="0.5"/>`;
  s += `<rect x="0" y="0" width="${C}" height="26" fill="${ceil}"/>`;
  for (let x = 0; x <= C; x += 30) s += `<line x1="${x}" y1="0" x2="${x}" y2="26" stroke="#000" stroke-width="2" opacity="0.35"/>`;
  return s;
}

/** shade + light pool + corners: run last over the painted room */
function lighting(id, lx, ly, { r = 0.7, warm = 0.55, shade = 0.55 } = {}) {
  const defs = `<radialGradient id="${id}l" cx="${lx / C}" cy="${ly / C}" r="${r}"><stop offset="0" stop-color="#ffd38a" stop-opacity="${warm}"/><stop offset="0.45" stop-color="#d9893a" stop-opacity="${warm * 0.35}"/><stop offset="1" stop-color="#d9893a" stop-opacity="0"/></radialGradient>
  <radialGradient id="${id}s" cx="${lx / C}" cy="${ly / C}" r="${r * 1.1}"><stop offset="0.3" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${shade}"/></radialGradient>
  <linearGradient id="${id}wl" x1="0" x2="1"><stop offset="0" stop-color="#000" stop-opacity="0.55"/><stop offset="1" stop-color="#000" stop-opacity="0.2"/></linearGradient>
  <linearGradient id="${id}wr" x1="1" x2="0"><stop offset="0" stop-color="#000" stop-opacity="0.55"/><stop offset="1" stop-color="#000" stop-opacity="0.2"/></linearGradient>
  <linearGradient id="${id}fl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.15"/><stop offset="1" stop-color="#000" stop-opacity="0.5"/></linearGradient>`;
  const body = `<rect width="${C}" height="${C}" fill="url(#${id}s)"/>
  <rect x="0" y="0" width="${BACK.x0}" height="${C}" fill="url(#${id}wl)"/><rect x="${BACK.x1}" y="0" width="${C - BACK.x1}" height="${C}" fill="url(#${id}wr)"/>
  <rect x="0" y="450" width="${C}" height="62" fill="url(#${id}fl)"/><rect x="0" y="0" width="${C}" height="26" fill="#000" opacity="0.35"/>
  <line x1="${BACK.x0}" y1="${BACK.y0}" x2="${BACK.x0}" y2="${BACK.y1}" stroke="#000" stroke-width="3" opacity="0.35"/><line x1="${BACK.x1}" y1="${BACK.y0}" x2="${BACK.x1}" y2="${BACK.y1}" stroke="#000" stroke-width="3" opacity="0.35"/>
  <rect width="${C}" height="${C}" fill="url(#${id}l)"/>`;
  return { defs, body };
}

// ------------------------------------------------------------------ fittings
function pendant(x, y, s = 1, shade = "#2e3a2a") {
  return `<line x1="${x}" y1="0" x2="${x}" y2="${y - 20 * s}" stroke="#120b06" stroke-width="2.5"/>
  <ellipse cx="${x}" cy="${y + 4 * s}" rx="${46 * s}" ry="${20 * s}" fill="#ffcf7a" opacity="0.25"/>
  <path d="M${x - 28 * s},${y} Q${x},${y - 34 * s} ${x + 28 * s},${y} Z" fill="${shade}"/>
  <path d="M${x - 28 * s},${y} Q${x},${y - 34 * s} ${x + 28 * s},${y}" fill="none" stroke="#fff" stroke-width="1.5" opacity="0.25"/>
  <rect x="${x - 5 * s}" y="${y - 26 * s}" width="${10 * s}" height="${8 * s}" fill="#b08a3a"/>
  <ellipse cx="${x}" cy="${y + 3 * s}" rx="${12 * s}" ry="${7 * s}" fill="#fff6dc"/>`;
}

function oilLamp(x, y, s = 1) {
  // y = table top
  return `<ellipse cx="${x}" cy="${y - 34 * s}" rx="${34 * s}" ry="${30 * s}" fill="#ffd28a" opacity="0.28"/>
  <path d="M${x - 14 * s},${y} L${x + 14 * s},${y} L${x + 9 * s},${y - 6 * s} L${x - 9 * s},${y - 6 * s} Z" fill="#9a7a32"/>
  <ellipse cx="${x}" cy="${y - 14 * s}" rx="${13 * s}" ry="${10 * s}" fill="#b8963e"/>
  <path d="M${x - 7 * s},${y - 22 * s} Q${x - 10 * s},${y - 40 * s} ${x - 4 * s},${y - 52 * s} L${x + 4 * s},${y - 52 * s} Q${x + 10 * s},${y - 40 * s} ${x + 7 * s},${y - 22 * s} Z" fill="#fff3d0" opacity="0.92"/>
  <ellipse cx="${x}" cy="${y - 33 * s}" rx="${3 * s}" ry="${6 * s}" fill="#fff"/>`;
}

function frame(x, y, w, h, inner, { gilt = "#8a6a2a", mat = null } = {}) {
  let s = `<rect x="${x - 7}" y="${y - 7}" width="${w + 14}" height="${h + 14}" fill="#000" opacity="0.3" transform="translate(4,5)"/>`;
  s += `<rect x="${x - 7}" y="${y - 7}" width="${w + 14}" height="${h + 14}" fill="${gilt}"/><rect x="${x - 7}" y="${y - 7}" width="${w + 14}" height="3" fill="#fff" opacity="0.3"/>`;
  if (mat) s += `<rect x="${x - 1}" y="${y - 1}" width="${w + 2}" height="${h + 2}" fill="${mat}"/>`;
  s += `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${inner(w, h)}</svg>`;
  return s;
}

const landscape = (w, h) => `<rect width="${w}" height="${h}" fill="#c9a76a"/><rect width="${w}" height="${h * 0.55}" fill="#d9c08a"/>
  <path d="M0,${h * 0.62} L${w * 0.25},${h * 0.32} L${w * 0.45},${h * 0.5} L${w * 0.7},${h * 0.22} L${w},${h * 0.55} L${w},${h} L0,${h} Z" fill="#6a5a3e"/>
  <path d="M0,${h * 0.8} Q${w * 0.5},${h * 0.66} ${w},${h * 0.78} L${w},${h} L0,${h} Z" fill="#4a4026"/>`;

function clock(x, y, r) {
  return `<circle cx="${x + 3}" cy="${y + 4}" r="${r + 5}" fill="#000" opacity="0.3"/><circle cx="${x}" cy="${y}" r="${r + 5}" fill="#4a2e16"/><circle cx="${x}" cy="${y}" r="${r}" fill="#efe4c4"/>
  ${Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    return `<line x1="${x + Math.sin(a) * r * 0.78}" y1="${y - Math.cos(a) * r * 0.78}" x2="${x + Math.sin(a) * r * 0.92}" y2="${y - Math.cos(a) * r * 0.92}" stroke="#2a1a0c" stroke-width="2"/>`;
  }).join("")}
  <line x1="${x}" y1="${y}" x2="${x + r * 0.45}" y2="${y + r * 0.2}" stroke="#1a1008" stroke-width="3"/><line x1="${x}" y1="${y}" x2="${x - r * 0.1}" y2="${y - r * 0.7}" stroke="#1a1008" stroke-width="2"/>`;
}

function counter(x0, x1, top, wood, gid, { rail = false, panels = 5 } = {}) {
  // front of a shop / bar counter from `top` down to the floor line
  let s = `<rect x="${x0 - 2}" y="${top + 6}" width="${x1 - x0 + 4}" height="${450 - top}" fill="#000" opacity="0.25"/>`;
  s += grained(x0, top, x1 - x0, 450 - top, wood, gid);
  const pw = (x1 - x0 - 12) / panels;
  for (let i = 0; i < panels; i++) {
    const px = x0 + 8 + i * pw;
    s += `<rect x="${px}" y="${top + 22}" width="${pw - 8}" height="${450 - top - 44}" fill="#000" opacity="0.22"/><rect x="${px + 3}" y="${top + 25}" width="${pw - 14}" height="${450 - top - 50}" fill="${wood}" opacity="0.55"/><rect x="${px}" y="${450 - 22}" width="${pw - 8}" height="2" fill="#fff" opacity="0.15"/>`;
  }
  s += `<rect x="${x0 - 10}" y="${top - 8}" width="${x1 - x0 + 20}" height="14" fill="${wood}"/><rect x="${x0 - 10}" y="${top - 8}" width="${x1 - x0 + 20}" height="3" fill="#fff" opacity="0.35"/><rect x="${x0 - 10}" y="${top + 6}" width="${x1 - x0 + 20}" height="4" fill="#000" opacity="0.45"/>`;
  if (rail) s += `<rect x="${x0}" y="${450 - 30}" width="${x1 - x0}" height="6" rx="3" fill="#c9a24a"/><rect x="${x0}" y="${450 - 30}" width="${x1 - x0}" height="2" fill="#fff4c0" opacity="0.6"/>`;
  return s;
}

function bottle(x, base, h, color, r) {
  const w = 9 + r() * 4;
  return `<path d="M${x - w / 2},${base} L${x - w / 2},${base - h * 0.62} Q${x - w / 2},${base - h * 0.72} ${x - 2.5},${base - h * 0.8} L${x - 2.5},${base - h} L${x + 2.5},${base - h} L${x + 2.5},${base - h * 0.8} Q${x + w / 2},${base - h * 0.72} ${x + w / 2},${base - h * 0.62} L${x + w / 2},${base} Z" fill="${color}"/>
  <rect x="${x - w / 2 + 2}" y="${base - h * 0.6}" width="2" height="${h * 0.5}" fill="#fff" opacity="0.35"/>${r() < 0.6 ? `<rect x="${x - w / 2}" y="${base - h * 0.42}" width="${w}" height="${h * 0.18}" fill="#e6d6a8" opacity="0.85"/>` : ""}`;
}

function can(x, base, w, h, color, label) {
  return `<rect x="${x}" y="${base - h}" width="${w}" height="${h}" fill="${color}"/><rect x="${x}" y="${base - h * 0.72}" width="${w}" height="${h * 0.42}" fill="${label}"/>
  <rect x="${x + 1}" y="${base - h}" width="2" height="${h}" fill="#fff" opacity="0.28"/><rect x="${x + w - 3}" y="${base - h}" width="3" height="${h}" fill="#000" opacity="0.3"/><ellipse cx="${x + w / 2}" cy="${base - h}" rx="${w / 2}" ry="2" fill="#d8d8d0" opacity="0.6"/>`;
}

function crateBox(x, y, w, h, wood = "#7a5a34") {
  return `<rect x="${x + 4}" y="${y + 5}" width="${w}" height="${h}" fill="#000" opacity="0.35"/><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${wood}"/>
  ${[0.33, 0.66].map((f) => `<line x1="${x}" y1="${y + h * f}" x2="${x + w}" y2="${y + h * f}" stroke="#2a1a0c" stroke-width="2" opacity="0.7"/>`).join("")}
  <rect x="${x}" y="${y}" width="6" height="${h}" fill="#4a3018"/><rect x="${x + w - 6}" y="${y}" width="6" height="${h}" fill="#4a3018"/><line x1="${x + 6}" y1="${y + h - 4}" x2="${x + w - 6}" y2="${y + 4}" stroke="#4a3018" stroke-width="6"/>
  <rect x="${x}" y="${y}" width="${w}" height="2" fill="#fff" opacity="0.2"/>`;
}

function sackShape(x, base, w, h, fill = "#b39a6a") {
  return `<ellipse cx="${x + 4}" cy="${base}" rx="${w / 2 + 2}" ry="6" fill="#000" opacity="0.35"/><path d="M${x - w / 2},${base} Q${x - w / 2 - 6},${base - h * 0.6} ${x - w * 0.2},${base - h * 0.88} L${x - 6},${base - h} L${x + 6},${base - h} L${x + w * 0.2},${base - h * 0.88} Q${x + w / 2 + 6},${base - h * 0.6} ${x + w / 2},${base} Z" fill="${fill}"/>
  <path d="M${x - w * 0.2},${base - h * 0.86} L${x + w * 0.2},${base - h * 0.86}" stroke="#5a4020" stroke-width="3"/><path d="M${x + w * 0.15},${base} Q${x + w / 2 + 2},${base - h * 0.5} ${x + w * 0.2},${base - h * 0.85}" fill="none" stroke="#000" stroke-width="6" opacity="0.18"/>`;
}

function barrelShape(x, base, w, h, wood = "#6a4a2a") {
  return `<ellipse cx="${x + 5}" cy="${base}" rx="${w / 2 + 3}" ry="6" fill="#000" opacity="0.35"/><path d="M${x - w * 0.42},${base} Q${x - w / 2 - 4},${base - h / 2} ${x - w * 0.42},${base - h} L${x + w * 0.42},${base - h} Q${x + w / 2 + 4},${base - h / 2} ${x + w * 0.42},${base} Z" fill="${wood}"/>
  ${[0.12, 0.3, 0.7, 0.88].map((f) => `<rect x="${x - w / 2}" y="${base - h * f - 3}" width="${w}" height="5" fill="#2a2420"/>`).join("")}
  ${[-0.25, 0, 0.25].map((f) => `<line x1="${x + w * f}" y1="${base - h}" x2="${x + w * f * 1.1}" y2="${base}" stroke="#2a1a0c" stroke-width="1.5" opacity="0.5"/>`).join("")}
  <path d="M${x + w * 0.22},${base - h} Q${x + w / 2 + 2},${base - h / 2} ${x + w * 0.22},${base}" fill="none" stroke="#000" stroke-width="8" opacity="0.25"/>`;
}

function figure(x, base, s = 1, hat = true, tone = "#1a120c") {
  // a patron's silhouette from the waist up (stands behind a counter top at `base`)
  return `<path d="M${x - 34 * s},${base} Q${x - 36 * s},${base - 60 * s} ${x - 18 * s},${base - 74 * s} L${x + 18 * s},${base - 74 * s} Q${x + 36 * s},${base - 60 * s} ${x + 34 * s},${base} Z" fill="${tone}"/>
  <rect x="${x - 7 * s}" y="${base - 86 * s}" width="${14 * s}" height="${14 * s}" fill="${tone}"/><ellipse cx="${x}" cy="${base - 98 * s}" rx="${15 * s}" ry="${18 * s}" fill="${tone}"/>
  ${hat ? `<ellipse cx="${x}" cy="${base - 110 * s}" rx="${30 * s}" ry="${6 * s}" fill="${tone}"/><path d="M${x - 16 * s},${base - 110 * s} Q${x - 16 * s},${base - 132 * s} ${x},${base - 130 * s} Q${x + 16 * s},${base - 132 * s} ${x + 16 * s},${base - 110 * s} Z" fill="${tone}"/>` : ""}
  <path d="M${x + 18 * s},${base - 70 * s} Q${x + 34 * s},${base - 64 * s} ${x + 31 * s},${base - 40 * s}" fill="none" stroke="#e8b070" stroke-width="${2 * s}" opacity="0.35"/>`;
}

// ------------------------------------------------------------------ the rooms
function landOffice(p) {
  const r = rng(11);
  const d = [grainDefs(p + "g", 4), grainDefs(p + "g2", 9, { fx: 0.004, fy: 0.12 }), paperDefs(p + "w", "damask", "#7a6a48", "#4a3c22")];
  let s = `<rect width="${C}" height="${C}" fill="url(#${p}w)"/>`;
  s += wainscot(300, "#5a3a20", p + "g");
  s += floorCeil("#4a3018", p + "g2");
  // big claims map
  s += frame(76, 70, 196, 150, (w, h) => {
    let m = `<rect width="${w}" height="${h}" fill="#dccb98"/>`;
    for (let i = 0; i <= 10; i++) m += `<line x1="${(w * i) / 10}" y1="0" x2="${(w * i) / 10}" y2="${h}" stroke="#7a5a2a" stroke-width="0.8" opacity="0.55"/>`;
    for (let j = 0; j <= 8; j++) m += `<line x1="0" y1="${(h * j) / 8}" x2="${w}" y2="${(h * j) / 8}" stroke="#7a5a2a" stroke-width="0.8" opacity="0.55"/>`;
    m += `<path d="M10,${h * 0.7} C${w * 0.3},${h * 0.5} ${w * 0.5},${h * 0.85} ${w - 10},${h * 0.3}" stroke="#3a6a9a" stroke-width="3" fill="none"/>`;
    for (let k = 0; k < 9; k++) m += `<rect x="${Math.floor(r() * 9) * (w / 10) + 1}" y="${Math.floor(r() * 7) * (h / 8) + 1}" width="${w / 10 - 2}" height="${h / 8 - 2}" fill="#9a2a1a" opacity="0.55"/>`;
    return m + `<rect x="4" y="4" width="${w - 8}" height="${h - 8}" fill="none" stroke="#5a3a1a" stroke-width="2"/>`;
  }, { gilt: "#5a3a1c" });
  s += frame(300, 86, 66, 86, (w, h) => `<rect width="${w}" height="${h}" fill="#e6dcc0"/>${[16, 26, 34, 42, 50, 58].map((y, i) => `<rect x="10" y="${y}" width="${i ? w - 20 : w - 30}" height="${i ? 2 : 5}" fill="#3a2a1a" opacity="0.6"/>`).join("")}<circle cx="${w / 2}" cy="${h - 14}" r="7" fill="#9a2a1a"/>`, { gilt: "#9a7a3a" });
  s += clock(420, 70, 24);
  // pigeonhole cabinet (right)
  s += grained(386, 120, 70, 180, "#4a2e18", p + "g");
  for (let j = 0; j < 6; j++) for (let i = 0; i < 3; i++) {
    s += `<rect x="${392 + i * 21}" y="${128 + j * 28}" width="17" height="22" fill="#1a1008"/>`;
    if (r() < 0.7) s += `<rect x="${394 + i * 21}" y="${136 + j * 28 + r() * 4}" width="13" height="${8 + r() * 6}" fill="#e8dcb8" opacity="0.85"/>`;
  }
  // counter with ledger, ink, lamp
  s += counter(40, 472, 352, "#5a3418", p + "g", { panels: 6 });
  s += `<path d="M150,346 L250,346 L256,338 L144,338 Z" fill="#efe4c4"/><line x1="200" y1="338" x2="200" y2="346" stroke="#8a7a5a" stroke-width="1.5"/>${[0, 1, 2].map((k) => `<line x1="${152 + k * 3}" y1="${341 + k * 2}" x2="${196}" y2="${341 + k * 2}" stroke="#3a2a1a" stroke-width="0.8" opacity="0.6"/>`).join("")}`;
  s += `<rect x="270" y="334" width="12" height="10" fill="#1a1a2a"/><line x1="280" y1="334" x2="292" y2="316" stroke="#e8dcc0" stroke-width="2"/>`;
  s += oilLamp(100, 346, 1.1);
  s += pendant(256, 52, 1.1, "#2c3a28");
  const L = lighting(p + "L", 256, 150, { r: 0.75, warm: 0.5, shade: 0.5 });
  return { defs: d.join("") + L.defs, body: s + L.body };
}

function store(p) {
  const r = rng(5);
  const d = [grainDefs(p + "g", 6), grainDefs(p + "g2", 12, { fx: 0.004, fy: 0.12 }), paperDefs(p + "w", "stripe", "#6a5a3c", "#4a3c24")];
  let s = `<rect width="${C}" height="${C}" fill="url(#${p}w)"/>`;
  s += floorCeil("#4a3018", p + "g2");
  // floor-to-ceiling shelving across the back + round the sides
  s += grained(0, 30, C, 330, "#4e3218", p + "g");
  const shelves = [96, 154, 212, 270];
  const cols = ["#8a2a1a", "#c9b07a", "#2e4a34", "#d8cdb0", "#6a4a2a", "#24385a", "#a8742a", "#5a1e1a"];
  for (const y of shelves) {
    s += `<rect x="0" y="${y}" width="${C}" height="8" fill="#2e1c0c"/><rect x="0" y="${y}" width="${C}" height="2" fill="#fff" opacity="0.18"/><rect x="0" y="${y + 8}" width="${C}" height="6" fill="#000" opacity="0.3"/>`;
    let x = 4;
    while (x < C - 16) {
      const k = r();
      if (k < 0.45) {
        const w = 14 + r() * 6, h = 22 + r() * 16;
        s += can(x, y, w, h, ["#8a8a80", "#9a6a3a", "#5a5a52"][Math.floor(r() * 3)], cols[Math.floor(r() * cols.length)]);
        x += w + 2;
      } else if (k < 0.65) {
        const w = 28 + r() * 16, h = 18 + r() * 22;
        s += `<rect x="${x}" y="${y - h}" width="${w}" height="${h}" fill="${cols[Math.floor(r() * cols.length)]}"/><rect x="${x + 4}" y="${y - h + 5}" width="${w - 8}" height="${h * 0.35}" fill="#e8dcb8" opacity="0.7"/><rect x="${x + w - 4}" y="${y - h}" width="4" height="${h}" fill="#000" opacity="0.3"/>`;
        x += w + 3;
      } else if (k < 0.8) {
        const w = 16, h = 26 + r() * 10;
        s += `<rect x="${x}" y="${y - h}" width="${w}" height="${h}" rx="4" fill="#c8d0b8" opacity="0.75"/><rect x="${x + 2}" y="${y - h + 8}" width="${w - 4}" height="${h - 10}" fill="${cols[Math.floor(r() * cols.length)]}" opacity="0.7"/><rect x="${x + 1}" y="${y - h - 4}" width="${w - 2}" height="5" fill="#6a5a3a"/><rect x="${x + 3}" y="${y - h + 4}" width="2" height="${h - 8}" fill="#fff" opacity="0.5"/>`;
        x += w + 3;
      } else {
        // bolts of cloth lying on the shelf
        const w = 40 + r() * 20, h = 13;
        const c = cols[Math.floor(r() * cols.length)];
        for (let k2 = 0; k2 < 2; k2++) s += `<rect x="${x}" y="${y - h * (k2 + 1)}" width="${w}" height="${h - 1}" rx="5" fill="${c}"/><rect x="${x}" y="${y - h * (k2 + 1)}" width="${w}" height="3" fill="#fff" opacity="0.2"/>`;
        x += w + 4;
      }
    }
  }
  for (const x of [8, 130, 256, 382, 504]) s += `<rect x="${x - 5}" y="30" width="10" height="330" fill="#2e1c0c"/><rect x="${x - 5}" y="30" width="2" height="330" fill="#fff" opacity="0.12"/>`;
  // drawers under the shelves
  for (let j = 0; j < 2; j++) for (let i = 0; i < 12; i++) {
    const x = 6 + i * 42, y = 290 + j * 34;
    s += `<rect x="${x}" y="${y}" width="38" height="30" fill="#5a3a1c"/><rect x="${x}" y="${y}" width="38" height="2" fill="#fff" opacity="0.15"/><rect x="${x + 13}" y="${y + 12}" width="12" height="6" fill="#d9c27a"/><rect x="${x + 12}" y="${y + 20}" width="14" height="3" fill="#e8dcb8" opacity="0.6"/>`;
  }
  // counter with a brass scale, coffee mill, candy jars
  s += counter(70, 442, 372, "#5a3418", p + "g", { panels: 5 });
  s += `<rect x="110" y="352" width="60" height="12" fill="#b8963e"/><rect x="136" y="324" width="8" height="30" fill="#b8963e"/><path d="M104,326 L176,326" stroke="#b8963e" stroke-width="3"/><path d="M98,332 Q112,342 126,332 Z M154,332 Q168,342 182,332 Z" fill="#c9a44a"/>`;
  s += `<rect x="330" y="334" width="34" height="30" fill="#5a1a12"/><circle cx="347" cy="330" r="12" fill="#2a2a2a"/><line x1="347" y1="318" x2="362" y2="306" stroke="#2a2a2a" stroke-width="3"/>`;
  for (let k = 0; k < 3; k++) s += `<rect x="${386 + k * 18}" y="${340 - k * 2}" width="15" height="${24 + k * 2}" rx="4" fill="#d8e0d0" opacity="0.7"/><rect x="${388 + k * 18}" y="${350 - k * 2}" width="11" height="${12 + k * 2}" fill="${["#c83a2a", "#e8c040", "#4a8a3a"][k]}" opacity="0.8"/>`;
  // sacks + barrel in front (by the window)
  s += sackShape(36, 470, 46, 64) + sackShape(470, 474, 50, 70, "#a88e5e") + barrelShape(420, 500, 54, 70);
  s += pendant(150, 50, 1.0, "#3a2e1e") + pendant(370, 50, 1.0, "#3a2e1e");
  const L = lighting(p + "L", 256, 140, { r: 0.85, warm: 0.6, shade: 0.36 });
  return { defs: d.join("") + L.defs, body: s + L.body };
}

function saloon(p) {
  const r = rng(7);
  const d = [grainDefs(p + "g", 8, { dark: 0.6 }), grainDefs(p + "g2", 13, { fx: 0.004, fy: 0.12 }), paperDefs(p + "w", "damask", "#6a2a1e", "#3a120c"),
    `<linearGradient id="${p}m" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b8c4c4"/><stop offset="0.35" stop-color="#7a8a8a"/><stop offset="0.55" stop-color="#c8d0c8"/><stop offset="1" stop-color="#5a6262"/></linearGradient>`];
  let s = `<rect width="${C}" height="${C}" fill="url(#${p}w)"/>`;
  s += floorCeil("#3a2412", p + "g2");
  // back bar: carved columns, arched mirrors, bottle shelves
  s += grained(52, 40, 408, 300, "#3a1e10", p + "g");
  for (const [mx, mw] of [[70, 170], [272, 170]]) {
    s += `<path d="M${mx},212 L${mx},86 Q${mx + mw / 2},48 ${mx + mw},86 L${mx + mw},212 Z" fill="#c9a24a"/>`;
    s += `<path d="M${mx + 6},208 L${mx + 6},90 Q${mx + mw / 2},56 ${mx + mw - 6},90 L${mx + mw - 6},208 Z" fill="url(#${p}m)" opacity="0.85"/>`;
    s += `<path d="M${mx + 20},200 L${mx + 60},80 L${mx + 74},80 L${mx + 34},200 Z" fill="#fff" opacity="0.18"/>`;
    // reflected lamps + room
    s += `<ellipse cx="${mx + mw / 2}" cy="110" rx="10" ry="6" fill="#fff4d0" opacity="0.8"/><rect x="${mx + 6}" y="160" width="${mw - 12}" height="48" fill="#3a1a10" opacity="0.5"/>`;
  }
  for (const x of [58, 246, 452]) s += `<rect x="${x - 8}" y="44" width="16" height="296" fill="#2a140a"/><rect x="${x - 8}" y="44" width="3" height="296" fill="#fff" opacity="0.12"/><rect x="${x - 12}" y="40" width="24" height="10" fill="#4a2a14"/>`;
  s += `<rect x="40" y="34" width="432" height="14" fill="#4a2814"/><rect x="40" y="34" width="432" height="3" fill="#fff" opacity="0.2"/>`;
  // bottle shelves in front of the mirrors
  const bc = ["#2e4a1e", "#6a3a10", "#3a0e0a", "#a8822a", "#1a2a1a", "#8a5a1a"];
  for (const y of [208, 266]) {
    s += `<rect x="52" y="${y}" width="408" height="8" fill="#2a140a"/><rect x="52" y="${y}" width="408" height="2" fill="#c9a24a" opacity="0.5"/>`;
    for (let x = 70; x < 446; x += 15 + r() * 6) s += bottle(x, y, 34 + r() * 16, bc[Math.floor(r() * bc.length)], r);
  }
  // back-bar cabinet
  s += grained(52, 274, 408, 66, "#2e180c", p + "g");
  for (let i = 0; i < 6; i++) s += `<rect x="${60 + i * 67}" y="282" width="58" height="50" fill="#000" opacity="0.25"/><circle cx="${110 + i * 67}" cy="307" r="2.5" fill="#c9a24a"/>`;
  // patrons at the bar
  s += figure(150, 372, 0.95, true, "#140c08") + figure(330, 374, 1.05, true, "#1a100a") + figure(395, 376, 0.9, false, "#120a06");
  // the bar: polished front, brass foot rail, spittoon
  s += counter(30, 482, 366, "#4a2410", p + "g", { rail: true, panels: 7 });
  s += `<rect x="120" y="350" width="12" height="16" fill="#c8a040" opacity="0.8"/><rect x="300" y="352" width="10" height="14" fill="#e8e0c0" opacity="0.5"/><rect x="230" y="340" width="7" height="26" fill="#2e4a1e"/>`;
  s += `<ellipse cx="96" cy="496" rx="18" ry="7" fill="#9a7a2a"/><path d="M80,496 Q78,478 90,474 L102,474 Q114,478 112,496 Z" fill="#b8963e"/>`;
  s += pendant(150, 52, 1.0, "#5a1a10") + pendant(362, 52, 1.0, "#5a1a10");
  const L = lighting(p + "L", 256, 130, { r: 0.78, warm: 0.5, shade: 0.5 });
  return { defs: d.join("") + L.defs, body: s + L.body };
}

function bedroom(p) {
  const d = [grainDefs(p + "g", 14), grainDefs(p + "g2", 15, { fx: 0.004, fy: 0.12 }), paperDefs(p + "w", "stripe", "#8a7250", "#6a5236", 1.1)];
  let s = `<rect width="${C}" height="${C}" fill="url(#${p}w)"/>`;
  s += wainscot(330, "#5a3a20", p + "g", { panel: 80 });
  s += floorCeil("#4a3018", p + "g2", "#2a1c12", "#6a2a22");
  // iron bedstead + quilt
  s += `<path d="M60,450 L60,250 M200,450 L200,250" stroke="#2a2a2a" stroke-width="7"/>${[0, 1, 2, 3, 4, 5].map((i) => `<line x1="${76 + i * 22}" y1="270" x2="${76 + i * 22}" y2="340" stroke="#2a2a2a" stroke-width="3"/>`).join("")}<path d="M60,262 Q130,238 200,262" stroke="#2a2a2a" stroke-width="6" fill="none"/><circle cx="60" cy="246" r="7" fill="#b8963e"/><circle cx="200" cy="246" r="7" fill="#b8963e"/>`;
  s += `<rect x="54" y="340" width="230" height="70" fill="#d9ccb0"/><path d="M54,360 L284,360 L284,410 L54,410 Z" fill="#7a2e26"/>${[0, 1, 2, 3, 4].map((i) => `<rect x="${60 + i * 46}" y="366" width="40" height="40" fill="${i % 2 ? "#a8823a" : "#5a6a3a"}" opacity="0.55"/>`).join("")}<rect x="62" y="328" width="80" height="24" rx="10" fill="#efe6d0"/>`;
  // dresser with mirror + lamp
  s += `<rect x="330" y="300" width="120" height="110" fill="#4a2a14"/><rect x="330" y="300" width="120" height="3" fill="#fff" opacity="0.2"/>${[0, 1, 2].map((i) => `<rect x="338" y="${312 + i * 32}" width="104" height="26" fill="#000" opacity="0.22"/><circle cx="390" cy="${325 + i * 32}" r="3" fill="#c9a24a"/>`).join("")}`;
  s += `<ellipse cx="390" cy="230" rx="40" ry="54" fill="#5a3418"/><ellipse cx="390" cy="230" rx="32" ry="46" fill="#9aa8a8" opacity="0.8"/><path d="M372,200 L392,190 L380,262 L366,262 Z" fill="#fff" opacity="0.18"/>`;
  s += oilLamp(430, 300, 1.15);
  s += frame(232, 100, 70, 54, landscape, { gilt: "#8a6a2a" });
  const L = lighting(p + "L", 420, 250, { r: 0.85, warm: 0.6, shade: 0.55 });
  return { defs: d.join("") + L.defs, body: s + L.body };
}

function curtained(p) {
  const d = [`<pattern id="${p}lace" width="18" height="18" patternUnits="userSpaceOnUse"><rect width="18" height="18" fill="#efe2c0"/><circle cx="9" cy="9" r="4" fill="none" stroke="#b8a070" stroke-width="1.5"/><circle cx="0" cy="0" r="2" fill="#b8a070"/><circle cx="18" cy="18" r="2" fill="#b8a070"/></pattern>`,
    `<linearGradient id="${p}fold" x1="0" x2="1">${Array.from({ length: 9 }, (_, i) => `<stop offset="${i / 8}" stop-color="#000" stop-opacity="${i % 2 ? 0.0 : 0.35}"/>`).join("")}</linearGradient>`,
    `<radialGradient id="${p}glow" cx="0.5" cy="0.45" r="0.6"><stop offset="0" stop-color="#ffd9a0"/><stop offset="1" stop-color="#a8662a"/></radialGradient>`];
  let s = `<rect width="${C}" height="${C}" fill="url(#${p}glow)"/>`;
  s += `<rect x="40" y="0" width="432" height="512" fill="url(#${p}lace)" opacity="0.8"/><rect x="40" y="0" width="432" height="512" fill="url(#${p}fold)" opacity="0.6"/>`;
  // drapes tied back to the sides (the window shows mostly lit lace, not a red panel)
  s += `<path d="M0,0 L132,0 C112,120 60,200 64,260 C70,330 96,420 92,512 L0,512 Z" fill="#5a1a16"/><path d="M512,0 L380,0 C400,120 452,200 448,260 C442,330 416,420 420,512 L512,512 Z" fill="#5a1a16"/>`;
  for (let i = 0; i < 4; i++) s += `<path d="M${16 + i * 28},0 C${12 + i * 22},120 ${10 + i * 12},230 ${8 + i * 18},512" stroke="#2a0806" stroke-width="8" fill="none" opacity="0.5"/><path d="M${496 - i * 28},0 C${500 - i * 22},120 ${502 - i * 12},230 ${504 - i * 18},512" stroke="#2a0806" stroke-width="8" fill="none" opacity="0.5"/>`;
  s += `<path d="M58,250 Q80,262 70,280" stroke="#c9a24a" stroke-width="5" fill="none"/><path d="M454,250 Q432,262 442,280" stroke="#c9a24a" stroke-width="5" fill="none"/>`;
  s += `<rect x="150" y="300" width="212" height="12" fill="#3a2414" opacity="0.6"/><rect x="236" y="250" width="40" height="50" fill="#3a2414" opacity="0.45"/>`;
  s += `<rect x="0" y="0" width="512" height="26" fill="#3a1a10"/><rect x="0" y="22" width="512" height="10" fill="#8a6a2a"/>`;
  s += `<rect x="0" y="450" width="512" height="62" fill="#3a2414"/>`;
  return { defs: d.join(""), body: s + `<rect width="${C}" height="${C}" fill="#000" opacity="0.1"/>` };
}

function waiting(p) {
  const d = [grainDefs(p + "g", 16), grainDefs(p + "g2", 17, { fx: 0.004, fy: 0.12 }), paperDefs(p + "w", "sprig", "#8a7a56", "#5a4a2e")];
  let s = `<rect width="${C}" height="${C}" fill="url(#${p}w)"/>`;
  s += wainscot(290, "#6a4424", p + "g", { panel: 70 });
  s += floorCeil("#4e3420", p + "g2");
  s += clock(256, 104, 34);
  // timetable board + ticket window grille
  s += `<rect x="80" y="70" width="110" height="140" fill="#1e1c18"/><rect x="74" y="64" width="122" height="152" fill="none" stroke="#5a3a1c" stroke-width="8"/><rect x="88" y="78" width="94" height="12" fill="#e8dcb8" opacity="0.8"/>${Array.from({ length: 9 }, (_, i) => `<rect x="90" y="${100 + i * 12}" width="${54 + (i % 3) * 10}" height="3" fill="#e8dcb8" opacity="0.6"/><rect x="160" y="${100 + i * 12}" width="18" height="3" fill="#e8dcb8" opacity="0.6"/>`).join("")}`;
  s += `<rect x="330" y="120" width="110" height="160" fill="#4a2e16"/><rect x="342" y="132" width="86" height="104" fill="#e8c88a" opacity="0.7"/>${Array.from({ length: 7 }, (_, i) => `<line x1="${348 + i * 12}" y1="132" x2="${348 + i * 12}" y2="236" stroke="#2a2420" stroke-width="3"/>`).join("")}<rect x="336" y="240" width="98" height="12" fill="#5a3a1c"/><rect x="350" y="62" width="70" height="20" fill="#2a1a0c"/><rect x="356" y="68" width="58" height="8" fill="#d9b860" opacity="0.8"/>`;
  // benches
  for (const x of [56, 300]) s += `<rect x="${x}" y="356" width="170" height="14" fill="#3a2410"/><rect x="${x}" y="310" width="170" height="10" fill="#3a2410"/><rect x="${x}" y="326" width="170" height="10" fill="#3a2410"/><rect x="${x + 8}" y="370" width="10" height="60" fill="#1e140a"/><rect x="${x + 152}" y="370" width="10" height="60" fill="#1e140a"/><rect x="${x}" y="356" width="170" height="3" fill="#fff" opacity="0.15"/>`;
  // potbelly stove in the corner
  s += `<ellipse cx="478" cy="410" rx="30" ry="40" fill="#1e1e1e"/><rect x="458" y="360" width="40" height="16" fill="#2a2a2a"/><rect x="470" y="30" width="16" height="330" fill="#1e1e1e"/><ellipse cx="478" cy="420" rx="12" ry="6" fill="#ff8a3a" opacity="0.8"/>`;
  s += pendant(130, 46, 0.9, "#2e2e26") + pendant(390, 46, 0.9, "#2e2e26");
  const L = lighting(p + "L", 256, 140, { r: 0.8, warm: 0.45, shade: 0.5 });
  return { defs: d.join("") + L.defs, body: s + L.body };
}

function storeroom(p) {
  const r = rng(3);
  const d = [grainDefs(p + "g", 18, { fx: 0.003, fy: 0.05 }), grainDefs(p + "g2", 19, { fx: 0.004, fy: 0.12 })];
  let s = grained(0, 0, C, C, "#4a3420", p + "g");
  for (let x = 0; x < C; x += 34) s += `<line x1="${x}" y1="26" x2="${x}" y2="450" stroke="#1a1008" stroke-width="3" opacity="0.6"/>`;
  s += floorCeil("#3a2614", p + "g2", "#1e140c");
  // shelf with tins + lantern
  s += `<rect x="60" y="140" width="400" height="8" fill="#2a1a0c"/>`;
  for (let x = 70; x < 440; x += 22 + r() * 12) s += can(x, 140, 16, 20 + r() * 12, "#6a6a62", ["#7a2a1a", "#c9b07a", "#3a4a2a"][Math.floor(r() * 3)]);
  s += crateBox(60, 300, 120, 100) + crateBox(80, 220, 90, 80, "#8a6a40") + crateBox(190, 330, 100, 80, "#6a4a28");
  s += barrelShape(340, 450, 74, 112) + sackShape(430, 452, 60, 84) + sackShape(250, 456, 50, 60, "#a8925e");
  s += `<line x1="380" y1="0" x2="380" y2="100" stroke="#120a06" stroke-width="2"/>` + oilLamp(380, 150, 0.9);
  const L = lighting(p + "L", 380, 130, { r: 0.65, warm: 0.4, shade: 0.75 });
  return { defs: d.join("") + L.defs, body: s + L.body };
}

function parlor(p) {
  const d = [grainDefs(p + "g", 21), grainDefs(p + "g2", 22, { fx: 0.004, fy: 0.12 }), paperDefs(p + "w", "damask", "#6a4a52", "#3a2430", 0.9)];
  let s = `<rect width="${C}" height="${C}" fill="url(#${p}w)"/>`;
  s += wainscot(320, "#4a2a18", p + "g", { panel: 72 });
  s += floorCeil("#3e2614", p + "g2", "#2a1a12", "#5a2a2a");
  // portrait + mirror
  s += frame(250, 80, 92, 116, (w, h) => `<rect width="${w}" height="${h}" fill="#3a2a1e"/><ellipse cx="${w / 2}" cy="${h * 0.42}" rx="${w * 0.2}" ry="${h * 0.17}" fill="#c99a76"/><path d="M${w * 0.18},${h} Q${w * 0.22},${h * 0.6} ${w / 2},${h * 0.6} Q${w * 0.78},${h * 0.6} ${w * 0.82},${h} Z" fill="#1a1a22"/><path d="M${w * 0.3},${h * 0.36} Q${w / 2},${h * 0.12} ${w * 0.7},${h * 0.36} L${w * 0.7},${h * 0.3} Q${w / 2},${h * 0.18} ${w * 0.3},${h * 0.3} Z" fill="#2a1a10"/>`, { gilt: "#a8822e" });
  // upright piano + candle
  s += `<rect x="64" y="236" width="150" height="190" fill="#1e120a"/><rect x="64" y="236" width="150" height="4" fill="#fff" opacity="0.2"/><rect x="70" y="330" width="138" height="16" fill="#efe6d0"/>${Array.from({ length: 12 }, (_, i) => `<rect x="${74 + i * 11}" y="330" width="5" height="9" fill="#111"/>`).join("")}<rect x="78" y="250" width="122" height="64" fill="#2a1a10"/><rect x="120" y="292" width="40" height="30" fill="#e8dcc0" opacity="0.8"/>`;
  s += `<rect x="96" y="208" width="6" height="28" fill="#efe6d0"/><ellipse cx="99" cy="204" rx="4" ry="7" fill="#fff4c0"/><ellipse cx="99" cy="206" rx="22" ry="22" fill="#ffd28a" opacity="0.3"/>`;
  // settee + side table with lamp
  s += `<path d="M268,420 L268,350 Q268,318 300,318 L420,318 Q452,318 452,350 L452,420 Z" fill="#5a1a1e"/><rect x="262" y="380" width="196" height="44" rx="12" fill="#6a2226"/><rect x="262" y="380" width="196" height="4" fill="#fff" opacity="0.15"/>${[300, 360, 420].map((x) => `<circle cx="${x}" cy="342" r="3" fill="#2a0a0c"/>`).join("")}`;
  s += `<rect x="466" y="330" width="40" height="8" fill="#3a2214"/><rect x="482" y="338" width="8" height="90" fill="#3a2214"/>` + oilLamp(486, 330, 1.0);
  const L = lighting(p + "L", 300, 230, { r: 0.8, warm: 0.5, shade: 0.55 });
  return { defs: d.join("") + L.defs, body: s + L.body };
}

export function interiorAtlasSvg() {
  const W = 2048, H = 1024;
  const rooms = [landOffice, store, saloon, bedroom, curtained, waiting, storeroom, parlor].map((f, i) => f(`r${i}`));
  const cell = (i, room) => `<svg x="${(i % 4) * C}" y="${Math.floor(i / 4) * C}" width="${C}" height="${C}" viewBox="0 0 ${C} ${C}"><defs>${room.defs}</defs>${room.body}</svg>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${rooms.map((room, i) => cell(i, room)).join("")}</svg>`;
}
