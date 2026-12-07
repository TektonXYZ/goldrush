// The coin exchange: $GLD balance, sell for cash, claim as real gold to your wallet (when claims are on),
// burn the gas coin back to the dev wallet, sell real gold from your wallet for cash (when sells are on),
// and lifetime stats.
import { GAME, MICRO } from "../../../../shared/catalog";
import type { PlayerView } from "../../../../shared/types";
import { append, btn, h, range, setText, syncRange } from "../../dom";
import { coinsInput, fmtCash, fmtCoinNum, fmtCoins, fmtGal, microToCents, parseCoins, shortAddr } from "../../format";
import { icon } from "../../icons";
import type { AppCtx, AppDef, Focus } from "../ctx";
import { actBtn, empty, errLine, tabs } from "../kit";

type Tab = "sell" | "claim" | "burn" | "deposit";

export const exchangeApp: AppDef = {
  id: "exchange",
  title: `$${GAME.ticker} Exchange`,
  short: "Exchange",
  icon: "exchange",
  tone: "#4cd27a",
  build(ctx: AppCtx, focus?: Focus) {
    let tab: Tab = (["sell", "claim", "burn", "deposit"].includes(focus?.tab ?? "") ? focus!.tab : "sell") as Tab;
    const amount: Record<"sell" | "claim" | "burn", string> = { sell: "", claim: "", burn: "" };
    let lastClaim: { micro: number; tx?: string; explorer?: string; pending?: boolean } | null = null;

    function amountForm(p: PlayerView, which: "sell" | "claim" | "burn", opts: { verb: string; variant: "primary" | "danger"; onGo: (micro: number) => void; youGet?: boolean }) {
      const avail = p.availableMicro;
      const input = h("input", { class: "ml-input ml-input--num", type: "text", inputmode: "decimal", placeholder: "0.00", autocomplete: "off", "aria-label": `Amount of $${GAME.ticker}`, data: { fk: `amt:${which}` } });
      input.value = amount[which];
      const maxB = btn("Max", { size: "sm", variant: "outline", onClick: () => setMicro(avail) });
      const slider = range({ min: 0, max: Math.max(1, avail), step: 1, value: 0, label: "Amount", focusKey: `rng:${which}`, onInput: (v) => setMicro(Math.round(v), true) });
      const chips = h(
        "div",
        { class: "exch-chips" },
        [0.25, 0.5, 0.75, 1].map((f) => {
          const b = h("button", { class: "exch-chip", type: "button" }, f === 1 ? "All" : `${f * 100}%`);
          b.addEventListener("click", () => setMicro(Math.floor(avail * f)));
          return b;
        }),
      );
      const getV = h("div", { class: "exch-get__v ml-num" });
      const hint = h("div", { class: "ml-help" });
      const key = `ex:${which}`;
      const go = actBtn(ctx, key, opts.verb, () => {
        const micro = parseCoins(input.value);
        if (micro && micro <= avail) opts.onGo(micro);
      }, { variant: opts.variant, size: "lg", block: true, icon: icon(which === "sell" ? "cash" : which === "claim" ? "claim" : "fire") });
      const labelSpan = go.querySelector(".ml-btn__label");

      function refresh(fromSlider = false) {
        const micro = parseCoins(input.value) ?? 0;
        const over = micro > avail;
        input.classList.toggle("is-invalid", over);
        hint.classList.toggle("is-error", over);
        hint.textContent = over ? `You have ${fmtCoins(avail)} available` : `${fmtCoins(avail)} available`;
        if (!fromSlider) {
          slider.value = String(Math.min(avail, micro));
          syncRange(slider);
        }
        setText(getV, fmtCash(microToCents(Math.min(micro, avail), ctx.coinSellCents())));
        const ok = micro > 0 && !over && ctx.state(key) === "idle";
        if (ctx.state(key) === "idle") {
          go.disabled = !ok || ctx.anyPending();
          if (labelSpan) labelSpan.textContent = micro > 0 && !over ? `${opts.verb} ${fmtCoinNum(micro)} $${GAME.ticker}` : opts.verb;
        }
      }
      function setMicro(micro: number, fromSlider = false) {
        amount[which] = micro > 0 ? coinsInput(micro) : "";
        input.value = amount[which];
        refresh(fromSlider);
      }
      input.addEventListener("input", () => {
        amount[which] = input.value;
        refresh();
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") go.click();
      });
      refresh();
      return h(
        "div",
        { class: "exch-form" },
        h("label", { class: "ml-label exch-form__lbl" }, "Amount"),
        h("div", { class: "exch-amt" }, h("div", { class: "ml-field ml-field--suf" }, input, h("span", { class: "ml-field__suf" }, `$${GAME.ticker}`)), maxB),
        slider,
        chips,
        hint,
        opts.youGet ? h("div", { class: "exch-get" }, h("span", { class: "ml-label" }, "You get"), getV, h("span", { class: "exch-get__rate ml-num" }, `at ${fmtCash(ctx.coinSellCents())} per $${GAME.ticker}`)) : null,
        go,
        errLine(ctx, key),
      );
    }

    function sellPane(p: PlayerView) {
      return h(
        "div",
        { class: "exch-pane" },
        h("p", { class: "mos-lead" }, `The Gulch exchange buys $${GAME.ticker} for cash at a fixed ${fmtCash(ctx.coinSellCents())} each. Cash buys machines, shoring, lighting and deeper levels.`),
        amountForm(p, "sell", {
          verb: "Sell",
          variant: "primary",
          youGet: true,
          onGo: (micro) => void ctx.run("ex:sell", () => ctx.deps.api.exchange("sell", micro), { ok: `Sold ${fmtCoins(micro)}`, okBody: `+${fmtCash(microToCents(micro, ctx.coinSellCents()))} cash` }).then(() => {
            if (ctx.state("ex:sell") === "done") amount.sell = "";
          }),
        }),
      );
    }

    function claimPane(p: PlayerView) {
      const c = ctx.config();
      if (!c?.claimsEnabled) {
        return h(
          "div",
          { class: "exch-pane" },
          h(
            "div",
            { class: "exch-soon" },
            h("div", { class: "exch-soon__ic" }, icon("lock")),
            h("div", { class: "exch-soon__t" }, "Claims are paused"),
            h("p", null, `Claiming real gold to your wallet is switched off for the moment. Everything your machines mine stays safe in your mine's ledger, ready to claim when it's back on. You can still sell it for cash.`),
            btn("Claim to wallet", { variant: "primary", disabled: true, icon: icon("claim") }),
          ),
        );
      }
      const result = lastClaim
        ? h(
            "div",
            { class: "ml-success exch-result" },
            icon("check"),
            h(
              "div",
              null,
              h("b", null, lastClaim.pending ? `Sending ${fmtCoins(lastClaim.micro)}…` : `Sent ${fmtCoins(lastClaim.micro)} to ${shortAddr(p.wallet)}`),
              lastClaim.tx
                ? h("div", { class: "exch-result__tx ml-num" }, "tx ", lastClaim.explorer ? h("a", { href: lastClaim.explorer, target: "_blank", rel: "noopener noreferrer" }, shortAddr(lastClaim.tx, 8, 8), icon("external")) : shortAddr(lastClaim.tx, 8, 8))
                : null,
            ),
          )
        : null;
      return h(
        "div",
        { class: "exch-pane" },
        h("p", { class: "mos-lead" }, `Claiming sends real $${GAME.ticker} from the dev wallet to the wallet you signed in with.`),
        h(
          "div",
          { class: "exch-dest" },
          h("span", { class: "ml-label" }, "Destination"),
          h("span", { class: "exch-dest__addr ml-num", "data-tip": p.wallet }, shortAddr(p.wallet, 6, 6)),
          btn(null, { variant: "ghost", size: "sm", icon: icon("copy"), title: "Copy address", onClick: () => void navigator.clipboard?.writeText(p.wallet).then(() => ctx.notify("info", "Address copied")) }),
          c.cluster && c.cluster !== "mainnet" ? h("span", { class: "ml-chip ml-chip--warn" }, c.cluster) : null,
        ),
        amountForm(p, "claim", {
          verb: "Claim",
          variant: "primary",
          onGo: (micro) =>
            void ctx.run("ex:claim", async () => {
              const r = await ctx.deps.api.exchange("claim", micro);
              lastClaim = { micro, tx: r?.tx, explorer: r?.explorer, pending: r?.pending };
              amount.claim = "";
              return r;
            }, { ok: `Claimed ${fmtCoins(micro)}`, okBody: "On its way to your wallet" }),
        }),
        result,
      );
    }

    // A transfer from the player's own wallet to the dev wallet, signed in their wallet (like a gas top-up).
    const sendAmt: Record<"burn" | "deposit", string> = { burn: "", deposit: "" };
    function walletSend(which: "burn" | "deposit", o: { symbol: string; lead: string; verb: string; enabled: string | null; preview: (v: number) => string; danger?: boolean; confirm?: (v: number) => { title: string; body: string } }) {
      const key = `ex:${which}`;
      const input = h("input", { class: "ml-input ml-input--num", type: "text", inputmode: "decimal", placeholder: "0", autocomplete: "off", "aria-label": `Amount of ${o.symbol}`, data: { fk: `send:${which}` } });
      input.value = sendAmt[which];
      // the coin symbol sits inside the field like the Sell tab's "$GLD"; pad the digits past it
      input.style.paddingRight = `max(4.2rem, ${(o.symbol.length * 0.56 + 1.75).toFixed(2)}rem)`;
      // the preview line only shows once there's an amount (it used to be an empty green box)
      const out = h("div", { class: `exch-get exch-get--line${o.danger ? " exch-get--plain" : ""} ml-num`, hidden: true }, "");
      const amt = () => Number(sendAmt[which].replace(/[,\s]/g, ""));
      const go = actBtn(ctx, key, o.verb, async () => {
        const v = amt();
        if (!(v > 0)) return;
        if (o.confirm) {
          const c = o.confirm(v);
          if (!(await ctx.dialogs.confirm({ title: c.title, body: c.body, ok: o.verb, danger: !!o.danger, icon: o.danger ? "fire" : "wallet" }))) return;
        }
        void ctx.run(key, async () => {
          const r = await ctx.deps.api.topUpGas(v, which === "burn" ? "burn" : "sell");
          if (r.micro === null) ctx.notify("info", "Still confirming", "Solana hasn't confirmed it yet. It'll be credited when it lands: check back in a minute.");
          else sendAmt[which] = "";
          return r;
        });
      }, { variant: o.danger ? "danger" : "primary", size: "lg", block: true, icon: icon("wallet"), reason: o.enabled });
      const sync = () => {
        sendAmt[which] = input.value;
        const v = amt();
        setText(out, v > 0 ? o.preview(v) : "");
        out.hidden = !(v > 0);
        if (ctx.state(key) === "idle" && !o.enabled) go.disabled = !(v > 0) || ctx.anyPending();
      };
      input.addEventListener("input", sync);
      sync();
      return h(
        "div",
        { class: "exch-pane" },
        h("p", { class: "mos-lead" }, o.lead),
        h(
          "div",
          { class: "exch-form" },
          h("label", { class: "ml-label exch-form__lbl" }, `${o.symbol} from your wallet`),
          h("div", { class: "exch-amt" }, h("div", { class: "ml-field ml-field--suf" }, input, h("span", { class: "ml-field__suf" }, o.symbol))),
          out,
          go,
          errLine(ctx, key),
        ),
      );
    }

    function burnPane() {
      const g = ctx.config()?.gas;
      const sym = `$${g?.symbol ?? "TEST"}`;
      return walletSend("burn", {
        symbol: sym,
        lead: `Send ${sym} from your wallet back to the ${GAME.name} dev wallet. It's a burn: you don't get anything back for it.`,
        verb: `Burn ${sym}`,
        danger: true,
        enabled: g?.topupEnabled ? null : "The gas coin hasn't launched yet",
        preview: (v) => `${v.toLocaleString("en-US")} ${sym} → dev wallet`,
        confirm: (v) => ({ title: `Burn ${v.toLocaleString("en-US")} ${sym}?`, body: `Your wallet sends it to the ${GAME.name} dev wallet. You won't get cash, gold or gas for it, and it can't be undone.` }),
      });
    }

    function depositPane() {
      const c = ctx.config();
      const sym = c?.pair.symbol ?? "GLDx";
      const per = c?.pair.tokensPerCoin ?? 0;
      const cashFor = (v: number) => (per > 0 ? Math.floor((v / per) * ctx.coinSellCents()) : 0);
      return walletSend("deposit", {
        symbol: sym,
        lead: `Sell real ${sym} for in-game cash to keep buying upgrades. Your wallet sends it to the ${GAME.name} dev wallet and the cash lands in your mine.`,
        verb: `Sell ${sym}`,
        enabled: c?.depositsEnabled ? null : "Selling real gold isn't switched on right now",
        preview: (v) => `You get ${fmtCash(cashFor(v))} cash  ·  1 ${sym} = ${fmtCash(cashFor(1))}`,
        confirm: (v) => ({ title: `Sell ${v} ${sym}?`, body: `Your wallet sends ${v} ${sym} to the dev wallet and you get ${fmtCash(cashFor(v))} in-game cash.` }),
      });
    }

    return {
      subtitle: () => ({ sell: "Sell", claim: "Claim to wallet", burn: `Burn $${ctx.config()?.gas.symbol ?? "TEST"}`, deposit: "Sell real gold" })[tab],
      render(body) {
        const p = ctx.player();
        if (!p) {
          body.appendChild(empty("user", "Not signed in"));
          return;
        }
        const c = ctx.config();
        if (tab === "deposit" && !c?.depositsEnabled) tab = "sell";
        const s = p.stats;
        const value = microToCents(p.availableMicro, ctx.coinSellCents());
        const wallet = h(
          "div",
          { class: "exch-wallet" },
          h("div", { class: "ml-label" }, "Balance"),
          h("div", { class: "exch-wallet__big ml-num" }, fmtCoinNum(p.coins), h("span", null, `$${GAME.ticker}`)),
          h(
            "dl",
            { class: "ml-kv exch-wallet__kv" },
            h("dt", null, "Available"),
            h("dd", { class: "ml-good" }, fmtCoinNum(p.availableMicro)),
            h("dt", null, "Cash value"),
            h("dd", null, fmtCash(value)),
          ),
          h("div", { class: "exch-wallet__rate ml-num" }, `1 $${GAME.ticker} = ${fmtCash(ctx.coinSellCents())}`, c?.pair ? ` · claims as ${c.pair.tokensPerCoin} ${c.pair.symbol}` : ""),
          h("div", { class: "ml-label exch-wallet__lt" }, "Lifetime"),
          h(
            "dl",
            { class: "ml-kv exch-wallet__kv exch-wallet__kv--sm" },
            h("dt", null, "Mined"), h("dd", null, fmtCoinNum(s.minedMicro)),
            h("dt", null, "Sold"), h("dd", null, fmtCoinNum(s.soldMicro)),
            h("dt", null, "Claimed"), h("dd", null, fmtCoinNum(s.claimedMicro)),
            h("dt", null, "Burned"), h("dd", null, fmtCoinNum(s.burnedMicro)),
            h("dt", null, "Deposited"), h("dd", null, fmtCoinNum(s.depositedMicro)),
            h("dt", null, "Gas bought"), h("dd", null, `${fmtGal(s.gasBoughtMicroGal)} gal`),
          ),
        );
        const pane = tab === "sell" ? sellPane(p) : tab === "claim" ? claimPane(p) : tab === "burn" ? burnPane() : depositPane();
        append(
          body,
          h(
            "div",
            { class: "exch" },
            wallet,
            h(
              "div",
              { class: "exch-act" },
              tabs<Tab>(
                [
                  { id: "sell", label: "Sell", icon: "cash" },
                  { id: "claim", label: "Claim", icon: "claim" },
                  { id: "burn", label: `Burn $${c?.gas.symbol ?? "TEST"}`, icon: "fire" },
                  { id: "deposit", label: "Sell gold", icon: "deposit", hidden: !c?.depositsEnabled },
                ],
                tab,
                (t) => {
                  tab = t;
                  ctx.rerender();
                },
              ),
              pane,
            ),
          ),
        );
        void MICRO;
      },
    };
  },
};
