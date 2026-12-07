// Leaderboard: the top companies in the Gulch (rank, company, owner, level, deepest level, coins mined).
import { DEPTH_DEFS, GAME } from "../../../../shared/catalog";
import type { LeaderRow } from "../../../../shared/types";
import { goldLump } from "../../art";
import { append, btn, errMsg, h } from "../../dom";
import { fmtCoinShort } from "../../format";
import { icon } from "../../icons";
import type { AppCtx, AppDef } from "../ctx";
import { empty } from "../kit";

export const leaderboardApp: AppDef = {
  id: "leaderboard",
  title: "Leaderboard",
  short: "Leaderboard",
  icon: "trophy",
  tone: "#ffd23f",
  build(ctx: AppCtx) {
    let rows: LeaderRow[] | null = null;
    let error: string | null = null;
    let loading = false;
    let fetchedAt = 0;

    async function load(force = false) {
      if (loading || (!force && rows && Date.now() - fetchedAt < 30_000)) return;
      loading = true;
      error = null;
      ctx.rerender();
      try {
        rows = await ctx.deps.api.leaderboard();
        fetchedAt = Date.now();
      } catch (e) {
        error = errMsg(e);
      } finally {
        loading = false;
        ctx.rerender();
      }
    }
    void load();

    return {
      subtitle: () => (rows ? `Top ${rows.length} companies` : "Loading"),
      render(body) {
        const p = ctx.player();
        const refresh = btn("Refresh", { variant: "ghost", size: "sm", icon: icon("refresh"), onClick: () => void load(true), disabled: loading });
        const head = h(
          "div",
          { class: "lb-head" },
          h("div", null, h("div", { class: "ml-overline" }, GAME.place), h("h3", { class: "lb-title" }, "Top companies")),
          refresh,
        );
        let content: HTMLElement;
        if (error && !rows) {
          content = empty("wifiOff", "Couldn't load the leaderboard", error, btn("Try again", { variant: "outline", icon: icon("refresh"), onClick: () => void load(true) }));
        } else if (!rows) {
          content = h(
            "div",
            { class: "lb-table is-loading" },
            ...Array.from({ length: 8 }, () => h("div", { class: "lb-row lb-row--skel" }, h("i"), h("i"), h("i"), h("i"), h("i"), h("i"))),
          );
        } else if (!rows.length) {
          content = empty("trophy", "No one has mined anything yet", "Be the first company on the board.");
        } else {
          content = h(
            "div",
            { class: "lb-table", role: "table" },
            h("div", { class: "lb-row lb-row--head", role: "row" }, h("span", null, "#"), h("span", null, "Company"), h("span", null, "Owner"), h("span", null, "Level"), h("span", null, "Deepest"), h("span", { class: "lb-r" }, "Mined")),
            rows.map((r) => {
              const mine = !!p && (r.username === p.username || r.plotId === p.claim?.plotId);
              return h(
                "div",
                { class: `lb-row${mine ? " is-me" : ""}${r.rank <= 3 ? ` is-top is-top${r.rank}` : ""}`, role: "row" },
                h("span", { class: "lb-rank ml-num" }, r.rank <= 3 ? h("span", { class: "lb-medal" }, String(r.rank)) : String(r.rank)),
                h("span", { class: "lb-co" }, r.company, mine ? h("span", { class: "ml-chip ml-chip--gold" }, "You") : null),
                h("span", { class: "lb-owner" }, r.username),
                h("span", { class: "lb-lv ml-num" }, String(r.level)),
                h("span", { class: "lb-deep" }, h("span", { class: `ml-ore ml-ore--d${r.deepest}` }, goldLump(r.deepest), `L${r.deepest} · ×${DEPTH_DEFS[r.deepest]?.mult ?? 1}`)),
                h("span", { class: "lb-mined lb-r ml-num" }, fmtCoinShort(r.minedMicro)),
              );
            }),
          );
        }
        append(body, h("div", { class: "lb" }, head, content, error && rows ? h("div", { class: "ml-error" }, icon("warning"), h("span", null, error)) : null));
      },
    };
  },
};
