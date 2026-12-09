// GoldRush UI facade. createUI(root, deps) builds every screen and returns an object that satisfies the
// game's UiPort (src/game/ports.ts) directly, plus a few extras.
//
//   const ui = createUI(document.body, {
//     settings: { quality: engine.quality.level },        // initial values (merged over saved + defaults)
//     onSettings: (s) => applySettings(s),                // quality / volume / sensitivity / invertY changed
//     sound: (name) => engine.ctx.audio.play(name),       // optional UI clicks (ui_click/ui_open/ui_close/...)
//     onSignOut: () => { net.clearSession(); location.reload(); },
//     onPauseChange: (open) => { if (!open) ... },        // pause menu opened / closed
//     computer: {                                         // MineOS data + actions (game methods)
//       getPlayer: () => game.player, getConfig: () => game.config, serverNow: () => net.now(),
//       api: { buy: (r) => game.buy(r), sellMachine: (d, f) => game.sellMachine(d, f), buyGas: (r) => game.buyGas(r),
//              topUpGas: (t) => game.topUpGas(t), gasChecked: () => game.gasChecked(),
//              exchange: (a, m) => game.exchange(a, m), deposit: (s) => game.deposit(s),
//              setPolicy: (p) => game.setPolicy(p), leaderboard: () => net.leaderboard() },
//       onClose: () => game.onComputerClosed(),           // fires on EVERY close (Esc, X, or ui.computer.close())
//       getVisits?: () => recentRequests,                 // optional; defaults to the prompts this UI has shown
//     },
//   });
//
// ui.title      show() · hide() · choose({wallets, resume, guest}) → TitleChoice · showGuestKey({address, secret})
//               setBusy(text|null) · setError(text|null) · askUsername(error?) → name (USERNAME_RE-valid)
// ui.hud        show(on) · update(player, config, serverNow) · setPrompt(text|null, key="E")
//               toast(kind, text)  kinds: coin cash info error level warn success. Leading amounts are parsed
//                                  ("+1.25 $GLD · Crew", "+$12 for 5 lumps") and rapid repeats coalesce.
//               setObjective(text|null, {head?, dist?, kind?})  "[1]" tokens render as key caps, \n breaks lines
//               setGuide({x, y, on, angle, label, dist}|null)  the tutorial's arrow to a spot in the world
//               showGuest(on, onConnect?) · showTour(info|null, onExit?) · setNetwork(state) · setCrosshair(mode)
//               levelUp(level) → Promise (stamped LEVEL N bought + the machines it unlocked, auto-dismiss)
//               transition(text, () => work) → work's result (fade to black + loading card, min 0.9 s)
//               visitPrompt(req) → Promise<boolean> (60 s countdown, Y / N keys)
// ui.computer   open(app?, {depth?, face?, tab?}) · close() · isOpen() · refresh()
//               apps: shop exchange gas ops visitors leaderboard settings
// ui.landOffice open({claims, cash, preselect?, username?, onBuy, onClose}) · close() · isOpen()
// ui.dialogs    confirm(title, body, ok?) · alert(title, body) · choose(title, options) → id|null · isOpen()
//               (choose: number keys 1-9, or the ids themselves when they're single digits, e.g. cage 0-4)
// ui.pause      open() · close() · isOpen()   (Esc closes; settings + how to play + sign out inside)
// ui.tutor      setKeys(keys|null)  bouncing arrow on the first visible [data-tut=key] control (tutorial only)
// ui.blocking() true while any UI owns the mouse (title, menus, computer, land office, dialogs, transitions)
// ui.toast(kind, text) · ui.settings (store: get/set/subscribe) · ui.destroy()
import "./fonts";
import "./styles.css";
import type { ConfigView, PlayerView, VisitRequest } from "../../shared/types";
import type { UiPort } from "../game/ports";
import { createComputer, type Computer, type ComputerApp, type ComputerDeps, type Focus } from "./computer";
import { createDialogs, type Dialogs } from "./dialogs";
import { bindClickSounds, bindTooltips, h, type SoundFn } from "./dom";
import { createHud, type Hud, type NetState } from "./hud";
import { openLandOffice, type LandOffice, type LandOfficeOpts } from "./landoffice";
import { createLevelUp, createTransition, createVisits } from "./overlays";
import { createPause } from "./pause";
import { createSettingsStore, type SettingsStore, type UISettings } from "./settings";
import { createTitle, type TitleScreen } from "./title";
import { createToaster, type ToastKind } from "./toast";
import { createTutor } from "./tutor";

export type { UISettings, SettingsStore } from "./settings";
export type { ToastKind } from "./toast";
export type { TitleChoice, WalletOption } from "./title";
export type { ComputerApp, ComputerApi, ComputerDeps, Focus } from "./computer";
export type { LandOfficeOpts } from "./landoffice";

export interface UIDeps {
  settings?: Partial<UISettings>;
  onSettings?: (s: UISettings) => void;
  sound?: SoundFn;
  onSignOut?: () => void;
  onPauseChange?: (open: boolean) => void;
  computer: Omit<ComputerDeps, "settings" | "dialogs" | "sound" | "onSignOut" | "getVisits"> & { getVisits?: () => VisitRequest[] };
  credits?: string;
  version?: string;
}

export interface UI extends UiPort {
  root: HTMLElement;
  settings: SettingsStore;
  title: UiPort["title"] & Pick<TitleScreen, "isVisible">;
  hud: Omit<UiPort["hud"], "toast" | "levelUp"> & {
    setCrosshair: Hud["setCrosshair"];
    setNetwork(state: NetState): void;
    toast(kind: ToastKind, text: string): void;
    levelUp(level: number): Promise<void>;
    isShown(): boolean;
  };
  computer: Omit<UiPort["computer"], "open"> & { open(app?: ComputerApp, focus?: Focus): void } & Pick<Computer, "el">;
  dialogs: UiPort["dialogs"] & Pick<Dialogs, "closeAll">;
  landOffice: UiPort["landOffice"] & { open(opts: LandOfficeOpts): void; current(): LandOffice | null };
  toast(kind: ToastKind, text: string): void;
  destroy(): void;
}

export function createUI(host: HTMLElement, deps: UIDeps): UI {
  const root = h("div", { class: "ml-ui" });
  host.appendChild(root);
  const sound = deps.sound;
  bindClickSounds(root, sound);
  bindTooltips(root);

  const settings = createSettingsStore(deps.settings ?? {}, deps.onSettings);
  // layers in paint order (later = on top)
  const L = (cls: string, z: number) => {
    const el = h("div", { class: `ml-layer ${cls}`, style: { zIndex: String(z) } });
    root.appendChild(el);
    return el;
  };
  const lHud = L("ml-layer--hud", 10);
  const lTitle = L("ml-layer--title", 20);
  const lComputer = L("ml-layer--computer", 30);
  const lLand = L("ml-layer--land", 32);
  const lPause = L("ml-layer--pause", 40);
  const lLevel = L("ml-layer--level", 60);
  const lVisits = L("ml-layer--visits", 70);
  const lDialogs = L("ml-layer--dialogs", 75);
  const lToasts = L("ml-layer--toasts", 80);
  const lTutor = L("ml-layer--tutor", 74);
  const lTrans = L("ml-layer--trans", 90);
  const dialogsReal = createDialogs(lDialogs, sound);

  const toaster = createToaster(lToasts, sound);
  const tutor = createTutor(lTutor);
  const hud = createHud(lHud, { sound });
  const levelUp = createLevelUp(lLevel, sound);
  const transition = createTransition(lTrans);
  const visits = createVisits(lVisits, sound);
  const title = createTitle(lTitle, { settings, sound, credits: deps.credits, version: deps.version });

  // recent tour requests (for MineOS > Visitors when the game doesn't keep its own list)
  const seenVisits: VisitRequest[] = [];
  const pause = createPause(lPause, {
    settings,
    dialogs: dialogsReal,
    sound,
    getPlayer: () => deps.computer.getPlayer(),
    onSignOut: deps.onSignOut,
    onChange: deps.onPauseChange,
  });

  const computer = createComputer(lComputer, {
    ...deps.computer,
    getVisits: deps.computer.getVisits ?? (() => [...seenVisits].reverse()),
    settings,
    dialogs: dialogsReal,
    sound,
    onSignOut: deps.onSignOut,
  });

  let land: LandOffice | null = null;

  const ui: UI = {
    root,
    settings,
    title: {
      show: () => title.show(),
      hide: () => void title.hide(),
      choose: (opts) => title.choose(opts),
      showGuestKey: (keys) => title.showGuestKey(keys),
      setWallets: (list) => title.setWallets(list),
      setBusy: (t) => title.setBusy(t),
      setError: (t) => title.setError(t),
      askUsername: (err) => title.askUsername(err),
      isVisible: () => title.isVisible(),
    },
    hud: {
      show: (on) => hud.show(on),
      isShown: () => hud.isShown(),
      update: (p: PlayerView | null, c: ConfigView | null, serverNow: number) => hud.update(p, c, serverNow),
      setPrompt: (t, k) => hud.setPrompt(t, k),
      setBanner: (t, s, tone) => hud.setBanner(t, s, tone),
      setCrosshair: (m) => hud.setCrosshair(m),
      toast: (kind, text) => toaster.show(kind, text),
      setObjective: (t, o) => hud.setObjective(t, o),
      setGuide: (g) => hud.setGuide(g),
      showGuest: (on, cb) => hud.showGuest(on, cb),
      showTour: (info, cb) => hud.showTour(info, cb),
      setNetwork: (s) => hud.setNetwork(s),
      levelUp: (level) => levelUp.show(level, hud.levelBefore()),
      transition: (text, work) => {
        sound?.("portal");
        return transition.run(text, work);
      },
      visitPrompt: async (req) => {
        const rec: VisitRequest = { ...req };
        seenVisits.push(rec);
        if (seenVisits.length > 30) seenVisits.shift();
        const allow = await visits.prompt(req);
        rec.status = allow ? "granted" : "denied";
        if (computer.isOpen()) computer.refresh();
        return allow;
      },
    },
    computer: {
      el: computer.el,
      open: (app?: ComputerApp, focus?: Focus) => computer.open(app, focus),
      close: () => computer.close(),
      isOpen: () => computer.isOpen(),
      refresh: () => computer.refresh(),
    },
    landOffice: {
      open(opts: LandOfficeOpts) {
        land?.close();
        const userClose = opts.onClose;
        land = openLandOffice(lLand, {
          ...opts,
          username: opts.username ?? deps.computer.getPlayer()?.username,
          onClose: () => {
            land = null;
            userClose();
          },
        }, sound);
      },
      close: () => land?.close(),
      isOpen: () => !!land?.isOpen(),
      current: () => land,
    },
    dialogs: {
      confirm: (t, b, ok) => dialogsReal.confirm(t, b, ok),
      alert: (t, b) => dialogsReal.alert(t, b),
      choose: (t, o) => dialogsReal.choose(t, o),
      isOpen: () => dialogsReal.isOpen(),
      closeAll: () => dialogsReal.closeAll(),
    },
    pause: {
      open: () => pause.open(),
      close: () => pause.close(),
      isOpen: () => pause.isOpen(),
    },
    tutor: { setKeys: (k) => tutor.setKeys(k) },
    blocking: () =>
      title.isVisible() || computer.isOpen() || !!land?.isOpen() || dialogsReal.isOpen() || pause.isOpen() || transition.isActive(),
    toast: (kind, text) => toaster.show(kind, text),
    destroy() {
      hud.destroy();
      tutor.destroy();
      root.remove();
    },
  };
  return ui;
}

/** compile-time check: a UI is usable wherever the game wants a UiPort */
export const asUiPort = (ui: UI): UiPort => ui;
