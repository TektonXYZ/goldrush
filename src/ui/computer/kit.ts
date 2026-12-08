// Small building blocks shared by the MineOS apps.
import { DEPTH_DEFS, type Depth } from "../../../shared/catalog";
import { goldLump } from "../art";
import { btn, h, setBtnState, type BtnOpts, type Child } from "../dom";
import { icon, type IconName } from "../icons";
import type { AppCtx } from "./ctx";

/** a button bound to an action key: spinner while pending, check when done, disabled while anything else runs */
export function actBtn(ctx: AppCtx, key: string, label: Child, onClick: () => void, o: BtnOpts & { reason?: string | null } = {}): HTMLButtonElement {
  const st = ctx.state(key);
  const b = btn(st === "done" ? "Done" : label, { ...o, focusKey: key, icon: st === "done" ? icon("check") : o.icon ?? null, snd: o.snd ?? "ui_click" });
  setBtnState(b, st === "pending" ? "pending" : st === "done" ? "done" : "idle");
  const blocked = !!o.disabled || !!o.reason || (ctx.anyPending() && st !== "pending");
  if (blocked && st !== "pending") b.disabled = true;
  if (o.reason) b.dataset.tip = o.reason;
  b.addEventListener("click", () => {
    if (st === "idle" && !b.disabled) onClick();
  });
  return b;
}

export function errLine(ctx: AppCtx, key: string): HTMLElement | null {
  const e = ctx.error(key);
  return e ? h("div", { class: "ml-error mos-err" }, icon("warning"), h("span", null, e)) : null;
}

/** "L2 · gold ×2" chip in the level's gold accent */
export function oreChip(depth: Depth, extra?: Child): HTMLElement {
  return h("span", { class: `ml-ore ml-ore--d${depth}` }, goldLump(depth), `L${depth} · gold ×${DEPTH_DEFS[depth].mult}`, extra ?? null);
}

export function section(title: string, ...kids: Child[]): HTMLElement {
  return h("section", { class: "mos-sec" }, h("h3", { class: "mos-sec__title" }, title), ...kids);
}

export function stat(label: string, value: Child, opts: { sub?: Child; tone?: "good" | "warn" | "bad" | "gold"; icon?: IconName } = {}): HTMLElement {
  return h(
    "div",
    { class: `mos-stat${opts.tone ? ` mos-stat--${opts.tone}` : ""}` },
    h("div", { class: "mos-stat__lbl" }, opts.icon ? icon(opts.icon) : null, label),
    h("div", { class: "mos-stat__val ml-num" }, value),
    opts.sub ? h("div", { class: "mos-stat__sub" }, opts.sub) : null,
  );
}

export function empty(ic: IconName, title: string, body?: string, action?: Node): HTMLElement {
  return h("div", { class: "mos-empty" }, h("div", { class: "mos-empty__ic" }, icon(ic)), h("div", { class: "mos-empty__t" }, title), body ? h("p", { class: "mos-empty__b" }, body) : null, action ?? null);
}

/** "Unlocks at level N" lock strip */
export function lockLine(level: number): HTMLElement {
  return h("div", { class: "mos-lock" }, icon("lock"), `Unlocks at level ${level}`);
}

export function tabs<T extends string>(items: { id: T; label: string; icon?: IconName; badge?: string | null; hidden?: boolean }[], cur: T, onPick: (id: T) => void): HTMLElement {
  const bar = h("div", { class: "ml-tabs mos-tabs", role: "tablist" });
  const visible = items.filter((i) => !i.hidden);
  for (const it of visible) {
    const b = h(
      "button",
      { class: "ml-tab", role: "tab", type: "button", "aria-selected": String(it.id === cur), data: { fk: `tab:${it.id}`, tut: `tab-${it.id}` } },
      it.icon ? icon(it.icon) : null,
      it.label,
      it.badge ? h("span", { class: "ml-badge" }, it.badge) : null,
    );
    b.addEventListener("click", () => onPick(it.id));
    b.addEventListener("keydown", (e) => {
      const i = visible.findIndex((x) => x.id === it.id);
      const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : -1;
      if (j >= 0 && j < visible.length) {
        e.preventDefault();
        onPick(visible[j].id);
      }
    });
    bar.appendChild(b);
  }
  return bar;
}
