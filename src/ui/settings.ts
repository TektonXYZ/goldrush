// Player settings (graphics quality, sound: master volume + one slider per channel + mute, mouse sensitivity,
// invert Y): one store shared by the title screen, the pause menu and MineOS, so a change anywhere shows everywhere.
// Persisted in localStorage ("motherlode.settings"); saves from before the sound channels existed load with the
// defaults for them. The game applies everything through `onChange` (src/main.ts → audio.setBusVolume etc).
import type { AudioEngine, QualityLevel } from "../core/types";
import { h, range, segmented, toggle, type SoundFn } from "./dom";
import { icon } from "./icons";

export interface UISettings {
  quality: QualityLevel;
  /** master volume 0..1 */
  volume: number;
  /** channel volumes 0..1 (1 = the mix as designed): effects, ambience + machines, the horse races, interface */
  sfxVolume: number;
  ambVolume: number;
  raceVolume: number;
  uiVolume: number;
  /** everything silent (the volumes are kept) */
  muted: boolean;
  /** mouse sensitivity multiplier (1 = default, 0.25..3) */
  sensitivity: number;
  invertY: boolean;
}

export const DEFAULT_SETTINGS: UISettings = {
  quality: "high", volume: 0.8, sfxVolume: 1, ambVolume: 0.9, raceVolume: 0.85, uiVolume: 0.8, muted: false, sensitivity: 1, invertY: false,
};

/** the per-channel sliders (Settings → Sound) */
export const SOUND_CHANNELS = [
  { key: "sfxVolume", bus: "sfx", label: "Effects", hint: "Picks, blasts, steps, the duel", icon: "pickaxe" },
  { key: "ambVolume", bus: "amb", label: "Ambience + machines", hint: "Wind, the mine, your machines, the town", icon: "drill" },
  { key: "raceVolume", bus: "race", label: "Horse races", hint: "The Saloon screen and the Races app", icon: "flag" },
  { key: "uiVolume", bus: "ui", label: "Interface", hint: "Clicks, cash, coins, notices", icon: "bell" },
] as const;
const KEY = "motherlode.settings";

export interface SettingsStore {
  get(): UISettings;
  set(patch: Partial<UISettings>): void;
  subscribe(fn: (s: UISettings) => void): () => void;
}

function load(): Partial<UISettings> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const v = JSON.parse(raw) as Partial<UISettings>;
    return typeof v === "object" && v ? v : {};
  } catch {
    return {};
  }
}

const vol = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);

function sanitize(s: UISettings): UISettings {
  const q: QualityLevel[] = ["low", "medium", "high", "ultra"];
  return {
    quality: q.includes(s.quality) ? s.quality : DEFAULT_SETTINGS.quality,
    volume: vol(s.volume, DEFAULT_SETTINGS.volume),
    sfxVolume: vol(s.sfxVolume, DEFAULT_SETTINGS.sfxVolume),
    ambVolume: vol(s.ambVolume, DEFAULT_SETTINGS.ambVolume),
    raceVolume: vol(s.raceVolume, DEFAULT_SETTINGS.raceVolume),
    uiVolume: vol(s.uiVolume, DEFAULT_SETTINGS.uiVolume),
    muted: !!s.muted,
    sensitivity: Number.isFinite(s.sensitivity) ? Math.min(3, Math.max(0.25, s.sensitivity)) : DEFAULT_SETTINGS.sensitivity,
    invertY: !!s.invertY,
  };
}

/** saved values < explicit `initial` (the game's current quality, say) are merged over the defaults */
export function createSettingsStore(initial: Partial<UISettings> = {}, onChange?: (s: UISettings) => void): SettingsStore {
  let cur = sanitize({ ...DEFAULT_SETTINGS, ...load(), ...initial });
  const subs = new Set<(s: UISettings) => void>();
  return {
    get: () => ({ ...cur }),
    set(patch) {
      const next = sanitize({ ...cur, ...patch });
      if (JSON.stringify(next) === JSON.stringify(cur)) return;
      cur = next;
      try {
        localStorage.setItem(KEY, JSON.stringify(cur));
      } catch {
        /* storage blocked */
      }
      onChange?.({ ...cur });
      for (const fn of subs) fn({ ...cur });
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

const QUALITY_NOTES: Record<QualityLevel, string> = {
  low: "Laptops and older GPUs. No ambient occlusion, lighter vegetation.",
  medium: "Balanced: AO and bloom on, 2K shadows.",
  high: "Recommended for most desktops.",
  ultra: "Everything maxed: 4K shadows, full vegetation, 2x pixel ratio.",
};

/** the settings form (used in three places). Returns the element + a destroy() that unsubscribes. */
export function settingsPanel(store: SettingsStore, opts: { sound?: SoundFn; onSignOut?: () => void; compact?: boolean } = {}): { el: HTMLElement; destroy(): void } {
  const s = store.get();
  const qNote = h("p", { class: "ml-set__note" }, QUALITY_NOTES[s.quality]);
  const quality = segmented<QualityLevel>({
    label: "Graphics quality",
    value: s.quality,
    options: [
      { value: "low", label: "Low" },
      { value: "medium", label: "Medium" },
      { value: "high", label: "High" },
      { value: "ultra", label: "Ultra" },
    ],
    onChange: (v) => {
      store.set({ quality: v });
      qNote.textContent = QUALITY_NOTES[v];
    },
  });
  // sound: master + mute, then one slider per channel
  type VolKey = "volume" | (typeof SOUND_CHANNELS)[number]["key"];
  const sliders: Array<{ key: VolKey; r: HTMLInputElement; out: HTMLOutputElement }> = [];
  const volSlider = (key: VolKey, label: string) => {
    const out = h("output", { class: "ml-set__val ml-num" }, `${Math.round(s[key] * 100)}%`);
    const r = range({
      min: 0, max: 100, step: 1, value: Math.round(s[key] * 100), label,
      onInput: (v) => {
        out.textContent = `${v}%`;
        store.set({ [key]: v / 100 } as Partial<UISettings>);
      },
    });
    sliders.push({ key, r, out });
    return { r, out };
  };
  const master = volSlider("volume", "Master volume");
  const mute = toggle({ checked: s.muted, label: "Mute all sound", onChange: (v) => store.set({ muted: v }) });
  const sensOut = h("output", { class: "ml-set__val ml-num" }, `${s.sensitivity.toFixed(2)}×`);
  const sens = range({
    min: 25, max: 300, step: 5, value: Math.round(s.sensitivity * 100), label: "Mouse sensitivity",
    onInput: (v) => {
      sensOut.textContent = `${(v / 100).toFixed(2)}×`;
      store.set({ sensitivity: v / 100 });
    },
  });
  const inv = toggle({ checked: s.invertY, label: "Invert mouse Y", onChange: (v) => store.set({ invertY: v }) });

  const row = (ic: Parameters<typeof icon>[0], label: string, hint: string, control: Node, value?: Node) =>
    h(
      "div",
      { class: "ml-set__row" },
      h("div", { class: "ml-set__lbl" }, h("span", { class: "ml-set__ic" }, icon(ic)), h("div", null, h("div", { class: "ml-set__name" }, label), h("div", { class: "ml-set__hint" }, hint))),
      h("div", { class: "ml-set__ctl" }, control, value ?? null),
    );

  const el = h(
    "div",
    { class: `ml-set${opts.compact ? " ml-set--compact" : ""}` },
    h("div", { class: "ml-set__group" }, h("div", { class: "ml-label" }, "Display"), row("monitor", "Graphics quality", "Applies right away", quality), qNote),
    h(
      "div",
      { class: "ml-set__group" },
      h("div", { class: "ml-label" }, "Sound"),
      row("volume", "Master volume", "Everything you hear", master.r, master.out),
      row("ban", "Mute", "Silence the game (keeps your volumes)", mute),
      ...SOUND_CHANNELS.map((c) => {
        const v = volSlider(c.key, `${c.label} volume`);
        return row(c.icon, c.label, c.hint, v.r, v.out);
      }),
    ),
    h(
      "div",
      { class: "ml-set__group" },
      h("div", { class: "ml-label" }, "Controls"),
      row("mouse", "Mouse sensitivity", "How fast you look around", sens, sensOut),
      row("arrowUp", "Invert Y", "Push the mouse forward to look down", inv),
    ),
    opts.onSignOut
      ? h(
          "div",
          { class: "ml-set__group ml-set__group--end" },
          h("div", { class: "ml-set__hint" }, "Signing out keeps your mine running. Machines only stop when the gas runs out."),
          h("button", { class: "ml-btn ml-btn--danger ml-btn--sm", type: "button", on: { click: () => opts.onSignOut?.() } }, icon("power"), h("span", null, "Sign out")),
        )
      : null,
  );

  // reflect changes made elsewhere (another settings panel)
  const unsub = store.subscribe((n) => {
    for (const b of quality.querySelectorAll("button")) b.setAttribute("aria-checked", String(b.textContent?.toLowerCase() === n.quality));
    qNote.textContent = QUALITY_NOTES[n.quality];
    for (const sl of sliders) {
      if (document.activeElement === sl.r) continue;
      sl.r.value = String(Math.round(n[sl.key] * 100));
      sl.out.textContent = `${Math.round(n[sl.key] * 100)}%`;
    }
    mute.setAttribute("aria-checked", String(n.muted));
    if (document.activeElement !== sens) {
      sens.value = String(Math.round(n.sensitivity * 100));
      sensOut.textContent = `${n.sensitivity.toFixed(2)}×`;
    }
    inv.setAttribute("aria-checked", String(n.invertY));
    for (const r of [...sliders.map((x) => x.r), sens]) {
      const min = Number(r.min);
      const max = Number(r.max);
      r.style.setProperty("--p", `${((Number(r.value) - min) / (max - min)) * 100}%`);
    }
  });
  return { el, destroy: unsub };
}

/** the pause menu's quick sound control: a mute button and the master volume */
export function quickVolume(store: SettingsStore): { el: HTMLElement; destroy(): void } {
  const s = store.get();
  const out = h("output", { class: "ml-num ml-pause__volval" }, `${Math.round(s.volume * 100)}%`);
  const r = range({
    min: 0, max: 100, step: 1, value: Math.round(s.volume * 100), label: "Master volume",
    onInput: (v) => {
      out.textContent = `${v}%`;
      store.set({ volume: v / 100, ...(v > 0 && store.get().muted ? { muted: false } : {}) });
    },
  });
  const btn = h("button", { class: "ml-pause__mute", type: "button", "aria-pressed": String(s.muted), "aria-label": "Mute", data: { tip: "Mute" } }, icon(s.muted ? "ban" : "volume"));
  btn.addEventListener("click", () => store.set({ muted: !store.get().muted }));
  const el = h("div", { class: "ml-pause__vol" }, btn, r, out);
  const unsub = store.subscribe((n) => {
    btn.setAttribute("aria-pressed", String(n.muted));
    btn.replaceChildren(icon(n.muted ? "ban" : "volume"));
    el.classList.toggle("is-muted", n.muted);
    if (document.activeElement !== r) {
      r.value = String(Math.round(n.volume * 100));
      out.textContent = `${Math.round(n.volume * 100)}%`;
      r.style.setProperty("--p", `${Math.round(n.volume * 100)}%`);
    }
  });
  el.classList.toggle("is-muted", s.muted);
  return { el, destroy: unsub };
}

/** push the sound settings into the audio engine (master, mute, every channel) */
export function applySound(audio: AudioEngine, s: UISettings) {
  audio.setMaster(s.volume);
  audio.setMuted(s.muted);
  for (const c of SOUND_CHANNELS) audio.setBusVolume(c.bus, s[c.key]);
}
