// Operations: every depth x face at a glance with live cycle countdowns (predicted from the last server
// settle), payout ticks, and totals (gold per hour, gas burn, gas left). Cells jump into Supply Co. for that face.
import { CYCLE_MS, DEPTHS, DEPTH_DEFS, FACES_PER_DEPTH, GAME, MACHINES, yieldAt, type Depth } from "../../../../shared/catalog";
import type { PlayerView } from "../../../../shared/types";
import { goldLump, machineArt } from "../../art";
import { append, h, setText } from "../../dom";
import { gasNow } from "../../../../shared/economy";
import { fmtClock, fmtCoinNum, fmtDur, fmtGal, fmtPrice } from "../../format";
import { icon } from "../../icons";
import type { AppCtx, AppDef, Focus } from "../ctx";
import { empty, stat } from "../kit";

const PER_HOUR = 3600_000 / CYCLE_MS;

function cycle(p: PlayerView, depth: Depth, face: number, now: number) {
  const f = p.faces[depth][face];
  const until = p.gas.emptyAt;
  const poweredEnd = until === null ? (p.gas.microGal > 0 ? now : p.settledAt) : Math.min(now, until);
  const poweredMs = Math.max(0, poweredEnd - p.settledAt);
  const total = f.progressMs + poweredMs;
  const k = Math.floor(total / CYCLE_MS);
  const progress = total - k * CYCLE_MS;
  return { k, progress, remaining: CYCLE_MS - progress, powered: gasNow(p, now).powered };
}

export const opsApp: AppDef = {
  id: "ops",
  title: "Operations",
  short: "Operations",
  icon: "gauge",
  tone: "#5aa9ff",
  build(ctx: AppCtx, focus?: Focus) {
    const seen = new Map<string, number>();
    let flashKey = focus?.depth !== undefined && focus.face !== undefined ? `${focus.depth}:${focus.face}` : null;
    return {
      subtitle: () => {
        const p = ctx.player();
        if (!p) return "";
        let n = 0;
        for (const d of DEPTHS) for (const f of p.faces[d]) if (f.machine) n++;
        return `${n} machine${n === 1 ? "" : "s"} · ${p.gas.powered ? "power on" : "power off"}`;
      },
      render(body) {
        const p = ctx.player();
        if (!p) {
          body.appendChild(empty("user", "Not signed in"));
          return;
        }
        if (!p.claim) {
          body.appendChild(empty("map", "No claim yet", "Buy a plot at the Land Office first."));
          return;
        }
        seen.clear();
        const gross = p.ratePerCycleMicro * PER_HOUR;
        let machines = 0;
        for (const d of DEPTHS) for (const f of p.faces[d]) if (f.machine) machines++;
        const gas = gasNow(p, ctx.now());
        const burn = p.gas.burnMicroGalPerHour;
        const totals = h(
          "div",
          { class: "ops-totals" },
          stat("Gold / hour", `${fmtCoinNum(gross)}`, { sub: `$${GAME.ticker} mined, all yours`, tone: "gold", icon: "coin" }),
          stat("Gas burn", `${fmtGal(burn)} gal/h`, { sub: burn > 0 ? "every machine + the lights" : "nothing running", tone: "warn", icon: "gas" }),
          stat("Gas left", `${fmtGal(gas.microGal)} gal`, { sub: gas.leftMs !== null && gas.powered ? `runs dry in ${fmtDur(gas.leftMs)}` : gas.powered ? "not burning" : "tank empty", tone: gas.powered ? undefined : "bad", icon: "gauge" }),
          stat("Machines", `${machines}/${DEPTHS.length * FACES_PER_DEPTH}`, { sub: `${p.depthsOpen.length} of 4 levels open`, icon: "wrench" }),
          stat("Power", gas.powered ? "On" : "Off", { sub: gas.powered ? "Generator running" : "Out of gas", tone: gas.powered ? "good" : "bad", icon: "bolt" }),
        );
        const grid = h("div", { class: "ops-grid", role: "table", "aria-label": "Work faces" });
        grid.appendChild(h("div", { class: "ops-grid__corner" }));
        for (let i = 0; i < FACES_PER_DEPTH; i++) grid.appendChild(h("div", { class: "ops-grid__col ml-label" }, `Face ${i + 1}`));
        const tickers: Array<(now: number) => void> = [];
        for (const d of DEPTHS) {
          const def = DEPTH_DEFS[d];
          const open = p.depthsOpen.includes(d);
          grid.appendChild(
            h(
              "div",
              { class: `ops-row${open ? "" : " is-locked"}`, style: { "--ore": def.color } },
              goldLump(d, "ops-row__ore"),
              h("div", null, h("div", { class: "ops-row__name" }, `L${d} · ${def.name}`), h("div", { class: "ops-row__meta ml-num" }, `${def.depthLabel} · gold ×${def.mult}`)),
            ),
          );
          for (let i = 0; i < FACES_PER_DEPTH; i++) {
            const f = p.faces[d][i];
            const key = `${d}:${i}`;
            const goShop = () => ctx.open("shop", { depth: d, face: i, tab: "machines" });
            let cell: HTMLElement;
            if (!open) {
              const bought = p.depthsBought.includes(d);
              cell = h(
                "button",
                { class: "ops-cell is-locked", type: "button", data: { fk: `ops:${key}` } },
                icon("lock"),
                h("span", null, d === 1 ? "No claim" : bought ? `Unlock · ${fmtPrice(def.unlockCents)}` : `Buy Level ${d} · ${fmtPrice(def.buyCents)}`),
              );
              if (d > 1) cell.addEventListener("click", () => ctx.open("shop", { tab: "levels" }));
            } else if (!f.shored) {
              cell = h(
                "button",
                { class: "ops-cell is-raw", type: "button", data: { fk: `ops:${key}` } },
                h("span", { class: "ops-cell__st" }, "Unshored"),
                h("span", { class: "ops-cell__go" }, `Shore · ${fmtPrice(def.shoringCents)}`, icon("chevR")),
              );
              cell.addEventListener("click", goShop);
            } else if (!f.machine) {
              cell = h(
                "button",
                { class: "ops-cell is-empty", type: "button", data: { fk: `ops:${key}` } },
                h("span", { class: "ops-cell__st" }, "Empty"),
                h("span", { class: "ops-cell__go" }, "Install a machine", icon("chevR")),
              );
              cell.addEventListener("click", goShop);
            } else {
              const m = MACHINES[f.machine];
              const clock = h("span", { class: "ops-cell__clock ml-num" });
              const fill = h("i");
              const fx = h("span", { class: "ops-cell__fx" });
              const lamp = h("span", { class: "ops-cell__lamp" });
              const st = h("span", { class: "ops-cell__run" });
              cell = h(
                "button",
                { class: "ops-cell is-mach", type: "button", data: { fk: `ops:${key}`, tip: `${m.name}|${m.maker} ${m.model} · ${fmtCoinNum(yieldAt(m.id, d))} $${GAME.ticker} every 5 min here (×${def.mult}) · click to upgrade` } },
                h("span", { class: "ops-cell__art" }, machineArt(m.id)),
                h("span", { class: "ops-cell__top" }, lamp, h("span", { class: "ops-cell__name" }, m.name)),
                h("span", { class: "ops-cell__mid" }, clock, h("span", { class: "ops-cell__yield ml-num" }, `+${fmtCoinNum(yieldAt(m.id, d))}`)),
                h("span", { class: "ops-cell__bar" }, fill),
                st,
                fx,
              );
              cell.addEventListener("click", goShop);
              tickers.push((now) => {
                const c = cycle(p, d, i, now);
                setText(clock, c.powered ? fmtClock(c.remaining) : "Idle");
                fill.style.width = `${((c.progress / CYCLE_MS) * 100).toFixed(2)}%`;
                cell.classList.toggle("is-off", !c.powered);
                setText(st, c.powered ? "Running" : "No gas");
                const prev = seen.get(key);
                if (prev !== undefined && c.k > prev) {
                  const t = h("span", { class: "ops-tick ml-num" }, `+${fmtCoinNum(yieldAt(m.id, d))}`);
                  fx.appendChild(t);
                  setTimeout(() => t.remove(), 1600);
                  cell.classList.remove("is-pay");
                  void cell.offsetWidth;
                  cell.classList.add("is-pay");
                }
                seen.set(key, c.k);
              });
            }
            if (flashKey === key) cell.classList.add("is-focus");
            grid.appendChild(cell);
          }
        }
        flashKey = null;
        for (const fn of tickers) ctx.onTick(fn);
        append(
          body,
          h(
            "div",
            { class: "ops" },
            totals,
            grid,
            h("p", { class: "ops-foot" }, icon("info"), "Countdowns are predicted from the last sync with the server; payouts land with the next one. Click any face to shore it, fill it, or upgrade it."),
          ),
        );
      },
    };
  },
};
