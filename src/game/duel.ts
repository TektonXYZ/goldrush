// Duels, client side (rules: shared/duel.ts; the server decides everything: server/duels.ts).
//   Tab (on the surface): stake unclaimed gold on yourself → your nameplate reads "DUEL · 5 GLD · press E".
//   E on someone's nameplate: accept with the same stake.
//   Live: both are put back to back by the statue, walk ten paces (scripted), turn (mouse-look only), and wait for
//   DRAW!. Click with your man in the crosshair to fire. Fire before DRAW! and you lose. The server times it.
import * as THREE from "three";
import { GAME, MICRO } from "../../shared/catalog";
import { DUEL_MIN_MICRO, DUEL_PACES, duelSpot, pacesEnd, pacesStart, type DuelOffer, type DuelView } from "../../shared/duel";
import type { PlayerView } from "../../shared/types";
import { TOWN } from "../../shared/town";
import type { Engine } from "../core/engine";
import type { Interactable, World } from "../core/types";
import type { NetPort, PresenceProfile, UiPort } from "./ports";

export interface DuelHost {
  net: NetPort;
  ui: UiPort;
  engine: Engine;
  player(): PlayerView | null;
  guest(): boolean;
  where(): "surface" | "mine";
  world(): World | null;
  avatars(): { avatars?: Map<string, { root: THREE.Object3D; profile: PresenceProfile }>; setProfile?(id: string, p: PresenceProfile): void } | null;
  applyPlayer(p: PlayerView): void;
  releaseMouse(): void;
}

/** where duels happen: Main Street, just east of the statue, walking out east–west */
const CENTER = { x: TOWN.monument.x + 16, z: TOWN.monument.z };
const ANGLE = Math.PI / 2;
const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;
const gold = (micro: number) => `${(micro / MICRO).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${GAME.ticker}`;

export class DuelController {
  private offers: DuelOffer[] = [];
  private mine: DuelView | null = null;
  private pollT = 0;
  private busy = false;
  private inter = new Map<string, Interactable>();
  private interWorld: World | null = null;
  private lastPace = -1;
  private fired = false;
  private resultUntil = 0;
  private turnedAt = 0;
  /** the DRAW! bell has rung for this duel */
  private drawRung = false;

  constructor(private h: DuelHost) {}

  /** true while a live duel owns the player's body (game.ts skips normal movement) */
  get active(): boolean {
    return !!this.mine && this.mine.status === "live" && this.mine.startAt !== null;
  }

  private now() {
    return this.h.net.now();
  }

  // ------------------------------------------------------------------ server

  private async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.mine && (this.mine.status === "live" || this.mine.status === "open")) {
        const r = await this.h.net.duel(this.mine.id);
        this.setMine(r.duel);
        if (r.player) this.h.applyPlayer(r.player);
        if (this.mine?.status === "open") this.offers = (await this.h.net.duels()).offers;
      } else {
        const r = await this.h.net.duels();
        this.offers = r.offers;
        if (r.mine) this.setMine(r.mine);
      }
    } catch {
      /* try again next tick */
    } finally {
      this.busy = false;
    }
  }

  private setMine(d: DuelView | null) {
    const was = this.mine;
    this.mine = d;
    if (!d) return;
    if (d.status === "live" && was?.status !== "live") this.begin();
    if (d.status === "done" && was && was.status === "live") this.finish(d);
    if ((d.status === "cancelled" || d.status === "expired") && was?.status === "open") {
      this.h.ui.hud.toast("info", d.status === "expired" ? "Nobody took your duel: stake returned" : "Duel called off: stake returned");
      this.mine = null;
    }
  }

  private async act(action: "open" | "cancel" | "accept" | "fire", body: { micro?: number; id?: string }) {
    const r = await this.h.net.duelAct(action, body);
    this.h.applyPlayer(r.player);
    this.setMine(r.duel);
    return r.duel;
  }

  // ------------------------------------------------------------------ Tab: put up a stake / call it off

  private async tab() {
    const p = this.h.player();
    if (!p?.claim || this.h.guest()) return this.h.ui.hud.toast("warn", "Stake a claim first: duels are paid in your mine's gold");
    if (this.h.where() !== "surface") return this.h.ui.hud.toast("info", "Duels happen in town: head up to the surface");
    this.h.releaseMouse();
    if (this.mine?.status === "open") {
      const off = await this.h.ui.dialogs.confirm("Call off your duel?", `Your ${gold(this.mine.stakeMicro)} comes back to you.`, "Call it off");
      if (off) await this.act("cancel", { id: this.mine.id }).catch((e) => this.h.ui.hud.toast("error", (e as Error).message));
      return;
    }
    const avail = p.availableMicro;
    const stakes = [1, 5, 10, 25, 50, 100].map((g) => g * MICRO).filter((m) => m <= avail && m >= DUEL_MIN_MICRO);
    if (avail >= DUEL_MIN_MICRO && !stakes.includes(avail)) stakes.push(avail);
    if (!stakes.length) return this.h.ui.hud.toast("warn", `You need at least ${gold(DUEL_MIN_MICRO)} unclaimed to duel`);
    const pick = await this.h.ui.dialogs.choose(
      "Wager on yourself: anyone can accept with the same stake",
      stakes.map((m) => ({ id: String(m), label: m === avail ? `All in: ${gold(m)}` : gold(m), detail: `win ${gold(Math.floor(m * 1.9))}` })),
    );
    if (!pick) return;
    await this.act("open", { micro: Number(pick) })
      .then(() => this.h.ui.hud.toast("info", "Your duel is up: wait for a challenger (Tab to call it off)"))
      .catch((e) => this.h.ui.hud.toast("error", (e as Error).message));
  }

  private async accept(o: DuelOffer) {
    this.h.releaseMouse();
    const ok = await this.h.ui.dialogs.confirm(`Duel ${o.username}?`, `Stake ${gold(o.stakeMicro)} of your unclaimed gold. Ten paces at the statue, then wait for DRAW!: the faster gun takes ${gold(Math.floor(o.stakeMicro * 1.9))}. Draw early and you lose.`, "Accept the duel");
    if (!ok) return;
    await this.act("accept", { id: o.id }).catch((e) => this.h.ui.hud.toast("error", (e as Error).message));
  }

  // ------------------------------------------------------------------ the duel itself

  private begin() {
    this.lastPace = -1;
    this.fired = false;
    this.turnedAt = 0;
    this.drawRung = false;
    this.h.ui.computer.close();
    this.h.engine.ctx.audio.play("notify");
    if (this.h.where() !== "surface") this.h.ui.hud.toast("warn", "Your duel started in town: get up there!");
  }

  private finish(d: DuelView) {
    const me = this.h.player()?.wallet;
    const r = d.result;
    const rx = (w?: string) => (w && r?.reactions[w] != null ? `${(r.reactions[w]! / 1000).toFixed(3)} s` : "–");
    const other = d.challenger.wallet === me ? d.opponent : d.challenger;
    let title = "STAND-OFF";
    let sub = "Nobody fired: both stakes returned";
    let tone: "gold" | "red" | "white" = "white";
    // the other gun: we only hear it when the server tells us it went off (from where they stood)
    const audio = this.h.engine.ctx.audio;
    if (other?.wallet && r?.reactions[other.wallet] != null && d.startAt !== null && this.h.where() === "surface") {
      const side: 1 | -1 = d.challenger.wallet === me ? 1 : -1;
      const at = duelSpot(CENTER, ANGLE, side === 1 ? -1 : 1, d.startAt, pacesEnd(d.startAt));
      const y = (this.h.world()?.physics.groundAt(at.x, at.z, 40) ?? 0) + 1.3;
      const pos = new THREE.Vector3(at.x, y, at.z);
      setTimeout(() => audio.play("gunshot", { pos }), 120);
    }
    if (r && me && r.winner === me) {
      title = "YOU WIN";
      sub = `+${gold(d.payoutMicro)} · you ${rx(me)} vs ${rx(other?.wallet)}${r.reason === "early" || r.reason === "both_early" ? ` · ${other?.username} drew early` : ""}`;
      tone = "gold";
      this.h.engine.ctx.audio.play("cash");
      setTimeout(() => audio.play("sting_win"), 700);
    } else if (r && r.winner) {
      title = "YOU LOSE";
      sub = r.reason === "early" || r.reason === "both_early" ? "You drew before DRAW!" : `${other?.username} was faster: ${rx(other?.wallet)} vs you ${rx(me)}`;
      tone = "red";
      setTimeout(() => audio.play("sting_lose"), 600);
    }
    this.h.ui.hud.setBanner(title, sub, tone);
    this.resultUntil = performance.now() + 5_000;
  }

  private release() {
    const pl = this.h.engine.player;
    pl.frozen = false;
    pl.lookLocked = false;
    this.mine = null;
    this.h.ui.hud.setBanner(null);
  }

  /** run the live duel for this frame (the player's body is ours) */
  private live() {
    const d = this.mine!;
    const me = this.h.player()?.wallet;
    const side: 1 | -1 = d.challenger.wallet === me ? 1 : -1;
    const otherName = (side === 1 ? d.opponent : d.challenger)?.username ?? "your man";
    const now = this.now();
    const pl = this.h.engine.player;
    const world = this.h.world();
    if (!world || this.h.where() !== "surface") return;
    const spot = duelSpot(CENTER, ANGLE, side, d.startAt!, now);
    const y = world.physics.groundAt(spot.x, spot.z, 40) ?? 0;
    const camYawOut = Math.atan2(-Math.sin(ANGLE) * side, -Math.cos(ANGLE) * side);
    pl.frozen = true;
    if (now < pacesEnd(d.startAt!)) {
      // back to back, then the paces: we walk the body
      pl.lookLocked = true;
      pl.teleport(new THREE.Vector3(spot.x, y, spot.z));
      pl.yaw = camYawOut;
      if (now < pacesStart(d.startAt!)) this.h.ui.hud.setBanner("BACK TO BACK", `${otherName} · ${gold(d.stakeMicro)} each · ${DUEL_PACES} paces, turn, wait for DRAW!`, "white");
      else {
        if (spot.pace !== this.lastPace) {
          this.lastPace = spot.pace;
          if (spot.pace > 0) {
            this.h.engine.ctx.audio.play("step_gravel", { volume: 0.7 });
            this.h.engine.ctx.audio.play("spurs", { volume: 0.8 });
          }
        }
        this.h.ui.hud.setBanner(String(Math.max(1, spot.pace)), "paces", "white");
      }
      return;
    }
    // turned: free to look (not move), waiting for DRAW!
    pl.lookLocked = false;
    if (!this.turnedAt) {
      this.turnedAt = performance.now();
      // the turn: a boot scraping round in the dirt, the spurs
      this.h.engine.ctx.audio.play("step_gravel", { volume: 0.9, rate: 0.85 });
      this.h.engine.ctx.audio.play("spurs");
    }
    const drawn = d.drawAt !== null;
    if (drawn && !this.drawRung) {
      // DRAW!: the church bell on Main Street
      this.drawRung = true;
      this.h.engine.ctx.audio.play("bell_toll");
    }
    if (!this.fired) {
      if (drawn) this.h.ui.hud.setBanner("DRAW!", "fire! (click)", "red");
      else this.h.ui.hud.setBanner(performance.now() - this.turnedAt < 1500 ? "TURN!" : "STEADY…", "don't touch that trigger till DRAW!", "white");
    }
    const input = this.h.engine.input;
    if (!this.fired && input.lmbPressed && input.locked) {
      // aimed? (only matters after the draw: before it, any shot is a jump of the gun)
      const target = duelSpot(CENTER, ANGLE, side === 1 ? -1 : 1, d.startAt!, pacesEnd(d.startAt!));
      const ty = (world.physics.groundAt(target.x, target.z, 40) ?? 0) + 1.25;
      const cam = this.h.engine.renderer.camera;
      const to = new THREE.Vector3(target.x, ty, target.z).sub(cam.getWorldPosition(new THREE.Vector3())).normalize();
      const aimed = cam.getWorldDirection(new THREE.Vector3()).angleTo(to) < THREE.MathUtils.degToRad(7);
      if (drawn && !aimed) {
        this.h.ui.hud.toast("warn", `Aim at ${otherName}!`);
        return;
      }
      this.fired = true;
      this.h.engine.ctx.audio.play("gunshot");
      this.h.ui.hud.setBanner("BANG!", drawn ? "…" : "too early!", drawn ? "gold" : "red");
      void this.act("fire", { id: d.id }).catch(() => {});
    }
  }

  // ------------------------------------------------------------------ per frame

  update(dt: number, blocking: boolean) {
    const now = this.now();
    // polling: fast during a live duel's stand-off, slower otherwise
    const live = this.mine?.status === "live" && this.mine.startAt !== null;
    const every = live ? (now >= pacesEnd(this.mine!.startAt!) - 400 ? 0.25 : 0.8) : this.mine?.status === "open" ? 1.5 : 4;
    this.pollT -= dt;
    if (this.pollT <= 0 && this.h.player() && this.h.where() === "surface") {
      this.pollT = every;
      void this.poll();
    }
    if (this.resultUntil && performance.now() > this.resultUntil) {
      this.resultUntil = 0;
      this.release();
    }
    if (live) {
      this.live();
      return;
    }
    if (!blocking && this.h.where() === "surface" && this.h.engine.input.hit("Tab")) void this.tab();
    this.syncTags();
  }

  /** nameplate tags + an E prompt on everyone with an open duel */
  private syncTags() {
    const av = this.h.avatars();
    const world = this.h.world();
    const me = this.h.player()?.wallet;
    if (this.interWorld !== world) {
      this.inter.clear();
      this.interWorld = world;
    }
    const byShort = new Map(this.offers.filter((o) => o.wallet !== me).map((o) => [short(o.wallet), o]));
    const seen = new Set<string>();
    for (const [id, a] of av?.avatars ?? []) {
      const o = byShort.get(a.profile.wallet);
      const tag = o ? `⚔ DUEL · ${gold(o.stakeMicro)} · press E` : undefined;
      if (a.profile.duel !== tag) av?.setProfile?.(id, { ...a.profile, duel: tag });
      if (!o || !world) continue;
      seen.add(o.id);
      let it = this.inter.get(o.id);
      if (!it) {
        const offer = o;
        it = { id: `duel_${o.id}`, position: new THREE.Vector3(), radius: 4, prompt: () => `Accept ${offer.username}'s duel (${gold(offer.stakeMicro)})`, onInteract: () => void this.accept(offer) };
        this.inter.set(o.id, it);
        world.interactables.push(it);
      }
      it.position.copy(a.root.position).setY(a.root.position.y + 1.2);
    }
    for (const [oid, it] of this.inter) {
      if (seen.has(oid)) continue;
      this.inter.delete(oid);
      const i = world?.interactables.indexOf(it) ?? -1;
      if (i >= 0) world!.interactables.splice(i, 1);
    }
  }
}
