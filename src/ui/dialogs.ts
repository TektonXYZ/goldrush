// Modal dialogs: confirm / alert / choose. Each one traps focus, closes on Esc (top-most first) and resolves
// a promise. `choose` lists options with number-key shortcuts (single-digit ids use their own digit, e.g. the
// cage's 0-4; otherwise 1..9 by position) plus arrow keys + Enter.
import { append, btn, h, pushLayer, trapFocus, type SoundFn } from "./dom";
import { icon, type IconName } from "./icons";

export interface ConfirmOpts {
  title: string;
  body?: string | Node;
  ok?: string;
  cancel?: string;
  danger?: boolean;
  icon?: IconName;
}

export interface ChooseOption {
  id: string;
  label: string;
  detail?: string;
  disabled?: boolean;
}

export interface Dialogs {
  confirm(title: string | ConfirmOpts, body?: string | Node, ok?: string): Promise<boolean>;
  alert(title: string, body?: string | Node, ok?: string): Promise<void>;
  /** pick one option; resolves its id, or null when cancelled */
  choose(title: string, options: ChooseOption[], opts?: { body?: string; cancel?: string; icon?: IconName }): Promise<string | null>;
  isOpen(): boolean;
  /** dismiss everything (cancel / null) */
  closeAll(): void;
}

export function createDialogs(layer: HTMLElement, sound?: SoundFn): Dialogs {
  const open: Array<() => void> = [];

  function mount<T>(build: (done: (v: T) => void) => { el: HTMLElement; initial?: HTMLElement | null; onKey?: (e: KeyboardEvent) => boolean }, cancelValue: T): Promise<T> {
    return new Promise<T>((resolve) => {
      let finished = false;
      let release = () => {};
      let popLayer = () => {};
      const modal = h("div", { class: "ml-modal", role: "presentation" });
      const done = (v: T) => {
        if (finished) return;
        finished = true;
        popLayer();
        release();
        window.removeEventListener("keydown", keyHandler, true);
        const i = open.indexOf(cancel);
        if (i >= 0) open.splice(i, 1);
        modal.classList.add("is-leaving");
        setTimeout(() => modal.remove(), 200);
        sound?.("ui_close");
        resolve(v);
      };
      const cancel = () => done(cancelValue);
      const { el, initial, onKey } = build(done);
      modal.appendChild(el);
      modal.addEventListener("pointerdown", (e) => {
        if (e.target === modal) cancel();
      });
      const keyHandler = (e: KeyboardEvent) => {
        if (open[open.length - 1] !== cancel) return; // only the top dialog listens
        if ((e.target as HTMLElement)?.closest?.("input, textarea")) return;
        if (onKey?.(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      };
      window.addEventListener("keydown", keyHandler, true);
      layer.appendChild(modal);
      open.push(cancel);
      popLayer = pushLayer(cancel, modal);
      release = trapFocus(el, initial ?? null);
      sound?.("ui_open");
    });
  }

  function frame(title: string, ic: IconName, danger: boolean, body: string | Node | undefined, foot: Node, extra?: Node): HTMLElement {
    const id = `dlg-${Math.random().toString(36).slice(2, 8)}`;
    return h(
      "div",
      { class: `ml-dialog ml-frame${danger ? " ml-dialog--danger" : ""}`, role: "dialog", "aria-modal": "true", "aria-labelledby": id },
      h("div", { class: "ml-dialog__head" }, h("div", { class: "ml-dialog__icon" }, icon(ic)), h("h2", { class: "ml-dialog__title", id }, title)),
      body !== undefined && body !== "" ? h("div", { class: "ml-dialog__body" }, typeof body === "string" ? h("p", { style: "white-space: pre-line" }, body) : body) : null,
      extra ?? null,
      foot,
    );
  }

  const api: Dialogs = {
    confirm(t, body, ok) {
      const o: ConfirmOpts = typeof t === "string" ? { title: t, body, ok } : t;
      return mount<boolean>((done) => {
        const okBtn = btn(o.ok ?? "Confirm", { variant: o.danger ? "danger" : "primary", onClick: () => done(true) });
        const noBtn = btn(o.cancel ?? "Cancel", { variant: "ghost", onClick: () => done(false) });
        const el = frame(o.title, o.icon ?? (o.danger ? "warning" : "question"), !!o.danger, o.body, h("div", { class: "ml-dialog__foot" }, noBtn, okBtn));
        return {
          el,
          initial: o.danger ? noBtn : okBtn,
          onKey: (e) => {
            if (e.key === "Enter" && document.activeElement !== noBtn) {
              done(true);
              return true;
            }
            return false;
          },
        };
      }, false);
    },

    alert(title, body, ok) {
      return mount<void>((done) => {
        const okBtn = btn(ok ?? "OK", { variant: "primary", onClick: () => done() });
        return { el: frame(title, "info", false, body, h("div", { class: "ml-dialog__foot" }, okBtn)), initial: okBtn };
      }, undefined);
    },

    choose(title, options, opts = {}) {
      return mount<string | null>((done) => {
        const digitIds = options.every((o) => /^\d$/.test(o.id)) && new Set(options.map((o) => o.id)).size === options.length;
        const keyOf = (o: ChooseOption, i: number) => (digitIds ? o.id : i < 9 ? String(i + 1) : "");
        const rows = options.map((o, i) => {
          const k = keyOf(o, i);
          const b = h(
            "button",
            { class: `ml-choice${o.disabled ? " is-disabled" : ""}`, type: "button", "aria-disabled": o.disabled ? "true" : "false", data: { key: k } },
            k ? h("kbd", { class: "ml-key" }, k) : h("span", { class: "ml-choice__nokey" }),
            h("span", { class: "ml-choice__main" }, h("span", { class: "ml-choice__label" }, o.label), o.detail ? h("span", { class: "ml-choice__detail" }, o.detail) : null),
            o.disabled ? icon("lock", "ml-choice__lock") : icon("chevR", "ml-choice__go"),
          );
          b.addEventListener("click", () => {
            if (o.disabled) {
              b.classList.remove("is-denied");
              void b.offsetWidth;
              b.classList.add("is-denied");
              sound?.("error");
              return;
            }
            done(o.id);
          });
          return b;
        });
        const list = h("div", { class: "ml-choices", role: "listbox", "aria-label": title });
        append(list, rows);
        const cancelBtn = btn(opts.cancel ?? "Cancel", { variant: "ghost", onClick: () => done(null), kbd: "Esc" });
        const el = frame(title, opts.icon ?? "elevator", false, opts.body, h("div", { class: "ml-dialog__foot" }, cancelBtn), list);
        el.classList.add("ml-dialog--choose");
        const firstEnabled = rows.find((_, i) => !options[i].disabled) ?? cancelBtn;
        return {
          el,
          initial: firstEnabled,
          onKey: (e) => {
            const idx = rows.findIndex((r) => r.dataset.key === e.key);
            if (idx >= 0) {
              rows[idx].click();
              return true;
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              const cur = rows.indexOf(document.activeElement as HTMLButtonElement);
              const n = rows.length;
              const next = e.key === "ArrowDown" ? (cur + 1 + n) % n : (cur - 1 + n) % n;
              rows[cur < 0 ? 0 : next]?.focus();
              return true;
            }
            return false;
          },
        };
      }, null);
    },

    isOpen: () => open.length > 0,
    closeAll() {
      for (const c of [...open].reverse()) c();
    },
  };
  return api;
}
