// What the game controller needs from the UI, the server client, the wallet and presence. src/main.ts builds
// these ports from the real modules (src/ui, src/net), so the controller never depends on their internals.
import type { Depth } from "../../shared/catalog";
import type {
  Api, BuyReq, ConfigView, LeaderRow, MineView, PlayerView, PublicClaim, VisitPolicy, VisitRequest, VisitStatus,
} from "../../shared/types";

export type ToastKind = "coin" | "cash" | "info" | "error" | "level" | "warn";
export type ComputerApp = "shop" | "exchange" | "gas" | "ops" | "races" | "visitors" | "leaderboard" | "settings";

export interface UiPort {
  title: {
    show(): void;
    hide(): void;
    /** resolves with what the player chose on the title screen */
    choose(opts: { wallets: Array<{ id: string; name: string }>; resume: string | null; guest: { address: string } | null }): Promise<TitleChoice>;
    /** a new guest wallet's keys, shown exactly once; resolves when the player says they saved the secret */
    showGuestKey(keys: { address: string; secret: string }): Promise<void>;
    setBusy(text: string | null): void;
    setError(text: string | null): void;
    askUsername(error?: string): Promise<string>;
    /** refresh the wallet list while choose() is pending */
    setWallets?(wallets: Array<{ id: string; name: string }>): void;
  };
  hud: {
    show(on: boolean): void;
    update(player: PlayerView | null, config: ConfigView | null, serverNow: number): void;
    setPrompt(text: string | null, key?: string): void;
    setBanner(text: string | null, sub?: string, tone?: "gold" | "red" | "white"): void;
    toast(kind: ToastKind, text: string): void;
    /** the objective box: tutorial steps (with a heading like "Tutorial · step 2 of 6"), then the goal */
    setObjective(text: string | null, opts?: { head?: string; dist?: number | null; kind?: "tutorial" | "goal" }): void;
    /** the tutorial's arrow to a spot in the world, in viewport pixels (see GuideView in src/ui/hud.ts) */
    setGuide(g: { x: number; y: number; on: boolean; angle: number; label: string; dist: number } | null): void;
    showGuest(on: boolean, onConnect?: () => void): void;
    showTour(info: { company: string; owner: string } | null, onExit?: () => void): void;
    /** a level was bought: stamped card with the machines it unlocked */
    levelUp(level: number): void;
    transition<T>(text: string, work: () => Promise<T>): Promise<T>;
    visitPrompt(req: VisitRequest): Promise<boolean>;
  };
  computer: {
    open(app?: ComputerApp, focus?: { depth?: Depth; face?: number }): void;
    close(): void;
    isOpen(): boolean;
    refresh(): void;
  };
  landOffice: {
    open(opts: { claims: PublicClaim[]; cash: number; preselect?: number; onBuy(plotId: number, company: string): Promise<void>; onClose(): void }): void;
    close(): void;
    isOpen(): boolean;
  };
  dialogs: {
    confirm(title: string, body: string, ok?: string): Promise<boolean>;
    alert(title: string, body: string): Promise<void>;
    /** a list of choices (elevator levels); null = cancelled */
    choose(title: string, options: Array<{ id: string; label: string; detail?: string; disabled?: boolean }>): Promise<string | null>;
    isOpen(): boolean;
  };
  pause: {
    open(): void;
    close(): void;
    isOpen(): boolean;
  };
  /** the tutorial's on-screen pointer: data-tut keys, most specific first (null = off) */
  tutor: { setKeys(keys: string[] | null): void };
  /** true while any UI owns the mouse (menus, computer, dialogs) */
  blocking(): boolean;
}

export interface NetPort {
  now(): number;
  hasSession(): boolean;
  clearSession(): void;
  config(): Promise<ConfigView>;
  me(): Promise<PlayerView | null>;
  profile(username: string): Promise<PlayerView>;
  claim(plotId: number, company: string): Promise<PlayerView>;
  buy(req: BuyReq): Promise<{ player: PlayerView; refundCents?: number }>;
  sellMachine(depth: Depth, face: number): Promise<{ player: PlayerView; refundCents: number }>;
  buyGas(req: Api["POST /api/gas/buy"]["req"]): Promise<Api["POST /api/gas/buy"]["res"]>;
  gasTopupBuild(tokens: number, purpose?: "gas" | "burn" | "sell"): Promise<Api["POST /api/gas/topup/build"]["res"]>;
  gasTopupSubmit(req: Api["POST /api/gas/topup/submit"]["req"]): Promise<Api["POST /api/gas/topup/submit"]["res"]>;
  exchange(action: "sell" | "burn" | "claim", micro: number): Promise<{ player: PlayerView; cents?: number; tx?: string; explorer?: string; pending?: boolean }>;
  deposit(signature: string): Promise<{ player: PlayerView; micro: number }>;
  heartbeat(active: boolean, where: "surface" | "mine" | "menu"): Promise<{ player: PlayerView; inbox: VisitRequest[] }>;
  tutorial(step: number): Promise<{ player: PlayerView }>;
  visitPolicy(policy: VisitPolicy): Promise<{ player: PlayerView }>;
  world(): Promise<{ claims: PublicClaim[]; serverNow: number }>;
  leaderboard(): Promise<LeaderRow[]>;
  race(): Promise<Api["GET /api/race"]["res"]>;
  duels(): Promise<Api["GET /api/duels"]["res"]>;
  duel(id: string): Promise<Api["GET /api/duel"]["res"]>;
  duelAct(action: "open" | "cancel" | "accept" | "fire", body: { micro?: number; id?: string }): Promise<Api["POST /api/duel/open"]["res"]>;
  raceBet(horse: number, micro: number): Promise<Api["POST /api/race/bet"]["res"]>;
  visitRequest(owner: string, guest?: { id: string; name: string }): Promise<VisitStatus>;
  visitRespond(id: string, allow: boolean): Promise<void>;
  visitStatus(id: string): Promise<VisitStatus>;
  mine(owner: string, ticket?: string): Promise<MineView>;
  /** dev only (DEV_TOOLS=1 on localhost) */
  devGrant?(g: { cash?: number; coins?: number; gasTokens?: number }): Promise<PlayerView>;
}

/**
 * What the player picked on the title screen. "guest" plays with the guest wallet saved in this browser (or
 * a new one if there isn't one), "guestNew" replaces it with a fresh one, "guestRestore" brings one back from
 * its secret key, "spectate" just walks around without an account.
 */
export type TitleChoice =
  | { kind: "wallet"; id: string }
  | { kind: "guest" }
  | { kind: "guestNew" }
  | { kind: "guestRestore"; secret: string }
  | { kind: "spectate" }
  | { kind: "resume" };

export interface WalletPort {
  list(): Array<{ id: string; name: string }>;
  /** connect + sign the server's message; player null = needs a username */
  signIn(id: string): Promise<{ wallet: string; player: PlayerView | null }>;
  /** guest wallets: a Solana keypair made and kept in this browser (src/net/burner.ts) */
  guest(): { address: string } | null;
  createGuest(): { address: string; secret: string };
  restoreGuest(secret: string): { address: string };
  signInGuest(): Promise<{ wallet: string; player: PlayerView | null }>;
  /**
   * Sign an unsigned transaction (base64, from the server) with `wallet`: the guest wallet in this browser, or
   * the connected wallet (reconnecting it if needed). Resolves with the signed transaction, base64.
   */
  signTransaction(txBase64: string, wallet: string, cluster: "mainnet" | "devnet" | "localnet"): Promise<string>;
}

export type AnimState = "idle" | "walk" | "run" | "sit" | "operate";

export interface PresenceProfile {
  name: string;
  company: string;
  level: number;
  guest: boolean;
  color: string;
  wallet: string;
  /** local only (never broadcast): this player's open duel, shown on their nameplate */
  duel?: string;
}

export interface PresencePort {
  join(kind: "surface" | "mine", id?: string): void;
  leave(): void;
  hello(p: PresenceProfile): void;
  state(s: { pos: [number, number, number]; yaw: number; pitch: number; anim: AnimState }): void;
  knock(owner: string, requestId: string, name: string): void;
  onKnock: ((from: string, requestId: string, name: string) => void) | null;
  onPeer: ((ev: { type: "join" | "leave" | "hello" | "state"; id: string; profile?: PresenceProfile; state?: unknown }) => void) | null;
}
