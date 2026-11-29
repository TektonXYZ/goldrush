// GoldRush banners: 1500×500 (X/Twitter header), exported @2x. X lays the profile photo over the bottom-left
// (≈ x < 380, y > 330), so nothing important goes there.
const wide = (inner, defs = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="500" viewBox="0 0 1500 500"><defs>${defs}</defs>${inner}</svg>`;
const rng = (seed) => {
  let r = seed;
  return () => ((r = (r * 9301 + 49297) % 233280) / 233280);
};
const TAG = "Stake a claim. Every level down pays double.";

// 01/02 — the real valley from the title flyover, in-game logotype over a left scrim
const valley = (frame) => () => `
  <div style="position:absolute;inset:0;background:url(frames/${frame}) center/cover;filter:brightness(1.12) saturate(1.12) contrast(1.04)"></div>
  <div style="position:absolute;inset:0;background:
    linear-gradient(90deg,rgba(6,7,9,.93) 0%,rgba(6,7,9,.8) 28%,rgba(6,7,9,.35) 52%,rgba(6,7,9,0) 70%),
    linear-gradient(0deg,rgba(6,7,9,.55) 0%,rgba(6,7,9,0) 30%),linear-gradient(180deg,rgba(6,7,9,.4) 0%,rgba(6,7,9,0) 22%)"></div>
  <div style="position:absolute;left:96px;top:92px;display:flex;flex-direction:column;gap:14px">
    <div style="display:flex;align-items:center;gap:14px;font:700 21px/1 'Barlow Condensed';letter-spacing:.3em;color:#f2b705">
      <span style="width:44px;height:2px;background:#f2b705;box-shadow:0 0 8px rgba(242,183,5,.6)"></span>A GOLD-MINING TYCOON · EUREKA GULCH</div>
    <div style="font:400 136px/.9 'Saira Stencil One';color:transparent;background:${GR.goldTextCss};-webkit-background-clip:text;background-clip:text;
      filter:drop-shadow(0 4px 0 rgba(48,30,0,.95)) drop-shadow(0 16px 28px rgba(0,0,0,.65));margin-left:-4px">GOLDRUSH</div>
    <div style="font:500 29px/1.2 Barlow;color:#ece7dc;text-shadow:0 2px 10px rgba(0,0,0,.6)">${TAG}</div>
  </div>`;
DESIGNS["banner-01-valley"] = { w: 1500, h: 500, html: valley("valley-wide-1_8.png") };
DESIGNS["banner-02-valley-alt"] = { w: 1500, h: 500, html: valley("valley-wide-4_5.png") };

// 03 — mine cross-section: four levels under one headframe, the gold doubling as you go down
DESIGNS["banner-03-section"] = {
  w: 1500, h: 500,
  html: () => {
    const r = rng(11);
    const bands = ["#251e16", "#201a13", "#1b1610", "#16120d"];
    let strata = "", specks = "", tunnels = "", labels = "";
    bands.forEach((c, i) => (strata += `<rect x="0" y="${158 + i * 85.5}" width="1500" height="86" fill="${c}"/>`));
    for (let i = 0; i < 260; i++) {
      const x = r() * 1500, y = 160 + r() * 340, s = 2 + r() * 6;
      specks += `<polygon points="${x},${y} ${x + s},${y + s * 0.3} ${x + s * 0.6},${y + s}" fill="#ffffff" opacity="${(0.025 + r() * 0.05).toFixed(3)}"/>`;
    }
    for (let i = 0; i < 4; i++) {
      const y = 158 + i * 85.5 + 43, n = 2 ** i;
      const left = [80, 150, 240, 330][i], right = [70, 100, 130, 160][i];
      const x0 = 988 - left, x1 = 988 + right;
      tunnels += `<rect x="${x0}" y="${y - 22}" width="${x1 - x0}" height="44" rx="6" fill="#0a0a0c"/>
        <rect x="${x0}" y="${y - 22}" width="${x1 - x0}" height="44" rx="6" fill="url(#lamp)"/>`;
      for (let x = x0 + 26; x < x1 - 10; x += 56) tunnels += `<rect x="${x}" y="${y - 22}" width="6" height="44" fill="#5a3818"/>`;
      tunnels += `<rect x="${x0}" y="${y - 22}" width="${x1 - x0}" height="6" fill="#4a2e14"/>`;
      for (let k = 0; k < n; k++) {
        const span = left - 30, xx = n === 1 ? 988 - left / 2 - 10 : 988 - 24 - (k * span) / (n - 1) * 0.98;
        tunnels += `<g transform="translate(${xx.toFixed(1)} ${y + 10}) scale(.16)">${GR.nugget({ outline: "#2e1d00", ow: 10 })}</g>`;
      }
      labels += `<text x="1222" y="${y - 2}" font-family="Barlow Condensed" font-weight="700" font-size="19" letter-spacing="4" fill="#8b939d">LEVEL ${i + 1}</text>
        <text x="1222" y="${y + 26}" font-family="JetBrains Mono" font-weight="700" font-size="30" fill="${i === 3 ? "#ffd23f" : "#f2b705"}" ${i === 3 ? 'filter="url(#glow3)"' : ""}>×${n}</text>
        <path d="M${x1 + 14} ${y} H1206" stroke="#444b55" stroke-width="2" stroke-dasharray="4 6"/>`;
    }
    const ridge = (pts, fill) => `<polygon points="0,160 ${pts} 1500,160" fill="${fill}"/>`;
    let stars = "";
    for (let i = 0; i < 40; i++) stars += `<circle cx="${(r() * 1500).toFixed(0)}" cy="${(r() * 90).toFixed(0)}" r="${(0.6 + r() * 1.2).toFixed(1)}" fill="#ece7dc" opacity="${(0.2 + r() * 0.5).toFixed(2)}"/>`;
    return wide(`
      <rect width="1500" height="160" fill="url(#sky)"/>${stars}
      ${ridge("0,110 120,70 260,104 400,58 560,98 700,64 860,100 1040,56 1200,92 1340,62 1500,96", "#1c1d24")}
      ${ridge("0,132 180,112 330,130 520,104 700,128 900,110 1100,132 1300,108 1500,128", "#17181d")}
      ${strata}${specks}
      <rect x="0" y="152" width="1500" height="8" fill="#3a2c1c"/><path d="M0 152 H1500" stroke="#f2b705" stroke-width="3"/>
      <rect x="976" y="152" width="24" height="346" fill="#08080a"/>
      <path d="M988 96 V490" stroke="#f2b705" stroke-width="2" opacity=".7"/>
      ${tunnels}
      <g transform="translate(1000 92) scale(.4)">${GR.headframe({ sw: 15, ground: false })}</g>
      <rect x="1062" y="118" width="58" height="34" fill="#2a2f37"/><rect x="1062" y="118" width="58" height="6" fill="#444b55"/>
      ${labels}
      <text x="96" y="216" font-family="Barlow Condensed" font-weight="700" font-size="21" letter-spacing="6" fill="#f2b705">STAKE A CLAIM IN EUREKA GULCH</text>
      <g font-family="Saira Stencil One" font-size="124" filter="url(#tds)">
        <text x="92" y="318" fill="#2e1d00" transform="translate(0 6)">GOLDRUSH</text><text x="92" y="318" fill="url(#gt)">GOLDRUSH</text>
      </g>
      <text x="96" y="364" font-family="Barlow" font-weight="500" font-size="28" fill="#ece7dc">Every level down pays double.</text>`,
    `${GR.goldTextGrad("gt")}
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0f1116"/><stop offset=".7" stop-color="#2a2318"/><stop offset="1" stop-color="#5a4012"/></linearGradient>
      <linearGradient id="lamp" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f2b705" stop-opacity="0"/><stop offset=".85" stop-color="#f2b705" stop-opacity=".22"/><stop offset="1" stop-color="#f2b705" stop-opacity=".08"/></linearGradient>
      <filter id="glow3" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
      <filter id="tds" x="-10%" y="-30%" width="120%" height="180%"><feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#000" flood-opacity=".6"/></filter>`);
  },
};

// 04 — boomtown handbill: Rye on worn paper, crossed picks, a red "pays double" assay stamp
DESIGNS["banner-04-poster"] = {
  w: 1500, h: 500,
  html: () => {
    const ink = "#2a1d10";
    const picks = (x) => `<g transform="translate(${x} 232) scale(.34)">${GR.crossedPicks({ flat: ink }, 40, 130)}</g>`;
    return wide(`
      <rect width="1500" height="500" fill="#eadfc6"/>
      <rect width="1500" height="500" filter="url(#grain)" opacity=".55"/>
      <rect width="1500" height="500" fill="url(#pvig)"/>
      <g filter="url(#rough)">
        <rect x="20" y="20" width="1460" height="460" fill="none" stroke="${ink}" stroke-width="6"/>
        <rect x="32" y="32" width="1436" height="436" fill="none" stroke="${ink}" stroke-width="2"/>
        <text x="750" y="112" font-family="Barlow Condensed" font-weight="700" font-size="30" letter-spacing="12" fill="${ink}" text-anchor="middle">— CLAIMS NOW OPEN —</text>
        <text x="750" y="272" font-family="Rye" font-size="142" fill="${ink}" text-anchor="middle" letter-spacing="4">GOLD RUSH</text>
        <path d="M430 318 H700 M800 318 H1070" stroke="${ink}" stroke-width="3"/><polygon points="750,306 764,318 750,330 736,318" fill="${ink}"/>
        <text x="750" y="378" font-family="Alfa Slab One" font-size="26" fill="${ink}" text-anchor="middle" letter-spacing="2">IN EUREKA GULCH · EVERY LEVEL DOWN PAYS DOUBLE</text>
        ${picks(160)}${picks(1340)}
      </g>
      <g transform="translate(1336 398) rotate(-12) scale(.9)" filter="url(#stamp)" opacity=".85">
        <circle r="66" fill="none" stroke="#b3261e" stroke-width="6"/><circle r="56" fill="none" stroke="#b3261e" stroke-width="2"/>
        <text y="-18" font-family="Barlow Condensed" font-weight="700" font-size="17" letter-spacing="3" fill="#b3261e" text-anchor="middle">ASSAYED</text>
        <text y="24" font-family="Alfa Slab One" font-size="44" fill="#b3261e" text-anchor="middle">×2</text>
        <text y="44" font-family="Barlow Condensed" font-weight="700" font-size="14" letter-spacing="3" fill="#b3261e" text-anchor="middle">PER LEVEL</text>
      </g>`,
    `<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="3" seed="4"/><feColorMatrix values="0 0 0 0 .35  0 0 0 0 .25  0 0 0 0 .12  0 0 0 .55 0"/></filter>
      <radialGradient id="pvig" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#7a5320" stop-opacity="0"/><stop offset="1" stop-color="#7a5320" stop-opacity=".55"/></radialGradient>
      <filter id="rough"><feTurbulence type="fractalNoise" baseFrequency=".5" numOctaves="2" seed="9" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="2.2"/></filter>
      <filter id="stamp"><feTurbulence type="fractalNoise" baseFrequency=".7" numOctaves="2" seed="2" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="3" result="d"/>
        <feTurbulence type="fractalNoise" baseFrequency="1.6" seed="5" result="m"/><feColorMatrix in="m" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.2 1.5" result="mask"/><feComposite in="d" in2="mask" operator="in"/></filter>`);
  },
};

// 05 — the coin: big struck coin on the right, Cinzel wordmark left
DESIGNS["banner-05-coin"] = {
  w: 1500, h: 500,
  html: () => wide(`
    <rect width="1500" height="500" fill="#0c0d10"/><rect width="1500" height="500" fill="url(#cg)"/>
    <g transform="translate(1418 70) scale(.17) rotate(18)" opacity=".75">${GR.coin({ id: "cb2" })}</g>
    <g transform="translate(905 430) scale(.14) rotate(-24)" opacity=".6">${GR.coin({ id: "cb3" })}</g>
    <g transform="translate(1160 250) scale(.49)" filter="url(#cds)">${GR.coin({ id: "cb1" })}</g>
    <g transform="translate(1012 120)">${GR.sparkle(16)}</g><g transform="translate(1330 392)">${GR.sparkle(11)}</g><g transform="translate(870 300)">${GR.sparkle(8, "#f2b705")}</g>
    <text x="100" y="176" font-family="Cinzel" font-weight="700" font-size="22" letter-spacing="9" fill="#f2b705">EUREKA GULCH · EST. MMXXVI</text>
    <g font-family="Cinzel" font-weight="900" font-size="118" letter-spacing="4" filter="url(#tds)">
      <text x="94" y="290" fill="#2e1d00" transform="translate(0 6)">GOLDRUSH</text><text x="94" y="290" fill="url(#gt)">GOLDRUSH</text>
    </g>
    <text x="100" y="340" font-family="Barlow" font-weight="500" font-size="28" fill="#ece7dc">${TAG}</text>`,
  `${GR.goldTextGrad("gt")}
    <radialGradient id="cg" cx=".77" cy=".5" r=".45"><stop offset="0" stop-color="#4a3308"/><stop offset="1" stop-color="#0c0d10" stop-opacity="0"/></radialGradient>
    <filter id="cds" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#000" flood-opacity=".6"/></filter>
    <filter id="tds" x="-10%" y="-30%" width="120%" height="180%"><feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#000" flood-opacity=".6"/></filter>`),
};

// 06 — flat hazard yellow: the wordmark stands on the ground line, headframes on the right, gold glowing below
DESIGNS["banner-06-headframe"] = {
  w: 1500, h: 500,
  html: () => {
    const hf = (x, s, op) => `<g transform="translate(${x} ${330 - 150 * s}) scale(${s})" opacity="${op}">${GR.headframe({ sw: 10 / s ** 0.35, ground: false })}</g>`;
    const nug = (x, y, s, op) => `<circle cx="${x}" cy="${y}" r="${80 * s}" fill="url(#hg)" opacity="${op}"/><g transform="translate(${x} ${y}) scale(${0.3 * s})" opacity="${op}">${GR.nuggetSilhouette("#f2b705", 4)}</g>`;
    return wide(`
      <rect width="1500" height="500" fill="#0c0d10"/>
      ${hf(1010, 0.38, 0.35)}${hf(1390, 0.5, 0.5)}${hf(1200, 0.86, 1)}
      <path d="M0 330 H1500" stroke="#f2b705" stroke-width="5"/>
      <path d="M1177 334 V420 M1377 334 V380 M1000 334 V365" stroke="#f2b705" stroke-width="3" stroke-dasharray="7 7" opacity=".7"/>
      ${nug(1177, 448, 1, 1)}${nug(1377, 402, 0.7, 0.75)}${nug(1000, 384, 0.5, 0.5)}
      <text x="98" y="148" font-family="Barlow Condensed" font-weight="600" font-size="24" letter-spacing="9" fill="#8b939d">STAKE A CLAIM · EVERY LEVEL DOWN PAYS DOUBLE</text>
      <text x="90" y="330" font-family="Bebas Neue" font-size="236" letter-spacing="12" fill="#f2b705">GOLDRUSH</text>`,
    `<radialGradient id="hg"><stop offset="0" stop-color="#f2b705" stop-opacity=".5"/><stop offset="1" stop-color="#f2b705" stop-opacity="0"/></radialGradient>`);
  },
};

// 07 — 8-bit sunset: banded sky, pixel ridges, a headframe silhouette, Press Start lettering
DESIGNS["banner-07-pixel"] = {
  w: 1500, h: 500,
  html: () => {
    const C = 10, GW = 150, GH = 50;
    const grid = Array.from({ length: GH }, () => Array(GW).fill(null));
    const sky = ["#16112a", "#1d1533", "#261a3d", "#331f47", "#45264e", "#5c2d52", "#7a3651", "#9c4249", "#c2553f", "#e07038", "#f39236"];
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) grid[y][x] = sky[Math.min(sky.length - 1, Math.floor(y / 3.4))];
    // sun
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      const d = Math.hypot(x - 108, (y - 31) * 1.0);
      if (d < 9) grid[y][x] = d < 6 ? "#ffe58f" : "#ffd23f";
    }
    const r = rng(5);
    const ridge = (base, amp, f, ph, col) => {
      for (let x = 0; x < GW; x++) {
        const h = Math.round(base - amp * (0.6 * Math.sin(x * f + ph) + 0.4 * Math.sin(x * f * 2.3 + ph * 1.7)));
        for (let y = Math.max(0, h); y < GH; y++) grid[y][x] = col;
      }
    };
    ridge(31, 5, 0.09, 1.2, "#3a2345");
    ridge(36, 3, 0.14, 3.1, "#26182f");
    for (let x = 0; x < GW; x++) { for (let y = 41; y < GH; y++) grid[y][x] = y === 41 ? "#4a3420" : (r() < 0.06 ? "#3a2a1a" : "#2a1d14"); }
    // a few nuggets in the dirt
    [[60, 45], [84, 47], [131, 46], [100, 44], [143, 48]].forEach(([x, y]) => { grid[y][x] = "#f2b705"; grid[y][x + 1] = "#c98f00"; grid[y - 1][x] = "#ffd23f"; });
    // pixel headframe silhouette (Bresenham lines)
    const ink = "#120d16";
    const line = (x0, y0, x1, y1, col = ink) => {
      const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
      let err = dx + dy;
      for (;;) {
        if (y0 >= 0 && y0 < GH && x0 >= 0 && x0 < GW) grid[y0][x0] = col;
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
      }
    };
    const hx = 122;
    line(hx - 6, 41, hx - 2, 14); line(hx + 6, 41, hx + 2, 14); line(hx - 4, 14, hx + 4, 14);
    [36, 30, 24, 19].forEach((y) => { const w = Math.round(6 - ((41 - y) * 4) / 27); line(hx - w, y, hx + w, y); });
    line(hx - 5, 36, hx + 4, 24); line(hx + 5, 36, hx - 4, 24); line(hx + 2, 14, hx + 14, 41); line(hx + 5, 30, hx + 11, 34);
    for (let a = 0; a < 16; a++) { const t = (a / 16) * Math.PI * 2; grid[Math.round(10 + Math.sin(t) * 3)][Math.round(hx + Math.cos(t) * 3)] = ink; }
    grid[10][hx] = "#f2b705";
    // little town
    [[92, 37, 6, 4], [99, 35, 5, 6], [105, 38, 4, 3]].forEach(([x, y, w, h]) => { for (let yy = y; yy < 41; yy++) for (let xx = x; xx < x + w; xx++) grid[yy][xx] = ink; grid[y + 1][x + 2] = "#ffd23f"; });
    // run-length rects
    let rects = "";
    for (let y = 0; y < GH; y++) {
      let x = 0;
      while (x < GW) {
        const c = grid[y][x];
        let x2 = x + 1;
        while (x2 < GW && grid[y][x2] === c) x2++;
        rects += `<rect x="${x * C}" y="${y * C}" width="${(x2 - x) * C + 0.5}" height="${C + 0.5}" fill="${c}"/>`;
        x = x2;
      }
    }
    let stars = "";
    const r2 = rng(21);
    for (let i = 0; i < 26; i++) stars += `<rect x="${Math.floor(r2() * GW) * C}" y="${Math.floor(r2() * 12) * C}" width="${C / 2}" height="${C / 2}" fill="#ece7dc" opacity="${(0.3 + r2() * 0.6).toFixed(2)}"/>`;
    return wide(`${rects}${stars}
      <g font-family="'Press Start 2P'" font-size="84">
        <text x="98" y="218" fill="#2a1600">GOLD RUSH</text><text x="90" y="210" fill="url(#pband)">GOLD RUSH</text>
      </g>
      <text x="94" y="276" font-family="'Press Start 2P'" font-size="18" fill="#ece7dc" opacity=".85">EVERY LEVEL DOWN PAYS DOUBLE</text>`,
    `<linearGradient id="pband" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff1b8"/><stop offset=".24" stop-color="#fff1b8"/><stop offset=".24" stop-color="#ffd23f"/><stop offset=".5" stop-color="#ffd23f"/>
        <stop offset=".5" stop-color="#f2b705"/><stop offset=".76" stop-color="#f2b705"/><stop offset=".76" stop-color="#c98f00"/><stop offset="1" stop-color="#c98f00"/>
      </linearGradient>`);
  },
};
