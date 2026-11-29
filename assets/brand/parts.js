// GoldRush brand parts: SVG snippets shared by the logo and banner sheets (classic script → globals, works over file://).
// Every part is drawn around its own origin; place it with a transform at the call site.
/* eslint-disable no-unused-vars */
const GR = {
  ink: "#0c0d10",
  ink2: "#171a1f",
  bone: "#ece7dc",
  yellow: "#f2b705",
  gold: ["#fff1b8", "#ffe58f", "#ffd84a", "#ffd23f", "#f2b705", "#e3a300", "#c98f00", "#b98a00", "#a36d00", "#8f5e00", "#6f4a00"],
};

/** in-game logotype gradient (src/ui/title.css .ml-logo__word), as an SVG vertical gradient */
GR.goldTextGrad = (id = "goldText") => `
  <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#fff6cf"/><stop offset=".16" stop-color="#ffd84a"/><stop offset=".34" stop-color="#f2b705"/>
    <stop offset=".5" stop-color="#b07800"/><stop offset=".53" stop-color="#6f4a00"/><stop offset=".6" stop-color="#c98f00"/>
    <stop offset=".74" stop-color="#ffcf3a"/><stop offset=".84" stop-color="#ffe58f"/><stop offset="1" stop-color="#a36d00"/>
  </linearGradient>`;

/** same ramp for CSS background-clip:text */
GR.goldTextCss =
  "linear-gradient(180deg,#fff6cf 0%,#ffd84a 16%,#f2b705 34%,#b07800 50%,#6f4a00 53%,#c98f00 60%,#ffcf3a 74%,#ffe58f 84%,#a36d00 100%)";

// ---------------------------------------------------------------- nugget: faceted low-poly lump, ~ x ±100, y ±70, light from top-left
const NUG_P = {
  P0: [-96, 8], P1: [-82, -34], P2: [-42, -62], P3: [8, -71], P4: [56, -56], P5: [93, -22], P6: [101, 18],
  P7: [72, 54], P8: [22, 69], P9: [-34, 63], P10: [-79, 41],
  C1: [-34, -18], C2: [26, -24], C3: [6, 24], C4: [-50, 22], C5: [60, 14],
};
const NUG_T = [
  ["P1", "P2", "C1", 1], ["P2", "P3", "C1", 0], ["P3", "C2", "C1", 3], ["P3", "P4", "C2", 2], ["P4", "P5", "C2", 4],
  ["P5", "C5", "C2", 5], ["P5", "P6", "C5", 6], ["P6", "P7", "C5", 8], ["C5", "P7", "C3", 7], ["C2", "C5", "C3", 5],
  ["C1", "C2", "C3", 4], ["P7", "P8", "C3", 9], ["P8", "P9", "C3", 8], ["C4", "C3", "P9", 6], ["C1", "C3", "C4", 3],
  ["P0", "P1", "C1", 2], ["P0", "C1", "C4", 4], ["P0", "C4", "P10", 5], ["P10", "C4", "P9", 7],
];
const NUG_SIL = ["P0", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9", "P10"];
/** @param pal 11-step ramp light→dark (defaults to gold); outline: optional stroke colour around the silhouette */
GR.nugget = ({ pal = GR.gold, outline = null, ow = 6 } = {}) => {
  const pt = (k) => NUG_P[k].join(",");
  const tris = NUG_T.map(([a, b, c, s]) => `<polygon points="${pt(a)} ${pt(b)} ${pt(c)}" fill="${pal[s]}" stroke="${pal[s]}" stroke-width=".8" stroke-linejoin="round"/>`).join("");
  const out = outline ? `<polygon points="${NUG_SIL.map(pt).join(" ")}" fill="none" stroke="${outline}" stroke-width="${ow}" stroke-linejoin="round"/>` : "";
  return `<g>${out}${tris}</g>`;
};
GR.nuggetSilhouette = (fill, sw = 0) =>
  `<polygon points="${NUG_SIL.map((k) => NUG_P[k].join(",")).join(" ")}" fill="${fill}" stroke="${fill}" stroke-width="${sw}" stroke-linejoin="round"/>`;

/** 4-point twinkle, radius r */
GR.sparkle = (r = 20, fill = "#fff8dc") =>
  `<path d="M0 ${-r} Q0 0 ${r} 0 Q0 0 0 ${r} Q0 0 ${-r} 0 Q0 0 0 ${-r}Z" fill="${fill}"/>`;

// ---------------------------------------------------------------- pickaxe: handle along +y (−40 … 320), head across the top (x ±152)
let _pid = 0;
const PICK_HEAD = "M-152 48 C-112 -12 -52 -38 0 -38 C52 -38 112 -12 152 48 C106 14 52 2 0 2 C-52 2 -106 14 -152 48Z";
GR.pickaxe = ({ head = ["#eef1f4", "#9aa3ad", "#4a515b"], wood = ["#a8713a", "#7a4b22", "#4e2e12"], collar = "#2a2f37", flat = null } = {}) => {
  const id = `pk${++_pid}`;
  if (flat) {
    return `<g fill="${flat}"><rect x="-12" y="-20" width="24" height="340" rx="12"/><path d="${PICK_HEAD}"/><rect x="-20" y="-44" width="40" height="56" rx="6"/></g>`;
  }
  return `<g>
    <defs>
      <linearGradient id="${id}w" x1="0" x2="1"><stop offset="0" stop-color="${wood[0]}"/><stop offset=".55" stop-color="${wood[1]}"/><stop offset="1" stop-color="${wood[2]}"/></linearGradient>
      <linearGradient id="${id}h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${head[0]}"/><stop offset=".45" stop-color="${head[1]}"/><stop offset="1" stop-color="${head[2]}"/></linearGradient>
    </defs>
    <rect x="-12" y="-20" width="24" height="340" rx="12" fill="url(#${id}w)"/>
    <g fill="${wood[2]}" opacity=".9"><rect x="-13" y="236" width="26" height="7" rx="2"/><rect x="-13" y="252" width="26" height="7" rx="2"/><rect x="-13" y="268" width="26" height="7" rx="2"/><rect x="-13" y="284" width="26" height="7" rx="2"/></g>
    <path d="${PICK_HEAD}" fill="url(#${id}h)"/>
    <path d="M-140 36 C-104 -6 -50 -30 0 -30 C50 -30 104 -6 140 36" fill="none" stroke="#ffffff" stroke-opacity=".55" stroke-width="3" stroke-linecap="round"/>
    <rect x="-20" y="-44" width="40" height="56" rx="6" fill="${collar}"/>
    <rect x="-20" y="-44" width="40" height="10" rx="4" fill="#ffffff" opacity=".18"/>
  </g>`;
};
/** two pickaxes crossed behind the origin: heads up-left / up-right, handles down */
GR.crossedPicks = (opts = {}, angle = 36, lift = 150) =>
  `<g transform="rotate(${angle}) translate(0 ${-lift})">${GR.pickaxe(opts)}</g><g transform="rotate(${-angle}) translate(0 ${-lift}) scale(-1 1)">${GR.pickaxe(opts)}</g>`;

// ---------------------------------------------------------------- headframe: mine hoist tower, ground at y=150, wheel at y≈-122
GR.headframe = ({ stroke = GR.yellow, sw = 9, ground = true, backleg = true, rope = true, wheelFill = "none" } = {}) => {
  const lx = (y) => 55 - ((150 - y) * 39) / 245; // half-width of the legs at height y
  const br = [118, 58, 2, -50];
  let braces = "";
  for (let i = 0; i < br.length; i++) {
    const y = br[i];
    braces += `M${-lx(y)} ${y} L${lx(y)} ${y} `;
    if (i < br.length - 1) {
      const y2 = br[i + 1];
      braces += `M${-lx(y)} ${y} L${lx(y2)} ${y2} M${lx(y)} ${y} L${-lx(y2)} ${y2} `;
    }
  }
  const spokes = [0, 45, 90, 135].map((a) => {
    const r = (a * Math.PI) / 180;
    return `M${(Math.cos(r) * 26).toFixed(1)} ${(-122 + Math.sin(r) * 26).toFixed(1)} L${(-Math.cos(r) * 26).toFixed(1)} ${(-122 - Math.sin(r) * 26).toFixed(1)}`;
  }).join(" ");
  return `<g fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="square" stroke-linejoin="miter">
    <path d="M-55 150 L-16 -95 M55 150 L16 -95 M-36 -95 L36 -95 ${braces}"/>
    ${backleg ? `<path d="M16 -95 L128 150 M44 46 L100 86"/>` : ""}
    ${rope ? `<path d="M-26 -122 L-26 150 M24 -132 L128 92" stroke-width="${sw * 0.45}"/>` : ""}
    <circle cx="0" cy="-122" r="30" fill="${wheelFill}"/>
    <path d="${spokes}" stroke-width="${sw * 0.5}"/>
    <circle cx="0" cy="-122" r="5" fill="${stroke}"/>
    ${ground ? `<path d="M-210 150 L210 150"/>` : ""}
  </g>`;
};

// ---------------------------------------------------------------- gold ingot (2.5D trapezoid bar), ~ w × h centred on the origin
GR.ingot = (w = 80, h = 36, pal = GR.gold) => {
  const t = h * 0.42; // top face depth
  const inset = w * 0.14;
  const a = inset * 0.55;
  return `<g>
    <polygon points="${-w / 2},${h / 2} ${w / 2},${h / 2} ${w / 2 - a},${-h / 2 + t} ${-w / 2 + a},${-h / 2 + t}" fill="${pal[5]}"/>
    <polygon points="${-w / 2 + a},${-h / 2 + t} ${w / 2 - a},${-h / 2 + t} ${w / 2 - inset},${-h / 2} ${-w / 2 + inset},${-h / 2}" fill="${pal[1]}"/>
    <polygon points="${w / 2},${h / 2} ${w / 2 - a},${-h / 2 + t} ${w / 2 - inset},${-h / 2} ${w / 2 - inset * 0.2},${h / 2}" fill="${pal[8]}" opacity=".55"/>
    <line x1="${-w / 2 + a}" y1="${-h / 2 + t}" x2="${w / 2 - a}" y2="${-h / 2 + t}" stroke="${pal[0]}" stroke-width="1.5"/>
  </g>`;
};

// ---------------------------------------------------------------- engraved coin, radius ~478 around the origin
GR.coin = ({ ring = "GOLDRUSH ✦ EUREKA GULCH ✦ EST. MMXXVI ✦ ", id = "coin" } = {}) => {
  let reeds = "";
  for (let i = 0; i < 220; i++) {
    const a = (i / 220) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    reeds += `<line x1="${(c * 452).toFixed(1)}" y1="${(s * 452).toFixed(1)}" x2="${(c * 476).toFixed(1)}" y2="${(s * 476).toFixed(1)}" stroke="${i % 2 ? "#8f5e00" : "#ffe58f"}" stroke-width="5"/>`;
  }
  let beads = "";
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    beads += `<circle cx="${(Math.cos(a) * 304).toFixed(1)}" cy="${(Math.sin(a) * 304).toFixed(1)}" r="5"/>`;
  }
  // embossed: dark copy offset down-right, light copy up-left, then the face
  const emb = (svg) => `
    <g transform="translate(4 5)">${svg("#5a3c00")}</g>
    <g transform="translate(-3 -3)">${svg("#fff4c4")}</g>
    <g>${svg("#c98f00")}</g>`;
  const mountains = (c) => `<path d="M-280 70 L-170 -30 L-110 16 L-30 -70 L46 4 L120 -48 L280 70" fill="none" stroke="${c}" stroke-width="10" stroke-linejoin="round"/>`;
  const frame = (c) => `<g transform="translate(0 -40) scale(.78)">${GR.headframe({ stroke: c, sw: 15, ground: false })}</g>`;
  const ground = (c) => `<path d="M-290 78 L290 78" stroke="${c}" stroke-width="9"/><path d="M-20 78 L-20 150" stroke="${c}" stroke-width="5"/>`;
  return `<g>
    <defs>
      <radialGradient id="${id}f" cx=".38" cy=".32" r=".8">
        <stop offset="0" stop-color="#ffeaa0"/><stop offset=".45" stop-color="#f2b705"/><stop offset=".85" stop-color="#b07800"/><stop offset="1" stop-color="#8f5e00"/>
      </radialGradient>
      <linearGradient id="${id}r" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fff1b8"/><stop offset=".35" stop-color="#e3a300"/><stop offset=".7" stop-color="#8f5e00"/><stop offset="1" stop-color="#c98f00"/>
      </linearGradient>
      <path id="${id}tp" d="M0 -360 A360 360 0 1 1 -0.01 -360"/>
      <clipPath id="${id}cl"><circle r="292"/></clipPath>
    </defs>
    <circle r="478" fill="#6f4a00"/>
    ${reeds}
    <circle r="452" fill="url(#${id}r)"/>
    <circle r="430" fill="url(#${id}f)"/>
    <circle r="430" fill="none" stroke="#fff1b8" stroke-opacity=".6" stroke-width="3"/>
    <circle r="322" fill="none" stroke="#8f5e00" stroke-width="4"/>
    <g fill="#8f5e00">${beads}</g>
    <g font-family="Cinzel" font-weight="900" font-size="58" transform="rotate(-38)">
      <text transform="translate(3 4)" fill="#6f4a00" opacity=".9" textLength="2240" lengthAdjust="spacing"><textPath href="#${id}tp">${ring}</textPath></text>
      <text transform="translate(-2 -2)" fill="#fff4c4" opacity=".8" textLength="2240" lengthAdjust="spacing"><textPath href="#${id}tp">${ring}</textPath></text>
      <text fill="#c98f00" textLength="2240" lengthAdjust="spacing"><textPath href="#${id}tp">${ring}</textPath></text>
    </g>
    <g clip-path="url(#${id}cl)">
      ${emb(mountains)}
      ${emb(frame)}
      ${emb(ground)}
      <g transform="translate(-20 190) scale(.6)">${GR.nugget({ outline: "#6f4a00" })}</g>
    </g>
  </g>`;
};
