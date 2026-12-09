// The in-game HUD: company + level (top-left), the objective box (tutorial steps, then the one goal: be the
// #1 mine), cash / coins / gas readouts (top-right), crosshair, interaction prompt, the tutorial's world
// arrow, guest + tour banners, network chip. Everything is idempotent and cheap: the game calls setPrompt and
// setGuide every frame and update() every second.
import { DEPTHS, DEPTH_DEFS, GAME, MICRO, TANK_MAX_MICRO } from "../../shared/catalog";
import { gasNow } from "../../shared/economy";
import type { ConfigView, PlayerView } from "../../shared/types";
import { append, clear, flash, h, setText, tickNumber, type SoundFn } from "./dom";
import { fmtCash, fmtCashDelta, fmtCoinDelta, fmtCoinNum, fmtDur, fmtGal } from "./format";
import { icon } from "./icons";
import "./hud.css";

export type NetState = "online" | "offline" | "reconnecting";

export interface HudDeps {
  sound?: SoundFn;
}

/**
 * The tutorial's arrow to something in the world, in viewport pixels. `on` = the target is on screen (the
 * arrow hangs over it, pointing down); otherwise (x, y) sits on the screen edge and `angle` (radians, screen
 * space, 0 = right, +y down) points the way to turn.
 */
export interface GuideView {
  x: number;
  y: number;
  on: boolean;
  angle: number;
  label: string;
  dist: number;
}

export interface ObjectiveOpts {
  /** the small heading ("Tutorial · step 2 of 6", "Goal") */
  head?: string;
  /** metres to the target */
  dist?: number | null;
  /** "goal" = the trophy style used after the tutorial */
  kind?: "tutorial" | "goal";
}

export interface Hud {
  el: HTMLElement;
  show(on: boolean): void;
  isShown(): boolean;
  /** `serverNow` = the server clock right now (net.now()); countdowns run off it between updates */
  update(player: PlayerView | null, config: ConfigView | null, serverNow?: number): void;
  setPrompt(text: string | null, key?: string): void;
  setCrosshair(mode: "dot" | "use" | "hidden"): void;
  /** text may contain [K] tokens (key caps) and \n (line breaks) */
  setObjective(text: string | null, opts?: ObjectiveOpts): void;
  setGuide(g: GuideView | null): void;
  showGuest(on: boolean, onConnect?: () => void): void;
  showTour(info: { company: string; owner: string } | null, onExit?: () => void): void;
  setNetwork(state: NetState): void;
  /** the level the player had before the latest update() (for multi-level jumps) */
  levelBefore(): number | null;
  /** a big centred call (duels: "TURN!", "DRAW!", the result); null hides it */
  setBanner(text: string | null, sub?: string, tone?: "gold" | "red" | "white"): void;
  destroy(): void;
}

/** "Cage: press [1] Shallow Drift  [2] Quartz Drift" → text with key caps */
export function richText(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const re = /\[([^\]]{1,6})\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
    frag.appendChild(h("kbd", { class: "ml-key" }, m[1]));
    last = m.index + m[0].length;
  }
  if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
  return frag;
}

export function createHud(layer: HTMLElement, deps: HudDeps = {}): Hud {
  void deps;
  // ---------------------------------------------------------------- top-centre: a running admin event (×N gold)
  const eventBar = h("div", { class: "ml-event", role: "status" }, "");
  eventBar.hidden = true;
  layer.appendChild(eventBar);
  // ---------------------------------------------------------------- centre: big calls (duels)
  const bigT = h("div", { class: "ml-big__t" }, "");
  const bigS = h("div", { class: "ml-big__s" }, "");
  const big = h("div", { class: "ml-big", role: "status" }, bigT, bigS);
  big.hidden = true;
  layer.appendChild(big);
  // ---------------------------------------------------------------- top-left: company / level
  const lvNum = h("span", { class: "ml-lv__num" }, "1");
  const badge = h("div", { class: "ml-lv", "aria-label": "Level" }, h("div", { class: "ml-lv__in" }, h("span", { class: "ml-lv__lbl" }, "LV"), lvNum));
  const coName = h("div", { class: "ml-co__name" }, "");
  const coSub = h("div", { class: "ml-co__sub" }, "");
  // one pip per mine level: dim = not bought, outlined = bought but still shut, gold = open
  const lvPips = h("div", { class: "ml-lvl__pips" }, ...DEPTHS.map((d) => h("i", { data: { depth: String(d) } })));
  const lvText = h("div", { class: "ml-lvl__text" });
  const lvRow = h("div", { class: "ml-lvl" }, lvPips, lvText);
  const company = h("div", { class: "ml-co" }, badge, h("div", { class: "ml-co__info" }, coName, coSub, lvRow));

  const objText = h("div", { class: "ml-obj__text" });
  const objDist = h("span", { class: "ml-obj__dist ml-num" });
  const objHead = h("span", { class: "ml-overline" }, "Objective");
  const objective = h(
    "div",
    { class: "ml-obj", hidden: true },
    h("div", { class: "ml-obj__head" }, h("span", { class: "ml-obj__mark" }), objHead, objDist),
    objText,
  );
  const tl = h("div", { class: "ml-hud__tl" }, company, objective);

  // ---------------------------------------------------------------- top-right: readouts
  const readout = (cls: string, ic: Node, label: string) => {
    const value = h("div", { class: "ml-res__val ml-num" });
    const sub = h("div", { class: "ml-res__sub" });
    const fx = h("div", { class: "ml-res__fx" });
    const el = h("div", { class: `ml-res ${cls}` }, h("div", { class: "ml-res__ic" }, ic), h("div", { class: "ml-res__body" }, h("div", { class: "ml-res__lbl" }, label), value, sub), fx);
    return { el, value, sub, fx };
  };
  const cash = readout("ml-res--cash", icon("cash"), "Cash");
  const coin = readout("ml-res--coin", icon("coin"), `$${GAME.ticker}`);
  const gas = readout("ml-res--gas", icon("gas"), "Gas");
  const gasCells = h("div", { class: "ml-gascells" });
  for (let i = 0; i < 8; i++) gasCells.appendChild(h("i"));
  gas.el.querySelector(".ml-res__body")!.appendChild(gasCells);
  const tr = h("div", { class: "ml-hud__tr" }, cash.el, coin.el, gas.el);

  // ---------------------------------------------------------------- top-centre: banners + net
  const guestBtn = h("button", { class: "ml-btn ml-btn--primary ml-btn--sm", type: "button" }, icon("wallet"), h("span", null, "Start playing"));
  const guest = h(
    "div",
    { class: "ml-banner ml-banner--guest", hidden: true },
    h("div", { class: "ml-banner__ic" }, icon("eye")),
    h("div", { class: "ml-banner__body" }, h("div", { class: "ml-banner__title" }, "Just looking around"), h("div", { class: "ml-banner__text" }, "Connect a wallet or play as a guest to start your own mine")),
    guestBtn,
  );
  const tourCo = h("span", { class: "ml-banner__title" });
  const tourOwner = h("span", { class: "ml-banner__text" });
  const tourBtn = h("button", { class: "ml-btn ml-btn--outline ml-btn--sm", type: "button" }, icon("exit"), h("span", null, "Exit tour"));
  const tour = h(
    "div",
    { class: "ml-banner ml-banner--tour", hidden: true },
    h("div", { class: "ml-banner__ic" }, icon("hardhat")),
    h("div", { class: "ml-banner__body" }, h("div", { class: "ml-banner__kicker" }, "Touring"), tourCo, tourOwner),
    tourBtn,
  );
  const netText = h("span");
  const net = h("div", { class: "ml-net", hidden: true }, h("span", { class: "ml-net__dot" }), icon("wifiOff"), netText);
  const tc = h("div", { class: "ml-hud__tc" }, guest, tour, net);

  // ---------------------------------------------------------------- centre: crosshair + prompt
  const cross = h("div", { class: "ml-cross" }, h("i", { class: "ml-cross__dot" }), h("i", { class: "ml-cross__c ml-cross__c--tl" }), h("i", { class: "ml-cross__c ml-cross__c--tr" }), h("i", { class: "ml-cross__c ml-cross__c--bl" }), h("i", { class: "ml-cross__c ml-cross__c--br" }));
  const promptKey = h("kbd", { class: "ml-key ml-key--lg" }, "E");
  const promptText = h("span", { class: "ml-prompt__text" });
  const prompt = h("div", { class: "ml-prompt", "aria-live": "polite" }, promptKey, promptText);

  // ---------------------------------------------------------------- the tutorial's world arrow
  const guideLbl = h("div", { class: "ml-guide__lbl" });
  const guideArrow = h("div", { class: "ml-guide__arrow" });
  const guide = h("div", { class: "ml-guide", hidden: true, "aria-hidden": "true" }, guideArrow, guideLbl);

  const el = h("div", { class: "ml-hud is-hidden no-player" }, guide, tl, tr, tc, cross, prompt);
  layer.appendChild(el);

  // ---------------------------------------------------------------- state
  let shown = false;
  let player: PlayerView | null = null;
  let offset = 0;
  let curLevel: number | null = null;
  let prevLevel: number | null = null;
  let lastCash: number | null = null;
  let lastAvail: number | null = null;
  let promptKeyV = "";
  let promptTextV: string | null = null;
  let objV: string | null = null;
  let objKeyV = "";
  let objDistV: number | null = null;
  let guideLblV = "";
  let crossMode: "dot" | "use" | "hidden" = "dot";
  let crossForced: "dot" | "use" | "hidden" | null = null;
  let onConnect: (() => void) | undefined;
  let onExit: (() => void) | undefined;
  let netState: NetState = navigator.onLine ? "online" : "offline";

  guestBtn.addEventListener("click", () => onConnect?.());
  tourBtn.addEventListener("click", () => onExit?.());

  const floatDelta = (fx: HTMLElement, text: string, good: boolean) => {
    const d = h("div", { class: `ml-res__delta ${good ? "is-up" : "is-down"}` }, text);
    fx.appendChild(d);
    setTimeout(() => d.remove(), 1700);
    while (fx.childElementCount > 3) fx.firstElementChild?.remove();
  };

  function renderGas() {
    if (!player) return;
    const now = Date.now() + offset;
    const ev = player.event && now < player.event.until && now >= player.event.from ? player.event : null;
    eventBar.hidden = !ev;
    if (ev) setText(eventBar, `⚡ ${ev.name}: miners make ${ev.mult}× gold · ends in ${fmtDur(ev.until - now)}`);
    const g = gasNow(player, now);
    const gal = g.microGal / MICRO;
    let state: "ok" | "low" | "crit" | "off" | "empty";
    const frac = Math.max(0, Math.min(1, g.microGal / TANK_MAX_MICRO));
    if (!g.powered) {
      state = player.gas.burnMicroGalPerHour > 0 ? "off" : "empty";
      setText(gas.value, "No gas");
      setText(gas.sub, player.gas.burnMicroGalPerHour > 0 ? "Machines stopped" : "Buy gallons at your computer");
    } else {
      state = gal < 10 ? "crit" : gal < 25 ? "low" : "ok";
      setText(gas.value, `${fmtGal(g.microGal)} gal`);
      setText(gas.sub, g.leftMs !== null ? `${fmtDur(g.leftMs)} left` : "not burning");
    }
    gas.el.dataset.state = state;
    const lit = Math.ceil(frac * 8);
    gasCells.childNodes.forEach((c, i) => (c as HTMLElement).classList.toggle("on", i < lit));
  }

  const gasTimer = window.setInterval(renderGas, 1000);

  function renderNet() {
    net.hidden = netState === "online";
    setText(netText, netState === "offline" ? "Offline · reconnecting" : "Reconnecting…");
    net.dataset.state = netState;
  }
  const onOnline = () => {
    netState = "online";
    renderNet();
  };
  const onOffline = () => {
    netState = "offline";
    renderNet();
  };
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  renderNet();

  function applyCross() {
    const m = crossForced ?? crossMode;
    cross.dataset.mode = m;
  }

  const hud: Hud = {
    el,
    show(on) {
      shown = on;
      el.classList.toggle("is-hidden", !on);
    },
    isShown: () => shown,

    update(p, _config, serverNow) {
      void _config;
      if (serverNow !== undefined && Number.isFinite(serverNow)) offset = serverNow - Date.now();
      player = p;
      el.classList.toggle("no-player", !p);
      if (!p) return;
      // level
      if (curLevel !== p.level) {
        if (curLevel !== null) prevLevel = curLevel;
        curLevel = p.level;
        setText(lvNum, String(p.level));
        if (prevLevel !== null) flash(badge, "is-bump", 900);
      }
      badge.classList.toggle("is-max", p.level >= DEPTHS.length);
      setText(coName, p.claim?.company ?? p.username);
      // company names run to 24 characters: step the stencil down so the player's own name isn't cut off
      const nameLen = (p.claim?.company ?? p.username).length;
      coName.dataset.len = nameLen > 19 ? "xl" : nameLen > 15 ? "l" : "";
      setText(coSub, p.claim ? `${p.username} · Claim No. ${p.claim.plotId}` : `${p.username} · No claim yet`);
      lvPips.childNodes.forEach((c) => {
        const e = c as HTMLElement;
        const d = Number(e.dataset.depth) as 1 | 2 | 3 | 4;
        e.className = p.depthsOpen.includes(d) ? "is-open" : p.depthsBought.includes(d) ? "is-bought" : "";
      });
      lvRow.hidden = !p.claim;
      setText(lvText, `Level ${p.level} of ${DEPTHS.length} · ${DEPTH_DEFS[p.level as 1 | 2 | 3 | 4].name}`);
      // cash
      tickNumber(cash.value, p.cash, fmtCash);
      if (lastCash !== null && p.cash !== lastCash) {
        floatDelta(cash.fx, fmtCashDelta(p.cash - lastCash), p.cash > lastCash);
        flash(cash.el, p.cash > lastCash ? "is-up" : "is-down", 900);
      }
      lastCash = p.cash;
      // coins (all spendable: gas is paid in the gas token)
      tickNumber(coin.value, p.availableMicro, fmtCoinNum);
      if (lastAvail !== null && p.availableMicro !== lastAvail) {
        floatDelta(coin.fx, fmtCoinDelta(p.availableMicro - lastAvail), p.availableMicro > lastAvail);
        flash(coin.el, p.availableMicro > lastAvail ? "is-up" : "is-down", 900);
      }
      lastAvail = p.availableMicro;
      setText(
        coin.sub,
        p.ratePerCycleMicro > 0
          ? gasNow(p, Date.now() + offset).powered
            ? `+${fmtCoinNum(Math.floor(p.ratePerCycleMicro * (p.event && Date.now() + offset < p.event.until ? p.event.mult : 1)))} every 5 min${p.event && Date.now() + offset < p.event.until ? ` (${p.event.mult}×)` : ""}`
            : "Machines idle"
          : "No machines yet",
      );
      renderGas();
    },

    setBanner(text, sub, tone = "gold") {
      big.hidden = !text;
      if (!text) return;
      if (bigT.textContent !== text) {
        bigT.textContent = text;
        big.classList.remove("is-pop");
        void big.offsetWidth;
        big.classList.add("is-pop");
      }
      bigS.textContent = sub ?? "";
      big.dataset.tone = tone;
    },

    setPrompt(text, key = "E") {
      if (text === promptTextV && key === promptKeyV) return;
      const was = promptTextV;
      promptTextV = text;
      promptKeyV = key;
      if (text) {
        setText(promptKey, key);
        promptText.textContent = "";
        promptText.appendChild(richText(text));
        if (!was) flash(prompt, "is-pop", 260);
      }
      prompt.classList.toggle("is-on", !!text);
      crossMode = text ? "use" : "dot";
      applyCross();
    },

    setCrosshair(mode) {
      crossForced = mode === "dot" ? null : mode;
      applyCross();
    },

    setObjective(text, opts = {}) {
      const dist = opts.dist ?? null;
      const key = `${opts.head ?? ""}|${opts.kind ?? ""}`;
      if (text === objV && key === objKeyV && dist === objDistV) return;
      const changed = text !== objV || key !== objKeyV;
      objV = text;
      objKeyV = key;
      objDistV = dist;
      objDist.textContent = dist !== null ? `${Math.round(dist)} m` : "";
      if (!changed) return;
      setText(objHead, opts.head ?? "Objective");
      objective.classList.toggle("is-goal", opts.kind === "goal");
      if (!text) {
        objective.classList.add("is-leaving");
        setTimeout(() => {
          if (!objV) objective.hidden = true;
          objective.classList.remove("is-leaving");
        }, 260);
        return;
      }
      objective.hidden = false;
      objective.classList.remove("is-leaving");
      clear(objText);
      text.split("\n").forEach((line, i) => objText.appendChild(h("div", { class: i ? "ml-obj__sub" : "ml-obj__line" }, richText(line))));
      flash(objective, "is-new", 700);
    },

    setGuide(g) {
      guide.hidden = !g;
      if (!g) return;
      guide.classList.toggle("is-edge", !g.on);
      guide.style.transform = `translate(${Math.round(g.x)}px, ${Math.round(g.y)}px)`;
      guideArrow.style.rotate = `${g.on ? Math.PI / 2 : g.angle}rad`;
      const lbl = `${g.label} · ${Math.max(1, Math.round(g.dist))} m`;
      if (lbl !== guideLblV) {
        guideLblV = lbl;
        setText(guideLbl, lbl);
      }
    },

    showGuest(on, cb) {
      onConnect = cb;
      guest.hidden = !on;
      el.classList.toggle("is-guest", on);
    },

    showTour(info, cb) {
      onExit = cb;
      tour.hidden = !info;
      el.classList.toggle("is-touring", !!info);
      if (info) {
        setText(tourCo, info.company);
        setText(tourOwner, `Owner · ${info.owner}`);
      }
    },

    setNetwork(state) {
      netState = state;
      renderNet();
    },

    levelBefore: () => prevLevel,

    destroy() {
      clearInterval(gasTimer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      el.remove();
    },
  };
  applyCross();
  append(el);
  return hud;
}
