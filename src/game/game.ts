// The game controller: title → sign in (wallet or guest wallet, or just look around) → the surface; walking into a portal loads your mine (or a
// tour of someone else's); the computer, the cage, the gas generator, buying and unlocking levels; heartbeats
// (online + tour requests), world refreshes, the tutorial (with its arrows), the #1 goal after it, presence.
// Only machines mine: once the tutorial has set the mine up, the one chore is keeping the gas tank full (gallons,
// bought with the gas token).
// Worlds, UI, server and wallet are reached only through the interfaces in src/core/types.ts and ./ports.ts.
import * as THREE from "three";
import { DEPTH_DEFS, DEPTHS, DEV, GAME, MACHINES, MICRO, TANK_MAX_GALLONS, TANK_MAX_MICRO, machinesOfTier, type Depth } from "../../shared/catalog";
import { TUTORIAL, gasNow } from "../../shared/economy";
import type { BuyReq, ConfigView, MineView, PlayerView, PublicClaim, VisitPolicy, VisitRequest } from "../../shared/types";
import type { Engine } from "../core/engine";
import { pickInteractable } from "../core/interact";
import type { Physics } from "../core/physics";
import type { GasBoard, Interactable, MineInit, MineLevel, MineWorld, SurfaceInit, SurfaceWorld, World, WorldContext } from "../core/types";
import type { AnimState, ComputerApp, NetPort, PresencePort, PresenceProfile, UiPort, WalletPort } from "./ports";
import { goalText, inferStep, tutorialView, type Target } from "./tutorial";
import { raceFeed } from "../ui/race";
import { raceView } from "../race/view";
import { flashlight } from "../core/flashlight";
import { DuelController } from "./duel";
import type { ChatPanel } from "../ui/chat";
import { nextRaceId, type RaceBoard } from "../../shared/race";

export interface AvatarsLike {
  add(id: string, profile: PresenceProfile): void;
  setProfile?(id: string, profile: PresenceProfile): void;
  setState(id: string, state: unknown, t: number): void;
  remove(id: string): void;
  update(dt: number, camera: THREE.Camera): void;
  setInMine?(inMine: boolean): void;
  dispose(): void;
}

export interface GameDeps {
  engine: Engine;
  ui: UiPort;
  net: NetPort;
  wallet: WalletPort;
  presence: PresencePort | null;
  createSurface: (ctx: WorldContext, init: SurfaceInit) => Promise<SurfaceWorld>;
  createMine: (ctx: WorldContext, init: MineInit) => Promise<MineWorld>;
  createAvatars?: (scene: THREE.Scene) => AvatarsLike;
  /** town chat panel (src/ui/chat.ts) */
  chat?: ChatPanel;
}

interface Visit {
  owner: string;
  company: string;
  username: string;
  plotId: number;
  ticket?: string;
  depthsOpen: Depth[];
}

const SHIRTS = ["#5c6f86", "#7a4b3a", "#3f6b4f", "#6b5a86", "#8a6d3b", "#4a6f7a", "#7d3f55", "#5a5f66"];

export function fmtCoins(micro: number): string {
  const c = micro / MICRO;
  return c >= 100 ? c.toLocaleString("en-US", { maximumFractionDigits: 0 }) : c.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: c < 1 && c > 0 ? 2 : 0 });
}
export function fmtGal(microGal: number): string {
  const g = microGal / MICRO;
  return g.toLocaleString("en-US", { maximumFractionDigits: g >= 10 ? 0 : 1 });
}
export function fmtCash(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

export function mineViewFromPlayer(p: PlayerView, now: number): MineView {
  return {
    owner: { wallet: p.wallet, username: p.username, company: p.claim?.company ?? "", level: p.level, plotId: p.claim?.plotId ?? 0 },
    depthsOpen: [...p.depthsOpen],
    faces: structuredClone(p.faces),
    powered: gasNow(p, now).powered,
    emptyAt: p.gas.emptyAt,
    lighting: p.lighting ?? 0,
    serverNow: p.serverNow,
  };
}

export class Game {
  config: ConfigView | null = null;
  player: PlayerView | null = null;
  guest = false;
  readonly guestId = Math.random().toString(36).slice(2, 10);
  readonly guestName = `Guest-${Math.floor(1000 + Math.random() * 9000)}`;
  claims: PublicClaim[] = [];
  mode: "title" | "play" = "title";
  where: "surface" | "mine" = "surface";
  surface: SurfaceWorld | null = null;
  mine: MineWorld | null = null;
  private ownMine: MineWorld | null = null;
  visiting: Visit | null = null;
  world: World | null = null;
  private avatars: AvatarsLike | null = null;
  private seated = false;
  private riding = false;
  private camTween: { from: THREE.Vector3; fromQ: THREE.Quaternion; to: THREE.Vector3; toQ: THREE.Quaternion; t: number; dur: number; done?: () => void } | null = null;
  private interact: Interactable | null = null;
  private localStep = 0;
  private seenRequests = new Set<string>();
  private lastCageY = 0;
  private time = 0;
  private last = performance.now();
  private presenceT = 0;
  private tutorialT = 0;
  private hudT = 0;
  private refreshMeTimer: number | undefined;
  private beatTimer: number | undefined;
  private busy = false;
  private flyAngle = 0;
  private color = SHIRTS[Math.floor(Math.random() * SHIRTS.length)];
  /** the tutorial's current world target (the HUD arrow follows it every frame) */
  private guideTarget: Target | null = null;
  /** gas reminders already shown for the current tank (keyed by when it runs dry) */
  private gasWarned = { tank: -1, low: false, out: false };

  private duel: DuelController;

  constructor(private d: GameDeps) {
    const { engine } = d;
    this.duel = new DuelController({
      net: d.net,
      ui: d.ui,
      engine,
      player: () => this.player,
      guest: () => this.guest,
      where: () => this.where,
      world: () => this.world,
      avatars: () => this.avatars as never,
      applyPlayer: (p) => this.applyPlayer(p),
      releaseMouse: () => this.releaseMouse(),
    });
    engine.player.onFootstep = () => this.footstep();
    engine.input.onUnlock = () => {
      // Esc while typing in chat: the browser drops the mouse first; that just cancels the chat line
      if (this.d.chat?.typing()) return this.d.chat.close();
      if (this.mode === "play" && !this.d.ui.blocking() && !this.seated) this.d.ui.pause.open();
    };
  }

  // ------------------------------------------------------------------ boot + title

  async boot() {
    const { ui, net } = this.d;
    const [config, world, board] = await Promise.all([
      net.config().catch(() => null),
      net.world().catch(() => ({ claims: [] as PublicClaim[], serverNow: Date.now() })),
      net.leaderboard().catch(() => []),
    ]);
    this.config = config;
    this.claims = world.claims;
    const surface = await this.d.createSurface(this.d.engine.ctx, { claims: this.claims, myPlotId: null, gas: this.gasBoard(), leaderboard: board });
    this.surface = surface;
    this.wireSurface(surface);
    this.setWorld(surface);
    requestAnimationFrame(() => this.frame());
    ui.hud.show(false);
    ui.title.show();
    if (!config) ui.title.setError("Can't reach the game server right now. You can still look around.");
    await this.titleFlow();
  }

  private async titleFlow() {
    const { ui, net, wallet } = this.d;
    const resume = net.hasSession() ? await net.me().catch(() => null) : null;
    for (;;) {
      // wallet extensions can inject after load: keep the list fresh while the menu waits
      const poll = window.setInterval(() => ui.title.setWallets?.(wallet.list()), 1000);
      const choice = await ui.title
        .choose({ wallets: wallet.list(), resume: resume?.username ?? null, guest: wallet.guest() })
        .finally(() => clearInterval(poll));
      try {
        if (choice.kind === "spectate") {
          this.guest = true;
          break;
        }
        if (choice.kind === "resume" && resume) {
          this.player = resume;
          break;
        }
        if (choice.kind === "wallet") {
          ui.title.setBusy("Approve the sign-in in your wallet…");
          const res = await wallet.signIn(choice.id);
          ui.title.setBusy(null);
          this.player = res.player ?? (await this.register());
          break;
        }
        if (choice.kind === "guest" || choice.kind === "guestNew" || choice.kind === "guestRestore") {
          // a guest plays with a real Solana wallet made in this browser: show its keys once, then sign in with it
          if (choice.kind === "guestRestore") wallet.restoreGuest(choice.secret);
          else if (choice.kind === "guestNew" || !wallet.guest()) await ui.title.showGuestKey(wallet.createGuest());
          ui.title.setBusy("Signing in…");
          const res = await wallet.signInGuest();
          ui.title.setBusy(null);
          this.player = res.player ?? (await this.register());
          break;
        }
      } catch (e) {
        ui.title.setBusy(null);
        ui.title.setError((e as Error).message);
      }
    }
    this.start();
  }

  /** a new wallet (or guest wallet) signs the miner's register: loops until the server accepts a username */
  private async register(): Promise<PlayerView> {
    const { ui, net } = this.d;
    let err: string | undefined;
    for (;;) {
      const name = await ui.title.askUsername(err);
      try {
        ui.title.setBusy("Registering…");
        return await net.profile(name);
      } catch (e) {
        err = (e as Error).message;
      } finally {
        ui.title.setBusy(null);
      }
    }
  }

  private start() {
    const { ui, engine, presence } = this.d;
    this.mode = "play";
    ui.title.hide();
    ui.hud.show(true);
    ui.hud.showGuest(this.guest, () => location.reload());
    this.d.chat?.start({ canPost: () => !!this.player && !this.guest, allowed: () => this.mode === "play" && !ui.blocking() && !this.seated });
    engine.input.allowLock = true;
    const p = this.player;
    if (p) {
      this.localStep = inferStep(p);
      this.applyPlayer(p);
    }
    const surface = this.surface!;
    if (p?.claim && this.localStep >= TUTORIAL.goToMine) {
      const exit = surface.portalExit(p.claim.plotId);
      engine.player.teleport(exit.pos, exit.yaw);
    } else engine.player.teleport(surface.spawn.pos, surface.spawn.yaw);
    surface.setClaims(this.claims, p?.claim?.plotId ?? null);
    presence?.join("surface");
    presence?.hello(this.profile());
    if (presence) {
      presence.onKnock = () => this.beatSoon();
      presence.onPeer = (ev) => this.onPeer(ev);
    }
    ui.hud.toast("info", "Click to look around · WASD to walk · E to use");
    setInterval(() => void this.heartbeat(), 30_000);
    setInterval(() => void this.refreshWorld(), 20_000);
    setInterval(() => void this.refreshConfig(), 60_000);
    setInterval(() => void this.refreshRace(), 10_000);
    raceView.onStale(() => void this.refreshRace());
    void this.refreshRace();
    void this.heartbeat();
    window.addEventListener("keydown", (e) => this.devKeys(e));
  }

  private profile(): PresenceProfile {
    const p = this.player;
    return {
      name: p?.username ?? this.guestName,
      company: p?.claim?.company ?? "",
      level: p?.level ?? 0,
      guest: !p,
      color: this.color,
      wallet: p ? `${p.wallet.slice(0, 4)}…${p.wallet.slice(-4)}` : "",
    };
  }

  private gasBoard(): GasBoard {
    const g = this.config?.gas;
    return { tokensPerGallon: g?.tokensPerGallon ?? 0, symbol: g?.symbol ?? null, launched: !!g?.mint, tankMax: g?.tankMaxGallons ?? TANK_MAX_GALLONS };
  }

  // ------------------------------------------------------------------ worlds

  private setWorld(w: World) {
    const { engine } = this.d;
    this.setInteract(null);
    this.world = w;
    engine.renderer.setScene(w.scene, w.post);
    engine.ctx.fx.attach(w.scene);
    engine.player.physics = w.physics as unknown as Physics;
    if (w.kind === "surface") engine.ctx.fx.setGround?.((x, y, z) => w.physics.groundAt(x, z, y + 0.5) ?? y - 1.5);
    this.avatars?.dispose();
    this.avatars = this.d.createAvatars?.(w.scene) ?? null;
    this.avatars?.setInMine?.(w.kind === "mine");
    engine.ctx.audio.ambience(w.kind);
  }

  private wireSurface(s: SurfaceWorld) {
    s.on.landOffice = () => this.openLandOffice();
    s.on.forSale = (id) => this.openLandOffice(id);
    s.on.portal = (id) => void this.portal(id);
    s.on.gasBoard = () => void this.gasStation();
    s.on.monument = () => void this.leaderboardInfo();
    s.on.races = () => void this.openRaces();
    s.on.devLink = () => this.openDevLink();
  }

  /** the statue in the square links to the developer's X profile */
  private openDevLink() {
    this.releaseMouse();
    const tab = window.open(DEV.url, "_blank", "noopener,noreferrer");
    this.d.ui.hud.toast("info", tab === null ? `${DEV.handle} opened in a new tab` : `${DEV.handle}: ${DEV.url}`);
  }

  private wireMine(m: MineWorld, role: "owner" | "visitor") {
    m.on.exit = () => void this.exitMine();
    m.on.elevator = (from) => void this.cage(from);
    m.on.shake = (s) => (this.d.engine.player.shake = Math.max(this.d.engine.player.shake, s));
    // nobody mines by hand any more: the old tool rack and ore bin are just part of the room
    m.on.toolRack = m.on.oreBin = undefined;
    if (role === "visitor") {
      m.on.computer = m.on.generator = undefined;
      m.on.face = undefined;
      m.on.blocked = undefined;
      m.on.payout = undefined;
      return;
    }
    m.on.computer = () => this.sitDown();
    m.on.generator = () => this.openComputer("gas");
    m.on.face = (depth, face) => this.openComputer("shop", { depth, face });
    m.on.blocked = (depth) => void this.excavate(depth);
    m.on.payout = (depth, face, micro) => this.payout(depth, face, micro);
  }

  async enterOwnMine() {
    const p = this.player;
    if (!p?.claim || this.busy) return;
    this.busy = true;
    try {
      await this.d.ui.hud.transition(`Entering ${p.claim.company} Mine`, async () => {
        const view = mineViewFromPlayer(p, this.d.net.now());
        if (!this.ownMine) {
          this.ownMine = await this.d.createMine(this.d.engine.ctx, { mine: view, role: "owner" });
          this.wireMine(this.ownMine, "owner");
        } else this.ownMine.setMine(view);
        this.ownMine.setGasGauge(this.gasFraction());
        this.mine = this.ownMine;
        this.where = "mine";
        this.setWorld(this.ownMine);
        this.d.engine.player.teleport(this.ownMine.spawn.pos, this.ownMine.spawn.yaw);
        this.d.presence?.join("mine", p.wallet);
        this.d.presence?.hello(this.profile());
      });
      if (this.localStep === TUTORIAL.goToMine) this.d.ui.hud.toast("info", "Your mine! Follow the arrow to your computer to set up your first work face.");
    } finally {
      this.busy = false;
    }
  }

  private async enterTour(claim: PublicClaim, ticket?: string) {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.d.ui.hud.transition(`Touring ${claim.company}`, async () => {
        const view = await this.d.net.mine(claim.wallet, ticket);
        const m = await this.d.createMine(this.d.engine.ctx, { mine: view, role: "visitor" });
        this.wireMine(m, "visitor");
        this.visiting = { owner: claim.wallet, company: claim.company, username: claim.username, plotId: claim.plotId, ticket, depthsOpen: [...view.depthsOpen] };
        this.mine = m;
        this.where = "mine";
        this.setWorld(m);
        this.d.engine.player.teleport(m.spawn.pos, m.spawn.yaw);
        this.d.presence?.join("mine", claim.wallet);
        this.d.presence?.hello(this.profile());
      });
      this.d.ui.hud.showTour({ company: claim.company, owner: claim.username }, () => void this.exitMine());
    } catch (e) {
      this.d.ui.hud.toast("error", (e as Error).message);
    } finally {
      this.busy = false;
    }
  }

  async exitMine() {
    if (this.where !== "mine" || this.busy) return;
    const plotId = this.visiting?.plotId ?? this.player?.claim?.plotId;
    if (!plotId || !this.surface) return;
    this.busy = true;
    if (this.seated) this.standUp();
    try {
      await this.d.ui.hud.transition("Heading up to daylight", async () => {
        const left = this.mine;
        this.where = "surface";
        this.setWorld(this.surface!);
        const exit = this.surface!.portalExit(plotId);
        this.d.engine.player.teleport(exit.pos, exit.yaw);
        if (this.visiting && left && left !== this.ownMine) left.dispose();
        this.visiting = null;
        this.mine = null;
        this.d.ui.hud.showTour(null);
        this.d.presence?.join("surface");
        this.d.presence?.hello(this.profile());
      });
    } finally {
      this.busy = false;
    }
  }

  // ------------------------------------------------------------------ the surface

  private openLandOffice(preselect?: number) {
    const { ui } = this.d;
    if (this.guest || !this.player) {
      ui.hud.toast("warn", "You're just looking around. Reload and connect a wallet (or play as a guest) to buy land.");
      return;
    }
    if (this.player.claim) {
      ui.hud.toast("info", `You already own claim No. ${this.player.claim.plotId}: ${this.player.claim.company}`);
      return;
    }
    this.releaseMouse();
    if (this.localStep === TUTORIAL.arrive) this.advance(TUTORIAL.landOffice);
    ui.landOffice.open({
      claims: this.claims,
      cash: this.player.cash,
      preselect,
      onBuy: async (plotId, company) => {
        const p = await this.d.net.claim(plotId, company);
        this.applyPlayer(p);
        this.d.engine.ctx.audio.play("purchase");
        this.d.engine.ctx.audio.play("stamp");
        ui.hud.toast("cash", `Claim No. ${plotId} is yours. Welcome, ${p.claim!.company}!`);
        this.advance(TUTORIAL.goToMine);
        await this.refreshWorld();
        ui.landOffice.close();
      },
      onClose: () => undefined,
    });
  }

  private async portal(plotId: number) {
    const claim = this.claims.find((c) => c.plotId === plotId);
    if (!claim) return;
    if (this.player?.claim?.plotId === plotId) return this.enterOwnMine();
    await this.requestTour(claim);
  }

  private async requestTour(claim: PublicClaim) {
    const { ui, net, presence } = this.d;
    if (claim.policy === "closed") {
      ui.hud.toast("warn", `${claim.company} isn't taking visitors.`);
      return;
    }
    try {
      const res = await net.visitRequest(claim.wallet, this.player ? undefined : { id: this.guestId, name: this.guestName });
      presence?.knock(claim.wallet, res.id, this.player?.username ?? this.guestName);
      if (res.status === "granted") return this.enterTour(claim, res.ticket);
      if (res.status === "denied") {
        ui.hud.toast("warn", res.reason ?? `${claim.company} isn't taking visitors.`);
        return;
      }
      ui.hud.toast("info", `Asked ${claim.username} for a tour of ${claim.company}…`);
      const until = Date.now() + 65_000;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 2000));
        const st = await net.visitStatus(res.id).catch(() => null);
        if (!st) continue;
        if (st.status === "granted") return this.enterTour(claim, st.ticket);
        if (st.status === "denied") return void ui.hud.toast("warn", `${claim.username} said not right now.`);
        if (st.status === "expired") break;
      }
      ui.hud.toast("info", `${claim.username} didn't answer. Try again later.`);
    } catch (e) {
      ui.hud.toast("error", (e as Error).message);
    }
  }

  /** the gas station in town: owners can fill their mine's tank right here */
  private async gasStation() {
    const p = this.player;
    if (p?.claim && !this.guest && inferStep(p) >= TUTORIAL.fillGas) {
      this.openComputer("gas");
      return;
    }
    await this.gasInfo();
  }

  private async gasInfo() {
    const g = this.config?.gas;
    const sym = g?.symbol ? `$${g.symbol}` : "the gas token";
    const price = g ? `${g.tokensPerGallon.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${sym} a gallon` : "sold by the gallon";
    const launch = g?.mint ? "" : " The gas coin hasn't launched yet.";
    this.releaseMouse();
    await this.d.ui.dialogs.alert(
      `Gas: ${price}`,
      `Every machine and light in your mine burns gas while it runs, and your tank holds ${g?.tankMaxGallons ?? TANK_MAX_GALLONS} gallons. When it runs dry, the machines stop. Gas is paid in ${sym} (never in your $${GAME.ticker}): top up from your wallet and buy gallons at your computer's Fuel & Power.${launch}`,
    );
  }

  private async leaderboardInfo() {
    const rows = await this.d.net.leaderboard().catch(() => []);
    this.releaseMouse();
    const body = rows.length ? rows.slice(0, 10).map((r) => `${r.rank}. ${r.company} (${r.username}) · ${fmtCoins(r.minedMicro)} $${GAME.ticker}`).join("\n") : "No one has mined anything yet. Be the first.";
    await this.d.ui.dialogs.alert("Top companies", body);
  }

  // ------------------------------------------------------------------ the mine

  private sitDown() {
    if (this.seated || !this.mine) return;
    const { engine } = this.d;
    const view = this.mine.computerView();
    this.seated = true;
    engine.player.frozen = true;
    engine.player.lookLocked = true;
    engine.ctx.audio.play("sit");
    const cam = engine.renderer.camera;
    const toQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(view.eye, view.target, new THREE.Vector3(0, 1, 0)));
    if (this.localStep <= TUTORIAL.sitAtComputer) this.advance(TUTORIAL.buyShoring);
    // during the tutorial the computer opens straight onto the thing to do next
    const step = this.player ? Math.max(inferStep(this.player), this.localStep) : TUTORIAL.done;
    const open = () => {
      if (step === TUTORIAL.buyShoring || step === TUTORIAL.buyCrew) this.openComputer("shop", { depth: 1, face: 0 });
      else if (step === TUTORIAL.fillGas) this.openComputer("gas");
      else this.openComputer();
    };
    this.camTween = { from: cam.position.clone(), fromQ: cam.quaternion.clone(), to: view.eye.clone(), toQ, t: 0, dur: 0.7, done: open };
  }

  /** the UI calls this when the computer closes */
  standUp() {
    const { engine } = this.d;
    if (!this.seated) return;
    engine.ctx.audio.play("stand");
    const cam = engine.renderer.camera;
    const eye = engine.player.eyePos(new THREE.Vector3());
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(engine.player.pitch, engine.player.yaw, 0, "YXZ"));
    this.camTween = {
      from: cam.position.clone(), fromQ: cam.quaternion.clone(), to: eye, toQ: q, t: 0, dur: 0.5,
      done: () => {
        this.seated = false;
        engine.player.frozen = false;
        engine.player.lookLocked = false;
      },
    };
  }

  openComputer(app?: ComputerApp, focus?: { depth?: Depth; face?: number; tab?: string }) {
    if (!this.player || this.visiting) return;
    this.releaseMouse();
    this.d.engine.ctx.audio.setMuffle(0.6);
    this.d.ui.computer.open(app, focus);
  }

  /** called by the UI when MineOS closes */
  onComputerClosed() {
    this.d.engine.ctx.audio.setMuffle(0);
    if (this.seated) this.standUp();
  }

  private async cage(from: MineLevel) {
    const m = this.mine;
    const { engine, ui } = this.d;
    if (!m || this.riding) return;
    if (m.isInCage(engine.player.pos)) {
      ui.hud.toast("info", "Press the number of the level you want");
      return;
    }
    ui.hud.toast("info", "Calling the cage…");
    engine.ctx.audio.play("elevator_start");
    await m.rideTo(from);
    ui.hud.toast("info", "The cage is here. Step in and press a level number");
  }

  /** centre of the cage floor around the player (sampled from isInCage), or null if we're not in it */
  private cageCentre(): { x: number; z: number } | null {
    const m = this.mine;
    if (!m) return null;
    const p = this.d.engine.player.pos;
    let sx = 0, sz = 0, n = 0;
    for (let dx = -3; dx <= 3; dx += 0.15)
      for (let dz = -3; dz <= 3; dz += 0.15) {
        const q = new THREE.Vector3(p.x + dx, p.y, p.z + dz);
        if (m.isInCage(q)) {
          sx += q.x;
          sz += q.z;
          n++;
        }
      }
    return n ? { x: sx / n, z: sz / n } : null;
  }

  /** what the cage prompt shows while you stand in it */
  private cageText(): string {
    const here = this.mine?.levelAt(this.d.engine.player.pos);
    return this.levelOptions()
      .map((o) => `[${o.key}] ${o.label}${o.level === here ? " (here)" : ""}`)
      .join("   ");
  }

  private levelOptions(): Array<{ key: number; level: MineLevel; label: string; locked: boolean }> {
    const open = this.visiting ? this.visiting.depthsOpen : this.player?.depthsOpen;
    const out: Array<{ key: number; level: MineLevel; label: string; locked: boolean }> = [{ key: 0, level: 0, label: "Control room", locked: false }];
    for (const d of DEPTHS) {
      const def = DEPTH_DEFS[d];
      const locked = open ? !open.includes(d) : false;
      out.push({ key: d, level: d, label: `${def.name} ×${def.mult}${locked ? " (locked)" : ""}`, locked });
    }
    return out;
  }

  private async rideCage(level: MineLevel) {
    const m = this.mine;
    const { engine } = this.d;
    if (!m || this.riding) return;
    if (m.levelAt(engine.player.pos) === level) return;
    this.riding = true;
    engine.player.frozen = true;
    // stand in the middle of the cage so the closing gate never catches us
    const centre = this.cageCentre();
    if (centre) engine.player.pos.set(centre.x, engine.player.pos.y, centre.z);
    this.lastCageY = m.cageFloorY();
    engine.ctx.audio.play("gate");
    try {
      await m.rideTo(level);
    } finally {
      this.riding = false;
      engine.player.frozen = false;
      engine.ctx.audio.play("gate");
    }
  }

  /** E at a rubble wall: buy the level first if it isn't yours, then blast it open */
  private async excavate(depth: Depth) {
    const { ui, net, engine } = this.d;
    const p = this.player;
    if (!p || this.visiting) return;
    const def = DEPTH_DEFS[depth];
    const above = (depth - 1) as Depth;
    if (!p.depthsOpen.includes(above)) return void ui.hud.toast("warn", `Unlock Level ${above} first.`);
    this.releaseMouse();
    if (!p.depthsBought.includes(depth)) {
      const tier = machinesOfTier(depth).map((m) => m.name).join(", ");
      const ok = await ui.dialogs.confirm(
        `Buy Level ${depth}: ${def.name}?`,
        `Levels cost money twice. First buy the mining rights for ${fmtCash(def.buyCents)}: that unlocks the tier-${depth} machines (${tier}). Then pay ${fmtCash(def.unlockCents)} to blast it open: ${def.mult}× gold on 4 new work faces.`,
        `Buy it · ${fmtCash(def.buyCents)}`,
      );
      if (!ok) return;
      try {
        const res = await net.buy({ kind: "level", depth });
        this.applyPlayer(res.player);
        engine.ctx.audio.play("purchase");
      } catch (e) {
        ui.hud.toast("error", (e as Error).message);
        return;
      }
    }
    const ok = await ui.dialogs.confirm(`Unlock Level ${depth}: blast it open?`, `Costs ${fmtCash(def.unlockCents)}. The gold down there is ${def.mult}× as rich as Level 1: every machine you put there mines ${def.mult}×. Opens 4 new work faces.`, "Set the charges");
    if (!ok) return;
    try {
      const res = await net.buy({ kind: "excavate", depth });
      this.applyPlayer(res.player, { skipMine: true });
      await this.mine?.playExcavation(depth);
      if (this.player) this.ownMine?.setMine(mineViewFromPlayer(this.player, net.now()));
      engine.renderer.flash("#ffd9a0", 0.35, 0.8);
      ui.hud.toast("level", `Level ${depth} is open: everything here pays ×${def.mult}!`);
    } catch (e) {
      ui.hud.toast("error", (e as Error).message);
    }
  }

  private payout(depth: Depth, face: number, micro: number) {
    const m = this.player?.faces[depth]?.[face]?.machine;
    this.d.ui.hud.toast("coin", `+${fmtCoins(micro)} $${GAME.ticker}${m ? ` · ${MACHINES[m].name}` : ""}`);
    this.d.engine.ctx.audio.play("coin", { volume: 0.6 });
    clearTimeout(this.refreshMeTimer);
    this.refreshMeTimer = window.setTimeout(() => void this.refreshMe(), 2500);
  }

  // ------------------------------------------------------------------ horse races (the Saloon screen + the Races app)

  /** GET /api/race: the board for the projector, and (signed in) bets settled into the player */
  async refreshRace(): Promise<RaceBoard | null> {
    try {
      const r = await this.d.net.race();
      raceFeed.board = r.board;
      raceFeed.offset = this.d.net.now() - Date.now();
      if (r.player) this.applyPlayer(r.player);
      const p = this.player;
      raceFeed.myHorse = p?.bets?.find((b) => b.race === r.board.next.id || b.race === r.board.live?.id)?.horse ?? null;
      raceFeed.bets = p?.bets?.map((b) => ({ race: b.race, horse: b.horse })) ?? [];
      return r.board;
    } catch {
      return raceFeed.board;
    }
  }

  async raceBet(horse: number, micro: number) {
    const before = this.player?.bets?.length ?? 0;
    const r = await this.d.net.raceBet(horse, micro);
    this.applyPlayer(r.player);
    raceFeed.myHorse = horse;
    raceFeed.bets = this.player?.bets?.map((b) => ({ race: b.race, horse: b.horse })) ?? raceFeed.bets;
    this.d.engine.ctx.audio.play("purchase");
    void before;
    return r;
  }

  /** the projector on the Saloon: bet from the computer (anywhere), or read how it works */
  private async openRaces() {
    const p = this.player;
    if (p?.claim && !this.guest) {
      this.openComputer("races");
      return;
    }
    this.releaseMouse();
    await this.d.ui.dialogs.alert(
      "GoldRush Downs",
      `A race every 15 minutes, five horses. Stake a claim to bet your mine's gold on one of them: a winner pays 2×. Next race: #${nextRaceId(this.d.net.now()) % 1000}.`,
    );
  }

  // ------------------------------------------------------------------ actions the computer UI calls

  async buy(req: BuyReq) {
    const { net, engine, ui } = this.d;
    const res = await net.buy(req);
    this.applyPlayer(res.player, { skipMine: req.kind === "excavate" });
    engine.ctx.audio.play(req.kind === "machine" || req.kind === "shoring" ? "install" : "purchase");
    if (res.refundCents) ui.hud.toast("cash", `+${fmtCash(res.refundCents)} back for the old machine`);
    if (req.kind === "shoring" && this.localStep <= TUTORIAL.buyShoring) this.advance(TUTORIAL.buyCrew);
    if (req.kind === "machine" && this.localStep <= TUTORIAL.buyCrew) {
      this.advance(TUTORIAL.fillGas);
      // the last step lives in Fuel & Power: take them there
      setTimeout(() => this.d.ui.computer.isOpen() && this.d.ui.computer.open("gas"), 900);
    }
    if (req.kind === "excavate") {
      ui.computer.close();
      await this.mine?.playExcavation(req.depth);
      if (this.player) this.ownMine?.setMine(mineViewFromPlayer(this.player, net.now()));
    }
  }

  async sellMachine(depth: Depth, face: number) {
    const res = await this.d.net.sellMachine(depth, face);
    this.applyPlayer(res.player);
    this.d.engine.ctx.audio.play("cash");
    this.d.ui.hud.toast("cash", `Sold for ${fmtCash(res.refundCents)}`);
  }

  /** buy gallons with topped-up gas tokens */
  async buyGas(req: { gallons?: number; fill?: boolean }) {
    const wasPowered = !!this.player && gasNow(this.player, this.d.net.now()).powered;
    const res = await this.d.net.buyGas(req);
    this.applyPlayer(res.player);
    this.d.engine.ctx.audio.play("gas_fill");
    this.d.ui.hud.toast("info", `+${fmtGal(res.microGal)} gal of gas`);
    if (!wasPowered && res.player.gas.powered) this.ownMine?.setPowered(true, true);
  }

  /**
   * Top up gas tokens from the wallet: the server builds the transfer, the wallet signs it, the server sends it,
   * checks it on chain and credits it. Unconfirmed after the first try → keep asking for up to a minute.
   */
  async topUpGas(tokens: number, purpose: "gas" | "burn" | "sell" = "gas"): Promise<{ micro: number | null; explorer?: string }> {
    const { net, wallet } = this.d;
    const p = this.player;
    if (!p) throw new Error("Sign in first");
    const built = await net.gasTopupBuild(tokens, purpose);
    const signed = await wallet.signTransaction(built.tx, p.wallet, this.config?.cluster ?? "mainnet");
    let res = await net.gasTopupSubmit({ tx: signed, purpose });
    const until = Date.now() + 60_000;
    while (res.pending && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2500));
      res = await net.gasTopupSubmit({ signature: res.signature, purpose });
    }
    const cashBefore = this.player?.cash ?? 0;
    this.applyPlayer(res.player);
    if (res.micro === undefined) return { micro: null, explorer: res.explorer };
    this.d.engine.ctx.audio.play("coin");
    const gasSym = this.config?.gas.symbol ?? "GAS";
    if (purpose === "burn") this.d.ui.hud.toast("coin", `Sent ${tokens.toLocaleString("en-US")} $${gasSym} to the dev wallet`);
    else if (purpose === "sell") this.d.ui.hud.toast("cash", `Sold ${tokens} ${this.config?.pair.symbol ?? "GLDx"}: +$${((res.player.cash - cashBefore) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    else this.d.ui.hud.toast("coin", `+${fmtCoins(res.micro)} $${gasSym} for gas`);
    return { micro: res.micro, explorer: res.explorer };
  }

  /** the last tutorial step: they've seen the tank (it came with free starter gallons) */
  gasChecked() {
    if (this.localStep < TUTORIAL.done && this.player && inferStep(this.player) >= TUTORIAL.fillGas) this.finishTutorial();
  }

  /** the crew is digging and the tank has gas: from here on the mine runs itself */
  private finishTutorial() {
    const { ui, engine } = this.d;
    this.advance(TUTORIAL.done);
    ui.tutor.setKeys(null);
    ui.hud.setGuide(null);
    this.world?.setWaypoint(null);
    engine.ctx.audio.play("levelup");
    engine.renderer.flash("#f2b705", 0.2, 0.9);
    ui.hud.toast("level", `Your mine is set up! The crew mines gold every 5 minutes while the tank has gas. All you have to do now: keep gas in the tank (${TANK_MAX_GALLONS} gallons max, bought with the gas token).`);
    setTimeout(() => ui.hud.toast("info", `Sell your $${GAME.ticker} for cash in the Exchange, buy more machines and deeper levels, and climb to #1 in ${GAME.place}.`), 4500);
  }

  async exchange(action: "sell" | "burn" | "claim", micro: number) {
    const res = await this.d.net.exchange(action, micro);
    this.applyPlayer(res.player);
    this.d.engine.ctx.audio.play(action === "sell" ? "cash" : "coin");
    return { tx: res.tx, explorer: res.explorer };
  }

  async deposit(signature: string) {
    const res = await this.d.net.deposit(signature);
    this.applyPlayer(res.player);
    this.d.engine.ctx.audio.play("coin");
    this.d.ui.hud.toast("coin", `+${fmtCoins(res.micro)} $${GAME.ticker} deposited`);
  }

  async setPolicy(policy: VisitPolicy) {
    const res = await this.d.net.visitPolicy(policy);
    this.applyPlayer(res.player);
  }

  // ------------------------------------------------------------------ server sync

  applyPlayer(p: PlayerView, opts: { skipMine?: boolean } = {}) {
    const before = this.player;
    this.player = p;
    const { ui, net } = this.d;
    ui.hud.update(p, this.config, net.now());
    if (this.ownMine && !opts.skipMine) {
      this.ownMine.setMine(mineViewFromPlayer(p, net.now()));
      this.ownMine.setGasGauge(this.gasFraction());
    }
    if (ui.computer.isOpen()) ui.computer.refresh();
    // keep our own sign / buildings current without waiting for the next world poll
    if (p.claim && this.surface) {
      const i = this.claims.findIndex((c) => c.plotId === p.claim!.plotId);
      const mine: PublicClaim = {
        plotId: p.claim.plotId, company: p.claim.company, username: p.username, wallet: p.wallet, level: p.level,
        deepest: (p.depthsOpen.length ? Math.max(...p.depthsOpen) : 1) as Depth,
        machines: DEPTHS.reduce((n, d) => n + p.faces[d].filter((f) => f.machine).length, 0),
        minedMicro: p.stats.minedMicro, policy: p.visitPolicy, online: true, powered: p.gas.powered,
      };
      if (i >= 0) this.claims[i] = mine;
      else this.claims.push(mine);
      if (!before?.claim || before.level !== p.level || before.depthsOpen.length !== p.depthsOpen.length) this.surface.setClaims(this.claims, p.claim.plotId);
    }
    if (before && before.level < p.level) this.levelUp(p.level);
  }

  private levelUp(level: number) {
    const { ui, engine } = this.d;
    ui.hud.levelUp(level);
    engine.ctx.audio.play("levelup");
    engine.renderer.flash("#f2b705", 0.22, 0.9);
    this.d.presence?.hello(this.profile());
  }

  private gasFraction(): number {
    const p = this.player;
    if (!p) return 0;
    return THREE.MathUtils.clamp(gasNow(p, this.d.net.now()).microGal / TANK_MAX_MICRO, 0, 1);
  }

  private async refreshMe() {
    if (!this.player) return;
    const p = await this.d.net.me().catch(() => null);
    if (p) this.applyPlayer(p);
  }

  private beatSoon() {
    clearTimeout(this.beatTimer);
    this.beatTimer = window.setTimeout(() => void this.heartbeat(), 300);
  }

  private async heartbeat() {
    if (!this.player || this.mode !== "play") return;
    const { net, engine } = this.d;
    const active = performance.now() - engine.input.lastActivity < 60_000 && !document.hidden;
    try {
      const res = await net.heartbeat(active, this.d.ui.blocking() ? "menu" : this.where);
      this.applyPlayer(res.player);
      for (const req of res.inbox) void this.answerVisit(req);
    } catch {
      /* offline: next beat */
    }
  }

  private async answerVisit(req: VisitRequest) {
    if (req.status !== "pending" || this.seenRequests.has(req.id)) return;
    this.seenRequests.add(req.id);
    this.d.engine.ctx.audio.play("notify");
    const allow = await this.d.ui.hud.visitPrompt(req);
    await this.d.net.visitRespond(req.id, allow).catch(() => undefined);
  }

  private async refreshWorld() {
    const res = await this.d.net.world().catch(() => null);
    if (!res) return;
    this.claims = res.claims;
    this.surface?.setClaims(this.claims, this.player?.claim?.plotId ?? null);
  }

  private async refreshConfig() {
    const c = await this.d.net.config().catch(() => null);
    if (!c) return;
    this.config = c;
    this.surface?.setGasBoard(this.gasBoard());
    const rows = await this.d.net.leaderboard().catch(() => null);
    if (rows) this.surface?.setLeaderboard(rows);
  }

  private advance(step: number) {
    if (step <= this.localStep) return;
    // a tutorial step done (the last one has its own fanfare); after whatever sound the action itself made
    if (step < TUTORIAL.done) setTimeout(() => this.d.engine.ctx.audio.play("tutorial_step"), 650);
    this.localStep = step;
    if (!this.player) return;
    this.d.net.tutorial(step).then((r) => (this.player = { ...r.player, tutorial: Math.max(r.player.tutorial, step) })).catch(() => undefined);
  }

  // ------------------------------------------------------------------ presence

  private onPeer(ev: Parameters<NonNullable<PresencePort["onPeer"]>>[0]) {
    const a = this.avatars;
    if (!a) return;
    if (ev.type === "join" && ev.profile) a.add(ev.id, ev.profile);
    else if (ev.type === "hello" && ev.profile) {
      if (a.setProfile) a.setProfile(ev.id, ev.profile);
      else a.add(ev.id, ev.profile);
    } else if (ev.type === "state") a.setState(ev.id, ev.state, this.time);
    else if (ev.type === "leave") a.remove(ev.id);
  }

  private animState(): AnimState {
    const pl = this.d.engine.player;
    if (this.seated) return "sit";
    const sp = Math.hypot(pl.vel.x, pl.vel.z);
    if (sp > 5) return "run";
    if (sp > 0.6) return "walk";
    return "idle";
  }

  // ------------------------------------------------------------------ frame

  private sunCache: THREE.Vector3 | null = null;
  /** horizontal direction the sun shines FROM (unit, y = 0), read from the world's directional light */
  private sunXZ(world: World): THREE.Vector3 {
    if (this.sunCache) return this.sunCache;
    let dir: THREE.Vector3 | null = null;
    world.scene.traverse((o) => {
      const l = o as THREE.DirectionalLight;
      if (!dir && l.isDirectionalLight) dir = l.position.clone().sub(l.target.position);
    });
    const d = (dir as THREE.Vector3 | null) ?? new THREE.Vector3(0.64, 0, 0.76);
    d.y = 0;
    this.sunCache = d.lengthSq() > 1e-6 ? d.normalize() : new THREE.Vector3(0.64, 0, 0.76).normalize();
    return this.sunCache;
  }

  /** the crosshair target: tells the old and new interactable so they can highlight themselves */
  private setInteract(it: Interactable | null): Interactable | null {
    if (it !== this.interact) {
      this.interact?.onHover?.(false);
      it?.onHover?.(true);
      this.interact = it;
    }
    return it;
  }

  private releaseMouse() {
    this.d.engine.input.releaseLock();
  }

  private footstep() {
    const { engine } = this.d;
    const pl = engine.player;
    let name: "step_gravel" | "step_wood" | "step_rock" | "step_metal" = "step_gravel";
    if (this.where === "mine") name = this.mine?.isInCage(pl.pos) ? "step_metal" : "step_rock";
    engine.ctx.audio.play(name, { volume: pl.sprinting ? 0.5 : 0.32, rate: 0.9 + Math.random() * 0.2 });
  }

  private devKeys(e: KeyboardEvent) {
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    if (!local || !this.player || !this.d.net.devGrant) return;
    const grant = (g: { cash?: number; coins?: number; gasTokens?: number }, msg: string) =>
      this.d.net.devGrant!(g).then((p) => {
        this.applyPlayer(p);
        this.d.ui.hud.toast("info", `DEV: ${msg}`);
      }).catch((err) => this.d.ui.hud.toast("error", `DEV: ${(err as Error).message}`));
    if (e.code === "F8") void grant({ cash: 1_000_000 }, "+$10,000");
    if (e.code === "F9") void grant({ cash: 100_000_000 }, "+$1,000,000");
    if (e.code === "F10") void grant({ coins: 100 * MICRO }, `+100 $${GAME.ticker}`);
    if (e.code === "F7") void grant({ gasTokens: 100_000 * MICRO }, `+100,000 $${this.config?.gas.symbol ?? "GAS"} (gas tokens)`);
  }

  private frame() {
    requestAnimationFrame(() => this.frame());
    const { engine, ui } = this.d;
    const { renderer, input, player, ctx } = engine;
    const now = performance.now();
    const dt = Math.min((now - this.last) / 1000, 0.05);
    this.last = now;
    this.time += dt;
    const world = this.world;
    if (!world) return;

    if (this.mode === "title") {
      // slow flyover of the valley behind the title screen, sun at our back so the terraces glow
      this.flyAngle += dt * 0.05;
      const sun = this.sunXZ(world);
      const side = new THREE.Vector3(-sun.z, 0, sun.x);
      const cam = renderer.camera;
      const sway = Math.sin(this.flyAngle);
      cam.position.copy(sun).multiplyScalar(70).addScaledVector(side, sway * 45).setY(30 + Math.sin(this.flyAngle * 0.7) * 5);
      const look = sun.clone().multiplyScalar(-165).addScaledVector(side, Math.sin(this.flyAngle * 0.8 + 1) * 70).setY(16);
      cam.lookAt(look);
      world.update(dt, this.time, cam, cam.position);
      ctx.fx.update(dt, cam);
      ctx.audio.update(cam);
      raceView.frame(cam, renderer.scene);
      renderer.render(dt);
      input.endFrame();
      return;
    }

    const blocking = ui.blocking();
    const chatting = this.d.chat?.frame(!blocking && !this.seated) ?? false;
    input.enabled = !blocking && !this.seated && !chatting;
    if (input.hitAny("Escape") && !blocking && !this.seated && !input.locked) ui.pause.open();
    if (this.mode === "play") this.duel.update(dt, blocking);
    if (input.hit("KeyF")) {
      const lit = flashlight.toggle();
      engine.ctx.audio.play("ui_click");
      ui.hud.toast("info", lit ? "Flashlight on" : "Flashlight off");
    }

    // standing in the (stopped) cage: number keys pick the level, the prompt lists them
    const inCage = this.where === "mine" && !!this.mine && !this.riding && !blocking && !this.seated && this.mine.isInCage(player.pos);
    if (inCage) {
      for (const opt of this.levelOptions()) {
        if (input.hitAny(`Digit${opt.key}`) || input.hitAny(`Numpad${opt.key}`)) {
          if (opt.locked) ui.hud.toast("warn", `Level ${opt.level} isn't unlocked yet: you'll see the rubble.`);
          void this.rideCage(opt.level);
        }
      }
    }

    if (!this.seated) player.look(input);
    player.step(dt, input);
    // ride along with the cage
    if (this.riding && this.mine) {
      const y = this.mine.cageFloorY();
      player.pos.y += y - this.lastCageY;
      this.lastCageY = y;
    }
    // camera: seated tween, or the player's eyes
    const cam = renderer.camera;
    if (this.camTween) {
      const tw = this.camTween;
      tw.t += dt;
      const k = THREE.MathUtils.smootherstep(Math.min(1, tw.t / tw.dur), 0, 1);
      cam.position.lerpVectors(tw.from, tw.to, k);
      cam.quaternion.slerpQuaternions(tw.fromQ, tw.toQ, k);
      if (tw.t >= tw.dur) {
        this.camTween = null;
        tw.done?.();
      }
    } else if (!this.seated) player.applyCamera(cam, this.time);

    world.update(dt, this.time, cam, player.pos);
    this.updateGuide(cam, blocking);

    // what are we looking at?
    if (inCage) {
      this.setInteract(null);
      ui.hud.setPrompt(this.cageText(), "CAGE");
    } else if (this.riding) {
      this.setInteract(null);
      ui.hud.setPrompt("Riding the cage…", "CAGE");
    } else if (!blocking && !this.seated) {
      const eye = player.eyePos(new THREE.Vector3());
      const fwd = player.forward(new THREE.Vector3());
      const it = this.setInteract(pickInteractable(world.interactables, eye, fwd, world.physics));
      ui.hud.setPrompt(it ? it.prompt() : null, it?.key ?? "E");
      if (it && (input.hit(`Key${it.key ?? "E"}`) || (it.click && input.lmbPressed && input.locked))) it.onInteract();
    } else {
      this.setInteract(null);
      ui.hud.setPrompt(null);
    }

    // fell out of the world: back to spawn
    if (player.pos.y < -400) player.teleport(world.spawn.pos, world.spawn.yaw);

    // presence at 10 Hz
    this.presenceT += dt;
    if (this.presenceT > 0.1 && this.d.presence) {
      this.presenceT = 0;
      this.d.presence.state({ pos: [player.pos.x, player.pos.y, player.pos.z], yaw: player.yaw, pitch: player.pitch, anim: this.animState() });
    }
    this.avatars?.update(dt, cam);

    // tutorial objective + waypoint (2x a second)
    this.tutorialT += dt;
    if (this.tutorialT > 0.5) {
      this.tutorialT = 0;
      this.tutorialTick();
    }
    this.hudT += dt;
    if (this.hudT > 1) {
      this.hudT = 0;
      if (this.player) ui.hud.update(this.player, this.config, this.d.net.now());
      if (this.ownMine && this.where === "mine" && !this.visiting) this.ownMine.setGasGauge(this.gasFraction());
      this.gasReminders();
    }

    ctx.fx.update(dt, cam);
    ctx.audio.update(cam);
    raceView.frame(cam, renderer.scene);
    renderer.render(dt);
    input.endFrame();
  }

  private tutorialTick() {
    const p = this.player;
    const w = this.world;
    const { ui } = this.d;
    if (!p || this.guest || !w) return;
    const step = Math.max(inferStep(p), this.localStep);
    const m = this.where === "mine" && !this.visiting ? this.mine : null;
    if (step >= TUTORIAL.done) {
      // no more objectives: just the race to the top of the leaderboard
      if (this.guideTarget || this.localStep < TUTORIAL.done) {
        this.localStep = TUTORIAL.done;
        this.guideTarget = null;
        ui.tutor.setKeys(null);
        w.setWaypoint(null);
      }
      ui.hud.setObjective(p.claim ? goalText(this.claims, p.claim.plotId) : null, { head: "Goal", kind: "goal" });
      return;
    }
    const tv = tutorialView(step, p, { inMine: !!m, computerOpen: ui.computer.isOpen(), landOfficeOpen: ui.landOffice.isOpen(), computer: m ? m.landmarks.computer : null });
    ui.hud.setObjective(tv?.text ?? null, { head: tv ? `Tutorial · step ${tv.n} of ${tv.of}` : undefined, kind: "tutorial" });
    ui.tutor.setKeys(tv?.ui ?? null);
    const t = tv?.target && tv.target.world === this.where && !this.visiting ? tv.target : null;
    this.guideTarget = t;
    w.setWaypoint(t && !this.seated ? t.pos : null, t?.label);
  }

  /** the tutorial's HUD arrow: over the target when it's on screen, on the screen edge pointing the way when not */
  private guideV = new THREE.Vector3();
  private updateGuide(cam: THREE.PerspectiveCamera, blocking: boolean) {
    const t = this.guideTarget;
    const { ui } = this.d;
    if (!t || blocking || this.seated || this.riding || this.mode !== "play") {
      ui.hud.setGuide(null);
      return;
    }
    const v = this.guideV.copy(t.pos);
    v.y += t.world === "mine" ? 1.3 : 2.5;
    const dist = cam.position.distanceTo(v);
    v.project(cam);
    const W = innerWidth, H = innerHeight;
    const behind = v.z > 1;
    let x = (v.x * 0.5 + 0.5) * W;
    let y = (-v.y * 0.5 + 0.5) * H;
    const m = 70;
    if (!behind && x > m && x < W - m && y > m + 40 && y < H - m) {
      ui.hud.setGuide({ x, y, on: true, angle: Math.PI / 2, label: t.label, dist });
      return;
    }
    let dx = x - W / 2, dy = y - H / 2;
    if (behind) {
      dx = -dx;
      dy = -dy;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) dx = 1;
    }
    const k = Math.min((W / 2 - m) / Math.max(Math.abs(dx), 1e-3), (H / 2 - m) / Math.max(Math.abs(dy), 1e-3));
    x = W / 2 + dx * k;
    y = H / 2 + dy * k;
    // keep the edge arrow clear of the chat panel (bottom-left)
    const cr = this.d.chat?.el.getBoundingClientRect();
    if (cr?.height && x < cr.right + 40 && y > cr.top - 50) y = cr.top - 50;
    ui.hud.setGuide({ x, y, on: false, angle: Math.atan2(dy, dx), label: t.label, dist });
  }

  /** the one chore: a nudge when the tank is about to run dry, and when it has */
  private gasReminders() {
    const p = this.player;
    if (!p?.claim || this.guest || inferStep(p) < TUTORIAL.done) return;
    const until = p.gas.emptyAt;
    if (until === null) return;
    // a refill moves the empty time later: start counting again (a few seconds of drift isn't a refill)
    if (Math.abs(until - this.gasWarned.tank) > 60_000) this.gasWarned = { tank: until, low: false, out: false };
    const left = until - this.d.net.now();
    if (left <= 0 && !this.gasWarned.out) {
      this.gasWarned.out = this.gasWarned.low = true;
      this.d.engine.ctx.audio.play("notify");
      this.d.ui.hud.toast("error", "Your generator ran out of gas and the machines stopped. Buy gallons in Fuel & Power at your computer or the gas station in town.");
    } else if (left > 0 && left < 3600_000 && !this.gasWarned.low) {
      this.gasWarned.low = true;
      this.d.engine.ctx.audio.play("notify");
      const gal = fmtGal(gasNow(p, this.d.net.now()).microGal);
      this.d.ui.hud.toast("warn", `${gal} gal left: gas runs out in ${Math.max(1, Math.round(left / 60_000))} min. Buy gallons in Fuel & Power at your computer or the gas station in town.`);
    }
  }
}
