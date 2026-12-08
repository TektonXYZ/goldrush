// Tiny DOM toolkit for the UI: element builders, number tick-up, the Esc/modal layer stack, focus traps,
// one floating tooltip, click sounds. Dynamic text always goes through textContent (company names and
// usernames come from other players).
import type { SfxName } from "../core/types";

export type SoundFn = (name: SfxName) => void;
export type Child = Node | string | number | null | undefined | false | Child[];

type Style = Partial<Record<string, string | number>>;
export interface Props {
  class?: string;
  style?: string | Style;
  on?: Partial<{ [K in keyof HTMLElementEventMap]: (e: HTMLElementEventMap[K]) => void }>;
  data?: Record<string, string | number | boolean>;
  [attr: string]: unknown;
}

const PROP_KEYS = new Set(["value", "checked", "disabled", "selected", "tabIndex", "htmlFor", "type", "placeholder", "maxLength", "min", "max", "step", "autocomplete", "spellcheck", "readOnly"]);

function isProps(x: unknown): x is Props {
  return typeof x === "object" && x !== null && !(x instanceof Node) && !Array.isArray(x);
}

export function append(parent: Node, ...kids: Child[]) {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) append(parent, ...k);
    else if (k instanceof Node) parent.appendChild(k);
    else parent.appendChild(document.createTextNode(String(k)));
  }
}

function applyProps(el: Element, p: Props) {
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.setAttribute("class", String(v));
    else if (k === "style") {
      if (typeof v === "string") el.setAttribute("style", v);
      else for (const [sk, sv] of Object.entries(v as Style)) if (sv !== undefined) (el as HTMLElement).style.setProperty(sk.startsWith("--") ? sk : sk.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), String(sv));
    } else if (k === "on") {
      for (const [ev, fn] of Object.entries(v as Record<string, EventListener>)) el.addEventListener(ev, fn);
    } else if (k === "data") {
      for (const [dk, dv] of Object.entries(v as Record<string, unknown>)) (el as HTMLElement).dataset[dk] = String(dv);
    } else if (PROP_KEYS.has(k) && k in el) {
      (el as unknown as Record<string, unknown>)[k] = v;
    } else el.setAttribute(k, v === true ? "" : String(v));
  }
}

/** h("div", { class: "x", on: { click } }, "text", child) */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | Child, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (isProps(props)) applyProps(el, props);
  else if (props !== undefined) kids.unshift(props as Child);
  append(el, ...kids);
  return el;
}

const SVGNS = "http://www.w3.org/2000/svg";
export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Record<string, string | number | undefined>, ...kids: (SVGElement | string | null | undefined | false)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVGNS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, String(v));
  for (const k of kids) {
    if (!k) continue;
    if (typeof k === "string") el.appendChild(document.createTextNode(k));
    else el.appendChild(k);
  }
  return el;
}

/** parse a trusted, static SVG/HTML string (icons, art) into a node */
export function fromHTML<T extends Element = Element>(markup: string): T {
  const t = document.createElement("template");
  t.innerHTML = markup.trim();
  return t.content.firstElementChild as T;
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function setText(el: Element, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
export const easeOutBack = (t: number) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);

export function reducedMotion(): boolean {
  return matchMedia("(prefers-reduced-motion: reduce)").matches || !!document.querySelector(".ml-ui.ml-reduce-motion");
}

/** wait for the next animation frame(s) */
export function nextFrame(n = 1): Promise<void> {
  return new Promise((r) => {
    const step = () => (--n <= 0 ? r() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
}

export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** restart a CSS animation class (bump, flash) */
export function flash(el: Element, cls: string, ms = 700) {
  el.classList.remove(cls);
  void (el as HTMLElement).offsetWidth;
  el.classList.add(cls);
  const prev = (el as HTMLElement & { __flashT?: number }).__flashT;
  if (prev) clearTimeout(prev);
  (el as HTMLElement & { __flashT?: number }).__flashT = window.setTimeout(() => el.classList.remove(cls), ms);
}

// ------------------------------------------------------------------ number tick-up

interface Tick {
  value: number;
  from: number;
  to: number;
  start: number;
  ms: number;
  raf: number;
  fmt: (n: number) => string;
}
const ticks = new WeakMap<Element, Tick>();

/**
 * Animate an element's number from its current value to `to` (integers: cents / micro). The first call sets
 * the value instantly. Retargeting mid-flight continues smoothly from where it is.
 */
export function tickNumber(el: Element, to: number, fmt: (n: number) => string, ms = 650): void {
  let t = ticks.get(el);
  if (!t) {
    t = { value: to, from: to, to, start: 0, ms, raf: 0, fmt };
    ticks.set(el, t);
    el.textContent = fmt(to);
    return;
  }
  t.fmt = fmt;
  if (t.to === to && !t.raf) {
    setText(el, fmt(to));
    return;
  }
  if (reducedMotion() || document.hidden) {
    cancelAnimationFrame(t.raf);
    t.raf = 0;
    t.value = t.from = t.to = to;
    setText(el, fmt(to));
    return;
  }
  t.from = t.value;
  t.to = to;
  t.start = performance.now();
  t.ms = ms;
  const tt = t;
  const step = (now: number) => {
    const k = clamp((now - tt.start) / tt.ms, 0, 1);
    tt.value = k >= 1 ? tt.to : Math.round(lerp(tt.from, tt.to, easeOutCubic(k)));
    setText(el, tt.fmt(tt.value));
    tt.raf = k >= 1 ? 0 : requestAnimationFrame(step);
  };
  cancelAnimationFrame(t.raf);
  t.raf = requestAnimationFrame(step);
}

export function tickValue(el: Element): number | undefined {
  return ticks.get(el)?.to;
}

// ------------------------------------------------------------------ Esc / modal layer stack

interface Layer {
  onEsc: () => void;
  el?: HTMLElement;
}
const layers: Layer[] = [];
let escBound = false;

function bindEsc() {
  if (escBound) return;
  escBound = true;
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !layers.length) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      layers[layers.length - 1].onEsc();
    },
    true,
  );
}

/** register a modal layer; Esc calls the TOP layer's handler only. Returns `pop`. */
export function pushLayer(onEsc: () => void, el?: HTMLElement): () => void {
  bindEsc();
  const layer: Layer = { onEsc, el };
  layers.push(layer);
  return () => {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
  };
}

export function layerCount(): number {
  return layers.length;
}

// ------------------------------------------------------------------ focus trap

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusables(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => e.offsetParent !== null || e === document.activeElement);
}

/** keep Tab inside `root`; returns release() which (by default) restores the previous focus */
export function trapFocus(root: HTMLElement, initial?: HTMLElement | null, opts: { autofocus?: boolean; restore?: boolean } = {}): () => void {
  const prev = document.activeElement as HTMLElement | null;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const list = focusables(root);
    if (!list.length) {
      e.preventDefault();
      return;
    }
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (!active || !root.contains(active)) {
      e.preventDefault();
      e.stopPropagation();
      first.focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      e.stopPropagation();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      e.stopPropagation();
      first.focus();
    }
  };
  root.addEventListener("keydown", onKey);
  if (opts.autofocus !== false) {
    requestAnimationFrame(() => {
      const target = initial ?? focusables(root)[0];
      target?.focus({ preventScroll: true });
    });
  }
  return () => {
    root.removeEventListener("keydown", onKey);
    if (opts.restore !== false && prev && document.contains(prev)) prev.focus({ preventScroll: true });
  };
}

// ------------------------------------------------------------------ tooltip (one bubble for the whole UI)

let tipEl: HTMLDivElement | null = null;
let tipFor: Element | null = null;

function showTip(target: HTMLElement) {
  const text = target.dataset.tip;
  if (!text) return;
  if (!tipEl) {
    tipEl = h("div", { class: "ml-tip", role: "tooltip" });
    (document.querySelector(".ml-ui") ?? document.body).appendChild(tipEl);
  }
  clear(tipEl);
  const [title, body] = text.includes("|") ? text.split("|", 2) : [null, text];
  if (title) append(tipEl, h("b", title), h("div", body));
  else tipEl.textContent = body;
  tipFor = target;
  const r = target.getBoundingClientRect();
  tipEl.style.left = "0px";
  tipEl.style.top = "0px";
  tipEl.classList.add("is-on");
  const tr = tipEl.getBoundingClientRect();
  let x = r.left + r.width / 2 - tr.width / 2;
  let y = r.top - tr.height - 8;
  if (y < 6) y = r.bottom + 8;
  x = clamp(x, 6, innerWidth - tr.width - 6);
  tipEl.style.left = `${Math.round(x)}px`;
  tipEl.style.top = `${Math.round(y)}px`;
}

function hideTip() {
  tipFor = null;
  tipEl?.classList.remove("is-on");
}

/** delegated tooltips for every [data-tip] inside root ("Title|body" renders a bold title) */
export function bindTooltips(root: HTMLElement) {
  root.addEventListener("pointerover", (e) => {
    const t = (e.target as Element).closest?.("[data-tip]") as HTMLElement | null;
    if (t && t !== tipFor) showTip(t);
    else if (!t && tipFor) hideTip();
  });
  root.addEventListener("pointerleave", hideTip);
  root.addEventListener("pointerdown", hideTip);
  root.addEventListener("focusin", (e) => {
    const t = (e.target as Element).closest?.("[data-tip]") as HTMLElement | null;
    if (t && (e.target as HTMLElement).matches(":focus-visible")) showTip(t);
  });
  root.addEventListener("focusout", hideTip);
}

// ------------------------------------------------------------------ sounds

/** delegated click sounds: any button/[data-snd] inside root plays data-snd (default ui_click) */
export function bindClickSounds(root: HTMLElement, sound?: SoundFn) {
  if (!sound) return;
  root.addEventListener("pointerdown", (e) => {
    const b = (e.target as Element).closest?.("button, [role=button], [data-snd], a[href]") as HTMLElement | null;
    if (!b || (b as HTMLButtonElement).disabled || b.classList.contains("is-disabled") || b.dataset.snd === "none") return;
    sound((b.dataset.snd as SfxName) || "ui_click");
  });
}

// ------------------------------------------------------------------ buttons

export type BtnVariant = "primary" | "steel" | "danger" | "good" | "ghost" | "outline" | "hazard";
export interface BtnOpts {
  variant?: BtnVariant;
  size?: "sm" | "md" | "lg" | "xl";
  icon?: Node | null;
  iconRight?: Node | null;
  onClick?: (e: MouseEvent) => void;
  disabled?: boolean;
  title?: string;
  tip?: string;
  cls?: string;
  block?: boolean;
  kbd?: string;
  focusKey?: string;
  snd?: SfxName | "none";
  type?: "button" | "submit";
}

export function btn(label: Child, o: BtnOpts = {}): HTMLButtonElement {
  const cls = ["ml-btn"];
  if (o.variant && o.variant !== "steel") cls.push(`ml-btn--${o.variant}`);
  if (o.size && o.size !== "md") cls.push(`ml-btn--${o.size}`);
  if (o.block) cls.push("ml-btn--block");
  if (label === null || label === "" || label === undefined) cls.push("ml-btn--icon");
  if (o.cls) cls.push(o.cls);
  const b = h("button", { class: cls.join(" "), type: o.type ?? "button", title: o.title, "aria-label": o.title });
  if (o.tip) b.dataset.tip = o.tip;
  if (o.focusKey) b.dataset.fk = o.focusKey;
  if (o.snd) b.dataset.snd = o.snd;
  append(b, o.icon ?? null);
  if (label !== null && label !== undefined && label !== "") append(b, h("span", { class: "ml-btn__label" }, label));
  append(b, o.iconRight ?? null);
  if (o.kbd) append(b, h("kbd", { class: "ml-key ml-key--dark" }, o.kbd));
  append(b, h("span", { class: "ml-btn__spin" }, h("span", { class: "ml-spin" })));
  if (o.disabled) b.disabled = true;
  if (o.onClick) b.addEventListener("click", o.onClick);
  return b;
}

export type BtnState = "idle" | "pending" | "done";
export function setBtnState(b: HTMLButtonElement, st: BtnState) {
  b.classList.toggle("is-pending", st === "pending");
  b.classList.toggle("is-done", st === "done");
  b.setAttribute("aria-busy", st === "pending" ? "true" : "false");
}

/** restore focus to the element with the same data-fk inside root after a re-render */
export function focusKeyed(root: Element, key: string | null | undefined) {
  if (!key) return;
  const el = root.querySelector<HTMLElement>(`[data-fk="${CSS.escape(key)}"]`);
  el?.focus({ preventScroll: true });
}

/** keep a range input's --p (filled track) in sync */
export function syncRange(r: HTMLInputElement) {
  const min = Number(r.min || 0);
  const max = Number(r.max || 100);
  const p = max > min ? ((Number(r.value) - min) / (max - min)) * 100 : 0;
  r.style.setProperty("--p", `${clamp(p, 0, 100)}%`);
}

export function range(o: { min: number; max: number; step: number; value: number; label?: string; onInput: (v: number) => void; focusKey?: string }): HTMLInputElement {
  const r = h("input", { class: "ml-range", type: "range", min: o.min, max: o.max, step: o.step, "aria-label": o.label });
  r.value = String(o.value);
  if (o.focusKey) r.dataset.fk = o.focusKey;
  syncRange(r);
  r.addEventListener("input", () => {
    syncRange(r);
    o.onInput(Number(r.value));
  });
  return r;
}

export function toggle(o: { checked: boolean; label: string; onChange: (v: boolean) => void }): HTMLButtonElement {
  const b = h("button", { class: "ml-switch", type: "button", role: "switch", "aria-checked": String(o.checked), "aria-label": o.label });
  b.addEventListener("click", () => {
    const next = b.getAttribute("aria-checked") !== "true";
    b.setAttribute("aria-checked", String(next));
    o.onChange(next);
  });
  return b;
}

export function segmented<T extends string>(o: { options: { value: T; label: string }[]; value: T; label: string; onChange: (v: T) => void }): HTMLDivElement {
  const wrap = h("div", { class: "ml-seg", role: "radiogroup", "aria-label": o.label });
  const btns = o.options.map((opt) => {
    const b = h("button", { type: "button", role: "radio", "aria-checked": String(opt.value === o.value) }, opt.label);
    b.addEventListener("click", () => {
      for (const x of btns) x.setAttribute("aria-checked", String(x === b));
      o.onChange(opt.value);
    });
    b.addEventListener("keydown", (e) => {
      const i = btns.indexOf(b);
      const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : -1;
      if (j >= 0 && j < btns.length) {
        e.preventDefault();
        btns[j].focus();
        btns[j].click();
      }
    });
    return b;
  });
  append(wrap, btns);
  return wrap;
}

/** a little in-flight guard so double clicks don't double-buy */
export function once<T>(fn: () => Promise<T>): () => Promise<T | undefined> {
  let busy = false;
  return async () => {
    if (busy) return undefined;
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  };
}

export function errMsg(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === "string" && e) return e;
  return "Something went wrong. Try again.";
}
