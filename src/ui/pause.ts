// The Esc menu: resume, settings, how to play (controls + the core loop, numbers straight from the
// catalog), sign out. Esc or Resume closes it.
import { GAME, CYCLE_MS, DEPTH_DEFS, DEV, TANK_MAX_GALLONS } from "../../shared/catalog";
import type { PlayerView } from "../../shared/types";
import type { Dialogs } from "./dialogs";
import { append, clear, h, pushLayer, trapFocus, type SoundFn } from "./dom";
import { fmtPrice } from "./format";
import { icon, type IconName } from "./icons";
import { quickVolume, settingsPanel, type SettingsStore } from "./settings";

export type PauseTab = "help" | "settings";

export interface PauseDeps {
  settings: SettingsStore;
  dialogs: Dialogs;
  sound?: SoundFn;
  getPlayer?: () => PlayerView | null;
  onSignOut?: () => void;
  onChange?: (open: boolean) => void;
}

export interface Pause {
  open(tab?: PauseTab): void;
  close(): void;
  isOpen(): boolean;
}

function keys(...k: string[]): HTMLElement {
  return h("dt", null, k.map((x) => h("kbd", { class: `ml-key${x.length > 2 ? " ml-key--wide" : ""}` }, x)));
}

export function howToPlay(): HTMLElement {
  return h(
    "div",
    { class: "ml-howto" },
    h(
      "div",
      null,
      h("h3", { class: "ml-label" }, "Controls"),
      h(
        "dl",
        { class: "ml-howto__keys" },
        keys("W", "A", "S", "D"), h("dd", null, "Walk"),
        keys("Shift"), h("dd", null, "Sprint (hold)"),
        keys("F"), h("dd", null, "Flashlight on / off"),
        keys("Tab"), h("dd", null, "Duel: wager on yourself (in town)"),
        keys("Space"), h("dd", null, "Jump"),
        keys("E"), h("dd", null, "Use: doors, computer, cage, generator"),
        keys("LMB"), h("dd", null, "Open a link (the statue in the square)"),
        keys("0\u20134"), h("dd", null, "Cage level, while standing in the cage"),
        keys("Esc"), h("dd", null, "This menu / stand up from the computer"),
      ),
    ),
    h(
      "div",
      null,
      h("h3", { class: "ml-label" }, "How a mine makes money"),
      h(
        "ol",
        { class: "ml-howto__loop" },
        h("li", null, h("b", null, "Stake a claim"), " at the Land Office in town and name your company."),
        h("li", null, h("b", null, "Shore a work face"), ` and install a machine from Supply Co. on your computer (${DEPTH_DEFS[1].shoringName.toLowerCase()} starts at ${fmtPrice(DEPTH_DEFS[1].shoringCents)}). Only machines dig the gold.`),
        h("li", null, h("b", null, "Keep gas in the tank."), ` That's the one chore. Machines mine $${GAME.ticker} every ${CYCLE_MS / 60000} minutes while the generator has gas. Every machine and light burns gallons per hour, the tank holds ${TANK_MAX_GALLONS}, and gas is bought by the gallon with the gas token (never your $${GAME.ticker}). Buy it at your computer or the gas station in town.`),
        h("li", null, h("b", null, "Buy deeper levels."), ` Each level costs twice: buy it (${fmtPrice(DEPTH_DEFS[2].buyCents)} for Level 2) to unlock its tier of machines, then pay to blast it open (${fmtPrice(DEPTH_DEFS[2].unlockCents)}). Every level down is twice as rich: ×2, ×4, ×8.`),
        h("li", null, h("b", null, "Sell, claim or burn"), ` your $${GAME.ticker} at the $${GAME.ticker} Exchange, and put the cash back into machines.`),
        h("li", null, h("b", null, "Be #1."), ` The leaderboard ranks every mine in ${GAME.place} by gold mined.`),
      ),
      h("p", { class: "ml-howto__credit" }, `${GAME.name} by ${DEV.name} · `, h("a", { href: DEV.url, target: "_blank", rel: "noopener noreferrer" }, DEV.handle)),
    ),
  );
}

export function createPause(layer: HTMLElement, deps: PauseDeps): Pause {
  let root: HTMLElement | null = null;
  let pop = () => {};
  let release = () => {};
  let settingsView: { el: HTMLElement; destroy(): void } | null = null;
  let volView: { el: HTMLElement; destroy(): void } | null = null;
  let tab: PauseTab = "help";

  function close() {
    if (!root) return;
    const r = root;
    root = null;
    pop();
    release();
    settingsView?.destroy();
    settingsView = null;
    volView?.destroy();
    volView = null;
    r.classList.add("is-leaving");
    setTimeout(() => r.remove(), 200);
    deps.sound?.("ui_close");
    deps.onChange?.(false);
  }

  function open(t: PauseTab = tab) {
    if (root) {
      showRef?.(t);
      return;
    }
    tab = t;
    const main = h("div", { class: "ml-pause__main ml-scroll" });
    const navBtn = (id: PauseTab | "resume" | "signout", ic: IconName, label: string, cls = "") => {
      const b = h("button", { class: `ml-pause__item ${cls}`, type: "button", data: { tab: id } }, icon(ic), h("span", null, label));
      return b;
    };
    const resume = navBtn("resume", "play", "Resume", "ml-pause__item--resume");
    const settingsB = navBtn("settings", "gear", "Settings");
    const help = navBtn("help", "keyboard", "How to play");
    const signout = navBtn("signout", "power", "Sign out", "ml-pause__item--danger");
    resume.addEventListener("click", close);
    settingsB.addEventListener("click", () => show("settings"));
    help.addEventListener("click", () => show("help"));
    signout.addEventListener("click", async () => {
      const ok = await deps.dialogs.confirm({ title: "Sign out?", body: "Your machines keep mining while the generator has gas. You can sign back in with the same wallet any time.", ok: "Sign out", danger: true, icon: "power" });
      if (ok) {
        close();
        deps.onSignOut?.();
      }
    });
    const p = deps.getPlayer?.() ?? null;
    const who = p
      ? h("div", { class: "ml-pause__who" }, h("b", null, p.claim?.company ?? p.username), h("span", null, `${p.username} · Level ${p.level}${p.claim ? ` · Claim No. ${p.claim.plotId}` : ""}`))
      : null;
    const nav = h(
      "nav",
      { class: "ml-pause__nav", "aria-label": "Pause menu" },
      h("div", { class: "ml-pause__title" }, "Paused"),
      h("div", { class: "ml-overline ml-pause__kicker" }, GAME.place),
      resume,
      settingsB,
      help,
      deps.onSignOut ? signout : null,
      h("div", { class: "ml-pause__spacer" }),
      (volView = quickVolume(deps.settings)).el,
      who,
    );
    const box = h("div", { class: "ml-pause__box ml-frame", role: "dialog", "aria-modal": "true", "aria-label": "Paused" }, nav, main);
    root = h("div", { class: "ml-pause" }, box);
    root.addEventListener("pointerdown", (e) => {
      if (e.target === root) close();
    });
    layer.appendChild(root);
    pop = pushLayer(close, root);
    release = trapFocus(box, resume);
    show(t);
    deps.sound?.("ui_open");
    deps.onChange?.(true);

    function show(next: PauseTab) {
      tab = next;
      settingsView?.destroy();
      settingsView = null;
      clear(main);
      for (const b of [settingsB, help]) b.setAttribute("aria-current", String(b.dataset.tab === next));
      if (next === "settings") {
        settingsView = settingsPanel(deps.settings, { sound: deps.sound });
        append(main, h("div", { class: "ml-pause__h" }, h("h2", null, "Settings")), settingsView.el);
      } else {
        append(main, h("div", { class: "ml-pause__h" }, h("h2", null, "How to play")), howToPlay());
      }
    }
    showRef = show;
  }
  let showRef: ((t: PauseTab) => void) | null = null;

  return { open, close, isOpen: () => !!root };
}
