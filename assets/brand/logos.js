// GoldRush logo sheets: 1024×1024, exported @2x. html() returns the whole SVG; #bg is hidden for transparent exports.
/* eslint-disable no-var */
var DESIGNS = {};
const sq = (inner, defs = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><defs>${defs}</defs>${inner}</svg>`;
const star5 = (r = 18, fill = "#f2b705") => {
  const p = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.42 : r;
    p.push(`${(Math.cos(a) * rr).toFixed(1)},${(Math.sin(a) * rr).toFixed(1)}`);
  }
  return `<polygon points="${p.join(" ")}" fill="${fill}"/>`;
};

// 01 — the in-game stencil logotype, stacked, over a faceted nugget on crossed picks
DESIGNS["logo-01-stencil"] = {
  w: 1024, h: 1024, transparent: true,
  html: () => sq(`
    <g id="bg"><rect width="1024" height="1024" fill="#0c0d10"/><rect width="1024" height="1024" fill="url(#glow)"/></g>
    <g transform="translate(512 312) scale(1.12)">${GR.crossedPicks({}, 42, 118)}</g>
    <g transform="translate(512 312) scale(1.42)">${GR.nugget({ outline: "#2e1d00", ow: 7 })}</g>
    <g transform="translate(446 248)">${GR.sparkle(24)}</g>
    <g font-family="Saira Stencil One" font-size="236" text-anchor="middle" filter="url(#ds)">
      <text x="512" y="668" fill="#2e1d00" transform="translate(0 9)">GOLD</text>
      <text x="512" y="668" fill="url(#gt)">GOLD</text>
      <text x="512" y="858" fill="#2e1d00" transform="translate(0 9)">RUSH</text>
      <text x="512" y="858" fill="url(#gt)">RUSH</text>
    </g>
    <text x="517" y="934" font-family="Barlow Condensed" font-weight="700" font-size="30" letter-spacing="10" fill="#f2b705" text-anchor="middle">EUREKA GULCH</text>
    <path d="M296 924 h76 M652 924 h76" stroke="#f2b705" stroke-width="3"/>`,
  `${GR.goldTextGrad("gt")}
    <radialGradient id="glow" cx=".5" cy=".3" r=".62"><stop offset="0" stop-color="#3d2b08"/><stop offset=".5" stop-color="#17140f"/><stop offset="1" stop-color="#0c0d10"/></radialGradient>
    <filter id="ds" x="-20%" y="-30%" width="140%" height="180%"><feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#000" flood-opacity=".55"/></filter>`),
};

// 02 — frontier saloon badge: ring type, crossed picks, ribbon wordmark
DESIGNS["logo-02-badge"] = {
  w: 1024, h: 1024, transparent: true,
  html: () => sq(`
    <rect id="bg" width="1024" height="1024" fill="#0c0d10"/>
    <g transform="translate(512 512)">
      <circle r="488" fill="#21180c"/>
      <circle r="484" fill="none" stroke="#f2b705" stroke-width="10"/>
      <circle r="462" fill="none" stroke="#ece7dc" stroke-width="3"/>
      <circle r="332" fill="#140e07"/>
      <circle r="332" fill="none" stroke="#ece7dc" stroke-width="3"/>
      <circle r="318" fill="none" stroke="#f2b705" stroke-width="6"/>
      <path id="b2t" d="M-376 0 A376 376 0 0 1 376 0" fill="none"/>
      <path id="b2b" d="M-418 0 A418 418 0 0 0 418 0" fill="none"/>
      <g font-family="Rye" font-size="58" fill="#ece7dc" letter-spacing="9">
        <text text-anchor="middle"><textPath href="#b2t" startOffset="50%">EUREKA GULCH</textPath></text>
        <text text-anchor="middle"><textPath href="#b2b" startOffset="50%">EST. 2026</textPath></text>
      </g>
      <g transform="translate(-398 0)">${star5(22)}</g><g transform="translate(398 0)">${star5(22)}</g>
      <g transform="translate(-300 -260)">${star5(9, "#ece7dc")}</g><g transform="translate(300 -260)">${star5(9, "#ece7dc")}</g>
      <g transform="translate(0 -96) scale(.84)">${GR.crossedPicks({ head: ["#fbf7ee", "#cfc9bc", "#7d776c"], wood: ["#c98f00", "#a36d00", "#6f4a00"] }, 42, 118)}</g>
      <g transform="translate(0 -96) scale(1.02)">${GR.nugget({ outline: "#140e07", ow: 8 })}</g>
      <g transform="translate(-48 -146)">${GR.sparkle(18)}</g>
      <polygon points="-366,112 -476,112 -444,164 -476,216 -366,216" fill="#b98a00"/>
      <polygon points="366,112 476,112 444,164 476,216 366,216" fill="#b98a00"/>
      <polygon points="-400,190 -366,216 -366,186" fill="#5a3c00"/><polygon points="400,190 366,216 366,186" fill="#5a3c00"/>
      <path d="M-400 80 Q0 30 400 80 L400 190 Q0 140 -400 190Z" fill="#f2b705" stroke="#8f5e00" stroke-width="4"/>
      <path d="M-400 92 Q0 42 400 92" fill="none" stroke="#fff1b8" stroke-width="3" opacity=".7"/>
      <path id="b2r" d="M-380 172 Q0 122 380 172" fill="none"/>
      <text font-family="Rye" font-size="104" fill="#17140c" text-anchor="middle" letter-spacing="2"><textPath href="#b2r" startOffset="50%">GOLDRUSH</textPath></text>
      <text y="242" font-family="Barlow Condensed" font-weight="700" font-size="23" letter-spacing="4" fill="#cfc9bc" text-anchor="middle">EVERY LEVEL DOWN PAYS DOUBLE</text>
    </g>`),
};

// 03 — struck gold coin: headframe + range in relief, ring legend (token avatar ready)
DESIGNS["logo-03-coin"] = {
  w: 1024, h: 1024, transparent: true,
  html: () => sq(`
    <g id="bg"><rect width="1024" height="1024" fill="#0c0d10"/><rect width="1024" height="1024" fill="url(#cglow)"/></g>
    <g transform="translate(512 512)" filter="url(#cds)">${GR.coin({ id: "c3" })}</g>
    <g transform="translate(330 300)">${GR.sparkle(30)}</g><g transform="translate(700 760)">${GR.sparkle(16)}</g>`,
  `<radialGradient id="cglow" cx=".5" cy=".5" r=".55"><stop offset="0" stop-color="#3d2b08"/><stop offset="1" stop-color="#0c0d10"/></radialGradient>
    <filter id="cds" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="12" stdDeviation="12" flood-color="#000" flood-opacity=".55"/></filter>`),
};

// 04 — flat headframe mark: hazard yellow on black, nugget glowing at the bottom of the shaft
DESIGNS["logo-04-headframe"] = {
  w: 1024, h: 1024, transparent: true,
  html: () => sq(`
    <rect id="bg" width="1024" height="1024" fill="#0c0d10"/>
    <g transform="translate(512 372) scale(1.18)">${GR.headframe({ sw: 10 })}</g>
    <circle cx="481" cy="668" r="74" fill="url(#hglow)"/>
    <path d="M481 549 V630" stroke="#f2b705" stroke-width="5" stroke-dasharray="10 8"/>
    <g transform="translate(481 668) scale(.42)">${GR.nuggetSilhouette("#f2b705", 4)}</g>
    <text x="518" y="878" font-family="Bebas Neue" font-size="212" letter-spacing="14" fill="#f2b705" text-anchor="middle">GOLDRUSH</text>
    <text x="516" y="938" font-family="Barlow Condensed" font-weight="600" font-size="30" letter-spacing="9" fill="#8b939d" text-anchor="middle">EVERY LEVEL DOWN PAYS DOUBLE</text>`,
  `<radialGradient id="hglow"><stop offset="0" stop-color="#f2b705" stop-opacity=".55"/><stop offset="1" stop-color="#f2b705" stop-opacity="0"/></radialGradient>`),
};

// 05 — the doubling stack: under the headframe each level holds twice the gold (1 · 2 · 4 · 8 bars)
DESIGNS["logo-05-stack"] = {
  w: 1024, h: 1024, transparent: true,
  html: () => {
    const rows = [1, 2, 4, 8];
    const W = 84, G = 6, H = 42;
    let bars = "";
    rows.forEach((n, i) => {
      const y = 382 + i * 70;
      const total = n * W + (n - 1) * G;
      for (let k = 0; k < n; k++) bars += `<g transform="translate(${512 - total / 2 + W / 2 + k * (W + G)} ${y})">${GR.ingot(W, H)}</g>`;
      bars += `<text x="${512 + total / 2 + 22}" y="${y + 12}" font-family="JetBrains Mono" font-weight="700" font-size="26" fill="#8b939d">×${n}</text>`;
    });
    return sq(`
      <g id="bg"><rect width="1024" height="1024" fill="#0c0d10"/><rect width="1024" height="1024" fill="url(#sglow)"/></g>
      <g transform="translate(512 238) scale(.58)">${GR.headframe({ sw: 13, ground: false })}</g>
      <path d="M140 326 H884" stroke="#f2b705" stroke-width="6"/>
      <path d="M497 330 V590" stroke="#5e6670" stroke-width="3" stroke-dasharray="6 7"/>
      ${bars}
      <g font-family="Saira Stencil One" font-size="172" text-anchor="middle" filter="url(#sds)">
        <text x="512" y="840" fill="#2e1d00" transform="translate(0 7)">GOLDRUSH</text>
        <text x="512" y="840" fill="url(#gt5)">GOLDRUSH</text>
      </g>
      <text x="516" y="912" font-family="Barlow Condensed" font-weight="700" font-size="30" letter-spacing="9" fill="#f2b705" text-anchor="middle">EVERY LEVEL DOWN PAYS DOUBLE</text>`,
    `${GR.goldTextGrad("gt5")}
      <radialGradient id="sglow" cx=".5" cy=".55" r=".55"><stop offset="0" stop-color="#2e2107"/><stop offset="1" stop-color="#0c0d10"/></radialGradient>
      <filter id="sds" x="-10%" y="-30%" width="120%" height="180%"><feDropShadow dx="0" dy="12" stdDeviation="12" flood-color="#000" flood-opacity=".55"/></filter>`);
  },
};

// 06 — 8-bit: hand-placed pixel nugget + Press Start lettering in banded gold
const PIX_NUGGET = [
  "......oooooo......",
  "....oohhhllloo....",
  "...ohhwhllllmmo...",
  "..ohhhlllllmmmmo..",
  ".ohhlllllmmmmmmdo.",
  ".ohllllmmmmmmmmddo",
  "ohlllmmmmmmmmmdddo",
  "olllmmmmmmmmmddddo",
  "ommmmmmmmmmmdddddo",
  ".ommmmmmmmddddxxo.",
  ".oodmmmmddddxxxo..",
  "...oodddddxxxoo...",
  ".....oooooooo.....",
];
const PIX = { o: "#2a1a00", h: "#fff1b8", w: "#ffffff", l: "#ffd23f", m: "#f2b705", d: "#c98f00", x: "#8f5e00" };
const pixelMap = (map, cell, ox, oy) => {
  let s = "";
  map.forEach((row, y) => [...row].forEach((c, x) => {
    if (PIX[c]) s += `<rect x="${ox + x * cell}" y="${oy + y * cell}" width="${cell + 0.5}" height="${cell + 0.5}" fill="${PIX[c]}"/>`;
  }));
  return s;
};
const pixStars = (n, w, h, seed, size = 8) => {
  let s = "", r = seed;
  const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < n; i++) {
    const x = Math.floor((rnd() * w) / size) * size, y = Math.floor((rnd() * h) / size) * size;
    s += `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="#ece7dc" opacity="${(0.25 + rnd() * 0.6).toFixed(2)}"/>`;
  }
  return s;
};
DESIGNS["logo-06-pixel"] = {
  w: 1024, h: 1024, transparent: true,
  html: () => sq(`
    <g id="bg"><rect width="1024" height="1024" fill="#100e16"/>${pixStars(46, 1024, 520, 7)}</g>
    ${pixelMap(PIX_NUGGET, 26, 512 - 9 * 26, 120)}
    <g fill="#ffffff"><rect x="700" y="120" width="12" height="36"/><rect x="688" y="132" width="36" height="12"/>
      <rect x="300" y="420" width="10" height="30"/><rect x="290" y="430" width="30" height="10"/></g>
    <g font-family="'Press Start 2P'" font-size="132" text-anchor="middle">
      <text x="522" y="672" fill="#5a3c00">GOLD</text><text x="512" y="662" fill="url(#pband)">GOLD</text>
      <text x="522" y="842" fill="#5a3c00">RUSH</text><text x="512" y="832" fill="url(#pband)">RUSH</text>
    </g>
    <text x="512" y="942" font-family="'Press Start 2P'" font-size="24" fill="#8b939d" text-anchor="middle">PRESS START TO DIG</text>`,
  `<linearGradient id="pband" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff1b8"/><stop offset=".24" stop-color="#fff1b8"/><stop offset=".24" stop-color="#ffd23f"/><stop offset=".5" stop-color="#ffd23f"/>
      <stop offset=".5" stop-color="#f2b705"/><stop offset=".76" stop-color="#f2b705"/><stop offset=".76" stop-color="#c98f00"/><stop offset="1" stop-color="#c98f00"/>
    </linearGradient>`),
};

// 07 — boomtown poster: ink slab type extruded off a hazard-yellow sunburst
DESIGNS["logo-07-poster"] = {
  w: 1024, h: 1024, transparent: false,
  html: () => {
    let rays = "";
    for (let i = 0; i < 40; i += 2) {
      const a0 = (i / 40) * Math.PI * 2, a1 = ((i + 1) / 40) * Math.PI * 2;
      rays += `<polygon points="0,0 ${Math.cos(a0) * 1100},${Math.sin(a0) * 1100} ${Math.cos(a1) * 1100},${Math.sin(a1) * 1100}"/>`;
    }
    const ext = (word, y) => {
      let s = "";
      for (let i = 18; i >= 1; i--) s += `<text x="${512 + i}" y="${y + i}" fill="${i > 14 ? "#2a1a00" : "#8f5e00"}">${word}</text>`;
      return `${s}<text x="512" y="${y}" fill="#17140c">${word}</text><text x="509" y="${y - 3}" fill="none" stroke="#fff1b8" stroke-width="2.5" opacity=".55">${word}</text>`;
    };
    return sq(`
      <rect width="1024" height="1024" fill="#f2b705"/>
      <g transform="translate(512 520)" fill="#ffcb2e">${rays}</g>
      <rect width="1024" height="1024" fill="url(#pvig)"/>
      <rect x="28" y="28" width="968" height="968" fill="none" stroke="#17140c" stroke-width="8"/>
      <rect x="44" y="44" width="936" height="936" fill="none" stroke="#17140c" stroke-width="3"/>
      <g transform="translate(262 196)">${star5(20, "#17140c")}</g><g transform="translate(762 196)">${star5(20, "#17140c")}</g>
      <text x="512" y="212" font-family="Rye" font-size="46" fill="#17140c" text-anchor="middle" letter-spacing="3">STAKE A CLAIM</text>
      <g font-family="Alfa Slab One" font-size="262" text-anchor="middle">${ext("GOLD", 490)}${ext("RUSH", 750)}</g>
      <polygon points="232,818 150,818 176,860 150,902 232,902" fill="#3a2a10"/><polygon points="792,818 874,818 848,860 874,902 792,902" fill="#3a2a10"/>
      <path d="M220 800 Q512 784 804 800 L804 896 Q512 880 220 896Z" fill="#17140c"/>
      <text x="512" y="867" font-family="Rye" font-size="50" fill="#f2b705" text-anchor="middle" letter-spacing="4">EUREKA GULCH</text>`,
    `<radialGradient id="pvig" cx=".5" cy=".5" r=".72"><stop offset=".55" stop-color="#8f5e00" stop-opacity="0"/><stop offset="1" stop-color="#8f5e00" stop-opacity=".55"/></radialGradient>`);
  },
};
