// Supply Co.: machines (spec sheets + a work-face picker), shoring, lighting and levels (buy the rights, then
// hold to blast the level open). Buttons the tutorial points at carry data-tut keys (see ../index.ts setHint).
import {
  CYCLE_MS, DEPTHS, DEPTH_DEFS, FACES_PER_DEPTH, GAME, LIGHTING, MACHINES, MACHINE_LIST, MACHINE_RESALE, machineMisfit, machinesOfTier, yieldAt,
  type Depth, type MachineDef, type MachineId,
} from "../../../../shared/catalog";
import type { PlayerView } from "../../../../shared/types";
import { goldLump, machineArt } from "../../art";
import { append, btn, h, trapFocus } from "../../dom";
import { fmtCash, fmtCoinNum, fmtPrice } from "../../format";
import { icon } from "../../icons";
import type { AppCtx, AppDef, Focus } from "../ctx";
import { actBtn, empty, errLine, oreChip, tabs } from "../kit";

type Tab = "machines" | "shoring" | "lighting" | "levels";
const PER_HOUR = 3600_000 / CYCLE_MS;

/** mark a button the tutorial can point its arrow at */
function tut<T extends HTMLElement>(el: T, key: string): T {
  el.dataset.tut = key;
  return el;
}

function deepestOpen(p: PlayerView | null): Depth {
  if (!p || !p.depthsOpen.length) return 1;
  return Math.max(...p.depthsOpen) as Depth;
}

/** what installing `m` on a face costs right now */
function faceDeal(p: PlayerView, m: MachineDef, depth: Depth, face: number) {
  const f = p.faces[depth][face];
  const old = f.machine ? MACHINES[f.machine] : null;
  const refund = old ? Math.floor(old.priceCents * MACHINE_RESALE) : 0;
  const net = m.priceCents - refund;
  return { f, old, refund, net, afford: p.cash + refund >= m.priceCents, same: f.machine === m.id, upgrade: !!old && m.yieldMicro > old.yieldMicro };
}

export const shopApp: AppDef = {
  id: "shop",
  title: "Supply Co.",
  short: "Supply Co.",
  icon: "crate",
  tone: "#f2b705",
  build(ctx: AppCtx, focus?: Focus) {
    const asked = focus?.tab === "excavation" ? "levels" : focus?.tab;
    let tab: Tab = (["machines", "shoring", "lighting", "levels"].includes(asked ?? "") ? asked : "machines") as Tab;
    let depth: Depth = focus?.depth ?? deepestOpen(ctx.player());
    let target: { depth: Depth; face: number } | null = focus?.depth && focus.face !== undefined ? { depth: focus.depth, face: focus.face } : null;
    let picker: MachineId | null = null;
    /** the level the picker sheet installs on (the rail's level when it opened) */
    let pickDepth: Depth = depth;
    let popSheet: (() => void) | null = null;
    let releaseSheet: (() => void) | null = null;
    let sheetFresh = false;

    const go = (t: Tab) => {
      tab = t;
      ctx.rerender();
    };

    function openPicker(id: MachineId) {
      picker = id;
      pickDepth = depth;
      sheetFresh = true;
      popSheet = ctx.layer(() => closePicker());
      ctx.sound("ui_open");
      ctx.rerender();
    }
    function closePicker() {
      const was = picker;
      picker = null;
      popSheet?.();
      popSheet = null;
      releaseSheet?.();
      releaseSheet = null;
      ctx.rerender();
      if (was) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-fk="inst:${was}"]`)?.focus({ preventScroll: true }));
    }

    // ---------------------------------------------------------------- machines
    function machineCard(p: PlayerView, m: MachineDef, idx: number): HTMLElement {
      const def = DEPTH_DEFS[depth];
      const locked = p.level < m.tier;
      const open = p.depthsOpen.includes(depth);
      const misfit = machineMisfit(m.id, depth);
      const installed = DEPTHS.reduce((n, d) => n + p.faces[d].filter((f) => f.machine === m.id).length, 0);
      const here = yieldAt(m.id, depth);
      let action: HTMLElement;
      let note: HTMLElement | null = null;
      if (locked) {
        action = btn(`Buy Level ${m.tier} to unlock`, { block: true, icon: icon("lock"), onClick: () => go("levels") });
      } else if (misfit) {
        const l4 = p.depthsOpen.includes(m.minDepth);
        action = l4
          ? btn(`Fits Level ${m.minDepth} only · go there`, { block: true, icon: icon("chevR"), onClick: () => { depth = m.minDepth; target = null; ctx.rerender(); } })
          : btn(`Fits the Level ${m.minDepth} cavern only`, { disabled: true, block: true, icon: icon("lock") });
      } else if (!open) {
        action = btn(`Unlock Level ${depth} first`, { block: true, icon: icon("dynamite"), onClick: () => go("levels") });
      } else if (target && target.depth === depth) {
        const fi = target.face;
        const d = faceDeal(p, m, depth, fi);
        const key = `mach:${m.id}:${depth}:${fi}`;
        if (!d.f.shored) action = btn(`Face ${fi + 1} needs shoring`, { disabled: true, block: true });
        else if (d.same) action = btn(`Installed on Face ${fi + 1}`, { disabled: true, block: true, icon: icon("check") });
        else
          action = tut(
            actBtn(
              ctx,
              key,
              d.old ? `${d.upgrade ? "Upgrade" : "Replace"} Face ${fi + 1} · ${d.net >= 0 ? "" : "+"}${fmtPrice(Math.abs(d.net))}` : `Install on Face ${fi + 1} · ${fmtPrice(m.priceCents)}`,
              () => void ctx.run(key, () => ctx.deps.api.buy({ kind: "machine", machine: m.id, depth, face: fi }), { ok: `${m.name} installed`, okBody: `Level ${depth} · Face ${fi + 1} · ×${def.mult}` }),
              { variant: "primary", block: true, icon: icon("wrench"), reason: d.afford ? null : `You need ${fmtCash(m.priceCents - d.refund - p.cash)} more cash` },
            ),
            `install-${m.id}-${depth}-${fi}`,
          );
        if (d.old && !d.same) note = h("div", { class: "shop-card__deal" }, `−${fmtPrice(m.priceCents)}, +${fmtPrice(d.refund)} refund from your ${d.old.name}`);
        const e = errLine(ctx, key);
        if (e) note = e;
      } else {
        action = tut(btn("Install", { variant: "primary", block: true, icon: icon("wrench"), iconRight: icon("chevR"), focusKey: `inst:${m.id}`, onClick: () => openPicker(m.id) }), `pick-${m.id}`);
        if (p.cash < m.priceCents && !p.faces[depth].some((f) => f.machine)) note = h("div", { class: "shop-card__short" }, `Need ${fmtCash(m.priceCents - p.cash)} more`);
      }
      const card = h(
        "article",
        { class: `shop-card${locked || misfit ? " is-locked" : ""}`, style: { "--ore": def.color } },
        h(
          "header",
          { class: "shop-card__head" },
          oreChip(depth),
          h("span", { class: "ml-chip" }, `Tier ${m.tier}`),
          m.minDepth > 1 ? h("span", { class: "ml-chip ml-chip--warn" }, `L${m.minDepth} only`) : null,
          h("span", { class: "shop-card__sp" }),
          locked ? h("span", { class: "ml-chip ml-chip--bad" }, icon("lock"), `Level ${m.tier}`) : h("span", { class: "ml-chip ml-chip--ok" }, icon("check"), "Unlocked"),
        ),
        h(
          "div",
          { class: "shop-card__fig" },
          machineArt(m.id, "shop-card__art"),
          h("span", { class: "shop-card__dwg ml-num" }, `DWG ${m.model.split(" ")[0].toUpperCase()} · FIG. ${idx + 1}`),
          locked ? h("div", { class: "shop-card__lock" }, icon("lock"), h("span", null, `Buy Level ${m.tier} to unlock`)) : null,
          installed ? h("span", { class: "ml-chip ml-chip--gold ml-chip--solid shop-card__count" }, `${installed} in your mine`) : null,
        ),
        h("h4", { class: "shop-card__name" }, m.name),
        h("div", { class: "shop-card__maker ml-num" }, `${m.maker} · ${m.model}`),
        h("p", { class: "shop-card__blurb" }, m.blurb),
        h(
          "dl",
          { class: "shop-card__spec" },
          h("dt", null, `On L${depth}`),
          h("dd", { class: "ml-num" }, h("b", null, fmtCoinNum(here)), ` $${GAME.ticker} / 5 min`, def.mult > 1 ? h("span", { class: "ml-dim" }, ` (${fmtCoinNum(m.yieldMicro)} × ${def.mult})`) : null),
          h("dt", null, "Per hour"),
          h("dd", { class: "ml-num" }, `${fmtCoinNum(here * PER_HOUR)} $${GAME.ticker}`),
          h("dt", null, "Gas"),
          h("dd", { class: "ml-num" }, `${m.gasPerHour} gal / hour`),
          h("dt", null, "Price"),
          h("dd", { class: "ml-num shop-card__price" }, fmtPrice(m.priceCents)),
        ),
        h("footer", { class: "shop-card__foot" }, action),
        note,
      );
      return card;
    }

    function machinesTab(p: PlayerView): HTMLElement {
      const rail = h("nav", { class: "shop-rail", "aria-label": "Levels" });
      for (const d of DEPTHS) {
        const def = DEPTH_DEFS[d];
        const open = p.depthsOpen.includes(d);
        const bought = p.depthsBought.includes(d);
        const shored = p.faces[d].filter((f) => f.shored).length;
        const mach = p.faces[d].filter((f) => f.machine).length;
        const b = h(
          "button",
          { class: `shop-rail__item${d === depth ? " is-on" : ""}${open ? "" : " is-locked"}`, type: "button", data: { fk: `rail:${d}` }, style: { "--ore": def.color } },
          goldLump(d, "shop-rail__ore"),
          h("span", { class: "shop-rail__txt" }, h("span", { class: "shop-rail__name" }, `L${d} · ${def.name}`), h("span", { class: "shop-rail__meta ml-num" }, open ? `×${def.mult} · ${mach}/${FACES_PER_DEPTH} running` : bought ? `×${def.mult} · owned · ${fmtPrice(def.unlockCents)} to unlock` : `×${def.mult} · ${fmtPrice(def.buyCents)} to buy`)),
          open ? h("span", { class: "shop-rail__pips" }, ...Array.from({ length: FACES_PER_DEPTH }, (_, i) => h("i", { class: p.faces[d][i].machine ? "m" : p.faces[d][i].shored ? "s" : "" }))) : icon("lock", "shop-rail__lock"),
        );
        b.addEventListener("click", () => {
          depth = d;
          if (target && target.depth !== d) target = null;
          ctx.rerender();
        });
        void shored;
        rail.appendChild(b);
      }
      const def = DEPTH_DEFS[depth];
      const open = p.depthsOpen.includes(depth);
      // every machine works on every level (the tier-4 giants only fit Level 4): fitting ones first
      const list = [...MACHINE_LIST].sort((a, b) => Number(!!machineMisfit(a.id, depth)) - Number(!!machineMisfit(b.id, depth)));
      let strip: HTMLElement | null = null;
      if (target && target.depth === depth) {
        const f = p.faces[depth][target.face];
        const state = !f.shored ? "unshored" : f.machine ? `running a ${MACHINES[f.machine].name}` : "shored and empty";
        const key = `shore:${depth}:${target.face}`;
        strip = h(
          "div",
          { class: "shop-target" },
          icon("target"),
          h("span", null, h("b", null, `Level ${depth} · Face ${target.face + 1}`), ` is ${state}.`),
          !f.shored
            ? tut(actBtn(ctx, key, `Shore it · ${fmtPrice(def.shoringCents)}`, () => void ctx.run(key, () => ctx.deps.api.buy({ kind: "shoring", depth, face: target!.face }), { ok: `Face ${target!.face + 1} shored`, okBody: def.shoringName }), { size: "sm", variant: "outline", reason: p.cash < def.shoringCents ? `You need ${fmtCash(def.shoringCents - p.cash)} more cash` : null }), `shore-${depth}-${target.face}`)
            : null,
          btn("Pick any face", { size: "sm", variant: "ghost", onClick: () => { target = null; ctx.rerender(); } }),
        );
      }
      const head = h(
        "div",
        { class: "shop-dhead" },
        h(
          "div",
          null,
          h("div", { class: "shop-dhead__name" }, `Level ${depth} · ${def.name}`),
          h("div", { class: "shop-dhead__meta ml-num" }, `${def.depthLabel} · gold ×${def.mult}: every machine here mines ${def.mult}× its base · ${def.shoringName} ${fmtPrice(def.shoringCents)} / face`),
        ),
        open ? h("span", { class: "ml-chip ml-chip--gold" }, `×${def.mult}`) : h("span", { class: "ml-chip ml-chip--warn" }, icon("lock"), p.depthsBought.includes(depth) ? "Owned · not unlocked" : "Not bought"),
      );
      return h(
        "div",
        { class: "shop-mach" },
        rail,
        h("div", { class: "shop-mach__main" }, head, strip, errLine(ctx, `shore:${depth}:${target?.face ?? -1}`), h("div", { class: "shop-cards" }, list.map((m, i) => machineCard(p, m, i)))),
      );
    }

    function pickerSheet(p: PlayerView, id: MachineId): HTMLElement {
      const m = MACHINES[id];
      const lv = pickDepth;
      const def = DEPTH_DEFS[lv];
      const faces = h("div", { class: "shop-faces" });
      for (let i = 0; i < FACES_PER_DEPTH; i++) {
        const d = faceDeal(p, m, lv, i);
        const shoreKey = `shore:${lv}:${i}`;
        const key = `mach:${id}:${lv}:${i}`;
        const sellKey = `sell:${lv}:${i}`;
        let art: HTMLElement;
        let status: HTMLElement;
        let action: HTMLElement | null = null;
        let extra: HTMLElement | null = null;
        if (!d.f.shored) {
          art = h("div", { class: "shop-face__rock" });
          status = h("div", { class: "shop-face__st" }, h("b", { class: "ml-warn" }, "Unshored"), h("span", null, `Needs ${def.shoringName.toLowerCase()} first`));
          action = tut(actBtn(ctx, shoreKey, `Shore it · ${fmtPrice(def.shoringCents)}`, () => void ctx.run(shoreKey, () => ctx.deps.api.buy({ kind: "shoring", depth: lv, face: i }), { ok: `Face ${i + 1} shored`, okBody: def.shoringName }), {
            variant: "outline", block: true, icon: icon("layers"), reason: p.cash < def.shoringCents ? `You need ${fmtCash(def.shoringCents - p.cash)} more cash` : null,
          }), `shore-${lv}-${i}`);
        } else if (!d.old) {
          art = h("div", { class: "shop-face__frame" });
          status = h("div", { class: "shop-face__st" }, h("b", { class: "ml-good" }, "Empty"), h("span", null, "Shored and ready"));
          action = tut(actBtn(ctx, key, `Install · ${fmtPrice(m.priceCents)}`, () => void ctx.run(key, () => ctx.deps.api.buy({ kind: "machine", machine: id, depth: lv, face: i }), { ok: `${m.name} installed`, okBody: `Level ${lv} · Face ${i + 1} · ×${def.mult}` }).then((r) => { void r; if (ctx.state(key) === "done") closePicker(); }), {
            variant: "primary", block: true, icon: icon("wrench"), reason: d.afford ? null : `You need ${fmtCash(m.priceCents - p.cash)} more cash`,
          }), `install-${id}-${lv}-${i}`);
        } else if (d.same) {
          art = h("div", { class: "shop-face__mach" }, machineArt(d.old.id));
          status = h("div", { class: "shop-face__st" }, h("b", null, "Installed"), h("span", null, `Already running a ${m.name}`));
          action = btn("Installed", { disabled: true, block: true, icon: icon("check") });
        } else {
          art = h("div", { class: "shop-face__mach" }, machineArt(d.old.id));
          status = h(
            "div",
            { class: "shop-face__st" },
            h("b", null, d.old.name),
            h("span", { class: "shop-face__deal" }, `${d.upgrade ? "Upgrade" : "Replace"}: −${fmtPrice(m.priceCents)}, +${fmtPrice(d.refund)} refund from your ${d.old.name}`),
          );
          action = actBtn(
            ctx,
            key,
            `${d.upgrade ? "Upgrade" : "Replace"} · net ${fmtPrice(Math.max(0, d.net))}`,
            () => void ctx.run(key, () => ctx.deps.api.buy({ kind: "machine", machine: id, depth: lv, face: i }), { ok: `${m.name} installed`, okBody: `${d.old!.name} sold back for ${fmtPrice(d.refund)}` }).then(() => { if (ctx.state(key) === "done") closePicker(); }),
            { variant: d.upgrade ? "primary" : "steel", block: true, icon: icon(d.upgrade ? "arrowUp" : "refresh"), reason: d.afford ? null : `You need ${fmtCash(m.priceCents - d.refund - p.cash)} more cash` },
          );
        }
        if (d.old) {
          const refund = Math.floor(d.old.priceCents * MACHINE_RESALE);
          extra = actBtn(ctx, sellKey, `Sell back · +${fmtPrice(refund)}`, async () => {
            const ok = await ctx.dialogs.confirm({ title: `Sell the ${d.old!.name}?`, body: `Face ${i + 1} goes idle and you get ${fmtPrice(refund)} back (half its price). Its current cycle progress is lost.`, ok: "Sell it back", danger: true, icon: "cash" });
            if (ok) void ctx.run(sellKey, () => ctx.deps.api.sellMachine(lv, i), { ok: `${d.old!.name} sold`, okBody: `+${fmtPrice(refund)}` });
          }, { variant: "ghost", size: "sm", block: true });
        }
        faces.appendChild(
          h(
            "div",
            { class: `shop-face${d.same ? " is-same" : ""}${!d.f.shored ? " is-raw" : ""}` },
            h("div", { class: "shop-face__no" }, `Face ${i + 1}`),
            h("div", { class: "shop-face__alcove" }, art),
            status,
            action,
            extra,
            errLine(ctx, key) ?? errLine(ctx, shoreKey) ?? errLine(ctx, sellKey),
          ),
        );
      }
      const closeB = btn(null, { variant: "ghost", size: "sm", icon: icon("close"), title: "Back to the catalog", onClick: () => closePicker() });
      const panel = h(
        "div",
        { class: "shop-sheet__panel", role: "dialog", "aria-modal": "true", "aria-label": `Install ${m.name}` },
        h(
          "header",
          { class: "shop-sheet__head" },
          h("div", { class: "shop-sheet__art" }, machineArt(id)),
          h("div", { class: "shop-sheet__t" }, h("div", { class: "ml-overline" }, "Choose a work face"), h("h3", { class: "shop-sheet__name" }, `Install ${m.name}`), h("div", { class: "shop-sheet__meta ml-num" }, `Level ${lv} · ${def.name} · ${fmtCoinNum(yieldAt(id, lv))} $${GAME.ticker} / 5 min here (×${def.mult}) · ${fmtPrice(m.priceCents)} · cash ${fmtCash(p.cash)}`)),
          closeB,
        ),
        faces,
        h("div", { class: "shop-sheet__foot" }, icon("info"), `Installing over a machine sells the old one back for ${Math.round(MACHINE_RESALE * 100)}% of its price. New machines start a fresh 5-minute cycle.`),
      );
      const sheet = h("div", { class: "shop-sheet", data: { sheet: "picker" } }, panel);
      sheet.addEventListener("pointerdown", (e) => {
        if (e.target === sheet) closePicker();
      });
      releaseSheet?.();
      releaseSheet = trapFocus(panel, panel.querySelector<HTMLElement>(".shop-face .ml-btn:not([disabled])") ?? closeB, { autofocus: sheetFresh, restore: false });
      sheetFresh = false;
      return sheet;
    }

    // ---------------------------------------------------------------- shoring
    function shoringTab(p: PlayerView): HTMLElement {
      const rows = DEPTHS.map((d) => {
        const def = DEPTH_DEFS[d];
        const open = p.depthsOpen.includes(d);
        const tiles = Array.from({ length: FACES_PER_DEPTH }, (_, i) => {
          const f = p.faces[d][i];
          const key = `shore:${d}:${i}`;
          if (!open) return h("div", { class: "shor-tile is-locked" }, h("div", { class: "shor-tile__no" }, `Face ${i + 1}`), icon("lock"));
          if (f.shored)
            return h(
              "div",
              { class: "shor-tile is-done" },
              h("div", { class: "shor-tile__no" }, `Face ${i + 1}`),
              h("div", { class: "shor-tile__st" }, icon("check"), "Shored"),
              h("div", { class: "shor-tile__m" }, f.machine ? MACHINES[f.machine].name : "Empty"),
            );
          return h(
            "div",
            { class: "shor-tile" },
            h("div", { class: "shor-tile__no" }, `Face ${i + 1}`),
            tut(actBtn(ctx, key, `Shore · ${fmtPrice(def.shoringCents)}`, () => void ctx.run(key, () => ctx.deps.api.buy({ kind: "shoring", depth: d, face: i }), { ok: `Face ${i + 1} shored`, okBody: `${def.name} · ${def.shoringName}` }), {
              variant: "outline", size: "sm", block: true, reason: p.cash < def.shoringCents ? `You need ${fmtCash(def.shoringCents - p.cash)} more cash` : null,
            }), `shore-${d}-${i}`),
            errLine(ctx, key),
          );
        });
        return h(
          "div",
          { class: `shor-row${open ? "" : " is-locked"}`, style: { "--ore": def.color } },
          h(
            "div",
            { class: "shor-row__head" },
            goldLump(d, "shor-row__ore"),
            h("div", null, h("div", { class: "shor-row__name" }, `L${d} · ${def.name}`), h("div", { class: "shor-row__meta ml-num" }, `${def.depthLabel} · gold ×${def.mult} · ${def.shoringName} · ${fmtPrice(def.shoringCents)} / face`)),
            !open ? h("span", { class: "ml-chip ml-chip--warn" }, icon("lock"), d === 1 ? "Buy a claim first" : "Unlock it first") : h("span", { class: "ml-chip" }, `${p.faces[d].filter((f) => f.shored).length}/${FACES_PER_DEPTH} shored`),
          ),
          h("div", { class: "shor-row__tiles" }, tiles),
        );
      });
      return h("div", { class: "shor" }, h("p", { class: "mos-lead" }, "Every work face needs supports before a machine can go in. Shoring is permanent and stays when you swap machines."), rows);
    }

    // ---------------------------------------------------------------- lighting
    function lightingTab(p: PlayerView): HTMLElement {
      const cur = p.lighting ?? 0;
      return h(
        "div",
        { class: "tools" },
        h("p", { class: "mos-lead" }, "Brighter drifts are safer drifts. Each upgrade adds fixtures through the whole mine; they're bought in order."),
        LIGHTING.map((l) => {
          const installed = l.tier <= cur;
          const next = l.tier === cur + 1;
          const key = `light:${l.tier}`;
          let action: HTMLElement;
          if (installed) action = h("span", { class: "ml-chip ml-chip--ok ml-chip--lg" }, icon("check"), l.tier === 0 ? "Standard issue" : "Installed");
          else if (!next) action = h("span", { class: "ml-chip ml-chip--lg" }, icon("lock"), `Install ${LIGHTING[l.tier - 1].name} first`);
          else
            action = actBtn(ctx, key, `Install · ${fmtPrice(l.priceCents)}`, () => void ctx.run(key, () => ctx.deps.api.buy({ kind: "lighting", tier: l.tier }), { ok: `${l.name} installed`, okBody: "Head back into the drifts to see it" }), {
              variant: "primary", icon: icon("bolt"), reason: p.cash < l.priceCents ? `You need ${fmtCash(l.priceCents - p.cash)} more cash` : null,
            });
          return h(
            "article",
            { class: `tool-card${installed ? " is-owned" : ""}${!installed && !next ? " is-locked" : ""}` },
            h("div", { class: "tool-card__art" }, icon(l.tier >= 2 ? "sparkle" : "bolt")),
            h("div", { class: "tool-card__body" },
              h("h4", { class: "tool-card__name" }, l.name),
              h("p", { class: "tool-card__blurb" }, l.gasPerHour > 0 ? `${l.blurb} Burns ${l.gasPerHour} gal of gas an hour.` : l.blurb),
              h("div", { class: "tool-card__bar" }, h("i", { style: { width: `${25 + l.tier * 25}%` } })),
            ),
            h("div", { class: "tool-card__act" }, action, errLine(ctx, key)),
          );
        }),
      );
    }

    // ---------------------------------------------------------------- excavation
    function holdToBlast(key: string, label: string, onFire: () => void, disabled: boolean, reason: string | null): HTMLElement {
      const st = ctx.state(key);
      const b = h("button", { class: "ml-btn ml-btn--hazard ml-btn--xl", type: "button", data: { fk: key } }, h("span", { class: "ml-btn__plate" }, h("span", { class: "ml-btn__fill" }), icon("dynamite"), h("span", null, st === "pending" ? "Blasting…" : label)));
      if (disabled || st === "pending") b.disabled = true;
      if (reason) b.dataset.tip = reason;
      let raf = 0;
      let t0 = 0;
      let firing = false;
      const MS = 1100;
      const set = (v: number) => b.style.setProperty("--hold", String(v));
      const start = () => {
        if (b.disabled || firing) return;
        t0 = performance.now();
        b.classList.add("is-holding");
        ctx.sound("ui_click");
        const step = (now: number) => {
          const k = Math.min(1, (now - t0) / MS);
          set(k);
          if (k >= 1) {
            firing = true;
            b.classList.remove("is-holding");
            onFire();
            return;
          }
          raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
      };
      const stop = () => {
        if (firing) return;
        cancelAnimationFrame(raf);
        b.classList.remove("is-holding");
        set(0);
      };
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        start();
      });
      b.addEventListener("pointerup", stop);
      b.addEventListener("pointerleave", stop);
      b.addEventListener("keydown", (e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          start();
        }
      });
      b.addEventListener("keyup", (e) => {
        if (e.key === " " || e.key === "Enter") stop();
      });
      return h("div", { class: "dig-fire" }, b, h("div", { class: "dig-fire__hint" }, b.disabled ? reason ?? "" : "Press and hold to fire the charges"));
    }

    function levelsTab(p: PlayerView): HTMLElement {
      const cards = ([2, 3, 4] as Depth[]).map((d) => {
        const def = DEPTH_DEFS[d];
        const above = (d - 1) as Depth;
        const open = p.depthsOpen.includes(d);
        const bought = p.depthsBought.includes(d);
        const aboveOpen = p.depthsOpen.includes(above);
        const buyKey = `buylvl:${d}`;
        const digKey = `dig:${d}`;
        const tier = machinesOfTier(d).map((m) => m.name);
        // step 1: the mining rights (unlocks the tier)
        let buyAct: HTMLElement;
        if (bought) buyAct = h("span", { class: "ml-chip ml-chip--ok" }, icon("check"), "Owned");
        else {
          const reason = !aboveOpen ? `Unlock Level ${above} first` : p.cash < def.buyCents ? `You need ${fmtCash(def.buyCents - p.cash)} more cash` : null;
          buyAct = tut(
            actBtn(ctx, buyKey, `Buy Level ${d} · ${fmtPrice(def.buyCents)}`, () => void ctx.run(buyKey, () => ctx.deps.api.buy({ kind: "level", depth: d }), { ok: `Level ${d} is yours`, okBody: `Tier ${d} machines unlocked. Blast it open next.` }), {
              variant: "primary", icon: icon("cart"), reason,
            }),
            `buy-level-${d}`,
          );
        }
        // step 2: blast it open (opens the work faces)
        let digAct: HTMLElement;
        if (open) digAct = h("span", { class: "ml-chip ml-chip--ok" }, icon("check"), "Open");
        else {
          const reason = !bought ? "Buy the level first" : !aboveOpen ? `Unlock Level ${above} first` : p.cash < def.unlockCents ? `You need ${fmtCash(def.unlockCents - p.cash)} more cash` : null;
          digAct = h(
            "div",
            null,
            h("div", { class: "dig__price ml-num" }, fmtPrice(def.unlockCents)),
            holdToBlast(digKey, "Blast it open", () => void ctx.run(digKey, () => ctx.deps.api.buy({ kind: "excavate", depth: d }), { ok: `Level ${d} blasted open: ×${def.mult} gold` }), !!reason, reason),
          );
          tut(digAct, `unlock-level-${d}`);
        }
        const step = (n: number, title: string, text: string, done: boolean, act: HTMLElement) =>
          h(
            "li",
            { class: `dig-step${done ? " is-done" : ""}` },
            h("span", { class: "dig-step__n ml-num" }, done ? icon("check") : String(n)),
            h("div", { class: "dig-step__body" }, h("div", { class: "dig-step__t" }, title), h("div", { class: "dig-step__x" }, text)),
            h("div", { class: "dig-step__act" }, act),
          );
        return h(
          "article",
          { class: `dig${open ? " is-open" : ""}`, style: { "--ore": def.color } },
          h("div", { class: "dig__xsec" }, h("div", { class: "dig__depth ml-num" }, def.depthLabel), h("div", { class: open ? "dig__tunnel" : "dig__rubble" }), goldLump(d, "dig__ore")),
          h(
            "div",
            { class: "dig__body" },
            h("div", { class: "ml-overline" }, `Level ${d} · gold ×${def.mult}`),
            h("h4", { class: "dig__name" }, def.name),
            h("p", { class: "dig__text" }, `Everything mined down here is worth ${def.mult}× Level 1. Shoring: ${def.shoringName.toLowerCase()}, ${fmtPrice(def.shoringCents)} a face.`),
            h(
              "ol",
              { class: "dig-steps" },
              step(1, `Buy the rights · ${fmtPrice(def.buyCents)}`, `Unlocks the tier-${d} machines: ${tier.join(", ")}.${d === 4 ? " They only fit this level's cavern." : " They work on any level you've opened."}`, bought, buyAct),
              step(2, `Unlock it · ${fmtPrice(def.unlockCents)}`, `Blast the shaft open: ${FACES_PER_DEPTH} new work faces where every machine mines ×${def.mult}.`, open, digAct),
            ),
            errLine(ctx, buyKey) ?? errLine(ctx, digKey),
          ),
          h("div", { class: "dig__act" }, open ? h("div", { class: "dig__stamp" }, "Open") : bought ? h("div", { class: "dig__stamp dig__stamp--owned" }, "Owned") : null),
        );
      });
      return h("div", { class: "digs" }, h("p", { class: "mos-lead" }, "Every level down is twice as rich as the one above it. First buy a level: that unlocks its tier of machines. Then pay to blast it open and fill its work faces."), cards);
    }

    return {
      subtitle: () => ({ machines: `Machines · Level ${depth} (×${DEPTH_DEFS[depth].mult})`, shoring: "Shoring", lighting: "Lighting", levels: "Levels" })[tab],
      render(body) {
        const p = ctx.player();
        if (!p) {
          body.appendChild(empty("user", "Not signed in", "Connect a wallet to buy equipment."));
          return;
        }
        if (!p.claim) {
          body.appendChild(empty("map", "No claim yet", "Buy a plot at the Land Office in town first."));
          return;
        }
        const header = h(
          "div",
          { class: "shop-top" },
          h("div", { class: "shop-top__brand" }, h("span", { class: "shop-top__logo" }, "Supply Co."), h("span", { class: "shop-top__est" }, "Mining equipment · est. 1851")),
          h("div", { class: "shop-top__cash" }, h("span", { class: "ml-label" }, "Cash"), h("span", { class: "ml-num" }, fmtCash(p.cash))),
          h("div", { class: "shop-top__cash" }, h("span", { class: "ml-label" }, "Level"), h("span", { class: "ml-num" }, String(p.level))),
        );
        const content = tab === "machines" ? machinesTab(p) : tab === "shoring" ? shoringTab(p) : tab === "lighting" ? lightingTab(p) : levelsTab(p);
        const unshoredOpen = p.depthsOpen.reduce((n, d) => n + p.faces[d].filter((f) => !f.shored).length, 0);
        append(
          body,
          h(
            "div",
            { class: "shop" },
            header,
            tabs<Tab>(
              [
                { id: "machines", label: "Machines", icon: "wrench" },
                { id: "shoring", label: "Shoring", icon: "layers", badge: unshoredOpen && p.cash >= DEPTH_DEFS[1].shoringCents && !p.faces[1].some((f) => f.shored) ? "!" : null },
                { id: "lighting", label: "Lighting", icon: "bolt" },
                { id: "levels", label: "Levels", icon: "dynamite" },
              ],
              tab,
              go,
            ),
            h("div", { class: "shop__pane" }, content),
          ),
          picker ? pickerSheet(p, picker) : null,
        );
      },
      destroy() {
        popSheet?.();
        releaseSheet?.();
      },
    };
  },
};
