// MineOS: the computer in the control room. A rugged monitor (bezel, screws, glare, scanlines) running a
// small desktop OS: wallpaper with your company, desktop icons, a status widget, one app window at a time,
// a taskbar (MineOS menu, open app, gas + network tray, clock) and OS notifications.
//   createComputer(layer, deps) → { open(app?, focus?), close(), isOpen(), refresh() }
import { CYCLE_MS, DEPTHS, FACES_PER_DEPTH, GAME, MICRO, TANK_MAX_GALLONS, COIN_SELL_CENTS } from "../../../shared/catalog";
import { gasNow } from "../../../shared/economy";
import { mineosMark } from "../art";
import { bindTooltips, clear, errMsg, focusKeyed, h, pushLayer, reducedMotion, s, setText, trapFocus, wait } from "../dom";
import { fmtCoinNum, fmtDur, fmtGal, fmtTimeOfDay, fmtDate } from "../format";
import { icon } from "../icons";
import type { ActState, AppCtx, AppDef, AppInstance, ComputerApp, ComputerDeps, Focus } from "./ctx";
import { shopApp } from "./apps/shop";
import { exchangeApp } from "./apps/exchange";
import { fuelApp } from "./apps/fuel";
import { racesApp } from "./apps/races";
import { opsApp } from "./apps/ops";
import { visitorsApp } from "./apps/visitors";
import { leaderboardApp } from "./apps/leaderboard";
import { settingsApp } from "./apps/settings";
import "./computer.css";

export type { ComputerApp, ComputerDeps, ComputerApi, Focus } from "./ctx";

export interface Computer {
  el: HTMLElement;
  open(app?: ComputerApp, focus?: Focus): void;
  close(): void;
  isOpen(): boolean;
  refresh(): void;
}

const APPS: AppDef[] = [shopApp, exchangeApp, fuelApp, opsApp, racesApp, visitorsApp, leaderboardApp, settingsApp];

/** topographic contour wallpaper (generated once) */
function topo(): SVGSVGElement {
  const svg = s("svg", { class: "mos-wall__topo", viewBox: "0 0 1600 900", preserveAspectRatio: "xMidYMid slice", "aria-hidden": "true" });
  const hills: Array<[number, number, number, number]> = [[1180, 300, 26, 1.3], [420, 700, 18, 0.7], [1500, 820, 10, 2.1]];
  for (const [cx, cy, n, seed] of hills) {
    for (let i = 1; i <= n; i++) {
      const r = i * 34;
      const pts: string[] = [];
      for (let k = 0; k <= 96; k++) {
        const t = (k / 96) * Math.PI * 2;
        const w = r * (1 + 0.16 * Math.sin(3 * t + seed + i * 0.13) + 0.07 * Math.sin(7 * t + seed * 3 - i * 0.2));
        pts.push(`${(cx + Math.cos(t) * w * 1.25).toFixed(1)} ${(cy + Math.sin(t) * w * 0.82).toFixed(1)}`);
      }
      svg.appendChild(s("path", { d: `M${pts.join("L")}Z`, class: i % 5 === 0 ? "idx" : "" }));
    }
  }
  return svg;
}
const byId = (id: ComputerApp) => APPS.find((a) => a.id === id)!;

export function createComputer(layer: HTMLElement, deps: ComputerDeps): Computer {
  const sound = (n: Parameters<NonNullable<ComputerDeps["sound"]>>[0]) => deps.sound?.(n);

  // ---------------------------------------------------------------- shell DOM
  const wallName = h("div", { class: "mos-wall__name" });
  const wallSub = h("div", { class: "mos-wall__sub" });
  const wall = h("div", { class: "mos-wall" }, topo(), h("div", { class: "mos-wall__brand" }, wallName, wallSub));

  const iconsEl = h("nav", { class: "mos-icons", "aria-label": "Apps" });
  for (const a of APPS) {
    const b = h(
      "button",
      { class: "mos-icon", type: "button", data: { app: a.id, tut: `app-${a.id}` }, style: { "--tone": a.tone } },
      h("span", { class: "mos-icon__tile" }, icon(a.icon)),
      h("span", { class: "mos-icon__lbl" }, a.short),
    );
    b.addEventListener("click", () => openApp(a.id));
    iconsEl.appendChild(b);
  }

  // status widget (desktop, right)
  const wPower = h("span", { class: "mos-widget__v" });
  const wGas = h("span", { class: "mos-widget__v ml-num" });
  const wRate = h("span", { class: "mos-widget__v ml-num" });
  const wMach = h("span", { class: "mos-widget__v ml-num" });
  const wCoins = h("span", { class: "mos-widget__v ml-num" });
  const wLevels = h("div", { class: "mos-widget__levels" });
  const widget = h(
    "aside",
    { class: "mos-widget" },
    h("div", { class: "mos-widget__head" }, icon("gauge"), "Mine status"),
    h("div", { class: "mos-widget__row" }, h("span", null, "Power"), wPower),
    h("div", { class: "mos-widget__row" }, h("span", null, "Gas left"), wGas),
    h("div", { class: "mos-widget__row" }, h("span", null, "Gross / hour"), wRate),
    h("div", { class: "mos-widget__row" }, h("span", null, "Machines"), wMach),
    h("div", { class: "mos-widget__row" }, h("span", null, `$${GAME.ticker} available`), wCoins),
    wLevels,
  );

  const winIcon = h("span", { class: "mos-win__ic" });
  const winTitle = h("span", { class: "mos-win__title" });
  const winSub = h("span", { class: "mos-win__sub" });
  const winClose = h("button", { class: "mos-win__x", type: "button", "aria-label": "Close window", title: "Close window" }, icon("close"));
  const winBody = h("div", { class: "mos-win__body ml-scroll" });
  const winSheet = h("div", { class: "mos-win__sheet" });
  const win = h(
    "section",
    { class: "mos-win", hidden: true, role: "dialog", "aria-label": "App" },
    h("header", { class: "mos-win__bar" }, winIcon, winTitle, winSub, h("span", { class: "mos-win__sp" }), winClose),
    h("div", { class: "mos-win__main" }, winBody, winSheet),
  );
  winClose.addEventListener("click", () => closeApp());

  const notes = h("div", { class: "mos-notes", "aria-live": "polite" });

  // start menu
  const menuWho = h("div", { class: "mos-menu__who" });
  const menuApps = h("div", { class: "mos-menu__apps" });
  for (const a of APPS) {
    const b = h("button", { class: "mos-menu__item", type: "button", style: { "--tone": a.tone } }, h("span", { class: "mos-menu__ic" }, icon(a.icon)), a.title);
    b.addEventListener("click", () => {
      toggleMenu(false);
      openApp(a.id);
    });
    menuApps.appendChild(b);
  }
  const standBtn = h("button", { class: "mos-menu__item mos-menu__item--foot", type: "button" }, h("span", { class: "mos-menu__ic" }, icon("exit")), "Stand up");
  standBtn.addEventListener("click", () => close());
  const signBtn = h("button", { class: "mos-menu__item mos-menu__item--foot mos-menu__item--danger", type: "button" }, h("span", { class: "mos-menu__ic" }, icon("power")), "Sign out");
  signBtn.addEventListener("click", async () => {
    toggleMenu(false);
    const ok = await deps.dialogs.confirm({ title: "Sign out?", body: "Your machines keep mining while the generator has gas.", ok: "Sign out", danger: true, icon: "power" });
    if (ok) {
      close();
      deps.onSignOut?.();
    }
  });
  const menu = h(
    "div",
    { class: "mos-menu", hidden: true, role: "menu" },
    h("div", { class: "mos-menu__head" }, mineosMark("mos-menu__mark"), h("div", null, h("div", { class: "mos-menu__os" }, "MineOS"), menuWho)),
    menuApps,
    h("div", { class: "mos-menu__foot" }, standBtn, deps.onSignOut ? signBtn : null),
  );

  // taskbar
  const startBtn = h("button", { class: "mos-start", type: "button", "aria-haspopup": "menu", "aria-expanded": "false" }, mineosMark("mos-start__mark"), h("span", null, "MineOS"));
  startBtn.addEventListener("click", () => toggleMenu());
  const taskApp = h("div", { class: "mos-task__apps" });
  const trayGas = h("span", { class: "mos-tray__gas" }, icon("gas"), h("span", { class: "ml-num" }));
  const trayNet = h("span", { class: "mos-tray__net" }, icon("wifi"));
  const clock = h("span", { class: "mos-tray__clock ml-num" });
  const date = h("span", { class: "mos-tray__date" });
  const task = h(
    "footer",
    { class: "mos-task" },
    startBtn,
    taskApp,
    h("span", { class: "mos-task__sp" }),
    h("div", { class: "mos-tray" }, trayGas, trayNet, h("span", { class: "mos-tray__time" }, clock, date)),
  );

  const desk = h("div", { class: "mos-desk" }, wall, iconsEl, widget, win, notes, menu, task);
  const bootLine = h("div", { class: "mos-boot__line ml-num" });
  const boot = h(
    "div",
    { class: "mos-boot", hidden: true },
    mineosMark("mos-boot__mark"),
    h("div", { class: "mos-boot__os" }, "MineOS"),
    h("div", { class: "mos-boot__bar" }, h("i")),
    bootLine,
  );
  const screen = h("div", { class: "mos-screen" }, desk, boot, h("div", { class: "mos-glass" }));
  const screw = (cls: string) => h("i", { class: `mos-screw ${cls}` });
  const monitor = h(
    "div",
    { class: "mos-monitor", role: "dialog", "aria-modal": "true", "aria-label": "MineOS computer" },
    h(
      "div",
      { class: "mos-bezel" },
      screw("tl"), screw("tr"), screw("bl"), screw("br"),
      screen,
      h(
        "div",
        { class: "mos-chin" },
        h("span", { class: "mos-chin__brand" }, "Ironside", h("b", null, "RT-19"), "Rugged terminal"),
        h("span", { class: "mos-chin__hint" }, h("kbd", { class: "ml-key ml-key--dark" }, "Esc"), "Stand up"),
        h("span", { class: "mos-chin__led" }, h("i"), "PWR"),
      ),
    ),
  );
  const root = h("div", { class: "mos", hidden: true }, h("div", { class: "mos__backdrop" }), monitor);
  layer.appendChild(root);
  bindTooltips(root);

  // ---------------------------------------------------------------- state
  let isOpen = false;
  let booted = false;
  let current: { def: AppDef; inst: AppInstance; focus?: Focus } | null = null;
  let tickers: Array<(now: number) => void> = [];
  let popLayer = () => {};
  let releaseFocus = () => {};
  let tickTimer = 0;
  let menuOpen = false;
  let popMenu: (() => void) | null = null;
  const actState = new Map<string, ActState>();
  const actError = new Map<string, string>();
  const doneTimers = new Map<string, number>();
  let renderQueued = false;

  const player = () => deps.getPlayer();
  const config = () => deps.getConfig();
  const now = () => deps.serverNow();

  function notify(kind: "ok" | "error" | "info", title: string, body?: string) {
    const n = h(
      "div",
      { class: `mos-note mos-note--${kind}` },
      h("span", { class: "mos-note__ic" }, icon(kind === "ok" ? "check" : kind === "error" ? "warning" : "info")),
      h("div", { class: "mos-note__body" }, h("div", { class: "mos-note__t" }, title), body ? h("div", { class: "mos-note__b" }, body) : null),
    );
    notes.appendChild(n);
    while (notes.childElementCount > 3) notes.firstElementChild?.remove();
    setTimeout(() => {
      n.classList.add("is-leaving");
      setTimeout(() => n.remove(), 300);
    }, kind === "error" ? 6000 : 3600);
  }

  const ctx: AppCtx = {
    deps,
    player,
    config,
    now,
    coinSellCents: () => config()?.coinSellCents ?? COIN_SELL_CENTS,
    open: (app, focus) => openApp(app, focus),
    rerender: () => renderApp(),
    async run(key, fn, opts = {}) {
      if (actState.get(key) === "pending") return undefined;
      actState.set(key, "pending");
      actError.delete(key);
      renderApp();
      try {
        const r = await fn();
        actState.set(key, "done");
        clearTimeout(doneTimers.get(key));
        doneTimers.set(
          key,
          window.setTimeout(() => {
            if (actState.get(key) === "done") actState.delete(key);
            if (isOpen) renderApp();
          }, 1600),
        );
        if (opts.ok) notify("ok", opts.ok, opts.okBody);
        if (isOpen) renderApp();
        return r;
      } catch (e) {
        actState.delete(key);
        actError.set(key, errMsg(e));
        sound("error");
        if (isOpen) renderApp();
        return undefined;
      }
    },
    state: (key) => actState.get(key) ?? "idle",
    error: (key) => actError.get(key) ?? null,
    clearError: (key) => actError.delete(key),
    anyPending: () => [...actState.values()].includes("pending"),
    notify,
    onTick: (fn) => tickers.push(fn),
    layer: (onEsc) => pushLayer(onEsc),
    dialogs: deps.dialogs,
    sound,
  };

  // ---------------------------------------------------------------- desktop + tray

  function renderDesk() {
    const p = player();
    setText(wallName, p?.claim?.company ?? GAME.name);
    setText(wallSub, p?.claim ? `Claim No. ${p.claim.plotId} · ${GAME.place} · ${p.username}` : `${p?.username ?? "Not signed in"} · no claim yet`);
    setText(menuWho, p ? `${p.username} · Level ${p.level}` : "Not signed in");
    if (!p) return;
    const t = now();
    const g = gasNow(p, t);
    const gal = g.microGal / MICRO;
    setText(wPower, g.powered ? "On" : "No gas");
    wPower.dataset.tone = g.powered ? "good" : "bad";
    setText(wGas, `${fmtGal(g.microGal)} gal`);
    wGas.dataset.tone = !g.powered || gal < 10 ? "bad" : gal < 25 ? "warn" : "";
    setText(wRate, `${fmtCoinNum(p.ratePerCycleMicro * (3600_000 / CYCLE_MS))} $${GAME.ticker}`);
    let n = 0;
    for (const d of DEPTHS) for (const f of p.faces[d]) if (f.machine) n++;
    setText(wMach, `${n} / ${DEPTHS.length * FACES_PER_DEPTH}`);
    setText(wCoins, fmtCoinNum(p.availableMicro));
    clear(wLevels);
    for (const d of DEPTHS) {
      const open = p.depthsOpen.includes(d);
      const m = p.faces[d].filter((f) => f.machine).length;
      wLevels.appendChild(
        h(
          "div",
          { class: `mos-lvl mos-lvl--${d}${open ? "" : " is-locked"}` },
          h("span", { class: "mos-lvl__n ml-num" }, String(d)),
          h("span", { class: "mos-lvl__bar" }, ...Array.from({ length: FACES_PER_DEPTH }, (_, i) => h("i", { class: p.faces[d][i].machine ? "m" : p.faces[d][i].shored ? "s" : "" }))),
          h("span", { class: "mos-lvl__t" }, open ? `${m}/4` : "–"),
        ),
      );
    }
  }

  function renderTray() {
    const t = now();
    setText(clock, fmtTimeOfDay(t));
    setText(date, fmtDate(t));
    const p = player();
    const gasText = trayGas.lastElementChild as HTMLElement;
    if (!p) {
      setText(gasText, "–");
      return;
    }
    const g = gasNow(p, t);
    const gal = g.microGal / MICRO;
    setText(gasText, g.powered ? `${fmtGal(g.microGal)} gal` : "No gas");
    trayGas.dataset.tone = !g.powered || gal < 10 ? "bad" : gal < 25 ? "warn" : "good";
    trayGas.dataset.tip = !g.powered
      ? "Fuel & Power|The generator is out of gas"
      : g.leftMs !== null
        ? `Fuel & Power|${fmtGal(g.microGal)} of ${TANK_MAX_GALLONS} gal · runs dry in ${fmtDur(g.leftMs)}`
        : `Fuel & Power|${fmtGal(g.microGal)} of ${TANK_MAX_GALLONS} gal · nothing burning`;
    const online = navigator.onLine;
    trayNet.replaceChildren(icon(online ? "wifi" : "wifiOff"));
    trayNet.dataset.tone = online ? "" : "bad";
    trayNet.dataset.tip = online ? "Network|Connected to the Gulch" : "Network|Offline: reconnecting";
  }

  function renderTaskApps() {
    clear(taskApp);
    if (!current) return;
    const b = h("button", { class: "mos-task__app is-active", type: "button", style: { "--tone": current.def.tone } }, icon(current.def.icon), current.def.title);
    taskApp.appendChild(b);
  }

  // ---------------------------------------------------------------- windows

  function renderApp() {
    if (!current) return;
    if (renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      if (!current) return;
      const scroll = winBody.scrollTop;
      const scrolls = [...winBody.querySelectorAll<HTMLElement>("[data-keep-scroll]")].map((e) => [e.dataset.keepScroll!, e.scrollTop] as const);
      const fk = (document.activeElement as HTMLElement | null)?.dataset?.fk ?? null;
      tickers = [];
      clear(winBody);
      current.inst.render(winBody);
      // apps mark overlays (sheets) with data-sheet: they float over the window, not inside the scroll
      const sheet = winBody.querySelector<HTMLElement>("[data-sheet]");
      winSheet.replaceChildren(...(sheet ? [sheet] : []));
      winSheet.classList.toggle("is-on", !!sheet);
      setText(winSub, current.inst.subtitle?.() ?? "");
      winBody.scrollTop = scroll;
      for (const [k, v] of scrolls) {
        const e = winBody.querySelector<HTMLElement>(`[data-keep-scroll="${k}"]`);
        if (e) e.scrollTop = v;
      }
      if (fk && root.contains(document.activeElement) === false) focusKeyed(winBody, fk);
      else if (fk) focusKeyed(winBody, fk);
      const t = now();
      for (const fn of tickers) fn(t);
    });
  }

  function openApp(id: ComputerApp, focus?: Focus) {
    const def = byId(id);
    if (!def) return;
    toggleMenu(false);
    const same = current?.def.id === id;
    if (current && !same) current.inst.destroy?.();
    if (!same || focus) {
      if (same) current!.inst.destroy?.();
      current = { def, inst: def.build(ctx, focus), focus };
    }
    winIcon.replaceChildren(icon(def.icon));
    win.style.setProperty("--tone", def.tone);
    setText(winTitle, def.title);
    win.setAttribute("aria-label", def.title);
    const wasHidden = win.hidden;
    win.hidden = false;
    if (wasHidden || !same) {
      win.classList.remove("is-in");
      void win.offsetWidth;
      win.classList.add("is-in");
      winBody.scrollTop = 0;
      sound("ui_open");
    }
    for (const b of iconsEl.children) (b as HTMLElement).classList.toggle("is-active", (b as HTMLElement).dataset.app === id);
    renderTaskApps();
    renderApp();
  }

  function closeApp() {
    if (!current) return;
    current.inst.destroy?.();
    current = null;
    tickers = [];
    win.classList.remove("is-in");
    win.hidden = true;
    clear(winBody);
    winSheet.replaceChildren();
    winSheet.classList.remove("is-on");
    for (const b of iconsEl.children) (b as HTMLElement).classList.remove("is-active");
    renderTaskApps();
    sound("ui_close");
    (iconsEl.firstElementChild as HTMLElement | null)?.focus({ preventScroll: true });
  }

  function toggleMenu(force?: boolean) {
    const next = force ?? !menuOpen;
    if (next === menuOpen) return;
    menuOpen = next;
    menu.hidden = !next;
    startBtn.setAttribute("aria-expanded", String(next));
    if (next) {
      popMenu = pushLayer(() => toggleMenu(false));
      (menuApps.firstElementChild as HTMLElement | null)?.focus();
      sound("ui_open");
    } else {
      popMenu?.();
      popMenu = null;
    }
  }
  desk.addEventListener("pointerdown", (e) => {
    if (menuOpen && !(e.target as Element).closest(".mos-menu, .mos-start")) toggleMenu(false);
  });

  // ---------------------------------------------------------------- open / close

  async function powerOn(first: boolean) {
    screen.classList.remove("is-off");
    if (!first || reducedMotion()) {
      screen.classList.add("is-flicker");
      setTimeout(() => screen.classList.remove("is-flicker"), 420);
      return;
    }
    boot.hidden = false;
    desk.classList.add("is-booting");
    const lines = ["POST ok · 4 drift controllers", "Mounting /mine …", "Gas telemetry online", "Welcome back"];
    for (let i = 0; i < lines.length; i++) {
      setText(bootLine, lines[i]);
      (boot.querySelector(".mos-boot__bar > i") as HTMLElement).style.width = `${((i + 1) / lines.length) * 100}%`;
      await wait(200);
      if (!isOpen) return;
    }
    boot.classList.add("is-done");
    await wait(260);
    boot.hidden = true;
    boot.classList.remove("is-done");
    desk.classList.remove("is-booting");
  }

  function open(app?: ComputerApp, focus?: Focus) {
    if (!isOpen) {
      isOpen = true;
      root.hidden = false;
      root.classList.remove("is-leaving");
      void root.offsetWidth;
      root.classList.add("is-on");
      popLayer = pushLayer(() => close(), root);
      releaseFocus = trapFocus(monitor, null);
      renderDesk();
      renderTray();
      const first = !booted;
      booted = true;
      void powerOn(first);
      tickTimer = window.setInterval(() => {
        renderTray();
        renderDesk();
        const t = now();
        for (const fn of tickers) fn(t);
      }, 250);
      sound("ui_open");
    }
    if (app) openApp(app, focus);
    else if (!current) requestAnimationFrame(() => (iconsEl.firstElementChild as HTMLElement | null)?.focus({ preventScroll: true }));
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    toggleMenu(false);
    popLayer();
    releaseFocus();
    clearInterval(tickTimer);
    root.classList.remove("is-on");
    root.classList.add("is-leaving");
    sound("ui_close");
    setTimeout(() => {
      if (isOpen) return;
      root.hidden = true;
      root.classList.remove("is-leaving");
    }, reducedMotion() ? 10 : 380);
    deps.onClose();
  }

  return {
    el: root,
    open,
    close,
    isOpen: () => isOpen,
    refresh() {
      if (!isOpen) return;
      renderDesk();
      renderTray();
      renderApp();
    },
  };
}

export { APPS as COMPUTER_APPS };
export const appTitle = (id: ComputerApp) => byId(id)?.title ?? id;
