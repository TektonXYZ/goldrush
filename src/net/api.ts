// Typed client for the GoldRush game server: one method per endpoint in `Api` (shared/types.ts), shaped to
// the game controller's NetPort (src/game/ports.ts) so src/main.ts can hand `new GameApi()` straight to it.
//
//   const api = new GameApi();
//   const cfg = await api.config();          // GET /api/config
//   const me = await api.me();               // PlayerView | null
//   api.now()                                // Date.now() corrected to the server's clock
//
// - The session token lives in localStorage "motherlode.session" and goes out as `Authorization: Bearer …`.
//   A 401 on a request that carried it clears it (and calls onSessionLost).
// - Failures throw ApiFail { status, code, message } with the server's own message (status 0 = network/timeout).
// - GETs (and the harmless sign-in nonce) retry with backoff on network errors, 408/425/429/5xx. Mutations never
//   retry: a POST that timed out may still have landed, so the player decides.
// - Every `serverNow` in a response (top level, player.serverNow, mine.serverNow) feeds a clock-offset estimate
//   taken from the lowest-latency recent sample, so countdowns (gas tank, machine cycles) match the server.
import type { Depth } from "../../shared/catalog";
import type {
  Api, ApiError, BuyReq, ConfigView, LeaderRow, MineView, PlayerView, PublicClaim, VisitPolicy, VisitRequest, VisitStatus,
} from "../../shared/types";
import type { NetPort } from "../game/ports";

export const SESSION_KEY = "motherlode.session";
export const GUEST_KEY = "motherlode.guest";

export type Endpoint = keyof Api;
export type ReqOf<E extends Endpoint> = Api[E] extends { req: infer R } ? R : undefined;
export type QueryOf<E extends Endpoint> = Api[E] extends { query: infer Q } ? Q : undefined;
export type ResOf<E extends Endpoint> = Api[E]["res"];

/** A failed API call. `status` 0 = the request never got an answer (offline, DNS, timeout). */
export class ApiFail extends Error {
  readonly status: number;
  readonly code: string;
  /** the whole JSON error body (extra fields such as the chat cooldown's `retryIn`) */
  detail: Record<string, unknown> = {};
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiFail";
    this.status = status;
    this.code = code;
  }
  /** the dev server answers 503 {code:"no_server"} until the server code exists */
  get noServer(): boolean {
    return this.code === "no_server";
  }
  get network(): boolean {
    return this.status === 0;
  }
}

export interface GameApiOptions {
  /** prefix for every path, default "" (same origin: "/api/...") */
  base?: string;
  /** where the session token is kept (default localStorage; null = memory only) */
  storage?: Storage | null;
  /** retries for GETs (default 3) */
  retries?: number;
  fetch?: typeof fetch;
}

interface ClockSample {
  offset: number;
  rtt: number;
  at: number;
}

type Query = Record<string, string | number | boolean | null | undefined>;

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
/** POSTs that change nothing in the game and are safe to repeat */
const SAFE_POSTS = new Set<string>(["POST /api/auth/nonce"]);
/** on-chain work can take a while */
const SLOW_POSTS = new Set<string>(["POST /api/exchange", "POST /api/deposit", "POST /api/gas/topup/build", "POST /api/gas/topup/submit"]);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function b64urlJson(s: string): Record<string, unknown> | null {
  try {
    const pad = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
    const bin = atob(pad);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const v = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function serverNowOf(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const d = data as { serverNow?: unknown; player?: { serverNow?: unknown } | null; mine?: { serverNow?: unknown } | null };
  const v = d.serverNow ?? d.player?.serverNow ?? d.mine?.serverNow;
  return typeof v === "number" && Number.isFinite(v) && v > 1e12 ? v : null;
}

function statusText(status: number): string {
  if (status === 401) return "Sign in with your wallet first";
  if (status === 403) return "You can't do that";
  if (status === 404) return "Not found";
  if (status === 429) return "Too many requests, slow down for a moment";
  if (status >= 500) return "The game server had a problem, try again";
  return `Request failed (${status})`;
}

/** A spectator identity kept across reloads (tour requests from guests carry it). */
export function guestIdentity(storage: Storage | null = safeStorage()): { id: string; name: string } {
  try {
    const raw = storage?.getItem(GUEST_KEY);
    if (raw) {
      const g = JSON.parse(raw) as { id?: unknown; name?: unknown };
      if (typeof g.id === "string" && /^[A-Za-z0-9_-]{6,40}$/.test(g.id) && typeof g.name === "string" && g.name) return { id: g.id, name: g.name };
    }
  } catch {
    /* corrupt or blocked: make a new one */
  }
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const rnd = new Uint32Array(12);
  crypto.getRandomValues(rnd);
  const id = Array.from(rnd, (n) => abc[n % abc.length]).join("");
  const g = { id, name: `Guest-${1000 + (rnd[0] % 9000)}` };
  try {
    storage?.setItem(GUEST_KEY, JSON.stringify(g));
  } catch {
    /* storage blocked: the identity just won't survive a reload */
  }
  return g;
}

export class GameApi implements NetPort {
  readonly base: string;
  /** called after a 401 cleared the session (expired / revoked token) */
  onSessionLost: ((e: ApiFail) => void) | null = null;
  /** server time minus local time, ms */
  clockOffset = 0;
  private token: string | null = null;
  private storage: Storage | null;
  private retries: number;
  private fetchFn: typeof fetch;
  private samples: ClockSample[] = [];

  constructor(opts: GameApiOptions = {}) {
    this.base = (opts.base ?? "").replace(/\/+$/, "");
    this.storage = opts.storage === undefined ? safeStorage() : opts.storage;
    this.retries = opts.retries ?? 3;
    this.fetchFn = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    try {
      this.token = this.storage?.getItem(SESSION_KEY) ?? null;
    } catch {
      this.token = null;
    }
    // another tab signed in or out
    if (typeof window !== "undefined" && this.storage) {
      window.addEventListener("storage", (e) => {
        if (e.key === SESSION_KEY) this.token = e.newValue;
      });
    }
  }

  // ------------------------------------------------------------------ session + clock

  /** server-corrected Date.now() */
  now(): number {
    return Date.now() + this.clockOffset;
  }

  get sessionToken(): string | null {
    return this.token;
  }

  /** wallet + expiry decoded from the token (not verified: the server does that) */
  sessionInfo(): { wallet: string; exp: number } | null {
    if (!this.token) return null;
    const p = b64urlJson(this.token.split(".")[0] ?? "");
    if (!p || typeof p.w !== "string" || typeof p.exp !== "number") return null;
    return { wallet: p.w, exp: p.exp };
  }

  hasSession(): boolean {
    if (!this.token) return false;
    const info = this.sessionInfo();
    return !info || info.exp > this.now();
  }

  setSession(token: string | null) {
    this.token = token;
    try {
      if (token) this.storage?.setItem(SESSION_KEY, token);
      else this.storage?.removeItem(SESSION_KEY);
    } catch {
      /* storage blocked: session lasts for this page only */
    }
  }

  clearSession() {
    this.setSession(null);
  }

  private observeClock(data: unknown, t0: number, t1: number) {
    const sn = serverNowOf(data);
    if (sn === null) return;
    const rtt = Math.max(0, t1 - t0);
    this.samples.push({ offset: sn - (t0 + t1) / 2, rtt, at: t1 });
    if (this.samples.length > 12) this.samples.shift();
    // the fastest round trip has the least uncertainty; prefer recent ones when they're close
    let best = this.samples[0];
    for (const s of this.samples) if (s.rtt < best.rtt - 5 || (s.rtt <= best.rtt + 5 && s.at > best.at)) best = s;
    this.clockOffset = best.offset;
  }

  // ------------------------------------------------------------------ transport

  /** Typed call of any endpoint: `api.call("POST /api/buy", { kind: "tool", tool: "steelpick" })`. */
  call<E extends Endpoint>(endpoint: E, body?: ReqOf<E>, query?: QueryOf<E>): Promise<ResOf<E>> {
    const [method, path] = endpoint.split(" ") as [string, string];
    const retry = method === "GET" || SAFE_POSTS.has(endpoint);
    const auth = !endpoint.startsWith("POST /api/auth/");
    const timeoutMs = method === "GET" ? 12_000 : SLOW_POSTS.has(endpoint) ? 90_000 : 20_000;
    return this.request(method, path, body, query as Query | undefined, { retry, auth, timeoutMs }) as Promise<ResOf<E>>;
  }

  /** Raw request for routes outside `Api` (dev tools). */
  async request(method: string, path: string, body: unknown, query: Query | undefined, opts: { retry: boolean; auth: boolean; timeoutMs: number }): Promise<unknown> {
    let qs = "";
    if (query) {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) sp.set(k, String(v));
      qs = sp.toString();
    }
    const url = `${this.base}${path}${qs ? `?${qs}` : ""}`;
    const attempts = opts.retry ? this.retries + 1 : 1;
    let last: ApiFail | null = null;
    let waitHint = 0;
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await sleep(waitHint || Math.min(8000, 400 * 3 ** (i - 1)) * (0.75 + Math.random() * 0.5));
      waitHint = 0;
      const token = opts.auth ? this.token : null;
      const headers: Record<string, string> = { accept: "application/json" };
      if (method !== "GET") headers["content-type"] = "application/json";
      if (token) headers.authorization = `Bearer ${token}`;
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), opts.timeoutMs) : undefined;
      const t0 = Date.now();
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method,
          headers,
          body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(body ?? {}),
          signal: ctl?.signal,
          cache: "no-store",
        });
      } catch (e) {
        clearTimeout(timer);
        const aborted = (e as { name?: string })?.name === "AbortError";
        last = aborted
          ? new ApiFail(0, "timeout", "The game server took too long to answer")
          : new ApiFail(0, "network", "Can't reach the game server. Check your connection.");
        continue;
      }
      let data: unknown = null;
      try {
        const text = await res.text();
        data = text ? (JSON.parse(text) as unknown) : null;
      } catch {
        data = null;
      } finally {
        clearTimeout(timer);
      }
      const t1 = Date.now();
      if (res.ok) {
        if (data === null) {
          last = new ApiFail(res.status, "bad_response", "The game server sent something unexpected");
          if (!opts.retry) break;
          continue;
        }
        this.observeClock(data, t0, t1);
        return data;
      }
      const err = (data && typeof data === "object" ? data : {}) as Partial<ApiError>;
      const fail = new ApiFail(res.status, typeof err.code === "string" ? err.code : `http_${res.status}`, typeof err.error === "string" && err.error ? err.error : statusText(res.status));
      fail.detail = err as Record<string, unknown>;
      if (res.status === 401 && token && token === this.token) {
        this.clearSession();
        this.onSessionLost?.(fail);
      }
      last = fail;
      if (!RETRY_STATUS.has(res.status) || fail.code === "no_server") break;
      const ra = Number(res.headers.get("retry-after"));
      if (Number.isFinite(ra) && ra > 0) waitHint = Math.min(15_000, ra * 1000);
    }
    throw last ?? new ApiFail(0, "network", "Can't reach the game server");
  }

  // ------------------------------------------------------------------ auth

  nonce(wallet: string): Promise<{ nonce: string; message: string }> {
    return this.call("POST /api/auth/nonce", { wallet });
  }

  /** verifies the signed sign-in message and keeps the session token */
  async verify(wallet: string, signature: string, nonce: string): Promise<{ token: string; player: PlayerView | null }> {
    const res = await this.call("POST /api/auth/verify", { wallet, signature, nonce });
    this.setSession(res.token);
    return res;
  }

  // ------------------------------------------------------------------ NetPort

  config(): Promise<ConfigView> {
    return this.call("GET /api/config");
  }

  async me(): Promise<PlayerView | null> {
    if (!this.token) return null;
    return (await this.call("GET /api/me")).player;
  }

  async profile(username: string): Promise<PlayerView> {
    return (await this.call("POST /api/profile", { username })).player;
  }

  async claim(plotId: number, company: string): Promise<PlayerView> {
    return (await this.call("POST /api/claim", { plotId, company })).player;
  }

  buy(req: BuyReq): Promise<{ player: PlayerView; refundCents?: number }> {
    return this.call("POST /api/buy", req);
  }

  sellMachine(depth: Depth, face: number): Promise<{ player: PlayerView; refundCents: number }> {
    return this.call("POST /api/sell-machine", { depth, face });
  }

  buyGas(req: Api["POST /api/gas/buy"]["req"]): Promise<Api["POST /api/gas/buy"]["res"]> {
    return this.call("POST /api/gas/buy", req);
  }

  gasTopupBuild(tokens: number, purpose: "gas" | "burn" | "sell" = "gas"): Promise<Api["POST /api/gas/topup/build"]["res"]> {
    return this.call("POST /api/gas/topup/build", { tokens, purpose });
  }

  gasTopupSubmit(req: Api["POST /api/gas/topup/submit"]["req"]): Promise<Api["POST /api/gas/topup/submit"]["res"]> {
    return this.call("POST /api/gas/topup/submit", req);
  }

  exchange(action: "sell" | "burn" | "claim", micro: number): Promise<{ player: PlayerView; cents?: number; tx?: string; explorer?: string; pending?: boolean }> {
    return this.call("POST /api/exchange", { action, micro });
  }

  deposit(signature: string): Promise<{ player: PlayerView; micro: number }> {
    return this.call("POST /api/deposit", { signature });
  }


  heartbeat(active: boolean, where: "surface" | "mine" | "menu"): Promise<{ player: PlayerView; inbox: VisitRequest[]; levelUp?: number }> {
    return this.call("POST /api/heartbeat", { active, where });
  }

  tutorial(step: number): Promise<{ player: PlayerView }> {
    return this.call("POST /api/tutorial", { step });
  }

  visitPolicy(policy: VisitPolicy): Promise<{ player: PlayerView }> {
    return this.call("POST /api/visit-policy", { policy });
  }

  world(): Promise<{ claims: PublicClaim[]; serverNow: number }> {
    return this.call("GET /api/world");
  }

  async leaderboard(): Promise<LeaderRow[]> {
    return (await this.call("GET /api/leaderboard")).rows;
  }

  /** town chat: the latest lines (only those after `since` when given) */
  chat(since?: number): Promise<Api["GET /api/chat"]["res"]> {
    return this.call("GET /api/chat", undefined, since === undefined ? undefined : { since });
  }

  /** say something; 429 code "cooldown" carries `detail.retryIn` (seconds) */
  chatSay(text: string, since?: number): Promise<Api["POST /api/chat"]["res"]> {
    return this.call("POST /api/chat", { text, since });
  }

  duels(): Promise<Api["GET /api/duels"]["res"]> {
    return this.call("GET /api/duels");
  }

  duel(id: string): Promise<Api["GET /api/duel"]["res"]> {
    return this.call("GET /api/duel", undefined, { id });
  }

  duelAct(action: "open" | "cancel" | "accept" | "fire", body: { micro?: number; id?: string }): Promise<Api["POST /api/duel/open"]["res"]> {
    return this.call(`POST /api/duel/${action}` as "POST /api/duel/open", body as { micro: number });
  }

  race(): Promise<Api["GET /api/race"]["res"]> {
    return this.call("GET /api/race");
  }

  raceBet(horse: number, micro: number): Promise<Api["POST /api/race/bet"]["res"]> {
    return this.call("POST /api/race/bet", { horse, micro });
  }

  /**
   * Ask an owner for a tour. Signed-in players go as themselves; without a session the request carries a guest
   * identity (the one passed in, else a persisted one from guestIdentity()).
   */
  visitRequest(owner: string, guest?: { id: string; name: string }): Promise<VisitStatus> {
    const body: Api["POST /api/visit/request"]["req"] = { owner };
    if (!this.hasSession()) body.guest = guest ?? guestIdentity(this.storage);
    return this.call("POST /api/visit/request", body);
  }

  async visitRespond(id: string, allow: boolean): Promise<void> {
    await this.call("POST /api/visit/respond", { id, allow });
  }

  visitStatus(id: string): Promise<VisitStatus> {
    return this.call("GET /api/visit/status", undefined, { id });
  }

  async mine(owner: string, ticket?: string): Promise<MineView> {
    return (await this.call("GET /api/mine", undefined, ticket ? { owner, ticket } : { owner })).mine;
  }

  /** dev only (DEV_TOOLS=1 on localhost): POST /api/dev/grant */
  async devGrant(g: { cash?: number; coins?: number; gasTokens?: number }): Promise<PlayerView> {
    const res = (await this.request("POST", "/api/dev/grant", g, undefined, { retry: false, auth: true, timeoutMs: 20_000 })) as { player: PlayerView };
    return res.player;
  }
}
