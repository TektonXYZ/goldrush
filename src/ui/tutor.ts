// Tutorial pointer: a big bouncing arrow aimed at one control on screen (a MineOS button, a land-office
// field). The game hands over the data-tut keys that matter for the current step, most specific first; the
// first one that's actually visible wins, gets a glowing ring (.is-tut) and the arrow. Keys null = hidden.
import { h } from "./dom";

export interface Tutor {
  setKeys(keys: string[] | null): void;
  destroy(): void;
}

function visible(el: HTMLElement): DOMRect | null {
  // hidden, or still behind MineOS's boot screen
  if (!el.isConnected || el.closest("[hidden], .is-booting")) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return null;
  // inside a scrolling pane, a control scrolled out of view doesn't count
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const st = getComputedStyle(p);
    if (/(auto|scroll|hidden)/.test(st.overflowY)) {
      const pr = p.getBoundingClientRect();
      if (r.bottom < pr.top + 4 || r.top > pr.bottom - 4) return null;
    }
  }
  return r;
}

export function createTutor(layer: HTMLElement): Tutor {
  const arrow = h(
    "div",
    { class: "ml-tutor", hidden: true, "aria-hidden": "true" },
    h("div", { class: "ml-tutor__arrow" }),
    h("div", { class: "ml-tutor__lbl" }, "Click here"),
  );
  layer.appendChild(arrow);
  let keys: string[] | null = null;
  let target: HTMLElement | null = null;
  let raf = 0;
  let lastScan = 0;

  function pick(): HTMLElement | null {
    if (!keys) return null;
    for (const k of keys) {
      for (const el of document.querySelectorAll<HTMLElement>(`[data-tut="${k}"]`)) if (visible(el)) return el;
    }
    // a control just out of view in its pane: scroll it in once, then point at it next frame
    for (const k of keys) {
      const el = document.querySelector<HTMLElement>(`[data-tut="${k}"]`);
      if (el?.isConnected && !el.closest("[hidden]") && el.getBoundingClientRect().width > 1) {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return null;
      }
    }
    return null;
  }

  function frame(t: number) {
    raf = requestAnimationFrame(frame);
    if (t - lastScan > 120 || (target && !target.isConnected)) {
      lastScan = t;
      const next = pick();
      if (next !== target) {
        target?.classList.remove("is-tut");
        target = next;
        target?.classList.add("is-tut");
      }
    }
    const r = target ? visible(target) : null;
    arrow.hidden = !r;
    if (!r) return;
    // MineOS desktop icons sit in a narrow column at the left edge: point at them from the empty wallpaper on
    // the right (above/below the arrow covered the neighbouring icon and its label)
    const side = !!target?.closest(".mos-icons");
    // otherwise above the control, or below it when it sits near the top of the screen
    const below = !side && r.top < 110;
    arrow.classList.toggle("is-side", side);
    arrow.classList.toggle("is-below", below);
    const x = Math.round(side ? r.right + 10 : r.left + r.width / 2);
    const y = Math.round(side ? r.top + r.height / 2 : below ? r.bottom + 10 : r.top - 10);
    arrow.style.transform = `translate(${x}px, ${y}px)`;
  }

  return {
    setKeys(k) {
      const same = k && keys && k.length === keys.length && k.every((x, i) => x === keys![i]);
      if (same || (!k && !keys)) return;
      keys = k && k.length ? [...k] : null;
      lastScan = 0;
      if (keys && !raf) raf = requestAnimationFrame(frame);
      if (!keys) {
        cancelAnimationFrame(raf);
        raf = 0;
        target?.classList.remove("is-tut");
        target = null;
        arrow.hidden = true;
      }
    },
    destroy() {
      cancelAnimationFrame(raf);
      target?.classList.remove("is-tut");
      arrow.remove();
    },
  };
}
