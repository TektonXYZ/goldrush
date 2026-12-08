// What every MineOS app gets: live data getters, navigation, and an action runner that tracks
// pending / done / error per action key so buttons can show spinners, checks and inline errors.
import type { Depth } from "../../../shared/catalog";
import type { BuyReq, ConfigView, LeaderRow, PlayerView, VisitPolicy, VisitRequest } from "../../../shared/types";
import type { RaceBoard } from "../../../shared/race";
import type { Dialogs } from "../dialogs";
import type { SoundFn } from "../dom";
import type { IconName } from "../icons";
import type { SettingsStore } from "../settings";

export type ComputerApp = "shop" | "exchange" | "gas" | "ops" | "races" | "visitors" | "leaderboard" | "settings";
export interface Focus {
  depth?: Depth;
  face?: number;
  /** shop tab: "machines" | "shoring" | "tools" | "excavation"; exchange tab: "sell" | "claim" | "burn" | "deposit" */
  tab?: string;
}

/** The game's actions. Each throws an Error whose message is shown to the player. */
export interface ComputerApi {
  buy(req: BuyReq): Promise<unknown>;
  sellMachine(depth: Depth, face: number): Promise<unknown>;
  /** buy gallons with topped-up gas tokens */
  buyGas(req: { gallons?: number; fill?: boolean }): Promise<unknown>;
  /** send gas tokens from the wallet (the wallet asks to approve a transaction); micro null = still confirming */
  /** send tokens from the player's wallet to the dev wallet: gas tokens, a $TEST burn, or GLDx sold for cash */
  topUpGas(tokens: number, purpose?: "gas" | "burn" | "sell"): Promise<{ micro: number | null; explorer?: string }>;
  /** the tutorial's last step is done (they looked at the tank) */
  gasChecked(): void;
  exchange(action: "sell" | "burn" | "claim", micro: number): Promise<{ tx?: string; explorer?: string; cents?: number; pending?: boolean } | void | undefined>;
  deposit(signature: string): Promise<unknown>;
  setPolicy(policy: VisitPolicy): Promise<unknown>;
  leaderboard(): Promise<LeaderRow[]>;
  /** the race board (settles finished bets into the player) */
  race(): Promise<RaceBoard | null>;
  raceBet(horse: number, micro: number): Promise<unknown>;
}

export interface ComputerDeps {
  getPlayer(): PlayerView | null;
  getConfig(): ConfigView | null;
  /** the server clock (ms) */
  serverNow(): number;
  api: ComputerApi;
  /** recent tour requests for the Visitors app (newest first) */
  getVisits?(): VisitRequest[];
  /** fires every time MineOS closes (Esc, the close button, or close() from the game) */
  onClose(): void;
  onSignOut?(): void;
  settings: SettingsStore;
  dialogs: Dialogs;
  sound?: SoundFn;
}

export type ActState = "idle" | "pending" | "done";

export interface AppCtx {
  deps: ComputerDeps;
  player(): PlayerView | null;
  config(): ConfigView | null;
  now(): number;
  coinSellCents(): number;
  open(app: ComputerApp, focus?: Focus): void;
  /** re-render the current app (keeps scroll + focus) */
  rerender(): void;
  run<T>(key: string, fn: () => Promise<T>, opts?: { ok?: string; okBody?: string }): Promise<T | undefined>;
  state(key: string): ActState;
  error(key: string): string | null;
  clearError(key: string): void;
  anyPending(): boolean;
  notify(kind: "ok" | "error" | "info", title: string, body?: string): void;
  /** called ~4x a second while the app is visible (cleared on every render) */
  onTick(fn: (now: number) => void): void;
  /** register a sub-layer (sheet) so Esc closes it before MineOS */
  layer(onEsc: () => void): () => void;
  dialogs: Dialogs;
  sound(name: Parameters<SoundFn>[0]): void;
}

export interface AppInstance {
  render(body: HTMLElement): void;
  subtitle?(): string;
  destroy?(): void;
}

export interface AppDef {
  id: ComputerApp;
  title: string;
  short: string;
  icon: IconName;
  tone: string;
  build(ctx: AppCtx, focus?: Focus): AppInstance;
}
