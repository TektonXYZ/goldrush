// The rules engine: mining, gas, levels, purchases and the exchange. Pure functions over a PlayerState, no
// I/O, no clock of its own (callers pass `now`), so the server runs them authoritatively and the browser can
// run the exact same math to predict countdowns between server syncs.
//
// Only machines mine. A new miner's tutorial spends their $1,000 on a claim, one shored face and a crew;
// after that the mine runs itself as long as the generator has gas, and the money goes into more machines
// and deeper levels (buy a level, then unlock it) on the way to the top of the leaderboard.
//
// Gas: the generator's tank holds 100 gallons. Every machine (and the lights) burns gallons per hour while
// it runs; the mine digs only while the tank has gas. Gallons are bought with the gas token (topped up from
// the player's wallet), never with gold or cash. Everything mined is the player's.
import {
  CLAIM_PRICE, COIN_SELL_CENTS, COMPANY_RE, CYCLE_MS, DEPTHS, DEPTH_DEFS, FACES_PER_DEPTH, GAME, LIGHTING,
  MACHINES, MACHINE_RESALE, MAX_LIGHTING, MICRO, STARTER_GALLONS, START_CASH, TANK_MAX_MICRO, USERNAME_RE, machineMisfit, yieldAt,
  type Depth, type MachineId,
} from "./catalog";
import { HORSE_COUNT, RACE_MIN_BET_MICRO, RACE_PAYOUT, raceFinished } from "./race";
import type { Faces, MineView, PlayerState, PlayerView, RaceBet } from "./types";

export class RuleError extends Error {
  constructor(message: string, public code = "rule") {
    super(message);
  }
}

/** Tutorial steps (POST /api/tutorial only ever moves forward). The last one (fillGas): look at the gas in Fuel & Power. */
export const TUTORIAL = {
  arrive: 0,
  landOffice: 1,
  goToMine: 2,
  sitAtComputer: 3,
  buyShoring: 4,
  buyCrew: 5,
  fillGas: 6,
  done: 100,
} as const;

const emptyFaces = (): Faces => ({
  1: Array.from({ length: FACES_PER_DEPTH }, () => ({ shored: false, machine: null, progressMs: 0 })),
  2: Array.from({ length: FACES_PER_DEPTH }, () => ({ shored: false, machine: null, progressMs: 0 })),
  3: Array.from({ length: FACES_PER_DEPTH }, () => ({ shored: false, machine: null, progressMs: 0 })),
  4: Array.from({ length: FACES_PER_DEPTH }, () => ({ shored: false, machine: null, progressMs: 0 })),
});

export function newPlayer(wallet: string, username: string, now: number): PlayerState {
  if (!USERNAME_RE.test(username)) throw new RuleError("Usernames are 3-16 letters, numbers or _", "username");
  return {
    v: 1,
    wallet,
    username,
    createdAt: now,
    cash: START_CASH,
    coins: 0,
    claim: null,
    depthsBought: [],
    depthsOpen: [],
    faces: emptyFaces(),
    lighting: 0,
    gas: { microGal: 0, tokens: 0 },
    settledAt: now,
    stats: { ...emptyStats() },
    tutorial: TUTORIAL.arrive,
    visitPolicy: "ask",
    lastSeen: now,
  };
}

const emptyStats = (): PlayerState["stats"] => ({
  minedMicro: 0, soldMicro: 0, claimedMicro: 0, burnedMicro: 0, depositedMicro: 0,
  gasBoughtMicroGal: 0, gasBurnedMicroGal: 0, gasToppedUpMicro: 0, gasSpentMicro: 0,
});

/** the old 8-hour tank (a paid gas bill kept the generator running this long) */
const LEGACY_TANK_MS = 8 * 3600_000;

/**
 * Bring a save from an older version up to date, in place. Back then every level you'd blasted open was
 * simply yours, so those count as bought. Hand mining and play-time XP are gone: their fields are dropped.
 * The old gas (a bill in coins + an 8-hour tank) becomes gallons: the hours left in the old tank at the mine's
 * burn rate, at least the starter gallons for a claim, at most a full tank. An unpaid old bill is forgiven.
 */
export function upgradeState<S extends PlayerState>(s: S): S {
  if (!Array.isArray(s.depthsBought)) s.depthsBought = s.claim ? ([...new Set<Depth>([1, ...s.depthsOpen])].sort() as Depth[]) : [];
  const legacy = s as unknown as Record<string, unknown>;
  for (const k of ["xpSec", "tools", "hand", "lastActiveBeat"]) delete legacy[k];
  if (s.stats) delete (s.stats as unknown as Record<string, unknown>).handCents;
  const g = s.gas as unknown as Record<string, unknown> | undefined;
  if (!g || typeof g.microGal !== "number") {
    const lastPaidAt = typeof g?.lastPaidAt === "number" ? g.lastPaidAt : null;
    const leftMs = lastPaidAt === null ? 0 : Math.max(0, lastPaidAt + LEGACY_TANK_MS - s.settledAt);
    const fromTank = Math.floor((burnRate(s) * leftMs) / 3600_000);
    const floor = s.claim ? STARTER_GALLONS * MICRO : 0;
    s.gas = { microGal: Math.min(TANK_MAX_MICRO, Math.max(fromTank, floor)), tokens: 0 };
  }
  if (s.stats && typeof s.stats.gasBoughtMicroGal !== "number") {
    const st = s.stats as unknown as Record<string, unknown>;
    delete st.gasPaidMicro;
    s.stats = { ...emptyStats(), ...s.stats };
  }
  return s;
}

// ------------------------------------------------------------------ levels

/** Your level: the deepest level you've bought (1 to 4). It's also the best machine tier you can buy. */
export function levelOf(s: Pick<PlayerState, "depthsBought">): number {
  return s.depthsBought.length ? Math.max(...s.depthsBought) : 1;
}

/** The next purchase on the way down (buy Level N, then unlock it), or null once Level 4 is open. */
export function nextLevelStep(s: Pick<PlayerState, "depthsBought" | "depthsOpen">): { depth: Depth; step: "buy" | "unlock"; cents: number } | null {
  for (const d of DEPTHS) {
    if (d === 1) continue;
    if (!s.depthsBought.includes(d)) return { depth: d, step: "buy", cents: DEPTH_DEFS[d].buyCents };
    if (!s.depthsOpen.includes(d)) return { depth: d, step: "unlock", cents: DEPTH_DEFS[d].unlockCents };
  }
  return null;
}

/** A heartbeat: the player is online (their claim shows as online on the surface). */
export function touch(s: PlayerState, now: number) {
  s.lastSeen = now;
}

// ------------------------------------------------------------------ gas

/** micro-gallons per hour the mine burns while it runs: every installed machine plus the lights */
export function burnRate(s: Pick<PlayerState, "faces" | "lighting">): number {
  let gph = LIGHTING[s.lighting ?? 0]?.gasPerHour ?? 0;
  for (const d of DEPTHS) for (const f of s.faces[d]) if (f.machine) gph += MACHINES[f.machine].gasPerHour;
  return Math.round(gph * MICRO);
}

/** ms the tank lasts at `rate` micro-gallons/hour (Infinity when nothing burns) */
function tankMs(microGal: number, rate: number): number {
  if (microGal <= 0) return 0;
  return rate > 0 ? Math.ceil((microGal * 3600_000) / rate) : Infinity;
}

/** when the tank runs dry, as of the last settle (null = nothing is burning, or it's already empty) */
export function emptyAt(s: Pick<PlayerState, "gas" | "faces" | "lighting" | "settledAt">): number | null {
  const rate = burnRate(s);
  if (rate <= 0 || s.gas.microGal <= 0) return null;
  return s.settledAt + tankMs(s.gas.microGal, rate);
}

/** the generator has gas (call settle() first) */
export function isPowered(s: Pick<PlayerState, "gas">): boolean {
  return s.gas.microGal > 0;
}

/**
 * The browser's guess at the tank between server syncs: the view's gallons burned down at its rate since
 * `serverNow`. `leftMs` = time until it runs dry (null = nothing is burning).
 */
export function gasNow(p: Pick<PlayerView, "gas" | "serverNow">, now: number): { microGal: number; powered: boolean; leftMs: number | null } {
  const g = p.gas;
  const dt = Math.max(0, now - p.serverNow);
  const microGal = Math.max(0, g.microGal - Math.floor((g.burnMicroGalPerHour * dt) / 3600_000));
  const powered = g.emptyAt === null ? g.microGal > 0 : now < g.emptyAt;
  return { microGal: powered ? microGal : 0, powered, leftMs: g.emptyAt === null ? null : Math.max(0, g.emptyAt - now) };
}

/** micro gas-tokens that `microGal` costs at `tokensPerGallon` (rounded up: never sell gas for less) */
export function gasCostMicro(microGal: number, tokensPerGallon: number): number {
  const priceMicro = BigInt(Math.round(tokensPerGallon * MICRO)); // micro-tokens per gallon
  const top = BigInt(microGal) * priceMicro;
  const m = BigInt(MICRO);
  return Number((top + m - 1n) / m);
}

/** the most micro-gallons `tokens` micro gas-tokens buy (rounded down) */
export function gallonsFor(tokens: number, tokensPerGallon: number): number {
  const priceMicro = BigInt(Math.round(tokensPerGallon * MICRO));
  if (priceMicro <= 0n) return Number.MAX_SAFE_INTEGER;
  return Number((BigInt(tokens) * BigInt(MICRO)) / priceMicro);
}

/**
 * Buy gas with topped-up gas tokens: `gallons` whole gallons, or `fill` to top the tank off. Never more than the
 * tank holds. Filling with too few tokens buys what they can; an exact amount needs the tokens for all of it.
 */
export function buyGas(s: PlayerState, req: { gallons?: number; fill?: boolean }, tokensPerGallon: number): { microGal: number; spentMicro: number } {
  if (!s.claim) throw new RuleError("Buy a claim first", "no_claim");
  if (!(tokensPerGallon > 0)) throw new RuleError("Gas isn't on sale right now", "gas_price");
  const space = TANK_MAX_MICRO - s.gas.microGal;
  if (space <= 0) throw new RuleError("Your tank is already full", "tank_full");
  let want: number;
  if (req.fill) want = Math.min(space, gallonsFor(s.gas.tokens, tokensPerGallon));
  else {
    const n = req.gallons;
    if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) throw new RuleError("Pick how many gallons", "amount");
    want = Math.min(space, n * MICRO);
    const cost = gasCostMicro(want, tokensPerGallon);
    if (cost > s.gas.tokens) throw new RuleError("Not enough gas tokens: top up from your wallet first", "gas_tokens");
  }
  if (want <= 0) throw new RuleError("Not enough gas tokens: top up from your wallet first", "gas_tokens");
  const spent = Math.min(s.gas.tokens, gasCostMicro(want, tokensPerGallon));
  s.gas.tokens -= spent;
  s.gas.microGal += want;
  s.stats.gasBoughtMicroGal += want;
  s.stats.gasSpentMicro += spent;
  return { microGal: want, spentMicro: spent };
}

/** gas tokens that arrived from the player's wallet (a verified top-up) */
export function creditGasTokens(s: PlayerState, micro: number) {
  if (!Number.isSafeInteger(micro) || micro <= 0) throw new RuleError("Nothing to credit", "amount");
  s.gas.tokens += micro;
  s.stats.gasToppedUpMicro += micro;
}

// ------------------------------------------------------------------ mining

/** gross micro-coins per cycle across every machine, each times its level's richness */
export function ratePerCycle(faces: Faces): number {
  let r = 0;
  for (const d of DEPTHS) for (const f of faces[d]) if (f.machine) r += yieldAt(f.machine, d);
  return r;
}

/**
 * Bring machine output and the gas tank up to `now`. Everything burns gas at its hourly rate; machines only
 * make progress while the tank has gas, and the moment it runs dry everything stops. Progress into a
 * half-finished cycle is kept across outages.
 */
// ------------------------------------------------------------------ events (admin: "everything mined ×N")

export interface MiningEvent {
  name: string;
  /** what every machine's output is multiplied by while the event runs (e.g. 2 = double gold) */
  mult: number;
  from: number;
  until: number;
}

/** The event in force. The server sets it from the live settings on every request (server/settings.ts). */
let miningEvent: MiningEvent | null = null;
export function setMiningEvent(e: MiningEvent | null) {
  miningEvent = e;
}
export const activeEvent = (now: number): MiningEvent | null => (miningEvent && now >= miningEvent.from && now < miningEvent.until ? miningEvent : null);

/**
 * Bring machine output up to `now`. Machines only work while the tank has gas; progress into a half-finished
 * cycle is kept across outages. A running event multiplies what's mined: the window is cut at the event's start
 * and end so only the time inside it pays the multiplier.
 */
export function settle(s: PlayerState, now: number): { minedMicro: number } {
  if (now <= s.settledAt) return { minedMicro: 0 };
  const e = miningEvent;
  if (!e || e.until <= s.settledAt || e.from >= now) return settleSpan(s, now, 1);
  let mined = 0;
  for (const [to, mult] of [[e.from, 1], [e.until, e.mult], [now, 1]] as const) {
    const end = Math.min(to, now);
    if (end > s.settledAt) mined += settleSpan(s, end, mult).minedMicro;
  }
  return { minedMicro: mined };
}

function settleSpan(s: PlayerState, now: number, mult: number): { minedMicro: number } {
  if (now <= s.settledAt) return { minedMicro: 0 };
  const window = now - s.settledAt;
  const rate = burnRate(s);
  const lasts = tankMs(s.gas.microGal, rate);
  const poweredMs = s.gas.microGal > 0 ? Math.min(window, lasts) : 0;
  if (rate > 0 && poweredMs > 0) {
    const burned = poweredMs >= lasts ? s.gas.microGal : Math.min(s.gas.microGal, Math.floor((rate * poweredMs) / 3600_000));
    s.gas.microGal -= burned;
    s.stats.gasBurnedMicroGal += burned;
  }
  let mined = 0;
  if (poweredMs > 0) {
    for (const d of DEPTHS) {
      for (const f of s.faces[d]) {
        if (!f.machine) continue;
        const total = f.progressMs + poweredMs;
        const k = Math.floor(total / CYCLE_MS);
        f.progressMs = total - k * CYCLE_MS;
        if (k > 0) mined += mult === 1 ? k * yieldAt(f.machine, d) : Math.floor(k * yieldAt(f.machine, d) * mult);
      }
    }
  }
  if (mined > 0) {
    s.coins += mined;
    s.stats.minedMicro += mined;
  }
  s.settledAt = now;
  return { minedMicro: mined };
}

/** gold that can be sold / burned / claimed: all of it (gas is paid in the gas token) */
export function availableMicro(s: PlayerState): number {
  return Math.max(0, s.coins);
}

export function deepest(s: Pick<PlayerState, "depthsOpen">): Depth {
  return (s.depthsOpen.length ? Math.max(...s.depthsOpen) : 1) as Depth;
}

export function machineCount(faces: Faces): number {
  let n = 0;
  for (const d of DEPTHS) for (const f of faces[d]) if (f.machine) n++;
  return n;
}

/** Call after settle(). */
export function view(s: PlayerState, now: number): PlayerView {
  return {
    wallet: s.wallet,
    username: s.username,
    cash: s.cash,
    coins: s.coins,
    availableMicro: availableMicro(s),
    level: levelOf(s),
    claim: s.claim,
    depthsBought: [...s.depthsBought],
    depthsOpen: [...s.depthsOpen],
    faces: structuredClone(s.faces),
    lighting: s.lighting ?? 0,
    gas: { microGal: s.gas.microGal, burnMicroGalPerHour: burnRate(s), emptyAt: emptyAt(s), powered: isPowered(s), tokens: s.gas.tokens },
    ratePerCycleMicro: ratePerCycle(s.faces),
    stats: { ...s.stats },
    tutorial: s.tutorial,
    visitPolicy: s.visitPolicy,
    settledAt: s.settledAt,
    event: activeEvent(now),
    bets: (s.bets ?? []).slice(-10).map((b) => ({ ...b })),
    duel: s.duel ?? null,
    serverNow: now,
  };
}

export function mineView(s: PlayerState, now: number): MineView {
  if (!s.claim) throw new RuleError("No mine here yet", "no_claim");
  return {
    owner: { wallet: s.wallet, username: s.username, company: s.claim.company, level: levelOf(s), plotId: s.claim.plotId },
    depthsOpen: [...s.depthsOpen],
    faces: structuredClone(s.faces),
    powered: isPowered(s),
    emptyAt: emptyAt(s),
    lighting: s.lighting ?? 0,
    serverNow: now,
  };
}

// ------------------------------------------------------------------ purchases (call settle() first)

function spend(s: PlayerState, cents: number) {
  if (s.cash < cents) throw new RuleError(`You need $${(cents / 100).toLocaleString("en-US")} cash`, "cash");
  s.cash -= cents;
}

function face(s: PlayerState, depth: Depth, i: number) {
  if (!s.claim) throw new RuleError("Buy a claim first", "no_claim");
  if (!DEPTHS.includes(depth)) throw new RuleError("No such level", "bad_depth");
  if (!s.depthsOpen.includes(depth)) throw new RuleError(`Unlock Level ${depth} first`, "closed");
  if (!Number.isInteger(i) || i < 0 || i >= FACES_PER_DEPTH) throw new RuleError("No such work face", "bad_face");
  return s.faces[depth][i];
}

/**
 * `plotFree` is checked by the server against the claims index before calling this. The claim comes with
 * `starterMicroGal` of gas in the tank (the admin's starter gallons).
 */
export function claimLand(s: PlayerState, plotId: number, company: string, now: number, starterMicroGal = STARTER_GALLONS * MICRO) {
  if (s.claim) throw new RuleError("You already own a claim", "has_claim");
  const name = company.trim().replace(/\s+/g, " ");
  if (!COMPANY_RE.test(name)) throw new RuleError("Company names are 3-24 letters, numbers, spaces or & ' . -", "company");
  spend(s, CLAIM_PRICE);
  s.claim = { plotId, company: name, boughtAt: now };
  s.depthsBought = [1];
  s.depthsOpen = [1];
  s.settledAt = Math.max(s.settledAt, now);
  s.gas.microGal = Math.min(TANK_MAX_MICRO, s.gas.microGal + Math.max(0, Math.floor(starterMicroGal)));
}

export function buyShoring(s: PlayerState, depth: Depth, i: number) {
  const f = face(s, depth, i);
  if (f.shored) throw new RuleError("That face is already shored", "shored");
  spend(s, DEPTH_DEFS[depth].shoringCents);
  f.shored = true;
}

/** Returns the refund if an older machine on the face was sold back to make room. */
export function buyMachine(s: PlayerState, id: MachineId, depth: Depth, i: number): number {
  const def = MACHINES[id];
  if (!def) throw new RuleError("No such machine", "bad_machine");
  const f = face(s, depth, i);
  if (!f.shored) throw new RuleError("Shore the face before installing a machine", "unshored");
  const misfit = machineMisfit(id, depth);
  if (misfit) throw new RuleError(misfit, "wrong_depth");
  if (f.machine === id) throw new RuleError("That machine is already installed there", "same");
  if (def.tier > levelOf(s)) throw new RuleError(`Buy Level ${def.tier} to unlock the ${def.name}`, "level");
  const refund = f.machine ? Math.floor(MACHINES[f.machine].priceCents * MACHINE_RESALE) : 0;
  if (s.cash + refund < def.priceCents) throw new RuleError(`You need $${((def.priceCents - refund) / 100).toLocaleString("en-US")} cash`, "cash");
  s.cash += refund;
  s.cash -= def.priceCents;
  f.machine = id;
  f.progressMs = 0;
  return refund;
}

export function sellMachine(s: PlayerState, depth: Depth, i: number): number {
  const f = face(s, depth, i);
  if (!f.machine) throw new RuleError("Nothing installed there", "empty");
  const refund = Math.floor(MACHINES[f.machine].priceCents * MACHINE_RESALE);
  s.cash += refund;
  f.machine = null;
  f.progressMs = 0;
  return refund;
}

/** Lighting tiers are bought in order: tier must be the next one up. */
export function buyLighting(s: PlayerState, tier: number) {
  if (!s.claim) throw new RuleError("Buy a claim first", "no_claim");
  const cur = s.lighting ?? 0;
  if (!Number.isInteger(tier) || tier < 1 || tier > MAX_LIGHTING) throw new RuleError("No such lighting", "bad_lighting");
  if (tier <= cur) throw new RuleError("That lighting is already installed", "owned");
  if (tier > cur + 1) throw new RuleError(`Install ${LIGHTING[cur + 1].name} first`, "order");
  spend(s, LIGHTING[tier].priceCents);
  s.lighting = tier;
}

/** Buy a level's mining rights: unlocks its tier of machines. Levels go in order, each once the one above is open. */
export function buyLevel(s: PlayerState, depth: Depth) {
  if (!s.claim) throw new RuleError("Buy a claim first", "no_claim");
  const d = DEPTH_DEFS[depth];
  if (!d || depth === 1) throw new RuleError("Level 1 comes with your claim", "bad_depth");
  if (s.depthsBought.includes(depth)) throw new RuleError(`You already own Level ${depth}`, "owned");
  const above = (depth - 1) as Depth;
  if (!s.depthsOpen.includes(above)) throw new RuleError(`Unlock Level ${above} first`, "order");
  spend(s, d.buyCents);
  s.depthsBought.push(depth);
  s.depthsBought.sort();
}

/** Unlock a level you bought: blast the shaft open so its work faces can be shored and filled. */
export function excavate(s: PlayerState, depth: Depth) {
  if (!s.claim) throw new RuleError("Buy a claim first", "no_claim");
  const d = DEPTH_DEFS[depth];
  if (!d || depth === 1) throw new RuleError("Nothing to unlock", "bad_depth");
  if (s.depthsOpen.includes(depth)) throw new RuleError(`Level ${depth} is already open`, "open");
  if (!s.depthsBought.includes(depth)) throw new RuleError(`Buy Level ${depth} first`, "not_bought");
  if (!s.depthsOpen.includes((depth - 1) as Depth)) throw new RuleError(`Unlock Level ${depth - 1} first`, "order");
  spend(s, d.unlockCents);
  s.depthsOpen.push(depth);
  s.depthsOpen.sort();
}

// ------------------------------------------------------------------ exchange (call settle() first)

function takeCoins(s: PlayerState, micro: number) {
  if (!Number.isSafeInteger(micro) || micro <= 0) throw new RuleError("Enter an amount", "amount");
  if (micro > availableMicro(s)) throw new RuleError(`You don't have that much $${GAME.ticker}`, "coins");
  s.coins -= micro;
}

export function exchangeSell(s: PlayerState, micro: number, rateCents = COIN_SELL_CENTS): number {
  takeCoins(s, micro);
  const cents = Math.floor((micro * rateCents) / MICRO);
  s.cash += cents;
  s.stats.soldMicro += micro;
  return cents;
}

/** Burned coins are simply returned to the dev wallet (they never left it). */
export function exchangeBurn(s: PlayerState, micro: number) {
  takeCoins(s, micro);
  s.stats.burnedMicro += micro;
}

/** Debit before sending tokens on-chain; call refundClaim() if the transfer fails. */
export function exchangeClaimDebit(s: PlayerState, micro: number) {
  takeCoins(s, micro);
  s.stats.claimedMicro += micro;
}

export function refundClaim(s: PlayerState, micro: number) {
  s.coins += micro;
  s.stats.claimedMicro -= micro;
}

export function creditDeposit(s: PlayerState, micro: number) {
  if (!Number.isSafeInteger(micro) || micro <= 0) throw new RuleError("Nothing to credit", "amount");
  s.coins += micro;
  s.stats.depositedMicro += micro;
}

export function setTutorial(s: PlayerState, step: number) {
  if (!Number.isInteger(step) || step < 0 || step > TUTORIAL.done) throw new RuleError("Bad tutorial step", "step");
  if (step > s.tutorial) s.tutorial = step;
}

// ------------------------------------------------------------------ horse races (shared/race.ts)

/** Bet unclaimed gold on one horse in race `race` (one horse per race; more on the same horse adds to it). */
export function placeBet(s: PlayerState, race: number, horse: number, micro: number): RaceBet {
  if (!Number.isInteger(horse) || horse < 0 || horse >= HORSE_COUNT) throw new RuleError("Pick a horse", "horse");
  if (!Number.isSafeInteger(micro) || micro < RACE_MIN_BET_MICRO) throw new RuleError(`The smallest bet is ${RACE_MIN_BET_MICRO / MICRO} $${GAME.ticker}`, "amount");
  const bets = (s.bets ??= []);
  const mine = bets.find((b) => b.race === race);
  if (mine && mine.horse !== horse) throw new RuleError("You've already backed another horse in this race", "one_horse");
  takeCoins(s, micro);
  if (mine) mine.micro += micro;
  else bets.push({ race, horse, micro });
  if (bets.length > 40) bets.splice(0, bets.length - 40);
  return { ...(mine ?? bets[bets.length - 1]) };
}

/** Pay out every bet whose race has run: 2× the stake if its horse won. Returns the gold paid. */
export function settleBets(s: PlayerState, now: number, winnerOf: (race: number) => number): number {
  let paid = 0;
  for (const b of s.bets ?? []) {
    if (b.paidMicro !== undefined || !raceFinished(b.race, now)) continue;
    b.paidMicro = winnerOf(b.race) === b.horse ? b.micro * RACE_PAYOUT : 0;
    s.coins += b.paidMicro;
    paid += b.paidMicro;
  }
  return paid;
}

// ------------------------------------------------------------------ duels (shared/duel.ts, server/duels.ts)

/** Escrow a duel stake out of unclaimed gold (once per key). */
export function duelStake(s: PlayerState, key: string, micro: number, duelId: string) {
  const led = (s.duelLedger ??= []);
  if (led.includes(key)) return;
  if (s.duel && s.duel !== duelId) throw new RuleError("You're already in a duel", "in_duel");
  takeCoins(s, micro);
  s.duel = duelId;
  led.push(key);
  if (led.length > 60) led.splice(0, led.length - 60);
}

/** Pay a duel's winnings or refund a stake (once per key), and free the player for the next duel. */
export function duelCredit(s: PlayerState, key: string, micro: number, duelId: string) {
  const led = (s.duelLedger ??= []);
  if (s.duel === duelId) s.duel = null;
  if (led.includes(key)) return;
  if (micro > 0) s.coins += micro;
  led.push(key);
  if (led.length > 60) led.splice(0, led.length - 60);
}
