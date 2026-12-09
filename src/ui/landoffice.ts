// The Land Office: a surveyor's plat of the Gulch drawn from shared/plots.ts (town on the valley
// floor, both terrace rings, 50 claims), a company-name field with a live painted-sign preview, and
// "Stake your claim". Taken plots show their company on hover; free plots are clickable (or arrow keys).
import { GAME, CLAIM_PRICE, COMPANY_RE } from "../../shared/catalog";
import { PLOTS, PLOT_D, PLOT_W, VALLEY, type Plot } from "../../shared/plots";
import { TOWN } from "../../shared/town";
import type { PublicClaim } from "../../shared/types";
import { bindTooltips, btn, errMsg, h, pushLayer, s, setBtnState, setText, trapFocus, type SoundFn } from "./dom";
import { fmtCash, fmtPrice } from "./format";
import { icon } from "./icons";
import "./landoffice.css";

export interface LandOfficeOpts {
  claims: PublicClaim[];
  /** your cash, cents */
  cash: number;
  preselect?: number;
  /** shown on the sign's owner plaque */
  username?: string;
  onBuy(plotId: number, company: string): Promise<void>;
  onClose(): void;
}

export interface LandOffice {
  el: HTMLElement;
  close(): void;
  isOpen(): boolean;
  setClaims(claims: PublicClaim[]): void;
  setCash(cents: number): void;
}

const ORE_OF_DEPTH = ["", "Coal", "Iron", "Silver", "Gold"];
const deg = (r: number) => (r * 180) / Math.PI;

export function cleanCompany(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** wobbly closed contour around the valley centre */
function contour(r0: number, amp: number, seed: number): string {
  const pts: string[] = [];
  const n = 120;
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    const r = r0 + amp * (Math.sin(3 * t + seed) * 0.6 + Math.sin(7 * t + seed * 2.3) * 0.3 + Math.sin(13 * t + seed * 0.7) * 0.1);
    pts.push(`${(Math.cos(t) * r).toFixed(1)} ${(Math.sin(t) * r).toFixed(1)}`);
  }
  return `M${pts.join("L")}Z`;
}

function buildMapSkeleton(): SVGSVGElement {
  const svg = s("svg", { class: "ml-plat__svg", viewBox: "-246 -246 492 492", role: "img", "aria-label": `Map of ${GAME.place} claims` });
  const defs = s("defs");
  defs.innerHTML =
    `<pattern id="lo-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V5" stroke="#7a2e1c" stroke-width="1.3" opacity=".55"/></pattern>` +
    `<pattern id="lo-ties" width="4" height="6" patternUnits="userSpaceOnUse"><path d="M2 0V6" stroke="#4a3b27" stroke-width="1"/></pattern>` +
    `<radialGradient id="lo-floor"><stop offset="0" stop-color="#efe5cc"/><stop offset="1" stop-color="#e4d7b6"/></radialGradient>` +
    `<filter id="lo-rough"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="3"/><feDisplacementMap in="SourceGraphic" scale="1.6"/></filter>`;
  svg.appendChild(defs);
  // terrain: mountains (hachured), terraces, valley floor
  const g = s("g", { class: "ml-plat__terrain" });
  g.appendChild(s("circle", { cx: 0, cy: 0, r: 246, class: "lo-mtn" }));
  // hachures: radial strokes between the boundary and the edge
  let hach = "";
  for (let i = 0; i < 180; i++) {
    const a = (i / 180) * Math.PI * 2;
    const r1 = VALLEY.boundaryR + 2 + (i % 3);
    const r2 = r1 + 6 + (i % 5) * 1.6;
    hach += `M${(Math.cos(a) * r1).toFixed(1)} ${(Math.sin(a) * r1).toFixed(1)}L${(Math.cos(a) * r2).toFixed(1)} ${(Math.sin(a) * r2).toFixed(1)}`;
  }
  g.appendChild(s("path", { d: hach, class: "lo-hach" }));
  g.appendChild(s("circle", { cx: 0, cy: 0, r: VALLEY.boundaryR, class: "lo-slope" }));
  g.appendChild(s("circle", { cx: 0, cy: 0, r: (VALLEY.B.inner + VALLEY.B.outer) / 2, class: "lo-terrace", "stroke-width": VALLEY.B.outer - VALLEY.B.inner }));
  g.appendChild(s("circle", { cx: 0, cy: 0, r: (VALLEY.A.inner + VALLEY.A.outer) / 2, class: "lo-terrace", "stroke-width": VALLEY.A.outer - VALLEY.A.inner }));
  g.appendChild(s("circle", { cx: 0, cy: 0, r: VALLEY.floorR, class: "lo-floor" }));
  // contours
  const rings: Array<[number, number]> = [[118, 3], [128, 4], [137, 3], [172, 3], [180, 4], [218, 3], [226, 4]];
  rings.forEach(([r, a], i) => g.appendChild(s("path", { d: contour(r, a, i * 1.7 + 0.4), class: i % 3 === 1 ? "lo-contour lo-contour--idx" : "lo-contour" })));
  // terrace roads (dashed tracks along each ring)
  g.appendChild(s("circle", { cx: 0, cy: 0, r: VALLEY.A.r - PLOT_D / 2 - 2.5, class: "lo-road" }));
  g.appendChild(s("circle", { cx: 0, cy: 0, r: VALLEY.B.r - PLOT_D / 2 - 2.5, class: "lo-road" }));
  // the railway pass (west)
  const railHalf = VALLEY.railHalfAngle;
  const passA = Math.PI - railHalf;
  const passB = Math.PI + railHalf;
  const R = VALLEY.boundaryR + 14;
  const r1 = VALLEY.floorR - 2;
  const pt = (a: number, r: number) => `${(Math.cos(a) * r).toFixed(1)} ${(Math.sin(a) * r).toFixed(1)}`;
  g.appendChild(s("path", { d: `M${pt(passA, r1)}L${pt(passA, R)}A${R} ${R} 0 0 1 ${pt(passB, R)}L${pt(passB, r1)}A${r1} ${r1} 0 0 0 ${pt(passA, r1)}Z`, class: "lo-pass" }));
  g.appendChild(s("rect", { x: -246, y: TOWN.railZ - 3, width: 246 + TOWN.depot.x + 8, height: 6, fill: "url(#lo-ties)", class: "lo-ties" }));
  g.appendChild(s("path", { d: `M-246 ${TOWN.railZ - 1.6}H${TOWN.depot.x + 8}M-246 ${TOWN.railZ + 1.6}H${TOWN.depot.x + 8}`, class: "lo-rail" }));
  // Main Street + square
  g.appendChild(s("path", { d: `M${TOWN.depot.x + 4} 0H18`, class: "lo-street" }));
  g.appendChild(s("path", { d: `M18 0L${TOWN.gasStation.x - 2} ${TOWN.gasStation.z + 4}`, class: "lo-street lo-street--side" }));
  g.appendChild(s("circle", { cx: 0, cy: 0, r: 13, class: "lo-square" }));
  // buildings
  const bld = (x: number, z: number, w: number, d: number, yaw: number, label: string, cls = "", below = z >= 0) => {
    const grp = s("g", { transform: `translate(${x} ${z}) rotate(${(-deg(yaw)).toFixed(1)})`, class: `lo-bld ${cls}` });
    grp.appendChild(s("rect", { x: -w / 2, y: -d / 2, width: w, height: d, rx: 0.6 }));
    g.appendChild(grp);
    if (label) g.appendChild(s("text", { x, y: z + (below ? d / 2 + 6 : -d / 2 - 2.5), class: "lo-bld__lbl", "text-anchor": "middle" }, label));
  };
  bld(TOWN.depot.x, TOWN.depot.z, 22, 9, TOWN.depot.yaw, "Depot");
  bld(TOWN.landOffice.x, TOWN.landOffice.z, 12, 10, TOWN.landOffice.yaw, "Land Office", "lo-bld--here");
  bld(TOWN.assayOffice.x, TOWN.assayOffice.z, 11, 9, TOWN.assayOffice.yaw, "Assay", "", true);
  bld(TOWN.generalStore.x, TOWN.generalStore.z, 12, 10, TOWN.generalStore.yaw, "Store");
  bld(TOWN.saloon.x, TOWN.saloon.z, 12, 10, TOWN.saloon.yaw, "Saloon");
  bld(TOWN.gasStation.x, TOWN.gasStation.z, 14, 10, TOWN.gasStation.yaw, "Gas");
  g.appendChild(s("circle", { cx: TOWN.monument.x, cy: TOWN.monument.z, r: 3.2, class: "lo-monument" }));
  // you are here
  const here = s("g", { class: "lo-here", transform: `translate(${TOWN.doors.landOffice.x} ${TOWN.doors.landOffice.z})` });
  here.appendChild(s("circle", { r: 5, class: "lo-here__ring" }));
  here.appendChild(s("circle", { r: 2, class: "lo-here__dot" }));
  g.appendChild(here);
  svg.appendChild(g);
  // compass + scale
  const deco = s("g", { class: "ml-plat__deco" });
  deco.innerHTML =
    `<g transform="translate(212 -206)"><circle r="15" class="lo-compass"/><path d="M0 -13L4 0L0 13L-4 0Z" class="lo-compass__n"/><path d="M0 -13L4 0H-4Z" class="lo-compass__ns"/><text y="-18" text-anchor="middle" class="lo-compass__t">N</text></g>` +
    `<g transform="translate(-232 226)"><path d="M0 0H50M0 -3V3M25 -2V2M50 -3V3" class="lo-scale"/><text x="25" y="-6" text-anchor="middle" class="lo-scale__t">50 m</text></g>`;
  svg.appendChild(deco);
  return svg;
}

function plotPath(p: Plot): { transform: string } {
  return { transform: `translate(${p.x.toFixed(2)} ${p.z.toFixed(2)}) rotate(${deg(p.angle).toFixed(2)})` };
}

export function openLandOffice(layer: HTMLElement, opts: LandOfficeOpts, sound?: SoundFn): LandOffice {
  let claims = new Map<number, PublicClaim>(opts.claims.map((c) => [c.plotId, c]));
  let cash = opts.cash;
  let selected: number | null = null;
  let busy = false;
  let open = true;
  let closing = false;

  // ---------------------------------------------------------------- the map
  const svg = buildMapSkeleton();
  const plotsG = s("g", { class: "ml-plat__plots" });
  svg.appendChild(plotsG);
  const plotEls = new Map<number, SVGGElement>();
  for (const p of PLOTS) {
    const g = s("g", { class: "lo-plot", ...plotPath(p) });
    g.dataset.plot = String(p.id);
    g.appendChild(s("rect", { x: -PLOT_D / 2, y: -PLOT_W / 2, width: PLOT_D, height: PLOT_W, rx: 1.2, class: "lo-plot__pad" }));
    g.appendChild(s("rect", { x: -PLOT_D / 2, y: -PLOT_W / 2, width: PLOT_D, height: PLOT_W, rx: 1.2, class: "lo-plot__hatch", fill: "url(#lo-hatch)" }));
    // portal mark on the back edge
    g.appendChild(s("path", { d: `M${PLOT_D / 2 - 0.5} -3.2V3.2`, class: "lo-plot__portal" }));
    // upright label: counter-rotate
    const label = s("text", { class: "lo-plot__num", "text-anchor": "middle", transform: `rotate(${(-deg(p.angle)).toFixed(2)})`, y: 2.6 }, String(p.id));
    g.appendChild(label);
    plotsG.appendChild(g);
    plotEls.set(p.id, g);
  }

  // ---------------------------------------------------------------- right panel
  const selNo = h("div", { class: "ml-lo__no" }, "No plot selected");
  const selMeta = h("div", { class: "ml-lo__meta" }, "Pick a free plot on the map. Every portal faces town.");
  const nextBtn = btn("Next free plot", { variant: "ghost", size: "sm", icon: icon("chevR"), onClick: () => step(1) });
  const selCard = h("div", { class: "ml-lo__sel" }, h("div", { class: "ml-lo__selhead" }, h("div", { class: "ml-label" }, "Your pick"), nextBtn), selNo, selMeta);

  const input = h("input", { class: "ml-input", type: "text", maxLength: 24, placeholder: "Bonanza Bros. Mine", autocomplete: "off", spellcheck: false, "aria-label": "Company name" });
  const counter = h("span", { class: "ml-field__suf ml-num" }, "0/24");
  const help = h("div", { class: "ml-help" }, "3-24 letters, numbers, spaces or & ' . -");

  const signText = h("span", { class: "ml-sign__text" }, "Your Company");
  const plaque = h("div", { class: "ml-sign__plaque" }, `${opts.username ?? "Owner"} · Level 1`);
  const sign = h(
    "div",
    { class: "ml-sign", "aria-hidden": "true" },
    h("div", { class: "ml-sign__board" }, h("div", { class: "ml-sign__est" }, "Est. 2026 · Claim No. –"), signText, h("div", { class: "ml-sign__bolts" })),
    plaque,
    h("div", { class: "ml-sign__posts" }, h("i"), h("i")),
  );
  const est = sign.querySelector(".ml-sign__est") as HTMLElement;

  const priceV = h("dd", { class: "ml-num" }, fmtCash(CLAIM_PRICE));
  const cashV = h("dd", { class: "ml-num" });
  const afterV = h("dd", { class: "ml-num" });
  const ledger = h("dl", { class: "ml-kv ml-lo__ledger" }, h("dt", null, "Claim price"), priceV, h("dt", null, "Your cash"), cashV, h("dt", null, "After purchase"), afterV);

  const buy = btn(`Stake your claim · ${fmtPrice(CLAIM_PRICE)}`, { variant: "primary", size: "lg", block: true, icon: icon("flag"), type: "submit" });
  const errorBox = h("div", { class: "ml-error", hidden: true, role: "alert" }, icon("warning"), h("span"));
  const okBox = h("div", { class: "ml-success", hidden: true }, icon("check"), h("span"));

  const form = h(
    "form",
    { class: "ml-lo__form", novalidate: true },
    selCard,
    h("div", { class: "ml-lo__field" }, h("label", { class: "ml-label", htmlFor: "ml-lo-name" }, "Company name"), h("div", { class: "ml-field ml-field--suf" }, input, counter), help),
    h("div", { class: "ml-lo__signwrap" }, h("div", { class: "ml-label" }, "Sign preview"), sign),
    ledger,
    buy,
    errorBox,
    okBox,
  );
  input.id = "ml-lo-name";

  const closeBtn = btn(null, { variant: "ghost", icon: icon("close"), title: "Close (Esc)", onClick: () => close() });
  const legend = h(
    "div",
    { class: "ml-plat__legend" },
    h("span", { class: "lg lg--free" }, "For sale"),
    h("span", { class: "lg lg--taken" }, "Claimed"),
    h("span", { class: "lg lg--sel" }, "Your pick"),
  );
  const freeCount = h("span", { class: "ml-num" });
  const box = h(
    "div",
    { class: "ml-lo ml-frame", role: "dialog", "aria-modal": "true", "aria-label": "Land Office" },
    h(
      "div",
      { class: "ml-lo__map" },
      h("div", { class: "ml-plat" }, h("div", { class: "ml-plat__cartouche" }, h("div", { class: "ml-plat__ct" }, GAME.place), h("div", { class: "ml-plat__cs" }, "Plat of mining claims · surveyed 1849, revised 2026")), svg, legend),
    ),
    h(
      "div",
      { class: "ml-lo__side ml-scroll" },
      h("div", { class: "ml-lo__head" }, h("div", null, h("div", { class: "ml-overline" }, "Land Office"), h("h2", { class: "ml-lo__title" }, "Stake a claim"), h("div", { class: "ml-lo__sub" }, freeCount, " of 50 plots for sale")), closeBtn),
      form,
    ),
  );
  const root = h("div", { class: "ml-modal ml-lo-modal" }, box);
  layer.appendChild(root);
  bindTooltips(box);

  // ---------------------------------------------------------------- behaviour
  function isFree(id: number) {
    return !claims.has(id);
  }

  function renderPlots() {
    let free = 0;
    for (const p of PLOTS) {
      const g = plotEls.get(p.id)!;
      const c = claims.get(p.id);
      g.classList.toggle("is-taken", !!c);
      g.classList.toggle("is-free", !c);
      g.classList.toggle("is-sel", selected === p.id);
      if (!c) free++;
      if (c) {
        g.removeAttribute("tabindex");
        g.setAttribute("role", "img");
        g.dataset.tip = `No. ${p.id} · ${c.company}|${c.username} · Level ${c.level} · dug to ${ORE_OF_DEPTH[c.deepest] ?? "Coal"}${c.online ? " · online" : ""}`;
        g.setAttribute("aria-label", `Plot ${p.id}, claimed by ${c.company}`);
      } else {
        g.setAttribute("tabindex", "0");
        g.setAttribute("role", "button");
        g.dataset.tip = `No. ${p.id} · For sale|Terrace ${p.ring} · ${p.ring === "A" ? "lower ring, closer to town" : "upper ring, the view"} · ${fmtPrice(CLAIM_PRICE)}`;
        g.setAttribute("aria-label", `Plot ${p.id}, for sale`);
      }
    }
    setText(freeCount, String(free));
    if (selected !== null && !isFree(selected)) {
      selected = null;
      showError("Someone just bought that plot. Pick another one.");
    }
  }

  function select(id: number | null, focus = false) {
    if (id !== null && !isFree(id)) return;
    selected = id;
    renderPlots();
    if (id !== null) {
      const p = PLOTS[id - 1];
      setText(selNo, `Claim No. ${id}`);
      setText(selMeta, `Terrace ${p.ring} · ${p.ring === "A" ? "lower ring, a short walk from town" : "upper ring, looks over the whole valley"} · ${PLOT_W}\u00a0×\u00a0${PLOT_D}\u00a0m pad`); // no-break spaces: "22 × 18 m" never splits
      selCard.classList.add("has-sel");
      est.textContent = `Est. 2026 · Claim No. ${id}`;
      if (focus) plotEls.get(id)?.focus();
      sound?.("ui_click");
    } else {
      setText(selNo, "No plot selected");
      setText(selMeta, "Pick a free plot on the map. Every portal faces town.");
      selCard.classList.remove("has-sel");
      est.textContent = "Est. 2026 · Claim No. –";
    }
    validate();
  }

  function step(dir: 1 | -1) {
    const ids = PLOTS.map((p) => p.id).filter(isFree);
    if (!ids.length) return;
    const cur = selected ?? (dir > 0 ? 0 : 51);
    const next = dir > 0 ? ids.find((i) => i > cur) ?? ids[0] : [...ids].reverse().find((i) => i < cur) ?? ids[ids.length - 1];
    select(next, document.activeElement?.closest?.(".lo-plot") != null);
  }

  plotsG.addEventListener("click", (e) => {
    const g = (e.target as Element).closest?.(".lo-plot") as SVGGElement | null;
    if (!g || busy) return;
    const id = Number(g.dataset.plot);
    if (isFree(id)) select(id);
    else sound?.("error");
  });
  plotsG.addEventListener("keydown", (e) => {
    const g = (e.target as Element).closest?.(".lo-plot") as SVGGElement | null;
    if (!g) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      select(Number(g.dataset.plot));
    } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      step(1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      step(-1);
    }
  });

  function fitSign(text: string) {
    signText.textContent = text || "Your Company";
    const n = Math.max(6, (text || "Your Company").length);
    signText.style.fontSize = `${Math.min(2.25, 21 / n).toFixed(3)}rem`;
  }

  function showError(msg: string | null) {
    errorBox.hidden = !msg;
    (errorBox.lastElementChild as HTMLElement).textContent = msg ?? "";
  }

  function validate(): boolean {
    const name = cleanCompany(input.value);
    counter.textContent = `${name.length}/24`;
    const okName = COMPANY_RE.test(name);
    const badChars = name.length > 0 && /[^A-Za-z0-9 &'.\-]/.test(name);
    input.classList.toggle("is-invalid", badChars);
    input.classList.toggle("is-valid", okName);
    help.classList.toggle("is-error", badChars);
    help.classList.toggle("is-ok", okName);
    help.textContent = badChars ? "Letters, numbers, spaces and & ' . - only" : okName ? "Painted and ready" : "3-24 letters, numbers, spaces or & ' . -";
    const afford = cash >= CLAIM_PRICE;
    setText(cashV, fmtCash(cash));
    setText(afterV, fmtCash(cash - CLAIM_PRICE));
    afterV.classList.toggle("ml-bad", !afford);
    const ready = okName && selected !== null && afford && !busy;
    // the tutorial arrow follows whichever control is next: a plot, then the name, then the buy button
    const nextStep = selected === null ? nextBtn : !okName ? input : buy;
    for (const el of [nextBtn, input, buy]) {
      if (el === nextStep) el.dataset.tut = "lo-step";
      else delete el.dataset.tut;
    }
    buy.disabled = !ready && !busy;
    buy.dataset.tip = !afford ? `You need ${fmtPrice(CLAIM_PRICE)} cash` : selected === null ? "Pick a free plot on the map first" : !okName ? "Name your company first" : "";
    if (!buy.dataset.tip) delete buy.dataset.tip;
    if (!afford) showErrorSoft(`You need ${fmtPrice(CLAIM_PRICE)} cash to stake a claim. You have ${fmtCash(cash)}.`);
    return ready;
  }
  let softShown = false;
  function showErrorSoft(msg: string) {
    if (softShown) return;
    softShown = true;
    showError(msg);
  }

  input.addEventListener("input", () => {
    fitSign(cleanCompany(input.value));
    validate();
    showError(cash < CLAIM_PRICE ? `You need ${fmtPrice(CLAIM_PRICE)} cash to stake a claim.` : null);
    sound?.("ui_type");
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!validate()) {
      if (selected === null) showError("Pick a free plot on the map first.");
      else if (!COMPANY_RE.test(cleanCompany(input.value))) {
        showError("Name your company: 3-24 letters, numbers, spaces or & ' . -");
        input.focus();
      }
      sound?.("error");
      return;
    }
    const plotId = selected!;
    const company = cleanCompany(input.value);
    busy = true;
    showError(null);
    setBtnState(buy, "pending");
    input.disabled = true;
    try {
      await opts.onBuy(plotId, company);
      if (!open) return;
      setBtnState(buy, "done");
      okBox.hidden = false;
      (okBox.lastElementChild as HTMLElement).textContent = `Claim No. ${plotId} is yours. ${company} is open for business.`;
      setTimeout(() => close(), 1400);
    } catch (err) {
      if (!open) return;
      busy = false;
      setBtnState(buy, "idle");
      input.disabled = false;
      showError(errMsg(err));
      sound?.("error");
      validate();
    }
  });

  const pop = pushLayer(() => close(), root);
  const release = trapFocus(box, input);
  root.addEventListener("pointerdown", (e) => {
    if (e.target === root) close();
  });
  sound?.("ui_open");

  function close() {
    if (!open || closing) return;
    closing = true;
    open = false;
    pop();
    release();
    root.classList.add("is-leaving");
    setTimeout(() => root.remove(), 220);
    sound?.("ui_close");
    opts.onClose();
  }

  renderPlots();
  fitSign("");
  if (opts.preselect && isFree(opts.preselect)) select(opts.preselect);
  else validate();

  return {
    el: root,
    close,
    isOpen: () => open,
    setClaims(c) {
      claims = new Map(c.map((x) => [x.plotId, x]));
      renderPlots();
      validate();
    },
    setCash(c) {
      cash = c;
      softShown = false;
      validate();
    },
  };
}
