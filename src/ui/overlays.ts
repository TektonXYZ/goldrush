// Full-screen moments that sit above everything else: the level fanfare (you bought a level: stamped LEVEL N
// + the machines it unlocked), the fade-to-black loading card used for world switches, and owners' tour-request prompts.
import { DEPTHS, DEPTH_DEFS, GAME, machinesOfTier } from "../../shared/catalog";
import type { VisitRequest } from "../../shared/types";
import { machineArt } from "./art";
import { append, clear, h, reducedMotion, setText, wait, type SoundFn } from "./dom";
import { fmtCoinNum, fmtPrice, initials } from "./format";
import { icon } from "./icons";
import "./overlays.css";

// ------------------------------------------------------------------ level up (a level was bought)

const MAX_LEVEL = DEPTHS.length;

/** the machines unlocked by buying levels from+1 .. to (each level unlocks its tier) */
function unlockCards(from: number, to: number): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let tier = from + 1; tier <= to; tier++) {
    for (const m of machinesOfTier(tier)) {
      out.push(
        h(
          "div",
          { class: "ml-unl ml-unl--machine", style: { "--ore": DEPTH_DEFS[Math.min(4, m.tier) as 1 | 2 | 3 | 4].color } },
          h("div", { class: "ml-unl__art ml-unl__art--bp" }, machineArt(m.id)),
          h("div", { class: "ml-unl__kind" }, `Machine · Tier ${m.tier}${m.minDepth > 1 ? ` · Level ${m.minDepth} only` : ""}`),
          // name + price on one row, then the yield, then the depth rule (was one sentence wrapped over 3 lines)
          h("div", { class: "ml-unl__head" }, h("div", { class: "ml-unl__name" }, m.name), h("div", { class: "ml-unl__price ml-num" }, fmtPrice(m.priceCents))),
          h("div", { class: "ml-unl__meta" }, h("b", { class: "ml-num" }, fmtCoinNum(m.yieldMicro)), ` $${GAME.ticker} / 5 min on Level 1`),
          h("div", { class: "ml-unl__note" }, "×2 every level down"),
        ),
      );
    }
  }
  return out;
}

function nextTeaser(level: number): string | null {
  if (level >= MAX_LEVEL) return null;
  const n = (level + 1) as 1 | 2 | 3 | 4;
  return `Level ${n}: ${fmtPrice(DEPTH_DEFS[n].buyCents)} unlocks ${machinesOfTier(n).map((m) => m.name).join(" · ")}`;
}

export interface LevelUp {
  show(level: number, fromLevel?: number | null): Promise<void>;
  isOpen(): boolean;
  dismiss(): void;
}

export function createLevelUp(layer: HTMLElement, sound?: SoundFn): LevelUp {
  const root = h("div", { class: "ml-lvup", hidden: true, "aria-live": "assertive" });
  layer.appendChild(root);
  let resolveCur: (() => void) | null = null;
  let timer = 0;
  let shownFrom: number | null = null;
  let shownLevel = 0;

  function dismiss() {
    if (root.hidden || root.classList.contains("is-leaving")) return;
    clearTimeout(timer);
    root.classList.add("is-leaving");
    setTimeout(() => {
      root.hidden = true;
      root.classList.remove("is-leaving");
      clear(root);
      const r = resolveCur;
      resolveCur = null;
      shownFrom = null;
      r?.();
    }, 420);
  }
  root.addEventListener("pointerdown", dismiss);

  return {
    show(level, fromLevel) {
      // merging: a second level-up while the first is on screen shows the combined unlocks
      const from = root.hidden ? (fromLevel ?? level - 1) : Math.min(shownFrom ?? level - 1, fromLevel ?? level - 1);
      shownFrom = from;
      shownLevel = Math.max(level, root.hidden ? 0 : shownLevel);
      clearTimeout(timer);
      clear(root);
      const max = shownLevel >= MAX_LEVEL;
      const cards = unlockCards(from, shownLevel);
      const dust = h("div", { class: "ml-lvup__dust" });
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2 + (i % 2) * 0.2;
        const d = 7 + (i % 3) * 3;
        dust.appendChild(h("i", { style: { "--dx": `${(Math.cos(a) * d).toFixed(2)}rem`, "--dy": `${(Math.sin(a) * d * 0.55).toFixed(2)}rem`, "--s": `${0.35 + (i % 4) * 0.12}` } }));
      }
      const teaser = nextTeaser(shownLevel);
      const inner = h(
        "div",
        { class: "ml-lvup__inner" },
        h("div", { class: "ml-overline ml-lvup__over" }, max ? "The deepest level in the gulch" : "New level bought"),
        h("div", { class: "ml-lvup__stampwrap" }, dust, h("div", { class: "ml-lvup__stamp" }, h("span", { class: "ml-lvup__word" }, "Level"), h("span", { class: "ml-lvup__n" }, String(shownLevel)))),
        h("div", { class: "ml-lvup__sub" }, max ? "Every machine in the catalog is yours to build. Blast the level open to put the giants to work." : cards.length ? "New machines cleared for purchase. Blast the level open next for its ×2 work faces." : "Keep digging"),
        cards.length ? h("div", { class: "ml-lvup__cards" }, cards.map((c, i) => {
          c.style.setProperty("--i", String(i));
          return c;
        })) : null,
        teaser ? h("div", { class: "ml-lvup__next" }, icon("lock"), teaser) : null,
        h("div", { class: "ml-lvup__timer" }, h("i")),
      );
      append(root, h("div", { class: "ml-lvup__rays" }), inner);
      root.hidden = false;
      root.classList.remove("is-leaving");
      void root.offsetWidth;
      root.classList.add("is-on");
      sound?.("ui_open");
      const ms = reducedMotion() ? 5000 : 6800;
      root.style.setProperty("--life", `${ms}ms`);
      timer = window.setTimeout(dismiss, ms);
      return new Promise<void>((res) => {
        const prev = resolveCur;
        resolveCur = () => {
          prev?.();
          res();
        };
      });
    },
    isOpen: () => !root.hidden,
    dismiss,
  };
}

// ------------------------------------------------------------------ transition (fade to black + loading card)

const TIPS = [
  "Machines pay out every 5 minutes, but only while the generator has gas.",
  "The tank holds 100 gallons. Every machine and light burns gas by the hour: bigger rigs burn more.",
  "A dry generator keeps every machine's cycle progress. Buy gas and they pick up where they stopped.",
  "Keeping gas in the tank is the only chore: buy gallons at your computer or at the gas station in town.",
  "Gas is bought with the gas token. Everything your machines mine stays yours.",
  "Every level down is twice as rich: every machine there mines double.",
  "Any machine works on any level you've opened, except the tier-4 giants: they only fit the Level 4 cavern.",
  "Levels cost money twice: buy one to unlock its machines, then pay to blast it open.",
  "The leaderboard ranks every mine by gold mined. Be #1.",
  "Upgrading a face sells the old machine back for half its price.",
  `The exchange buys 1 $${GAME.ticker} for $10.00 cash.`,
  "Set your tour policy in MineOS: Ask me, Open or Closed. Ask me auto-allows when you're offline.",
  `Gas takes a share of everything your machines mine. The share drops as the $${GAME.ticker} market cap rises.`,
  "Shore a work face before you install a machine in it.",
];

export interface Transition {
  run<T>(text: string, work: () => Promise<T>, opts?: { tip?: string; minMs?: number }): Promise<T>;
  setProgress(p: number | null): void;
  isActive(): boolean;
}

export function createTransition(layer: HTMLElement): Transition {
  const over = h("div", { class: "ml-trans__over" });
  const title = h("div", { class: "ml-trans__title" });
  const fill = h("i");
  const bar = h("div", { class: "ml-trans__bar is-indet" }, fill);
  const tipText = h("span");
  const root = h(
    "div",
    { class: "ml-trans", hidden: true, role: "status", "aria-live": "polite" },
    h("div", { class: "ml-trans__grain" }),
    h(
      "div",
      { class: "ml-trans__card" },
      over,
      title,
      bar,
      h("div", { class: "ml-trans__tip" }, h("span", { class: "ml-chip ml-chip--gold" }, "Tip"), tipText),
    ),
    h("div", { class: "ml-trans__load" }, h("span", { class: "ml-trans__pick" }, icon("pickaxe")), h("span", null, "Loading")),
  );
  layer.appendChild(root);
  let chain: Promise<unknown> = Promise.resolve();
  let active = 0;
  let tipI = Math.floor(Math.random() * TIPS.length);

  function splitTitle(text: string): [string, string] {
    const m = /^(Entering|Touring|Leaving|Loading|Visiting)\s+(.+)$/i.exec(text.trim());
    if (m) return [m[1], m[2]];
    return [GAME.place, text];
  }

  async function runOne<T>(text: string, work: () => Promise<T>, opts: { tip?: string; minMs?: number }): Promise<T> {
    active++;
    const [o, t] = splitTitle(text);
    setText(over, o);
    setText(title, t);
    tipI = (tipI + 1) % TIPS.length;
    setText(tipText, opts.tip ?? TIPS[tipI]);
    bar.classList.add("is-indet");
    fill.style.width = "";
    root.hidden = false;
    root.classList.remove("is-out");
    void root.offsetWidth;
    root.classList.add("is-in");
    const t0 = performance.now();
    await wait(reducedMotion() ? 20 : 300);
    try {
      return await work();
    } finally {
      const left = (opts.minMs ?? 900) - (performance.now() - t0);
      if (left > 0) await wait(left);
      root.classList.remove("is-in");
      root.classList.add("is-out");
      await wait(reducedMotion() ? 20 : 420);
      active--;
      if (!active) {
        root.hidden = true;
        root.classList.remove("is-out");
      }
    }
  }

  return {
    run(text, work, opts = {}) {
      const p = chain.then(() => runOne(text, work, opts));
      chain = p.catch(() => undefined);
      return p;
    },
    setProgress(p) {
      if (p === null) {
        bar.classList.add("is-indet");
        fill.style.width = "";
      } else {
        bar.classList.remove("is-indet");
        fill.style.width = `${Math.max(0, Math.min(1, p)) * 100}%`;
      }
    },
    isActive: () => active > 0,
  };
}

// ------------------------------------------------------------------ tour request prompts (owner side)

export interface Visits {
  prompt(req: VisitRequest, timeoutMs?: number): Promise<boolean>;
  count(): number;
}

export function createVisits(layer: HTMLElement, sound?: SoundFn): Visits {
  const stack = h("div", { class: "ml-visits" });
  layer.appendChild(stack);
  const queue: Array<{ id: string; decide: (v: boolean) => void }> = [];

  window.addEventListener(
    "keydown",
    (e) => {
      if (!queue.length || e.repeat) return;
      if ((e.target as HTMLElement)?.closest?.("input, textarea, [contenteditable]")) return;
      if (e.code !== "KeyY" && e.code !== "KeyN") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      queue[0].decide(e.code === "KeyY");
    },
    true,
  );

  return {
    prompt(req, timeoutMs = 60_000) {
      return new Promise<boolean>((resolve) => {
        const guest = req.from.startsWith("guest:");
        const secs = h("span", { class: "ml-visit__secs ml-num" }, `${Math.round(timeoutMs / 1000)}s`);
        const fill = h("i");
        const yes = h("button", { class: "ml-btn ml-btn--primary ml-btn--sm", type: "button" }, h("kbd", { class: "ml-key ml-key--dark" }, "Y"), h("span", null, "Let in"));
        const no = h("button", { class: "ml-btn ml-btn--sm", type: "button" }, h("kbd", { class: "ml-key ml-key--dark" }, "N"), h("span", null, "Deny"));
        const stamp = h("div", { class: "ml-visit__stamp" });
        const card = h(
          "div",
          { class: "ml-visit", role: "alertdialog", "aria-label": `${req.fromName} wants to tour your mine` },
          h("div", { class: "ml-visit__av" }, initials(req.fromName)),
          h(
            "div",
            { class: "ml-visit__body" },
            h("div", { class: "ml-visit__head" }, h("span", { class: "ml-overline" }, "Tour request"), guest ? h("span", { class: "ml-chip" }, "Guest") : null),
            h("div", { class: "ml-visit__title" }, h("b", null, req.fromName), " wants to tour your mine"),
            h("div", { class: "ml-visit__note" }, "Visitors can walk around but can't touch anything."),
            h("div", { class: "ml-visit__actions" }, yes, no, secs),
          ),
          h("div", { class: "ml-visit__timer" }, fill),
          stamp,
        );
        card.style.setProperty("--life", `${timeoutMs}ms`);
        stack.appendChild(card);
        sound?.("notify");
        const t0 = Date.now();
        const tick = window.setInterval(() => {
          const left = Math.max(0, timeoutMs - (Date.now() - t0));
          setText(secs, `${Math.ceil(left / 1000)}s`);
          if (left <= 0) decide(false, true);
        }, 250);
        let done = false;
        const entry = { id: req.id, decide: (v: boolean) => decide(v) };
        queue.push(entry);
        function decide(v: boolean, expired = false) {
          if (done) return;
          done = true;
          clearInterval(tick);
          const i = queue.indexOf(entry);
          if (i >= 0) queue.splice(i, 1);
          stamp.textContent = expired ? "Expired" : v ? "Let in" : "Denied";
          card.classList.add(expired ? "is-expired" : v ? "is-yes" : "is-no");
          setTimeout(() => {
            card.classList.add("is-leaving");
            setTimeout(() => card.remove(), 320);
          }, 750);
          resolve(v);
        }
        yes.addEventListener("click", () => decide(true));
        no.addEventListener("click", () => decide(false));
      });
    },
    count: () => queue.length,
  };
}

