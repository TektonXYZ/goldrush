// The first-session tutorial: seven steps that set the whole mine up (claim, portal, computer, shoring, a
// crew, then a look at the gas tank, which comes with free starter gallons). Each step has a line of text, a world target (the waypoint beacon + the HUD's arrow) and the
// on-screen controls to point at while a menu is open (data-tut keys, most specific first). The step is
// stored server-side (POST /api/tutorial only moves forward) and also inferred from the player's state, so an
// interrupted tutorial resumes at the right place. After it, there's one goal left: be the #1 mine.
import * as THREE from "three";
import { DEPTH_DEFS, GAME, MACHINES, MICRO } from "../../shared/catalog";
import { TUTORIAL } from "../../shared/economy";
import { plotById } from "../../shared/plots";
import { TOWN } from "../../shared/town";
import type { PlayerView, PublicClaim } from "../../shared/types";

export interface Target {
  world: "surface" | "mine";
  pos: THREE.Vector3;
  label: string;
}

export interface TutorialView {
  /** 1-based step number shown to the player, out of `of` */
  n: number;
  of: number;
  text: string;
  /** where the waypoint and the HUD arrow point (null while a menu is the thing to use) */
  target: Target | null;
  /** data-tut keys of the controls to point at, most specific first */
  ui: string[] | null;
}

export const TUTORIAL_STEPS = 7;

/** The furthest step the player's state proves they've reached. */
export function inferStep(p: PlayerView): number {
  let s = p.tutorial;
  if (p.claim) s = Math.max(s, TUTORIAL.goToMine);
  const f = p.faces[1];
  if (f.some((x) => x.shored)) s = Math.max(s, TUTORIAL.buyCrew);
  if (f.some((x) => x.machine)) s = Math.max(s, TUTORIAL.fillGas);
  // anyone who has bought gas has clearly found Fuel & Power
  if (p.stats.gasBoughtMicroGal > 0 && f.some((x) => x.machine)) s = TUTORIAL.done;
  return s;
}

export function tutorialView(
  step: number,
  p: PlayerView,
  ctx: { inMine: boolean; computerOpen: boolean; landOfficeOpen: boolean; computer: THREE.Vector3 | null },
): TutorialView | null {
  const crew = MACHINES.pick_crew;
  const money = (c: number) => `$${(c / 100).toLocaleString("en-US")}`;
  const plot = p.claim ? plotById(p.claim.plotId) : undefined;
  const office: Target = { world: "surface", pos: v(TOWN.doors.landOffice), label: "LAND OFFICE" };
  const computer: Target | null = ctx.computer ? { world: "mine", pos: ctx.computer, label: "COMPUTER" } : null;
  const portal = (): Target | null => (plot ? { world: "surface", pos: v(plot.portal), label: (p.claim?.company ?? "YOUR MINE").toUpperCase() } : null);
  const view = (n: number, text: string, target: Target | null, ui: string[] | null = null): TutorialView => ({ n, of: TUTORIAL_STEPS, text, target, ui });
  // a step done at the computer: point at the computer until it's open, then at the button
  const atComputer = (n: number, text: string, ui: string[]) =>
    ctx.computerOpen ? view(n, text, null, ui) : view(n, ctx.inMine ? `${text}: sit down at your computer` : `${text}: head back into your mine`, ctx.inMine ? computer : portal());
  switch (step) {
    case TUTORIAL.arrive:
      return ctx.landOfficeOpen ? view(2, "Pick a plot, name your company and stake your claim", null, ["lo-step"]) : view(1, "Walk down Main Street to the Land Office", office);
    case TUTORIAL.landOffice:
      return ctx.landOfficeOpen ? view(2, "Pick a plot, name your company and stake your claim", null, ["lo-step"]) : view(2, "Go back into the Land Office and stake your claim", office);
    case TUTORIAL.goToMine:
      if (ctx.inMine) return view(4, "Sit down at your computer", computer);
      return view(3, `Walk up to your claim, No. ${plot?.id ?? "?"}, and step into the portal`, portal());
    case TUTORIAL.sitAtComputer:
      return ctx.inMine ? view(4, "Sit down at your computer", computer) : view(4, "Go back into your mine", portal());
    case TUTORIAL.buyShoring:
      return atComputer(5, `Shore up Face 1 on Level 1 (${money(DEPTH_DEFS[1].shoringCents)})`, ["shore-1-0", "tab-shoring", "app-shop"]);
    case TUTORIAL.buyCrew:
      return atComputer(6, `Install a ${crew.name} on Face 1 (${money(crew.priceCents)})`, ["install-pick_crew-1-0", "pick-pick_crew", "tab-machines", "app-shop"]);
    case TUTORIAL.fillGas:
      return atComputer(7, "Check the generator's tank in Fuel & Power (your claim came with free gas)", ["fill-gas", "app-gas"]);
    default:
      return null;
  }
}

/** Rank by gold mined, the same order as the server's leaderboard. */
export function rankOf(claims: PublicClaim[], plotId: number): { rank: number; of: number; next: PublicClaim | null; me: PublicClaim | null } {
  const sorted = [...claims].sort((a, b) => b.minedMicro - a.minedMicro || a.plotId - b.plotId);
  const i = sorted.findIndex((c) => c.plotId === plotId);
  return { rank: i + 1, of: sorted.length, next: i > 0 ? sorted[i - 1] : i === 0 ? sorted[1] ?? null : null, me: sorted[i] ?? null };
}

/** The one objective after the tutorial: two lines (the goal, then where you stand). */
export function goalText(claims: PublicClaim[], plotId: number): string {
  const r = rankOf(claims, plotId);
  const coins = (m: number) => `${Math.max(0, Math.round(m / MICRO)).toLocaleString("en-US")} $${GAME.ticker}`;
  const head = `Be the #1 mine in ${GAME.place}`;
  if (!r.me) return head;
  if (r.rank === 1) return r.next ? `${head}\nYou're #1 of ${r.of}: ${coins(r.me.minedMicro - r.next.minedMicro)} ahead of ${r.next.company}. Keep the gas flowing.` : `${head}\nYou're #1. Keep the gas flowing.`;
  const gap = (r.next?.minedMicro ?? 0) - r.me.minedMicro;
  if (r.next && gap < MICRO) return `${head}\nYou're #${r.rank} of ${r.of}, neck and neck with ${r.next.company} (#${r.rank - 1})`;
  return `${head}\nYou're #${r.rank} of ${r.of}: ${coins(gap)} behind ${r.next?.company ?? "the next mine"} (#${r.rank - 1})`;
}

function v(p: { x: number; y: number; z: number }) {
  return new THREE.Vector3(p.x, p.y, p.z);
}
