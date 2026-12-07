// Fuel & Power: the generator's tank gauge in gallons (100 max), what burns it (every machine and the lights,
// gallons per hour), when it runs dry, buying gallons with the gas token, and topping the gas token up from
// the player's wallet. Gas is never paid in $GLD or cash.
import { DEPTHS, GAME, LIGHTING, MACHINES, MICRO, TANK_MAX_GALLONS, TANK_MAX_MICRO, type MachineId } from "../../../../shared/catalog";
import { gasCostMicro, gallonsFor, gasNow } from "../../../../shared/economy";
import type { PlayerView } from "../../../../shared/types";
import { append, h, s, setText } from "../../dom";
import { fmtCoinShort, fmtDur, fmtGal, fmtTimeOfDay } from "../../format";
import { icon } from "../../icons";
import type { AppCtx, AppDef } from "../ctx";
import { actBtn, empty, errLine } from "../kit";

const CX = 120;
const CY = 124;
const R = 92;
const pt = (a: number, r = R) => {
  const rad = (a * Math.PI) / 180;
  return [CX + r * Math.sin(rad), CY - r * Math.cos(rad)] as const;
};
const arc = (a1: number, a2: number, r = R) => {
  const [x1, y1] = pt(a1, r);
  const [x2, y2] = pt(a2, r);
  return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r} ${r} 0 ${a2 - a1 > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
};
const galToAngle = (gal: number) => -120 + (gal / TANK_MAX_GALLONS) * 240;
const LOW_GAL = 25;
const CRIT_GAL = 10;

function gaugeSvg(): { svg: SVGSVGElement; needle: SVGGElement } {
  const svg = s("svg", { class: "fuel-gauge__svg", viewBox: "0 0 240 200", "aria-hidden": "true" });
  svg.appendChild(s("path", { d: arc(-120, 120, R + 10), class: "fg-rim" }));
  svg.appendChild(s("path", { d: arc(-120, 120), class: "fg-track" }));
  svg.appendChild(s("path", { d: arc(galToAngle(0), galToAngle(CRIT_GAL)), class: "fg-zone fg-zone--red" }));
  svg.appendChild(s("path", { d: arc(galToAngle(CRIT_GAL), galToAngle(LOW_GAL)), class: "fg-zone fg-zone--amber" }));
  for (let g = 0; g <= TANK_MAX_GALLONS; g += 5) {
    const a = galToAngle(g);
    const major = g % 25 === 0;
    const [x1, y1] = pt(a, R - (major ? 14 : 8));
    const [x2, y2] = pt(a, R - 2);
    svg.appendChild(s("path", { d: `M${x1.toFixed(2)} ${y1.toFixed(2)}L${x2.toFixed(2)} ${y2.toFixed(2)}`, class: major ? "fg-tick fg-tick--major" : "fg-tick" }));
    if (major) {
      const [tx, ty] = pt(a, R - 26);
      svg.appendChild(s("text", { x: tx.toFixed(1), y: (ty + 4).toFixed(1), "text-anchor": "middle", class: "fg-num" }, String(g)));
    }
  }
  const [ex, ey] = pt(-132, R - 2);
  const [fx, fy] = pt(132, R - 2);
  svg.appendChild(s("text", { x: ex.toFixed(1), y: (ey + 16).toFixed(1), "text-anchor": "middle", class: "fg-ef" }, "E"));
  svg.appendChild(s("text", { x: fx.toFixed(1), y: (fy + 16).toFixed(1), "text-anchor": "middle", class: "fg-ef" }, "F"));
  svg.appendChild(s("text", { x: CX, y: CY - 36, "text-anchor": "middle", class: "fg-unit" }, "GALLONS"));
  const needle = s("g", { class: "fg-needle" });
  needle.appendChild(s("path", { d: `M${CX - 4} ${CY + 14}L${CX - 1.6} ${CY - R + 12}L${CX + 1.6} ${CY - R + 12}L${CX + 4} ${CY + 14}Z`, class: "fg-needle__p" }));
  svg.appendChild(needle);
  svg.appendChild(s("circle", { cx: CX, cy: CY, r: 9, class: "fg-cap" }));
  svg.appendChild(s("circle", { cx: CX, cy: CY, r: 3.2, class: "fg-cap2" }));
  return { svg, needle };
}

/** what burns the gas: one row per machine model (×count) plus the lights */
function burnRows(p: PlayerView): Array<{ name: string; n: number; gph: number }> {
  const by = new Map<MachineId, number>();
  for (const d of DEPTHS) for (const f of p.faces[d]) if (f.machine) by.set(f.machine, (by.get(f.machine) ?? 0) + 1);
  const rows = [...by].map(([id, n]) => ({ name: MACHINES[id].name, n, gph: MACHINES[id].gasPerHour * n })).sort((a, b) => b.gph - a.gph);
  const light = LIGHTING[p.lighting ?? 0];
  if (light && light.gasPerHour > 0) rows.push({ name: light.name, n: 1, gph: light.gasPerHour });
  return rows;
}

const gph = (v: number) => `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} gal/h`;

export const fuelApp: AppDef = {
  id: "gas",
  title: "Fuel & Power",
  short: "Fuel & Power",
  icon: "gas",
  tone: "#ff9f1c",
  build(ctx: AppCtx) {
    let topup = "";
    let lastTopup: { micro: number | null; explorer?: string } | null = null;
    let checked = false;
    return {
      subtitle: () => {
        const p = ctx.player();
        if (!p) return "";
        const g = gasNow(p, ctx.now());
        return g.powered ? `${fmtGal(g.microGal)} gal in the tank` : "Tank empty";
      },
      render(body) {
        const p = ctx.player();
        if (!p) {
          body.appendChild(empty("user", "Not signed in"));
          return;
        }
        if (!p.claim) {
          body.appendChild(empty("map", "No claim yet", "Your generator comes with your mine."));
          return;
        }
        const gc = ctx.config()?.gas;
        const sym = gc?.symbol ? `$${gc.symbol}` : "gas tokens";
        const price = gc?.tokensPerGallon ?? 0;
        const rate = p.gas.burnMicroGalPerHour;

        // ---------------------------------------------------------- gauge
        const { svg, needle } = gaugeSvg();
        const big = h("div", { class: "fuel-gauge__big ml-num" });
        const pill = h("div", { class: "fuel-pill" });
        const when = h("div", { class: "fuel-gauge__when" });
        const gauge = h("div", { class: "fuel-gauge" }, svg, h("div", { class: "fuel-gauge__read" }, big, pill), when);
        const tick = (now: number) => {
          const g = gasNow(p, now);
          const gal = g.microGal / MICRO;
          let state: string;
          setText(big, `${fmtGal(g.microGal)} gal`);
          if (!g.powered) {
            state = "off";
            setText(pill, "No gas");
            setText(when, rate > 0 ? "The tank is dry: machines are stopped. Buy gallons to start them again." : "The tank is empty. Buy gallons before you install machines.");
          } else if (rate <= 0 || g.leftMs === null) {
            state = gal < CRIT_GAL ? "crit" : gal < LOW_GAL ? "low" : "ok";
            setText(pill, "Idle");
            setText(when, "Nothing is burning gas right now.");
          } else {
            state = gal < CRIT_GAL ? "crit" : gal < LOW_GAL ? "low" : "ok";
            setText(pill, state === "crit" ? "Critical" : state === "low" ? "Low" : "Running");
            setText(when, `Runs dry in ${fmtDur(g.leftMs)} (${fmtTimeOfDay(now + g.leftMs)}) at ${gph(rate / MICRO)}`);
          }
          gauge.dataset.state = state;
          needle.style.transform = `rotate(${galToAngle(Math.min(TANK_MAX_GALLONS, gal)).toFixed(2)}deg)`;
        };
        ctx.onTick(tick);

        // ---------------------------------------------------------- burn rate
        const rows = burnRows(p);
        const burn = h(
          "div",
          { class: "fuel-card" },
          h("div", { class: "fuel-card__head" }, h("span", { class: "ml-label" }, "Burn rate"), h("span", { class: "ml-chip" }, `Tank ${TANK_MAX_GALLONS} gal`)),
          h("div", { class: "fuel-share" }, h("span", { class: "fuel-share__v ml-num" }, (rate / MICRO).toLocaleString("en-US", { maximumFractionDigits: 2 })), h("span", { class: "fuel-share__t" }, rate > 0 ? `gallons an hour: a full tank lasts ${fmtDur((TANK_MAX_MICRO * 3600_000) / rate)}` : "gallons an hour: nothing installed yet")),
          rows.length
            ? h(
                "ul",
                { class: "fuel-burn" },
                rows.map((r) => h("li", null, h("span", null, r.n > 1 ? `${r.name} ×${r.n}` : r.name), h("span", { class: "ml-num" }, gph(r.gph)))),
              )
            : null,
        );

        // ---------------------------------------------------------- buy gallons
        const g = gasNow(p, ctx.now());
        const space = Math.max(0, TANK_MAX_MICRO - g.microGal);
        const tokens = p.gas.tokens;
        const buyBtn = (key: string, label: string, req: { gallons?: number; fill?: boolean }, want: number, primary = false) => {
          const cost = gasCostMicro(want, price);
          const reason = !gc?.mint && tokens <= 0
            ? "The gas coin hasn't launched yet"
            : space <= 0
              ? "Your tank is full"
              : want <= 0 || cost > tokens
                ? `You need ${fmtCoinShort(Math.max(cost, gasCostMicro(MICRO, price)))} ${sym}: top up from your wallet below`
                : null;
          return actBtn(ctx, key, want > 0 ? `${label} · ${fmtCoinShort(cost)} ${sym}` : label, () => void ctx.run(key, () => ctx.deps.api.buyGas(req), { ok: "Gas bought" }), {
            variant: primary ? "primary" : undefined,
            size: "lg",
            icon: icon("gas"),
            reason,
          });
        };
        const fillWant = Math.min(space, gallonsFor(tokens, price));
        const buy = h(
          "div",
          { class: "fuel-card fuel-bill" },
          h("div", { class: "fuel-card__head" }, h("span", { class: "ml-label" }, "Buy gas"), h("span", { class: "ml-chip" }, price > 0 ? `${price.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${sym} / gal` : "No price set")),
          h(
            "div",
            { class: "fuel-bill__amt" },
            h("span", { class: "fuel-bill__v ml-num" }, fmtCoinShort(tokens)),
            h("span", { class: "fuel-bill__u" }, sym),
            h("span", { class: "fuel-bill__cash ml-num" }, `≈ ${fmtGal(gallonsFor(tokens, price))} gal`),
          ),
          h("div", { class: "fuel-bill__note" }, space > 0 ? `${fmtGal(space)} gal of room in the tank.` : "The tank is full."),
          h(
            "div",
            { class: "fuel-bill__btns" },
            buyBtn("gas:10", "+10 gal", { gallons: 10 }, Math.min(space, 10 * MICRO)),
            buyBtn("gas:25", "+25 gal", { gallons: 25 }, Math.min(space, 25 * MICRO)),
            buyBtn("gas:fill", fillWant < space ? "Fill what I can" : "Fill the tank", { fill: true }, fillWant, true),
          ),
          errLine(ctx, "gas:10") ?? errLine(ctx, "gas:25") ?? errLine(ctx, "gas:fill"),
        );

        // ---------------------------------------------------------- top up from the wallet
        const input = h("input", { class: "ml-input ml-input--num", type: "text", inputmode: "decimal", placeholder: "0", autocomplete: "off", "aria-label": `Amount of ${sym}`, data: { fk: "gas:topup" } });
        // the gas symbol can be long ("$GOLDTEST"): pad the input past the suffix so the digits never run under it
        input.style.paddingRight = `max(4.2rem, ${(sym.length * 0.56 + 1.75).toFixed(2)}rem)`;
        input.value = topup;
        input.addEventListener("input", () => (topup = input.value));
        const amount = () => {
          const v = Number(topup.replace(/[,\s]/g, ""));
          return Number.isFinite(v) && v > 0 ? v : null;
        };
        const send = actBtn(ctx, "gas:topup", "Send from wallet", () => {
          const v = amount();
          if (!v) return void ctx.notify("error", "Enter an amount", `How many ${sym} to send to your gas account`);
          void ctx.run("gas:topup", async () => {
            lastTopup = await ctx.deps.api.topUpGas(v);
            if (lastTopup.micro === null) ctx.notify("info", "Still confirming", "Solana hasn't confirmed it yet. It'll be credited when it lands: check back in a minute.");
            else topup = "";
            return lastTopup;
          }, { ok: "Top-up received" });
        }, { variant: "primary", size: "lg", icon: icon("wallet"), reason: gc?.topupEnabled ? null : "The gas coin hasn't launched yet" });
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") send.click();
        });
        const top = h(
          "div",
          { class: "fuel-card" },
          h("div", { class: "fuel-card__head" }, h("span", { class: "ml-label" }, "Top up from your wallet"), gc?.mint ? null : h("span", { class: "ml-chip ml-chip--warn" }, "Gas coin not launched")),
          h("div", { class: "exch-amt" }, h("div", { class: "ml-field ml-field--suf" }, input, h("span", { class: "ml-field__suf" }, sym))),
          h("div", { class: "fuel-bill__note" }, gc?.topupEnabled ? `Your wallet asks you to approve sending ${sym} to the ${GAME.name} gas account. You pay the tiny Solana network fee.` : `Gas is bought with ${sym}, the coin that launches with the game. Your $${GAME.ticker} stays yours.`),
          h("div", { class: "fuel-bill__btns" }, send),
          lastTopup?.explorer ? h("a", { class: "ml-help", href: lastTopup.explorer, target: "_blank", rel: "noopener" }, "View the last top-up on Solscan") : null,
          errLine(ctx, "gas:topup"),
        );

        // ---------------------------------------------------------- the tutorial's last step
        const step = !checked && p.tutorial < 100 && p.faces[1].some((f) => f.machine)
          ? h(
              "div",
              { class: "fuel-card" },
              h("p", { class: "mos-lead" }, `Your claim came with ${ctx.config()?.gas.starterGallons ?? 25} free gallons, so the crew is already digging. Keep an eye on this gauge: buy more gallons before it runs dry.`),
              (() => {
                const b = actBtn(ctx, "gas:ok", "Got it: start mining", () => {
                  checked = true;
                  ctx.deps.api.gasChecked();
                  ctx.rerender();
                }, { variant: "primary", size: "lg", icon: icon("check") });
                b.dataset.tut = "fill-gas";
                return b;
              })(),
            )
          : null;

        const explain = h(
          "ul",
          { class: "fuel-explain" },
          h("li", null, icon("gas"), `Every machine and light burns gas while it runs. The tank holds ${TANK_MAX_GALLONS} gallons.`),
          h("li", null, icon("coin"), `Gas is paid in ${sym}, never in your $${GAME.ticker} or cash. Top up from your wallet, then buy gallons here or at the gas station.`),
          h("li", null, icon("bolt"), "Run dry and the machines stop, but they keep their cycle progress. Buy gas and they pick up where they left off."),
        );

        append(body, h("div", { class: "fuel" }, h("div", { class: "fuel-left" }, gauge, explain), h("div", { class: "fuel-right" }, step, buy, top, burn)));
        tick(ctx.now());
      },
    };
  },
};
