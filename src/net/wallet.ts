// Solana wallet sign-in without an SDK. Two ways wallets show up in a page:
//   - injected providers: window.phantom.solana, window.solflare, window.backpack, window.solana
//     (connect() → publicKey, signMessage(bytes, "utf8") → signature)
//   - the Wallet Standard: wallets register themselves through the "wallet-standard:register-wallet" /
//     "wallet-standard:app-ready" window events (features "standard:connect", "solana:signMessage", ...)
// Sign-in = connect → POST /api/auth/nonce → sign the server's exact message → POST /api/auth/verify.
//
//   listWallets()                  → [{ id, name, icon?, kind, canSign }]
//   await signIn(api, "phantom")   → { wallet, token, player }   (api keeps the session token)
//   new WalletConnector(api)       → the game's WalletPort (src/game/ports.ts)
import bs58 from "bs58";
import nacl from "tweetnacl";
import { GAME } from "../../shared/catalog";
import type { PlayerView } from "../../shared/types";
import type { WalletPort } from "../game/ports";
import type { GameApi } from "./api";
import { createGuestWallet, loadGuestWallet, restoreGuestWallet, signWithGuest, type GuestWallet } from "./burner";

export type WalletErrorCode = "no_wallet" | "cancelled" | "no_sign" | "no_address" | "mismatch" | "failed";

/** A wallet problem with a message that can go straight into the UI. */
export class WalletError extends Error {
  readonly code: WalletErrorCode;
  constructor(code: WalletErrorCode, message: string) {
    super(message);
    this.name = "WalletError";
    this.code = code;
  }
}

interface PublicKeyLike {
  toBase58?(): string;
  toString(): string;
}

interface InjectedProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  isBackpack?: boolean;
  publicKey?: PublicKeyLike | null;
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey?: PublicKeyLike | null } | void | boolean>;
  disconnect?(): Promise<void> | void;
  signMessage?(message: Uint8Array, display?: "utf8" | "hex"): Promise<unknown>;
  /** takes and returns a @solana/web3.js Transaction */
  signTransaction?(tx: unknown): Promise<unknown>;
  on?(event: string, cb: (...args: unknown[]) => void): unknown;
  off?(event: string, cb: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, cb: (...args: unknown[]) => void): unknown;
}

/** Wallet Standard shapes (the subset we use). */
interface StdAccount {
  readonly address: string;
  readonly publicKey: Uint8Array;
  readonly chains: readonly string[];
  readonly features: readonly string[];
}
interface StdWallet {
  readonly version: string;
  readonly name: string;
  readonly icon: string;
  readonly chains: readonly string[];
  readonly features: Readonly<Record<string, unknown>>;
  readonly accounts: readonly StdAccount[];
}
interface StdConnectFeature {
  connect(input?: { silent?: boolean }): Promise<{ accounts: readonly StdAccount[] }>;
}
interface StdDisconnectFeature {
  disconnect(): Promise<void>;
}
interface StdEventsFeature {
  on(event: "change", listener: (props: { accounts?: readonly StdAccount[] }) => void): () => void;
}
interface StdSignTransactionFeature {
  signTransaction(...inputs: Array<{ account: StdAccount; transaction: Uint8Array; chain?: string }>): Promise<Array<{ signedTransaction: Uint8Array }>>;
}
interface StdSignMessageFeature {
  signMessage(...inputs: Array<{ account: StdAccount; message: Uint8Array }>): Promise<Array<{ signedMessage: Uint8Array; signature: Uint8Array }>>;
}

export interface WalletInfo {
  id: string;
  name: string;
  icon?: string;
  kind: "injected" | "standard";
  /** can sign a message (needed to sign in) */
  canSign: boolean;
}

interface Entry extends WalletInfo {
  injected?: InjectedProvider;
  std?: StdWallet;
}

type W = Window & {
  phantom?: { solana?: InjectedProvider };
  solflare?: InjectedProvider;
  backpack?: InjectedProvider & { solana?: InjectedProvider };
  solana?: InjectedProvider;
};

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isAddress(s: unknown): s is string {
  if (typeof s !== "string" || !ADDRESS_RE.test(s)) return false;
  try {
    return bs58.decode(s).length === 32;
  } catch {
    return false;
  }
}

/** "7xKX…AbCd" */
export function shortAddr(a: string): string {
  return a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ------------------------------------------------------------------ Wallet Standard discovery

const stdWallets = new Set<StdWallet>();
const listChangeListeners = new Set<() => void>();
let discovered = false;

function isSolanaStd(w: unknown): w is StdWallet {
  const s = w as StdWallet;
  return !!s && typeof s.name === "string" && Array.isArray(s.chains) && s.chains.some((c) => typeof c === "string" && c.startsWith("solana:")) &&
    !!s.features && typeof s.features === "object" && "standard:connect" in s.features;
}

function emitListChange() {
  for (const cb of listChangeListeners) {
    try {
      cb();
    } catch (e) {
      console.warn("[wallet] listener failed", e);
    }
  }
}

/** Start listening for Wallet Standard wallets (runs once, on import). */
export function discoverWallets() {
  if (discovered || typeof window === "undefined") return;
  discovered = true;
  const api = Object.freeze({
    register(...wallets: unknown[]) {
      const added = wallets.filter(isSolanaStd);
      for (const w of added) stdWallets.add(w);
      if (added.length) emitListChange();
      return () => {
        for (const w of added) stdWallets.delete(w);
        if (added.length) emitListChange();
      };
    },
  });
  try {
    window.addEventListener("wallet-standard:register-wallet", (e: Event) => {
      const cb = (e as CustomEvent<unknown>).detail;
      if (typeof cb === "function") {
        try {
          (cb as (a: typeof api) => void)(api);
        } catch (err) {
          console.warn("[wallet] a wallet failed to register", err);
        }
      }
    });
  } catch {
    /* no events here */
  }
  try {
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  } catch {
    /* no events here */
  }
}

/** Called when a wallet registers late (extensions can load after the page). Returns an unsubscribe. */
export function onWalletsChanged(cb: () => void): () => void {
  listChangeListeners.add(cb);
  return () => listChangeListeners.delete(cb);
}

function entries(): Entry[] {
  discoverWallets();
  const out: Entry[] = [];
  if (typeof window === "undefined") return out;
  const w = window as W;
  const providers = new Set<unknown>();
  const addInjected = (id: string, name: string, p: InjectedProvider | undefined) => {
    if (!p || typeof p.connect !== "function" || providers.has(p)) return;
    providers.add(p);
    out.push({ id, name, kind: "injected", canSign: typeof p.signMessage === "function", injected: p });
  };
  addInjected("phantom", "Phantom", w.phantom?.solana ?? (w.solana?.isPhantom ? w.solana : undefined));
  addInjected("solflare", "Solflare", w.solflare ?? (w.solana?.isSolflare ? w.solana : undefined));
  addInjected("backpack", "Backpack", w.backpack?.solana ?? w.backpack ?? (w.solana?.isBackpack ? w.solana : undefined));
  for (const s of stdWallets) {
    const id = slug(s.name);
    if (out.some((o) => o.id === id || slug(o.name) === id)) {
      // the same wallet is also injected: keep one entry, but prefer the standard interface if the injected
      // one can't sign
      const o = out.find((x) => x.id === id || slug(x.name) === id)!;
      if (!o.canSign && "solana:signMessage" in s.features) Object.assign(o, { kind: "standard", std: s, injected: undefined, canSign: true, icon: s.icon });
      else o.icon ??= s.icon;
      continue;
    }
    out.push({ id: `std:${id}`, name: s.name, icon: s.icon, kind: "standard", canSign: "solana:signMessage" in s.features, std: s });
  }
  // a window.solana nobody claimed (some other wallet)
  if (w.solana && !providers.has(w.solana) && !out.some((o) => o.injected === w.solana)) addInjected("solana", "Solana wallet", w.solana);
  return out;
}

/** Every Solana wallet in this browser (injected first, Phantom first). */
export function listWallets(): WalletInfo[] {
  return entries().map(({ id, name, icon, kind, canSign }) => ({ id, name, icon, kind, canSign }));
}

// ------------------------------------------------------------------ connection

interface Active {
  entry: Entry;
  address: string;
  account?: StdAccount;
  unsub: Array<() => void>;
}

let active: Active | null = null;
const accountListeners = new Set<(address: string | null) => void>();

function emitAccount(address: string | null) {
  for (const cb of accountListeners) {
    try {
      cb(address);
    } catch (e) {
      console.warn("[wallet] account listener failed", e);
    }
  }
}

/** The connected address, if any. */
export function connectedAddress(): string | null {
  return active?.address ?? null;
}

/** Account switched (new address) or wallet locked/disconnected (null). Returns an unsubscribe. */
export function onAccountChange(cb: (address: string | null) => void): () => void {
  accountListeners.add(cb);
  return () => accountListeners.delete(cb);
}

function keyToBase58(k: unknown): string {
  if (!k) return "";
  if (typeof k === "string") return k;
  const pk = k as PublicKeyLike;
  try {
    return pk.toBase58?.() ?? pk.toString();
  } catch {
    return "";
  }
}

function friendly(err: unknown, name: string, what: "connect" | "sign" | "tx"): WalletError {
  if (err instanceof WalletError) return err;
  const e = err as { code?: unknown; message?: unknown; name?: unknown } | null;
  const msg = typeof e?.message === "string" ? e.message : typeof err === "string" ? err : "";
  const code = typeof e?.code === "number" ? e.code : null;
  if (code === 4001 || /reject|denied|cancel|declin|closed|abort|dismiss/i.test(msg) || e?.name === "WalletSignMessageError" && /user/i.test(msg)) {
    return new WalletError("cancelled", what === "connect" ? `You cancelled the connection in ${name}.` : what === "tx" ? `You cancelled the transaction in ${name}. Nothing was sent.` : `You cancelled the signature in ${name}. Signing is free and sends no transaction.`);
  }
  if (code === 4100 || /unauthori[sz]ed|not connected/i.test(msg)) return new WalletError("failed", `${name} isn't connected to this site yet. Try again and approve the connection.`);
  if (/locked/i.test(msg)) return new WalletError("failed", `Unlock ${name} and try again.`);
  return new WalletError("failed", what === "connect" ? `${name} couldn't connect${msg ? `: ${msg}` : "."}` : `${name} couldn't sign${msg ? `: ${msg}` : "."}`);
}

function isSolAccount(a: StdAccount | undefined): a is StdAccount {
  return !!a && isAddress(a.address) && (!a.chains?.length || a.chains.some((c) => c.startsWith("solana:")));
}

function setActive(entry: Entry, address: string, account?: StdAccount) {
  const unsub: Array<() => void> = [];
  if (entry.std) {
    const ev = entry.std.features["standard:events"] as StdEventsFeature | undefined;
    if (ev && typeof ev.on === "function") {
      try {
        unsub.push(ev.on("change", ({ accounts }) => {
          if (!accounts || !active || active.entry !== entry) return;
          const a = accounts.find(isSolAccount);
          if (!a) {
            active = null;
            emitAccount(null);
          } else if (a.address !== active.address) {
            active.address = a.address;
            active.account = a;
            emitAccount(a.address);
          }
        }));
      } catch {
        /* wallet without events */
      }
    }
  } else if (entry.injected) {
    const p = entry.injected;
    const onChanged = (...args: unknown[]) => {
      if (!active || active.entry !== entry) return;
      const addr = keyToBase58(args[0]) || keyToBase58(p.publicKey);
      if (!isAddress(addr)) {
        emitAccount(null);
        return;
      }
      if (addr !== active.address) {
        active.address = addr;
        emitAccount(addr);
      }
    };
    const onDisconnect = () => {
      if (!active || active.entry !== entry) return;
      active.unsub.forEach((f) => f());
      active = null;
      emitAccount(null);
    };
    if (typeof p.on === "function") {
      try {
        p.on("accountChanged", onChanged);
        p.on("disconnect", onDisconnect);
        unsub.push(() => {
          const off = (p.off ?? p.removeListener)?.bind(p);
          off?.("accountChanged", onChanged);
          off?.("disconnect", onDisconnect);
        });
      } catch {
        /* provider without events */
      }
    }
  }
  active = { entry, address, account, unsub };
}

/** Connect a wallet (default: the first one found). Resolves with its address. */
export async function connect(walletId?: string): Promise<string> {
  const list = entries();
  const entry = walletId ? list.find((e) => e.id === walletId) : list[0];
  if (!entry) {
    throw new WalletError("no_wallet", list.length
      ? "That wallet isn't available in this browser any more. Reload and pick another."
      : "No Solana wallet found in this browser. Install Phantom, Solflare or Backpack, then reload the page.");
  }
  if (active && active.entry.id === entry.id && isAddress(active.address)) return active.address;
  if (active) await disconnect();
  try {
    if (entry.std) {
      const f = entry.std.features["standard:connect"] as StdConnectFeature;
      const res = await f.connect();
      const acct = res?.accounts?.find(isSolAccount) ?? entry.std.accounts.find(isSolAccount);
      if (!acct) throw new WalletError("no_address", `${entry.name} didn't share a Solana account.`);
      setActive(entry, acct.address, acct);
    } else if (entry.injected) {
      const p = entry.injected;
      const res = await p.connect();
      const key = (res && typeof res === "object" && "publicKey" in res ? res.publicKey : null) ?? p.publicKey;
      const addr = keyToBase58(key);
      if (!isAddress(addr)) throw new WalletError("no_address", `${entry.name} didn't share an address.`);
      setActive(entry, addr);
    }
  } catch (err) {
    throw friendly(err, entry.name, "connect");
  }
  emitAccount(active!.address);
  return active!.address;
}

/** 64 bytes from whatever shape a wallet hands back. */
function toSignatureBytes(raw: unknown, depth = 0): Uint8Array | null {
  if (raw == null || depth > 3) return null;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (Array.isArray(raw) && raw.every((n) => typeof n === "number")) return Uint8Array.from(raw as number[]);
  if (typeof raw === "string") {
    try {
      const b = bs58.decode(raw);
      if (b.length === 64) return b;
    } catch {
      /* not base58 */
    }
    try {
      const bin = atob(raw);
      if (bin.length === 64) return Uint8Array.from(bin, (c) => c.charCodeAt(0));
    } catch {
      /* not base64 */
    }
    return null;
  }
  if (typeof raw === "object") {
    const o = raw as { signature?: unknown; data?: unknown };
    return toSignatureBytes(o.signature ?? o.data, depth + 1);
  }
  return null;
}

/** Sign a UTF-8 message with the connected wallet → base58 ed25519 signature. */
export async function signMessage(text: string): Promise<string> {
  const a = active;
  if (!a) throw new WalletError("failed", "Connect a wallet first.");
  const { entry } = a;
  const message = new TextEncoder().encode(text);
  const noSign = () => new WalletError("no_sign", `${entry.name} can't sign messages, so it can't sign in to ${GAME.name}. Try Phantom, Solflare or Backpack.`);
  let raw: unknown;
  try {
    if (entry.std) {
      const f = entry.std.features["solana:signMessage"] as StdSignMessageFeature | undefined;
      if (!f || typeof f.signMessage !== "function") throw noSign();
      const account = a.account ?? entry.std.accounts.find((x) => x.address === a.address);
      if (!account) throw new WalletError("no_address", `${entry.name} has no account to sign with. Reconnect it.`);
      const out = await f.signMessage({ account, message });
      raw = out?.[0]?.signature;
    } else {
      const p = entry.injected!;
      if (typeof p.signMessage !== "function") throw noSign();
      raw = await p.signMessage(message, "utf8");
    }
  } catch (err) {
    throw friendly(err, entry.name, "sign");
  }
  const sig = toSignatureBytes(raw);
  if (!sig || sig.length !== 64) throw new WalletError("failed", `${entry.name} returned a signature we can't read.`);
  return bs58.encode(sig);
}

// ------------------------------------------------------------------ transactions (gas top-ups)

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** compact-u16 (Solana's "shortvec") at `at`: [value, bytes used] */
function shortvec(bytes: Uint8Array, at: number): [number, number] {
  let v = 0;
  for (let i = 0; i < 3; i++) {
    const b = bytes[at + i];
    v |= (b & 0x7f) << (7 * i);
    if (!(b & 0x80)) return [v, i + 1];
  }
  throw new WalletError("failed", "That transaction is malformed.");
}

/**
 * Sign a legacy transaction locally with a guest wallet: its key must be the fee payer (account 0), whose
 * signature goes in slot 0. No @solana/web3.js needed.
 */
function signLegacyWithGuest(raw: Uint8Array, g: GuestWallet): Uint8Array {
  const [n, used] = shortvec(raw, 0);
  const msgAt = used + 64 * n;
  const message = raw.slice(msgAt);
  if (message[0] & 0x80) throw new WalletError("failed", "Unexpected transaction format.");
  const [, kused] = shortvec(message, 3);
  const payer = bs58.encode(message.slice(3 + kused, 3 + kused + 32));
  if (payer !== g.address) throw new WalletError("mismatch", "That transaction isn't for this guest wallet.");
  const out = raw.slice();
  out.set(nacl.sign.detached(message, g.secretKey), used);
  return out;
}

/** Sign an unsigned transaction (base64) with `wallet` → the signed transaction, base64. */
export async function signTransaction(txBase64: string, wallet: string, cluster: "mainnet" | "devnet" | "localnet" = "mainnet"): Promise<string> {
  const raw = unb64(txBase64);
  const g = loadGuestWallet();
  if (g && g.address === wallet) return b64(signLegacyWithGuest(raw, g));
  // the session can outlive the wallet connection (a reload): reconnect, and make sure it's the same wallet
  if (!active || active.address !== wallet) {
    for (const e of entries()) {
      try {
        if ((await connect(e.id)) === wallet) break;
      } catch {
        /* try the next wallet */
      }
    }
  }
  const a = active;
  if (!a || a.address !== wallet) throw new WalletError("mismatch", `Switch your wallet to ${shortAddr(wallet)} (the one you signed in with) and try again.`);
  const { entry } = a;
  try {
    const std = entry.std?.features["solana:signTransaction"] as StdSignTransactionFeature | undefined;
    if (entry.std && std && typeof std.signTransaction === "function") {
      const account = a.account ?? entry.std.accounts.find((x) => x.address === a.address);
      if (!account) throw new WalletError("no_address", `${entry.name} has no account to sign with. Reconnect it.`);
      const out = await std.signTransaction({ account, transaction: raw, chain: `solana:${cluster}` });
      const signed = out?.[0]?.signedTransaction;
      if (!signed) throw new WalletError("failed", `${entry.name} didn't return the signed transaction.`);
      return b64(signed);
    }
    const p = entry.injected;
    if (!p || typeof p.signTransaction !== "function") throw new WalletError("no_sign", `${entry.name} can't sign transactions here. Try Phantom, Solflare or Backpack.`);
    const { Transaction } = await import("@solana/web3.js");
    const signed = (await p.signTransaction(Transaction.from(raw))) as { serialize(o?: { requireAllSignatures?: boolean; verifySignatures?: boolean }): Uint8Array };
    return b64(new Uint8Array(signed.serialize({ requireAllSignatures: false, verifySignatures: false })));
  } catch (err) {
    throw friendly(err, entry.name, "tx");
  }
}

/** Disconnect the active wallet (and forget it here). */
export async function disconnect(): Promise<void> {
  const a = active;
  if (!a) return;
  active = null;
  a.unsub.forEach((f) => {
    try {
      f();
    } catch {
      /* already gone */
    }
  });
  try {
    if (a.entry.std) await (a.entry.std.features["standard:disconnect"] as StdDisconnectFeature | undefined)?.disconnect();
    else await a.entry.injected?.disconnect?.();
  } catch {
    /* wallet already disconnected */
  }
  emitAccount(null);
}

/**
 * Full sign-in: connect → nonce → sign the server's exact message → verify. The session token is stored by
 * `api.verify`. `player` is null for a new wallet (ask for a username next).
 */
export async function signIn(api: GameApi, walletId?: string): Promise<{ wallet: string; token: string; player: PlayerView | null }> {
  const wallet = await connect(walletId);
  const { nonce, message } = await api.nonce(wallet);
  if (!message.includes(wallet)) throw new WalletError("mismatch", "The sign-in message is for a different wallet. Reload and try again.");
  const signature = await signMessage(message);
  const { token, player } = await api.verify(wallet, signature, nonce);
  return { wallet, token, player };
}

/** Sign in with a guest wallet made in this browser (burner.ts): same server flow, signed locally. */
export async function signInGuest(api: GameApi, g: GuestWallet): Promise<{ wallet: string; token: string; player: PlayerView | null }> {
  const { nonce, message } = await api.nonce(g.address);
  if (!message.includes(g.address)) throw new WalletError("mismatch", "The sign-in message is for a different wallet. Reload and try again.");
  const { token, player } = await api.verify(g.address, signWithGuest(g, message), nonce);
  return { wallet: g.address, token, player };
}

/** The game controller's WalletPort over this module. */
export class WalletConnector implements WalletPort {
  constructor(private api: GameApi) {}

  list(): WalletInfo[] {
    return listWallets();
  }

  async signIn(id: string): Promise<{ wallet: string; player: PlayerView | null }> {
    const r = await signIn(this.api, id);
    return { wallet: r.wallet, player: r.player };
  }

  /** the guest wallet saved in this browser, if any */
  guest(): { address: string } | null {
    const g = loadGuestWallet();
    return g ? { address: g.address } : null;
  }

  /** a brand-new guest wallet (replaces any saved one): the secret is for the player to save, once */
  createGuest(): { address: string; secret: string } {
    const { wallet, secret } = createGuestWallet();
    return { address: wallet.address, secret };
  }

  /** bring back a guest wallet from its saved secret key (throws a readable error on a bad key) */
  restoreGuest(secret: string): { address: string } {
    return { address: restoreGuestWallet(secret).address };
  }

  async signInGuest(): Promise<{ wallet: string; player: PlayerView | null }> {
    const g = loadGuestWallet();
    if (!g) throw new WalletError("no_wallet", "No guest wallet in this browser yet.");
    const r = await signInGuest(this.api, g);
    return { wallet: r.wallet, player: r.player };
  }

  signTransaction(txBase64: string, wallet: string, cluster: "mainnet" | "devnet" | "localnet"): Promise<string> {
    return signTransaction(txBase64, wallet, cluster);
  }

  disconnect(): Promise<void> {
    this.api.clearSession();
    return disconnect();
  }
}

discoverWallets();
