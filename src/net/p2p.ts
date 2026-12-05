// Who else is here: browsers find each other through public Nostr relays (trystero) and then talk directly over
// WebRTC. Nothing here is authoritative (the server is): presence only moves other players' avatars around,
// carries emotes / short chat, and pings a mine owner instantly when someone knocks on their portal.
//
//   const presence = new Presence();            // implements the game's PresencePort (src/game/ports.ts)
//   presence.join("surface");                   // room "surface-v1"; join("mine", ownerWallet) → "mine-<wallet>"
//   presence.hello({ name, company, level, guest, color, wallet });
//   presence.state({ pos, yaw, pitch, anim });   // call at ~10 Hz (throttled + quantised here)
//   presence.onPeer = (ev) => ...                // join / leave / hello / state (state.t = local sample time, ms)
//
// Wire format (all small JSON): "hi" profile · "st" [seq, ts, x, y, z (cm), yaw, pitch (mrad), anim, -1 (was the held tool)] ·
// "ev" {t: knock|emote|chat} · "hq" hello request (when a peer's states arrive but its hello never did).
// Every incoming value is validated and clamped: peers are strangers.
// If WebRTC or the relays are unavailable everything degrades to a silent no-op (single player still works).
import { getRelaySockets, joinRoom, selfId } from "trystero";
import type { AnimState, PresencePort, PresenceProfile } from "../game/ports";

export type { AnimState, PresenceProfile };
export type PresenceKind = "surface" | "mine";
export type PresenceStatus = "idle" | "connecting" | "online" | "offline";
export type Emote = "wave" | "cheer" | "point" | "thumbsup";

export const ANIMS: AnimState[] = ["idle", "walk", "run", "sit", "operate"];
export const EMOTES: Emote[] = ["wave", "cheer", "point", "thumbsup"];
export const APP_ID = "motherlode-v1";
/**
 * Big public relays (all answered a websocket upgrade on 2026-10-14). trystero's own pick for our app id
 * included nostr.robosats.org, which is dead (502) and filled the console with errors. Every client must use
 * the same list to find each other.
 */
export const RELAYS = ["wss://nos.lol", "wss://relay.damus.io", "wss://relay.primal.net", "wss://nostr.mom", "wss://relay.snort.social"];
export const SURFACE_ROOM = "surface-v1";

/** A remote player's pose, as handed to avatars. `t` = when it was sampled, on this page's performance.now() clock. */
export interface PeerState {
  pos: [number, number, number];
  /** camera yaw (Player.yaw: 0 looks along −Z) */
  yaw: number;
  pitch: number;
  anim: AnimState;
  t: number;
}

export type PeerEvent =
  /** "let me in": `owner` = the mine owner's full wallet, `from` = wallet or guest id */
  | { t: "knock"; owner: string; from: string; name: string; requestId: string }
  | { t: "emote"; e: Emote }
  | { t: "chat"; m: string };

export interface PeerInfo {
  id: string;
  profile: PresenceProfile | null;
  state: PeerState | null;
  joinedAt: number;
  lastSeen: number;
  /** receive-time minus send-time floor (ms): maps their clock onto ours */
  offset: number | null;
  seq: number;
  lastHq: number;
  chatTimes: number[];
}

export interface PresenceOptions {
  appId?: string;
  /** above this many peers: a warning + a lower state rate */
  maxPeers?: number;
  /** state messages per second (default 10) */
  rateHz?: number;
  /** custom Nostr relays (default: RELAYS) */
  relayUrls?: string[];
}

type Room = ReturnType<typeof joinRoom>;
type SendFn = (data: unknown, target?: string) => void;

const CHAT_MAX = 140;
const NAME_RE_STRIP = /[\u0000-\u001f\u007f-\u009f<>]/g;

function cleanText(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(NAME_RE_STRIP, "").replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function cleanProfile(v: unknown): PresenceProfile | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  const name = cleanText(p.name, 24);
  if (!name) return null;
  const color = typeof p.color === "string" && /^#[0-9a-fA-F]{6}$/.test(p.color) ? p.color : "#5c6f86";
  const level = typeof p.level === "number" && Number.isFinite(p.level) ? Math.max(0, Math.min(99, Math.round(p.level))) : 0;
  return { name, company: cleanText(p.company, 32), level, guest: p.guest === true, color, wallet: cleanText(p.wallet, 16) };
}

function parseEvent(v: unknown): PeerEvent | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (e.t === "knock") {
    const owner = cleanText(e.owner, 64), from = cleanText(e.from, 64), requestId = cleanText(e.requestId, 64);
    if (!owner || !requestId) return null;
    return { t: "knock", owner, from, name: cleanText(e.name, 24) || "Someone", requestId };
  }
  if (e.t === "emote") return EMOTES.includes(e.e as Emote) ? { t: "emote", e: e.e as Emote } : null;
  if (e.t === "chat") {
    const m = cleanText(e.m, CHAT_MAX);
    return m ? { t: "chat", m } : null;
  }
  return null;
}

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const short = (w: string) => (w.length > 10 ? `${w.slice(0, 4)}…${w.slice(-4)}` : w);

export class Presence implements PresencePort {
  readonly selfId: string = selfId;
  readonly appId: string;
  status: PresenceStatus = "idle";
  roomName: string | null = null;
  kind: PresenceKind | null = null;
  readonly peers = new Map<string, PeerInfo>();
  /** your full wallet: knocks addressed to it fire onKnock (falls back to matching hello.wallet's short form) */
  myWallet: string | null = null;
  maxPeers: number;
  /** relay sockets currently open */
  relays = 0;

  // PresencePort
  onKnock: ((from: string, requestId: string, name: string) => void) | null = null;
  onPeer: ((ev: { type: "join" | "leave" | "hello" | "state"; id: string; profile?: PresenceProfile; state?: unknown }) => void) | null = null;
  // extras
  onEvent: ((id: string, ev: PeerEvent) => void) | null = null;
  onStatus: ((s: PresenceStatus) => void) | null = null;
  onWarn: ((msg: string) => void) | null = null;

  private room: Room | null = null;
  private sendHi: SendFn = () => {};
  private sendSt: SendFn = () => {};
  private sendEv: SendFn = () => {};
  private sendHq: SendFn = () => {};
  private profile: PresenceProfile | null = null;
  private rateHz: number;
  private relayUrls?: string[];
  private seq = 0;
  private lastSent = 0;
  private lastAnim = -1;
  private lastKey = "";
  private lastChat = 0;
  private warned = false;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private onPageHide = () => this.leave();

  constructor(opts: PresenceOptions = {}) {
    this.appId = opts.appId ?? APP_ID;
    this.maxPeers = opts.maxPeers ?? 30;
    this.rateHz = opts.rateHz ?? 10;
    this.relayUrls = opts.relayUrls ?? RELAYS;
    if (typeof window !== "undefined") window.addEventListener("pagehide", this.onPageHide);
  }

  get count(): number {
    return this.peers.size;
  }

  /** "surface-v1" or "mine-<ownerWallet>"; switching rooms leaves the old one. */
  join(kind: PresenceKind, id?: string): void {
    if (kind === "mine" && !id) {
      console.warn("[presence] join('mine') needs the owner's wallet");
      return;
    }
    const name = kind === "surface" ? SURFACE_ROOM : `mine-${id}`;
    if (this.room && this.roomName === name) return;
    this.leave();
    this.roomName = name;
    this.kind = kind;
    if (typeof RTCPeerConnection === "undefined" || typeof WebSocket === "undefined") {
      this.setStatus("offline");
      return;
    }
    let room: Room;
    try {
      room = joinRoom(
        { appId: this.appId, ...(this.relayUrls ? { relayConfig: { urls: this.relayUrls } } : {}) },
        name,
        { onJoinError: (d) => console.warn(`[presence] couldn't join ${d.roomId}: ${d.error}`) },
      );
    } catch (e) {
      console.warn("[presence] multiplayer unavailable", e);
      this.setStatus("offline");
      return;
    }
    this.room = room;
    const hi = room.makeAction("hi");
    const st = room.makeAction("st");
    const ev = room.makeAction("ev");
    const hq = room.makeAction("hq");
    const wrap = (a: { send: (d: never, o?: { target?: string }) => Promise<void> }): SendFn => (d, target) => {
      a.send(d as never, target ? { target } : undefined).catch(() => {});
    };
    this.sendHi = wrap(hi);
    this.sendSt = wrap(st);
    this.sendEv = wrap(ev);
    this.sendHq = wrap(hq);
    hi.onMessage = (d, { peerId }) => this.gotHello(peerId, d);
    st.onMessage = (d, { peerId }) => this.gotState(peerId, d);
    ev.onMessage = (d, { peerId }) => this.gotEvent(peerId, d);
    hq.onMessage = (_d, { peerId }) => {
      if (this.profile && this.room === room) this.sendHi(this.profile, peerId);
    };
    room.onPeerJoin = (peerId) => {
      if (this.room !== room) return;
      this.info(peerId);
      this.setStatus("online");
      if (this.profile) this.sendHi(this.profile, peerId);
      this.onPeer?.({ type: "join", id: peerId });
      if (this.peers.size > this.maxPeers && !this.warned) {
        this.warned = true;
        const msg = `${this.peers.size} players in ${name}: over the ${this.maxPeers}-peer comfort limit, sending fewer updates`;
        console.warn(`[presence] ${msg}`);
        this.onWarn?.(msg);
      }
    };
    room.onPeerLeave = (peerId) => {
      if (this.room !== room || !this.peers.has(peerId)) return;
      this.peers.delete(peerId);
      this.onPeer?.({ type: "leave", id: peerId });
    };
    this.setStatus("connecting");
    this.pollRelays();
    this.statusTimer = setInterval(() => this.pollRelays(), 2000);
  }

  leave(): void {
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
    const room = this.room;
    this.room = null;
    if (room) room.leave().catch(() => {});
    const ids = [...this.peers.keys()];
    this.peers.clear();
    for (const id of ids) this.onPeer?.({ type: "leave", id });
    this.sendHi = this.sendSt = this.sendEv = this.sendHq = () => {};
    this.roomName = null;
    this.kind = null;
    this.warned = false;
    this.lastKey = "";
    if (this.status !== "offline") this.setStatus("idle");
  }

  hello(p: PresenceProfile): void {
    const clean = cleanProfile(p);
    if (!clean) return;
    this.profile = clean;
    if (this.room && this.peers.size) this.sendHi(clean);
  }

  state(s: { pos: [number, number, number]; yaw: number; pitch: number; anim: AnimState }): void {
    const now = performance.now();
    const anim = Math.max(0, ANIMS.indexOf(s.anim));
    const changed = anim !== this.lastAnim;
    const n = this.peers.size;
    const hz = n > this.maxPeers ? 4 : n > 16 ? 7 : this.rateHz;
    if (!changed && now - this.lastSent < 1000 / hz - 12) return;
    const [x, y, z] = s.pos;
    if (![x, y, z, s.yaw, s.pitch].every(Number.isFinite)) return;
    const body = [Math.round(x * 100), Math.round(y * 100), Math.round(z * 100), Math.round(wrapAngle(s.yaw) * 1000), Math.round(s.pitch * 1000), anim, -1];
    const key = body.join(",");
    // standing still: a 1 Hz keep-alive is enough
    if (!changed && key === this.lastKey && now - this.lastSent < 1000) return;
    this.lastSent = now;
    this.lastAnim = anim;
    this.lastKey = key;
    this.seq = (this.seq + 1) & 0xffff;
    if (this.room && n) this.sendSt([this.seq, Math.round(now), ...body]);
  }

  knock(owner: string, requestId: string, name: string): void {
    const from = this.myWallet ?? (this.profile && !this.profile.guest ? this.profile.wallet : `guest:${this.selfId}`);
    this.emit({ t: "knock", owner, from, name: cleanText(name, 24), requestId });
  }

  emote(e: Emote): void {
    this.emit({ t: "emote", e });
  }

  /** short chat line; false when rate limited or empty */
  chat(text: string): boolean {
    const m = cleanText(text, CHAT_MAX);
    const now = performance.now();
    if (!m || now - this.lastChat < 1200) return false;
    this.lastChat = now;
    this.emit({ t: "chat", m });
    return true;
  }

  emit(ev: PeerEvent, target?: string): void {
    if (!this.room || !this.peers.size) return;
    if (target && !this.peers.has(target)) return;
    this.sendEv(ev, target);
  }

  dispose(): void {
    this.leave();
    if (typeof window !== "undefined") window.removeEventListener("pagehide", this.onPageHide);
    this.onPeer = this.onKnock = this.onEvent = this.onStatus = this.onWarn = null;
  }

  // ------------------------------------------------------------------ internals

  private setStatus(s: PresenceStatus) {
    if (s === this.status) return;
    this.status = s;
    this.onStatus?.(s);
  }

  private pollRelays() {
    let open = 0;
    try {
      const socks = (getRelaySockets as () => Record<string, WebSocket>)() ?? {};
      for (const ws of Object.values(socks)) if (ws && ws.readyState === 1) open++;
    } catch {
      open = 0;
    }
    this.relays = open;
    if (this.room) this.setStatus(open > 0 || this.peers.size > 0 ? "online" : "connecting");
  }

  private info(id: string): PeerInfo {
    let p = this.peers.get(id);
    if (!p) {
      const now = performance.now();
      p = { id, profile: null, state: null, joinedAt: now, lastSeen: now, offset: null, seq: -1, lastHq: 0, chatTimes: [] };
      this.peers.set(id, p);
    }
    return p;
  }

  private gotHello(id: string, d: unknown) {
    const prof = cleanProfile(d);
    if (!prof) return;
    const p = this.info(id);
    p.profile = prof;
    p.lastSeen = performance.now();
    this.onPeer?.({ type: "hello", id, profile: prof });
  }

  private gotState(id: string, d: unknown) {
    if (!Array.isArray(d) || d.length < 9) return;
    for (let i = 0; i < 9; i++) if (typeof d[i] !== "number" || !Number.isFinite(d[i])) return;
    const [seq, ts, xc, yc, zc, ym, pm, ai] = d as number[];
    const p = this.info(id);
    // drop out-of-order packets (16-bit wrap-around compare)
    if (p.seq >= 0) {
      const diff = (seq - p.seq) & 0xffff;
      if (diff === 0 || diff > 0x8000) return;
    }
    p.seq = seq & 0xffff;
    const arrival = performance.now();
    const off = arrival - ts;
    // floor filter: the fastest packet defines the mapping; creep up slowly if the path got slower
    if (p.offset === null || off < p.offset) p.offset = off;
    else p.offset += (off - p.offset) * 0.02;
    const clamp = (v: number, lim: number) => Math.max(-lim, Math.min(lim, v));
    const st: PeerState = {
      pos: [clamp(xc / 100, 1e5), clamp(yc / 100, 1e5), clamp(zc / 100, 1e5)],
      yaw: clamp(ym / 1000, 4),
      pitch: clamp(pm / 1000, 1.6),
      anim: ANIMS[ai] ?? "idle",
      t: ts + p.offset,
    };
    p.state = st;
    p.lastSeen = arrival;
    this.onPeer?.({ type: "state", id, state: st });
    // their hello got lost (or we joined mid-stream): ask again, politely
    if (!p.profile && arrival - p.joinedAt > 2000 && arrival - p.lastHq > 4000) {
      p.lastHq = arrival;
      this.sendHq({}, id);
    }
  }

  private gotEvent(id: string, d: unknown) {
    const e = parseEvent(d);
    if (!e) return;
    const p = this.info(id);
    if (e.t === "chat") {
      const now = performance.now();
      p.chatTimes = p.chatTimes.filter((t) => now - t < 10_000);
      if (p.chatTimes.length >= 5) return;
      p.chatTimes.push(now);
    }
    if (e.t === "knock") {
      const mine = this.myWallet ? e.owner === this.myWallet : !!this.profile && !this.profile.guest && !!this.profile.wallet && short(e.owner) === this.profile.wallet;
      if (!mine) return;
      this.onKnock?.(e.from, e.requestId, e.name);
    }
    this.onEvent?.(id, e);
  }
}
