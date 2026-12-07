// GoldRush Downs: the live race broadcast (the same pictures as the Saloon projector), the five horses, and a bet slip that stakes
// the mine's unclaimed gold on one horse in the next race. A winner pays 2×, settled when the race has run.
import { GAME } from "../../../../shared/catalog";
import { HORSES, RACE_PAYOUT, nextRaceId } from "../../../../shared/race";
import { append, h, setText } from "../../dom";
import { coinsInput, fmtCoinNum, fmtCoins, parseCoins } from "../../format";
import { icon } from "../../icons";
import { raceView } from "../../../race/view";
import { raceFeed } from "../../race";
import type { AppCtx, AppDef } from "../ctx";
import { actBtn, empty, errLine } from "../kit";

export const racesApp: AppDef = {
  id: "races",
  title: "GoldRush Downs",
  short: "Races",
  icon: "flag",
  tone: "#d9822b",
  build(ctx: AppCtx) {
    let pick: number | null = null;
    let amount = "";
    let raf = 0;
    let lastFetch = 0;
    // the live broadcast: the game renders GoldRush Downs onto this canvas every frame (src/race/view.ts)
    const canvas = h("canvas", { class: "race-screen", width: 1024, height: 576 }) as HTMLCanvasElement;
    raceView.attachApp(canvas);
    const now = () => ctx.now();

    async function load() {
      lastFetch = Date.now();
      await ctx.deps.api.race();
      ctx.rerender();
    }
    void load();

    function frame() {
      const b = raceFeed.board;
      // refetch when a race starts or finishes, and every 15 s
      if (b && (Date.now() - lastFetch > 15_000 || (now() >= b.next.startAt && Date.now() - lastFetch > 2_000))) void load();
      raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);

    return {
      subtitle: () => `Race #${nextRaceId(now()) % 1000} · win pays ${RACE_PAYOUT}×`,
      destroy: () => {
        cancelAnimationFrame(raf);
        raceView.detachApp(canvas);
      },
      render(body) {
        const p = ctx.player();
        if (!p) {
          body.appendChild(empty("user", "Not signed in"));
          return;
        }
        const race = nextRaceId(now());
        const mine = p.bets?.find((b) => b.race === race) ?? null;
        if (mine) pick = mine.horse;
        const horses = h(
          "div",
          { class: "race-horses" },
          HORSES.map((hs, i) => {
            const b = h(
              "button",
              { class: `race-horse${pick === i ? " is-on" : ""}`, type: "button", disabled: !!mine && mine.horse !== i, "aria-pressed": String(pick === i) },
              h("i", { style: `background:${hs.color}` }),
              h("b", { class: "ml-num" }, `#${i + 1}`),
              h("span", null, hs.name),
              pick === i ? icon("check", "race-horse__ok") : null,
            );
            b.addEventListener("click", () => {
              pick = i;
              ctx.rerender();
            });
            return b;
          }),
        );
        const input = h("input", { class: "ml-input ml-input--num", type: "text", inputmode: "decimal", placeholder: "0.00", autocomplete: "off", "aria-label": `Bet in $${GAME.ticker}`, data: { fk: "race:amt" } });
        input.value = amount;
        const win = h("div", { class: "race-win ml-num" });
        const key = "race:bet";
        const go = actBtn(ctx, key, mine ? "Add to my bet" : "Place bet", () => {
          const micro = parseCoins(amount);
          if (pick === null || !micro) return;
          void ctx.run(key, () => ctx.deps.api.raceBet(pick!, micro), { ok: `Bet ${fmtCoins(micro)} on #${pick + 1} ${HORSES[pick].name}`, okBody: `Race #${race % 1000}` }).then(() => {
            if (ctx.state(key) === "done") amount = "";
          });
        }, { variant: "primary", size: "lg", block: true, icon: icon("flag") });
        const sync = () => {
          amount = input.value;
          const micro = parseCoins(amount) ?? 0;
          setText(win, micro > 0 && pick !== null ? `Pays ${fmtCoins(micro * RACE_PAYOUT)} if #${pick + 1} wins` : "");
          if (ctx.state(key) === "idle") go.disabled = !(micro > 0) || micro > p.availableMicro || pick === null || ctx.anyPending();
        };
        input.addEventListener("input", sync);
        const chips = h(
          "div",
          { class: "exch-chips" },
          [0.1, 0.25, 0.5, 1].map((f) => {
            const c = h("button", { class: "exch-chip", type: "button" }, f === 1 ? "All" : `${f * 100}%`);
            c.addEventListener("click", () => {
              input.value = coinsInput(Math.floor(p.availableMicro * f));
              sync();
            });
            return c;
          }),
        );
        sync();
        const history = (p.bets ?? []).slice().reverse().slice(0, 6);
        append(
          body,
          h(
            "div",
            { class: "race" },
            canvas,
            h(
              "div",
              { class: "race-slip" },
              h("div", { class: "ml-label" }, `Race #${race % 1000}: pick one horse`),
              horses,
              mine ? h("p", { class: "ml-help" }, `Your bet: ${fmtCoins(mine.micro)} on #${mine.horse + 1} ${HORSES[mine.horse].name}`) : null,
              h("div", { class: "race-slip__lbl" }, h("span", { class: "ml-label" }, "Your bet"), h("span", { class: "race-slip__avail ml-num" }, `${fmtCoinNum(p.availableMicro)} $${GAME.ticker} unclaimed`)),
              h("div", { class: "ml-field ml-field--suf" }, input, h("span", { class: "ml-field__suf" }, `$${GAME.ticker}`)),
              chips,
              win,
              go,
              errLine(ctx, key),
              history.length ? h("div", { class: "ml-label race-hist__t" }, "Your last bets") : null,
              history.length
                ? h(
                    "dl",
                    { class: "ml-kv race-hist" },
                    ...history.flatMap((b) => [
                      h("dt", null, `#${b.race % 1000} · ${HORSES[b.horse].name}`),
                      h("dd", { class: b.paidMicro === undefined ? "" : b.paidMicro > 0 ? "ml-good" : "ml-dim" }, b.paidMicro === undefined ? `${fmtCoins(b.micro)} riding` : b.paidMicro > 0 ? `won ${fmtCoins(b.paidMicro)}` : `lost ${fmtCoins(b.micro)}`),
                    ]),
                  )
                : null,
            ),
          ),
        );
      },
    };
  },
};
