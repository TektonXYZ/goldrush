import type { RaceBoard } from "./race";
import type { ChatMessage } from "./chat";
import type { DuelOffer, DuelView } from "./duel";
// Data shapes shared by the browser and the server: saved player state, what the API returns, and the
// request bodies. The server is the only thing that ever WRITES a PlayerState; the browser only reads views.
import type { Depth, GAME, MachineId } from "./catalog";

export type VisitPolicy = "ask" | "open" | "closed";

export interface FaceState {
  /** timber/steel supports are in: a machine can be installed */
  shored: boolean;
  machine: MachineId | null;
  /** ms of progress into the current 5-minute cycle, as of PlayerState.settledAt */
  progressMs: number;
}

export type Faces = Record<Depth, FaceState[]>;

/** Stored server-side, one per wallet. Never sent raw to anyone. */
export interface PlayerState {
  v: 1;
  wallet: string;
  username: string;
  createdAt: number;
  /** cents */
  cash: number;
  /** micro-coins mined (or deposited) and not yet sold / burned / claimed */
  coins: number;
  claim: { plotId: number; company: string; boughtAt: number } | null;
  /** levels whose mining rights you bought (Level 1 comes with the claim): unlocks each level's machine tier */
  depthsBought: Depth[];
  /** levels blasted open: their work faces can be shored and filled */
  depthsOpen: Depth[];
  faces: Faces;
  /** mine lighting tier (LIGHTING in catalog.ts); missing on older saves = 0 */
  lighting?: number;
  gas: {
    /** micro-gallons in the generator's tank (0 to TANK_MAX_MICRO), as of settledAt */
    microGal: number;
    /** gas tokens topped up from the wallet and not yet spent on gallons, in micro-tokens */
    tokens: number;
  };
  /** machine output is settled up to this time */
  settledAt: number;
  stats: {
    minedMicro: number;
    soldMicro: number;
    claimedMicro: number;
    burnedMicro: number;
    depositedMicro: number;
    /** micro-gallons bought, micro-gallons burned, micro gas tokens topped up and spent */
    gasBoughtMicroGal: number;
    gasBurnedMicroGal: number;
    gasToppedUpMicro: number;
    gasSpentMicro: number;
  };
  /** tutorial step (see TUTORIAL in economy.ts); 100 = finished */
  tutorial: number;
  visitPolicy: VisitPolicy;
  lastSeen: number;
  /** horse-race bets, newest last (shared/race.ts); missing on older saves */
  bets?: RaceBet[];
  /** the duel this player is in (open challenge or live), if any (shared/duel.ts) */
  duel?: string | null;
  /** duel stakes/payouts already applied ("<id>:stake" / "<id>:pay" / "<id>:refund"), so retries never double up */
  duelLedger?: string[];
}

/** a bet on race `race`: `paidMicro` is set once the race has run (2× the stake on a win, 0 on a loss) */
export interface RaceBet {
  race: number;
  horse: number;
  micro: number;
  paidMicro?: number;
}

/** What the owner's browser gets: their state, settled to `serverNow`, plus everything derived from it. */
export interface PlayerView {
  /** the last few horse-race bets (newest last) */
  bets: RaceBet[];
  /** the duel you're in (open or live), if any */
  duel: string | null;
  /** a running admin event: everything mined ×mult until `until` (null = none) */
  event: { name: string; mult: number; from: number; until: number } | null;
  wallet: string;
  username: string;
  cash: number;
  coins: number;
  /** what can be sold / burned / claimed right now (all of `coins`: gas is paid in the gas token, not in gold) */
  availableMicro: number;
  /** the deepest level you've bought (1 to 4): your rank in the gulch, and the best machine tier you can buy */
  level: number;
  claim: PlayerState["claim"];
  depthsBought: Depth[];
  depthsOpen: Depth[];
  faces: Faces;
  lighting: number;
  gas: {
    /** micro-gallons in the tank right now */
    microGal: number;
    /** micro-gallons burned per hour by every machine and the lights */
    burnMicroGalPerHour: number;
    /** when the tank runs dry at this burn rate (null = it isn't burning, or it's already empty) */
    emptyAt: number | null;
    /** the generator has gas: machines mine */
    powered: boolean;
    /** unspent gas tokens, in micro-tokens */
    tokens: number;
  };
  /** gross micro-coins per 5-minute cycle across every installed machine (level multipliers included) */
  ratePerCycleMicro: number;
  stats: PlayerState["stats"];
  tutorial: number;
  visitPolicy: VisitPolicy;
  settledAt: number;
  serverNow: number;
}

/** One claimed plot, as everyone on the surface sees it (signs, surface buildings, the land office map). */
export interface PublicClaim {
  plotId: number;
  company: string;
  username: string;
  /** full wallet address: the id used to request a tour */
  wallet: string;
  /** deepest level bought (1 to 4) */
  level: number;
  /** deepest drift dug: drives the surface buildings (headframe, mill...) */
  deepest: Depth;
  machines: number;
  minedMicro: number;
  policy: VisitPolicy;
  online: boolean;
  powered: boolean;
}

/** Everything needed to render somebody's mine (the owner's own, or a tour). */
export interface MineView {
  owner: { wallet: string; username: string; company: string; level: number; plotId: number };
  depthsOpen: Depth[];
  faces: Faces;
  powered: boolean;
  /** when the generator runs dry (null = not burning) */
  emptyAt: number | null;
  /** lighting tier 0..3 (LIGHTING in catalog.ts) */
  lighting: number;
  serverNow: number;
}

export interface ConfigView {
  game: typeof GAME;
  /** the real gold token mining pays out in, and how much of it 1 in-game gold is worth */
  pair: { symbol: string; tokensPerCoin: number };
  /** the flagship coin, once launched (null before) */
  coinMint: string | null;
  devWallet: string | null;
  claimsEnabled: boolean;
  depositsEnabled: boolean;
  cluster: "mainnet" | "devnet" | "localnet" | null;
  /** what the in-game exchange pays for 1 $GLD, in cents */
  coinSellCents: number;
  gas: GasConfig;
  serverNow: number;
}

/** Gas: bought by the gallon with the gas token (the coin launched from the admin panel), never with gold or cash. */
export interface GasConfig {
  /** the gas token's mint, null until it launches */
  mint: string | null;
  symbol: string | null;
  decimals: number | null;
  /** gas tokens per gallon (the admin panel sets it) */
  tokensPerGallon: number;
  /** free gallons in a new claim's tank */
  starterGallons: number;
  tankMaxGallons: number;
  /** topping up from a wallet works: the gas token is set and the server holds the dev wallet */
  topupEnabled: boolean;
}

export interface VisitRequest {
  id: string;
  /** wallet, or "guest:<random>" */
  from: string;
  fromName: string;
  owner: string;
  at: number;
  status: "pending" | "granted" | "denied" | "expired";
}

export interface VisitStatus {
  id: string;
  status: VisitRequest["status"];
  /** signed pass that lets the visitor load GET /api/mine for 30 minutes */
  ticket?: string;
  reason?: string;
}

export interface LeaderRow {
  rank: number;
  company: string;
  username: string;
  plotId: number;
  level: number;
  minedMicro: number;
  deepest: Depth;
}

export type BuyReq =
  | { kind: "shoring"; depth: Depth; face: number }
  /** installing on a face that already has a machine sells the old one back (MACHINE_RESALE) */
  | { kind: "machine"; machine: MachineId; depth: Depth; face: number }
  /** buy a level's mining rights: unlocks its machine tier (levels are bought in order) */
  | { kind: "level"; depth: Depth }
  /** unlock (blast open) a level you bought: opens its work faces */
  | { kind: "excavate"; depth: Depth }
  /** the next lighting tier (tiers are bought in order) */
  | { kind: "lighting"; tier: number };

/** Every endpoint, its body and its answer. Errors come back as HTTP 4xx/5xx with `ApiError`. */
export interface Api {
  "GET /api/config": { res: ConfigView };
  "POST /api/auth/nonce": { req: { wallet: string }; res: { nonce: string; message: string } };
  /** signature = base58 ed25519 signature of `message` from /nonce; player null = pick a username next */
  "POST /api/auth/verify": { req: { wallet: string; signature: string; nonce: string }; res: { token: string; player: PlayerView | null } };
  "GET /api/me": { res: { player: PlayerView | null } };
  "POST /api/profile": { req: { username: string }; res: { player: PlayerView } };
  "POST /api/claim": { req: { plotId: number; company: string }; res: { player: PlayerView } };
  "POST /api/buy": { req: BuyReq; res: { player: PlayerView; refundCents?: number } };
  "POST /api/sell-machine": { req: { depth: Depth; face: number }; res: { player: PlayerView; refundCents: number } };
  /** buy gallons with topped-up gas tokens: `gallons` whole gallons, or `fill: true` to top the tank off (capped at the tank) */
  "POST /api/gas/buy": { req: { gallons?: number; fill?: boolean }; res: { player: PlayerView; microGal: number; spentMicro: number } };
  /** an unsigned transfer of `tokens` gas tokens from the player's wallet to the dev wallet (base64 legacy tx) */
  "POST /api/gas/topup/build": { req: { tokens: number; purpose?: "gas" | "burn" | "sell" }; res: { tx: string; base: string; decimals: number; mint: string; lastValidBlockHeight: number } };
  /** broadcast the signed top-up (or re-check a pending one by signature), verify it on chain, credit it once */
  "POST /api/gas/topup/submit": { req: { tx?: string; signature?: string; purpose?: "gas" | "burn" | "sell" }; res: { player: PlayerView; micro?: number; signature: string; pending?: boolean; explorer?: string } };
  "POST /api/exchange": {
    req: { action: "sell" | "burn" | "claim"; micro: number };
    res: { player: PlayerView; cents?: number; tx?: string; explorer?: string; pending?: boolean };
  };
  "POST /api/deposit": { req: { signature: string }; res: { player: PlayerView; micro: number } };
  "POST /api/heartbeat": { req: { active: boolean; where: "surface" | "mine" | "menu" }; res: { player: PlayerView; inbox: VisitRequest[] } };
  "POST /api/tutorial": { req: { step: number }; res: { player: PlayerView } };
  "POST /api/visit-policy": { req: { policy: VisitPolicy }; res: { player: PlayerView } };
  "GET /api/world": { res: { claims: PublicClaim[]; serverNow: number } };
  "GET /api/leaderboard": { res: { rows: LeaderRow[] } };
  /** the races: what's next, what's running (revealed once started), recent winners; your bets settled + view when signed in */
  "GET /api/race": { res: { board: RaceBoard; player: PlayerView | null } };
  /** open duel challenges (tags over heads) + the one you're in */
  "GET /api/duels": { res: { offers: DuelOffer[]; mine: DuelView | null } };
  "GET /api/duel": { query: { id: string }; res: { duel: DuelView; player: PlayerView | null } };
  "POST /api/duel/open": { req: { micro: number }; res: { duel: DuelView; player: PlayerView } };
  "POST /api/duel/cancel": { req: { id: string }; res: { duel: DuelView; player: PlayerView } };
  "POST /api/duel/accept": { req: { id: string }; res: { duel: DuelView; player: PlayerView } };
  "POST /api/duel/fire": { req: { id: string }; res: { duel: DuelView; player: PlayerView } };
  /** town chat (shared/chat.ts): the latest few lines (only those after `since` when given); cooldown = your seconds left */
  "GET /api/chat": { query: { since?: number }; res: { messages: ChatMessage[]; lastId: number; cooldown: number; serverNow: number } };
  /** say something (signed-in players only; 5 s cooldown → 429 {code: "cooldown", retryIn}; blocked words → 400 {code: "blocked"}) */
  "POST /api/chat": { req: { text: string; since?: number }; res: { message: ChatMessage; messages: ChatMessage[]; lastId: number; cooldown: number; serverNow: number } };
  /** bet unclaimed gold on one horse in the next race */
  "POST /api/race/bet": { req: { horse: number; micro: number }; res: { player: PlayerView; race: number } };
  /** guests send `guest: {id, name}` instead of a session token */
  "POST /api/visit/request": { req: { owner: string; guest?: { id: string; name: string } }; res: VisitStatus };
  "POST /api/visit/respond": { req: { id: string; allow: boolean }; res: { ok: true } };
  "GET /api/visit/status": { query: { id: string }; res: VisitStatus };
  "GET /api/mine": { query: { owner: string; ticket?: string }; res: { mine: MineView } };
}

export interface ApiError {
  error: string;
  code?: string;
}
