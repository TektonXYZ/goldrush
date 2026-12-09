// Hand-drawn 24x24 line icons (stroke = currentColor). icon("gas") → a fresh <svg>.
import { fromHTML } from "./dom";

function gearPath(cx: number, cy: number, rO: number, rI: number, teeth: number): string {
  const pts: string[] = [];
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step - Math.PI / 2;
    const w = step * 0.2;
    const seq: [number, number][] = [
      [a - step / 2 + w * 0.6, rI],
      [a - w * 1.05, rI],
      [a - w * 0.7, rO],
      [a + w * 0.7, rO],
      [a + w * 1.05, rI],
    ];
    for (const [ang, r] of seq) pts.push(`${(cx + Math.cos(ang) * r).toFixed(2)} ${(cy + Math.sin(ang) * r).toFixed(2)}`);
  }
  return `M${pts.join("L")}Z`;
}

const P: Record<string, string> = {
  cash: '<rect x="2.5" y="6" width="19" height="12" rx="1.5"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v5M18 9.5v5"/>',
  coin: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="6.3" opacity=".4"/><path d="M10.2 8.4v7h4.3"/>',
  gas: '<path d="M4.5 20.5V5A1.5 1.5 0 0 1 6 3.5h6A1.5 1.5 0 0 1 13.5 5v15.5"/><path d="M3 20.5h12"/><rect x="6.5" y="6" width="5" height="4" rx=".5"/><path d="M13.5 8.5h1.8A1.7 1.7 0 0 1 17 10.2v6.3a1.5 1.5 0 0 0 3 0V9.2L17.6 6.6"/>',
  bolt: '<path d="M13 2.8 5.5 13.2h5.8l-.8 8 8-10.8h-5.9z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  wifi: '<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.4a9.5 9.5 0 0 1 13 0"/><path d="M8.6 15.7a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19" r="1.2" fill="currentColor" stroke="none"/>',
  wifiOff: '<path d="M2.5 9a14 14 0 0 1 4.6-2.9M11 5.5a14 14 0 0 1 10.5 3.5"/><path d="M5.5 12.4a9.5 9.5 0 0 1 4-2.2M15.7 10.9a9.5 9.5 0 0 1 2.8 1.5"/><path d="M8.6 15.7a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19" r="1.2" fill="currentColor" stroke="none"/><path d="M3.5 3.5l17 17"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="1.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/><path d="M12 14.5v2.5"/>',
  unlock: '<rect x="5" y="10.5" width="14" height="10" rx="1.5"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7"/>',
  check: '<path d="M4.5 12.5l4.8 4.8L19.5 7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  chevR: '<path d="M9 5.5 15.5 12 9 18.5"/>',
  chevL: '<path d="M15 5.5 8.5 12 15 18.5"/>',
  chevD: '<path d="M5.5 9 12 15.5 18.5 9"/>',
  chevU: '<path d="M5.5 15 12 8.5l6.5 6.5"/>',
  arrowR: '<path d="M4 12h15M13.5 6l6 6-6 6"/>',
  external: '<path d="M14 4.5h5.5V10M19.5 4.5 11 13"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  gear: `<path d="${gearPath(12, 12, 10, 7.6, 8)}"/><circle cx="12" cy="12" r="3.2"/>`,
  user: '<circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  users: '<circle cx="9" cy="8.5" r="3.4"/><path d="M2.8 20a6.2 6.2 0 0 1 12.4 0"/><path d="M15.5 5.3a3.4 3.4 0 0 1 0 6.4M17.8 14.2A6.2 6.2 0 0 1 21.2 20"/>',
  trophy: '<path d="M7.5 4h9v5.5a4.5 4.5 0 0 1-9 0z"/><path d="M7.5 6h-3v1.5A3.5 3.5 0 0 0 8 11M16.5 6h3v1.5A3.5 3.5 0 0 1 16 11"/><path d="M12 14v3.5M8 20.5h8M9.5 17.5h5v3h-5z"/>',
  crate: '<path d="M12 2.8 20.5 7.3v9.4L12 21.2l-8.5-4.5V7.3z"/><path d="M3.5 7.3 12 11.8l8.5-4.5M12 11.8v9.4"/><path d="M7.8 5l8.4 4.6"/>',
  exchange: '<path d="M4 8.5h14.5M14.5 4.5l4 4-4 4"/><path d="M20 15.5H5.5M9.5 11.5l-4 4 4 4"/>',
  fire: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.1 0-2.9 1.9-4.7 3.4-6.4.4 1.7 1.2 2.7 2.3 3.2-.4-3.3 1-6.4 3.6-8.2-.1 2.9 1.2 4.5 2.6 6.1 1.1 1.3 1.6 2.9 1.6 4.9 0 3.6-2.8 6.5-7 6.5z"/><path d="M12 21c-1.7 0-2.9-1.2-2.9-2.8 0-1.6 1.2-2.6 2.2-3.6.3 1 .9 1.6 1.7 1.8.1-.9.5-1.7 1.2-2.3.6 1 1 2 1 3.2 0 2.1-1.4 3.7-3.2 3.7z" opacity=".55"/>',
  wallet: '<path d="M4 7.5V6.2A2.2 2.2 0 0 1 6.2 4h10.3v3.5"/><rect x="3" y="7.5" width="18" height="12.5" rx="2"/><path d="M21 11.5h-4.2a2 2 0 0 0 0 4H21"/><circle cx="16.9" cy="13.5" r=".9" fill="currentColor" stroke="none"/>',
  claim: '<path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5"/><path d="M4 15.5v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  deposit: '<path d="M12 14.5v-11M7.5 8 12 3.5 16.5 8"/><path d="M4 15.5v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  gauge: '<path d="M3.8 17.5a9 9 0 1 1 16.4 0"/><path d="M12 14l4.2-4.4"/><circle cx="12" cy="14" r="1.6" fill="currentColor" stroke="none"/><path d="M6.6 13h1.4M7.9 8.4l1 1M12 6.3v1.4" opacity=".7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r="1.1" fill="currentColor" stroke="none"/>',
  warning: '<path d="M12 3.5 21.5 20h-19z"/><path d="M12 9.5v5"/><circle cx="12" cy="17.2" r="1.1" fill="currentColor" stroke="none"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.4 9.4a2.7 2.7 0 1 1 3.8 2.5c-.8.4-1.2 1-1.2 1.8v.6"/><circle cx="12" cy="17" r="1.1" fill="currentColor" stroke="none"/>',
  backpack: '<path d="M8 6.5V5a4 4 0 0 1 8 0v1.5"/><rect x="4.5" y="6.5" width="15" height="14.5" rx="3"/><path d="M8.5 13.5h7v4h-7zM8.5 10.5h7"/>',
  download: '<path d="M12 3.5v11.5"/><path d="M7.5 10.5 12 15l4.5-4.5"/><path d="M4 16.5v3a1.5 1.5 0 0 0 1.5 1.5h13a1.5 1.5 0 0 0 1.5-1.5v-3"/>',
  key: '<circle cx="8" cy="15" r="4.5"/><path d="M11.2 11.8 20 3"/><path d="M16.5 6.5l2.5 2.5M14.3 8.7l2 2"/>',
  hardhat: '<path d="M3 17.5h18"/><path d="M4.5 17.5v-2a7.5 7.5 0 0 1 15 0v2"/><path d="M10 8.3V5.5h4v2.8M12 8v5"/>',
  dynamite: '<rect x="4" y="9" width="4" height="12" rx="1"/><rect x="10" y="9" width="4" height="12" rx="1"/><rect x="16" y="9" width="4" height="12" rx="1"/><path d="M3.5 14h17"/><path d="M12 9V6.5C12 5 13 4 14.5 4"/><path d="M17.5 1.8l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6z" fill="currentColor"/>',
  elevator: '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M12 3v18"/><path d="M7.5 10 9 8l1.5 2M13.5 14l1.5 2 1.5-2"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  play: '<path d="M7.5 4.8v14.4L19 12z"/>',
  power: '<path d="M12 3v8"/><path d="M6.6 6.3a8 8 0 1 0 10.8 0"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="1.5"/><path d="M6 9.5h.01M9.3 9.5h.01M12.6 9.5h.01M15.9 9.5h.01M18 9.5h.01M6 12.5h.01M9.3 12.5h.01M12.6 12.5h.01M15.9 12.5h.01M18 12.5h.01M7.5 15.3h9" stroke-width="2.1"/>',
  map: '<path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z"/><path d="M9 4v13.5M15 6.5V20"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11.2a6.5 6.5 0 0 1 13 0C18.5 14.8 12 21 12 21z"/><circle cx="12" cy="9.8" r="2.3"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 13.5V9.5M9.5 2.8h5M12 2.8V6M18.3 6.8l1.4-1.4"/>',
  layers: '<path d="M12 3.5 21 8.2l-9 4.7-9-4.7z"/><path d="M3 12.2l9 4.7 9-4.7M3 16.2l9 4.7 9-4.7"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="1.5"/><path d="M15.5 8.5V5A1.5 1.5 0 0 0 14 3.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5"/>',
  exit: '<path d="M14 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5H14"/><path d="M10.5 12h10M17 8.5l3.5 3.5-3.5 3.5"/>',
  monitor: '<rect x="2.5" y="4" width="19" height="12.5" rx="1.5"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  sparkle: '<path d="M11 3l1.9 5.6 5.6 1.9-5.6 1.9L11 18l-1.9-5.6-5.6-1.9 5.6-1.9z"/><path d="M19 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  flag: '<path d="M5 21V4M5 4.5h11.5l-2 4 2 4H5"/>',
  volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.2 6.5a7.8 7.8 0 0 1 0 11"/>',
  mouse: '<rect x="6.5" y="3" width="11" height="18" rx="5.5"/><path d="M12 7v3"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.4"/><path d="M19.5 4.5v4.6h-4.6"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  door: '<path d="M4 20.5h16"/><path d="M6 20.5V4h9v16.5"/><path d="M15 4l4 1.8v14.7"/><circle cx="12.3" cy="12.5" r="1" fill="currentColor" stroke="none"/>',
  ban: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  cart: '<path d="M3.5 8h17l-2 8h-13z"/><circle cx="8" cy="18.5" r="1.8"/><circle cx="16" cy="18.5" r="1.8"/><path d="M7 8l2-3h6l2 3"/>',
  chart: '<path d="M4 20V4M4 20h16"/><path d="M7.5 15l3.5-4 3 2.5 5-6.5"/>',
  shield: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.5-4.3-1.1-7.5-4.9-7.5-9.5V6z"/>',
  shieldOk: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.5-4.3-1.1-7.5-4.9-7.5-9.5V6z"/><path d="M8.8 12.2l2.3 2.3 4.3-4.6"/>',
  shieldAsk: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.5-4.3-1.1-7.5-4.9-7.5-9.5V6z"/><path d="M10 9.7a2.1 2.1 0 1 1 3 1.9c-.6.3-1 .8-1 1.4v.4"/><circle cx="12" cy="15.8" r="1" fill="currentColor" stroke="none"/>',
  shieldX: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.5-4.3-1.1-7.5-4.9-7.5-9.5V6z"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
  star: '<path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"/>',
  medal: '<circle cx="12" cy="15" r="5.5"/><path d="M8.5 3.5h7l-2 6.5h-3z"/><path d="M12 12.6l.8 1.6 1.7.2-1.3 1.2.3 1.7-1.5-.8-1.5.8.3-1.7-1.3-1.2 1.7-.2z" fill="currentColor" stroke="none"/>',
  pickaxe: '<path d="M3.5 20.5 14.6 9.4"/><path d="M8.5 3.5Q17.5 5 20.5 15.5 16 8.5 8.5 3.5z"/>',
  drill: '<path d="M3.5 9.5h9l2 2.5-2 2.5h-9z"/><path d="M14.5 12h6.5M17 10.5l1 1.5-1 1.5M5.5 14.5l-1 5h4l1-5"/>',
  hourglass: '<path d="M6.5 3.5h11M6.5 20.5h11"/><path d="M7.5 3.5c0 4.5 4.5 5.5 4.5 8.5s-4.5 4-4.5 8.5M16.5 3.5c0 4.5-4.5 5.5-4.5 8.5s4.5 4 4.5 8.5"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  wrench: '<path d="M14.7 6.3a4.5 4.5 0 0 0 5.6 5.6l-8.9 8.9a2.1 2.1 0 0 1-3-3l8.9-8.9a4.5 4.5 0 0 1-2.6-2.6z"/><path d="M14.7 6.3a4.5 4.5 0 0 1 5.6-1.9L17.5 7.2l.3 2.1 2.1.3 2.8-2.8"/>',
  arrowUp: '<path d="M12 20V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 4v15M6 13l6 6 6-6"/>',
  dot: '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
};

export type IconName = keyof typeof P;

const cache = new Map<string, SVGSVGElement>();

/** a fresh 24x24 line icon */
export function icon(name: IconName, cls = ""): SVGSVGElement {
  let tpl = cache.get(name);
  if (!tpl) {
    tpl = fromHTML<SVGSVGElement>(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] ?? P.dot}</svg>`,
    );
    cache.set(name, tpl);
  }
  const svg = tpl.cloneNode(true) as SVGSVGElement;
  if (cls) svg.setAttribute("class", cls);
  return svg;
}

export function hasIcon(name: string): name is IconName {
  return name in P;
}
