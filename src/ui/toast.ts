// Toast stack. Plain text in, smart display out: a leading signed amount ("+1.25 $RUSH · Pick & Barrow
// Crew", "+$12 for 5 lumps of ore", "+2 coal lumps") is shown big with the rest as a caption, and rapid
// repeats coalesce: coin payouts add up ("+3.75 $RUSH · 3 payouts"), identical messages get a ×N counter.
import { goldLump } from "./art";
import { flash, h, setText, type SoundFn } from "./dom";
import { icon, type IconName } from "./icons";

export type ToastKind = "coin" | "cash" | "info" | "error" | "level" | "warn" | "success";

const ICON: Record<ToastKind, IconName> = { coin: "coin", cash: "cash", info: "info", error: "warning", level: "medal", warn: "warning", success: "check" };
const LIFE: Record<ToastKind, number> = { coin: 3600, cash: 3800, info: 3800, error: 6500, level: 5500, warn: 5000, success: 3800 };
const MAX = 5;

interface Parsed {
  sign: 1 | -1;
  value: number;
  decimals: number;
  dollar: boolean;
  unit: string;
  label: string;
}

const AMOUNT_RE = /^([+\-−])\s?(\$)?([\d,]*\.?\d+)(\s*\$[A-Z]{2,6})?\s*(?:[·•:|-]\s*)?(.*)$/;

function parse(text: string): Parsed | null {
  const m = AMOUNT_RE.exec(text.trim());
  if (!m) return null;
  const num = m[3].replace(/,/g, "");
  const value = Number(num);
  if (!Number.isFinite(value)) return null;
  return {
    sign: m[1] === "+" ? 1 : -1,
    value,
    decimals: num.includes(".") ? num.split(".")[1].length : 0,
    dollar: !!m[2],
    unit: (m[4] ?? "").trim(),
    label: m[5].trim(),
  };
}

function fmtAmount(p: Parsed): string {
  const n = p.value.toLocaleString("en-US", { minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals });
  return `${p.sign > 0 ? "+" : "−"}${p.dollar ? "$" : ""}${n}${p.unit ? " " + p.unit : ""}`;
}

const normLabel = (s: string) => s.toLowerCase().replace(/s\b/g, "").trim();

interface Live {
  el: HTMLElement;
  kind: ToastKind;
  text: string;
  parsed: Parsed | null;
  labels: string[];
  count: number;
  timer: number;
  amountEl: HTMLElement | null;
  labelEl: HTMLElement | null;
  countEl: HTMLElement;
  leaving: boolean;
}

export interface Toaster {
  el: HTMLElement;
  show(kind: ToastKind, text: string, opts?: { ms?: number }): void;
  clear(): void;
}

export function createToaster(layer: HTMLElement, sound?: SoundFn): Toaster {
  const el = h("div", { class: "ml-toasts", role: "status", "aria-live": "polite" });
  layer.appendChild(el);
  const live: Live[] = [];

  function kill(t: Live) {
    if (t.leaving) return;
    t.leaving = true;
    clearTimeout(t.timer);
    t.el.classList.add("is-leaving");
    setTimeout(() => t.el.remove(), 330);
    const i = live.indexOf(t);
    if (i >= 0) live.splice(i, 1);
  }

  function arm(t: Live, ms: number) {
    clearTimeout(t.timer);
    t.timer = window.setTimeout(() => kill(t), ms);
  }

  function iconFor(kind: ToastKind, text: string): Element {
    if (kind === "info" && /\bgold lumps?\b/i.test(text)) {
      const mult = /×(\d)/.exec(text);
      const depth = mult ? ({ "2": 2, "4": 3, "8": 4 } as Record<string, 2 | 3 | 4>)[mult[1]] ?? 1 : 1;
      return goldLump(depth);
    }
    return icon(ICON[kind]);
  }

  function labelText(t: Live): string {
    if (!t.parsed) return "";
    const uniq = new Set(t.labels.map(normLabel));
    if (t.kind === "coin" && t.count > 1 && uniq.size > 1) return `${t.count} payouts`;
    let l = t.labels[t.labels.length - 1] ?? "";
    if (t.parsed.value !== 1 && /\blump\b/i.test(l)) l = l.replace(/\blump\b/i, "lumps");
    return l;
  }

  function render(t: Live) {
    if (t.parsed && t.amountEl) {
      setText(t.amountEl, fmtAmount(t.parsed));
      if (t.labelEl) setText(t.labelEl, labelText(t));
    }
    t.countEl.hidden = t.count < 2;
    setText(t.countEl, `×${t.count}`);
  }

  return {
    el,
    show(kind, text, opts = {}) {
      const parsed = parse(text);
      const life = opts.ms ?? LIFE[kind];
      // coalesce with a live toast of the same kind
      for (let i = live.length - 1; i >= 0; i--) {
        const t = live[i];
        if (t.kind !== kind || t.leaving) continue;
        const sameAmountish =
          parsed && t.parsed && parsed.sign === t.parsed.sign && parsed.dollar === t.parsed.dollar && parsed.unit === t.parsed.unit &&
          (kind === "coin" || normLabel(parsed.label) === normLabel(t.labels[0] ?? ""));
        if (sameAmountish && t.parsed && parsed) {
          t.parsed.value = +(t.parsed.value + parsed.value).toFixed(Math.max(t.parsed.decimals, parsed.decimals));
          t.parsed.decimals = Math.max(t.parsed.decimals, parsed.decimals);
          t.labels.push(parsed.label);
          t.count++;
          render(t);
          flash(t.el, "is-bump", 300);
          arm(t, life);
          return;
        }
        if (!parsed && !t.parsed && t.text === text) {
          t.count++;
          render(t);
          flash(t.el, "is-bump", 300);
          arm(t, life);
          return;
        }
      }
      const amountEl = parsed ? h("div", { class: "ml-toast__amount" }) : null;
      const labelEl = parsed && parsed.label ? h("div", { class: "ml-toast__label" }) : null;
      const countEl = h("div", { class: "ml-toast__count", hidden: true });
      const node = h(
        "div",
        { class: `ml-toast ml-toast--${kind}`, role: kind === "error" ? "alert" : undefined },
        h("div", { class: "ml-toast__icon" }, iconFor(kind, text)),
        h("div", { class: "ml-toast__main" }, parsed ? [amountEl, labelEl] : h("div", { class: "ml-toast__text" }, text)),
        countEl,
      );
      const t: Live = { el: node, kind, text, parsed: parsed ? { ...parsed } : null, labels: parsed ? [parsed.label] : [], count: 1, timer: 0, amountEl, labelEl, countEl, leaving: false };
      render(t);
      el.appendChild(node);
      live.push(t);
      node.addEventListener("pointerdown", () => kill(t));
      arm(t, life);
      while (live.length > MAX) kill(live[0]);
      if (kind === "error") sound?.("error");
      // cash / coin / level toasts arrive with their own sound; the rest get a soft tick (skipped right behind another UI sound)
      else if (kind === "warn") sound?.("ui_warn");
      else if (kind === "info" || kind === "success") sound?.("ui_toast");
    },
    clear() {
      for (const t of [...live]) kill(t);
    },
  };
}
