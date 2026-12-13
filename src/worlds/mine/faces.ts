// The 16 work faces. Each slot diffs the server's FaceState: raw rock + "UNSHORED" stencil → shoring kit →
// machine (with crew, work lights, dust, sound), animates installs, runs the cycle clock client-side between
// server views and pays out (+$RUSH text at the level's richness, coin burst, on.payout) when a cycle wraps.
// The Powder Crew blasts its round on every payout; the stamp mill thumps.
import * as THREE from "three";
import { CYCLE_MS, DEPTHS, FACES_PER_DEPTH, GAME, MACHINES, yieldAt, type Depth, type MachineId } from "../../../shared/catalog";
import type { FaceState, MineView } from "../../../shared/types";
import type { DynamicBox, FxEmitter, LoopHandle, MineLevel, WorldContext } from "../../core/types";
import { BOARD_Y, StatusBoard, floatText, fmtLode, stencilBoard } from "./boards";
import type { Kit } from "./kit";
import { LEVEL_Y, faceDef, type FaceDef } from "./layout";
import type { LiveLamp, MineLights, WorkLight } from "./lights";
import { loadMachine, loadMiner, type Rig } from "./machines";
import { Tweens, ease } from "./tween";

interface MachineInst {
  id: MachineId;
  rig: Rig;
  crew: Rig[];
  holder: THREE.Group;
  work01: number;
  emitter: FxEmitter | null;
  fxWork: THREE.Object3D | null;
  fxOre: THREE.Object3D | null;
  snd: THREE.Object3D | null;
  loop: LoopHandle | null;
  lights: WorkLight[];
  box: THREE.Box3;
  /** cab screens + molten metal (custom_screen_*, custom_molten): they go dark with the power */
  glow: THREE.MeshStandardMaterial[];
}

interface Slot {
  def: FaceDef;
  state: FaceState | null;
  open: boolean;
  shoring: THREE.Object3D | null;
  stencil: THREE.Object3D | null;
  machine: MachineInst | null;
  pending: Promise<void> | null;
  board: StatusBoard;
  /** progress bookkeeping */
  base: number;
  elapsed: number;
  lastPayoutAt: number;
  /** powder crew: the cycle whose countdown already played */
  warnedCycle: number;
  /** the machine's footprint as a few world boxes, one per slice along the bay (a single world box around a
   *  machine standing at an angle was up to 1.5 m of invisible wall beside it) */
  colliders: DynamicBox[];
  /** the status board, the "unshored" stake, the shoring's side frames: solid, but only switched on while you
   *  are on this level (keeps the player's per-step box tests short) */
  props: { board: Solid; stencil: Solid; shoring: Solid[] };
}

interface Solid {
  box: DynamicBox;
  want: boolean;
}

const COLLIDER_SLICES = 4;
const SHORING_SLICES = 3;

/** world AABB of a local box (x0..x1, z0..z1, floor..top) placed at `pos` turned by `yaw` */
function orientedAabb(out: THREE.Box3, pos: THREE.Vector3, yaw: number, x0: number, x1: number, z0: number, z1: number, y0: number, y1: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  out.makeEmpty();
  for (const x of [x0, x1])
    for (const z of [z0, z1]) out.expandByPoint(new THREE.Vector3(pos.x + x * c + z * s, y0, pos.z - x * s + z * c));
  out.max.y = y1;
  return out;
}

export class Faces {
  readonly slots: Record<Depth, Slot[]> = { 1: [], 2: [], 3: [], 4: [] };
  private floats: Array<{ s: THREE.Sprite; t: number; y0: number }> = [];
  powered = true;
  onPayout: ((d: Depth, f: number, micro: number) => void) | null = null;
  onShake: ((s: number) => void) | null = null;
  private shakeT = 0;
  private stampT = 0;
  private camLevel: MineLevel = 0;
  private cam = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  readonly colliders: DynamicBox[] = [];
  private gen = 0;

  constructor(private ctx: WorldContext, private kit: Kit, private tweens: Tweens, private lights: MineLights, private groups: THREE.Group[]) {
    for (const d of DEPTHS) {
      for (let f = 0; f < FACES_PER_DEPTH; f++) {
        const def = faceDef(d, f);
        const board = new StatusBoard(ctx.materials, d, f);
        const side = new THREE.Vector3().crossVectors(def.dir, new THREE.Vector3(0, 1, 0)).normalize();
        // the board stands at the alcove mouth, on the corner you reach first walking in from the shaft
        const corner = def.mouth.clone().addScaledVector(def.along, -(def.width / 2 + 0.25)).addScaledVector(def.dir, -0.35);
        board.mesh.position.set(corner.x, LEVEL_Y[d], corner.z);
        board.mesh.rotation.y = Math.atan2(-def.dir.x, -def.dir.z) + 0.55 * Math.sign(def.along.dot(side) || 1) * 0;
        board.mesh.lookAt(corner.x - def.dir.x * 2 - def.along.x * 1.2, LEVEL_Y[d], corner.z - def.dir.z * 2 - def.along.z * 1.2);
        groups[d].add(board.mesh);
        const colliders: DynamicBox[] = Array.from({ length: COLLIDER_SLICES }, () => ({ box: new THREE.Box3(), enabled: false }));
        this.colliders.push(...colliders);
        const solid = (): Solid => {
          const b = { box: new THREE.Box3(), enabled: false };
          this.colliders.push(b);
          return { box: b, want: false };
        };
        const props = { board: solid(), stencil: solid(), shoring: Array.from({ length: SHORING_SLICES * 2 }, solid) };
        // the board: its frame (1.16 wide) at head height on a post: a slab you walk around
        board.mesh.updateMatrixWorld(true);
        {
          const bb = new THREE.Box3();
          for (const x of [-0.58, 0.58]) for (const z of [-0.17, 0.13]) bb.expandByPoint(new THREE.Vector3(x, 0, z).applyMatrix4(board.mesh.matrixWorld));
          bb.max.y = LEVEL_Y[d] + BOARD_Y + 0.36;
          props.board.box.box.copy(bb);
        }
        this.slots[d].push({ def, state: null, open: false, shoring: null, stencil: null, machine: null, pending: null, board, base: 0, elapsed: 0, lastPayoutAt: -1e9, warnedCycle: -1, colliders, props });
      }
    }
  }

  /** diff a new server view in (animate = play install animations for what changed) */
  setMine(view: MineView, animate: boolean) {
    this.gen++;
    for (const d of DEPTHS) {
      const open = view.depthsOpen.includes(d);
      const states = view.faces[d] ?? [];
      for (let f = 0; f < FACES_PER_DEPTH; f++) {
        const slot = this.slots[d][f];
        const st: FaceState = states[f] ?? { shored: false, machine: null, progressMs: 0 };
        const prev = slot.state;
        slot.open = open;
        slot.board.mesh.visible = open;
        slot.props.board.want = open;
        if (!open) {
          this.clearSlot(slot);
          slot.state = st;
          continue;
        }
        // progress: re-anchor to the server, but don't re-pay a cycle we already celebrated
        slot.base = st.progressMs;
        slot.elapsed = 0;
        const wasShored = prev?.shored ?? false;
        if (st.shored !== wasShored || !slot.shoring && st.shored) this.setShoring(slot, st.shored, animate && !!prev);
        if (!st.shored && !slot.stencil) this.addStencil(slot);
        if (st.shored && slot.stencil) {
          slot.stencil.removeFromParent();
          slot.stencil = null;
          slot.props.stencil.want = false;
        }
        const prevM = slot.machine?.id ?? null;
        if (st.machine !== prevM) void this.setMachine(slot, st.machine, animate && !!prev);
        slot.state = st;
      }
    }
  }

  private clearSlot(slot: Slot) {
    slot.shoring?.removeFromParent();
    slot.shoring = null;
    slot.stencil?.removeFromParent();
    slot.stencil = null;
    slot.props.stencil.want = false;
    for (const b of slot.props.shoring) b.want = false;
    if (slot.machine) this.removeMachine(slot, false);
  }

  private addStencil(slot: Slot) {
    const st = stencilBoard(this.ctx.materials, `FACE ${slot.def.index + 1}`, "UNSHORED");
    const p = slot.def.mouth.clone().addScaledVector(slot.def.dir, 1.2).addScaledVector(slot.def.along, 1.1);
    st.position.set(p.x, LEVEL_Y[slot.def.depth], p.z);
    st.rotation.y = Math.atan2(-slot.def.dir.x, -slot.def.dir.z) + 0.25;
    this.groups[slot.def.depth].add(st);
    slot.stencil = st;
    orientedAabb(slot.props.stencil.box.box, p.setY(0), st.rotation.y, -0.47, 0.47, -0.17, 0.13, LEVEL_Y[slot.def.depth], LEVEL_Y[slot.def.depth] + 1.5);
    slot.props.stencil.want = true;
  }

  private async setShoring(slot: Slot, on: boolean, animate: boolean) {
    if (!on) {
      slot.shoring?.removeFromParent();
      slot.shoring = null;
      for (const b of slot.props.shoring) b.want = false;
      return;
    }
    if (slot.shoring) return;
    const o = await this.kit.node(`shoring_${slot.def.depth}`);
    o.position.copy(slot.def.wall);
    o.rotation.y = slot.def.yaw;
    this.groups[slot.def.depth].add(o);
    slot.shoring = o;
    // its side frames (posts, cribs) are solid out to the rock: you used to be able to walk into them
    const sides = shoringSides(o, `shoring_${slot.def.depth}`);
    slot.props.shoring.forEach((b, i) => {
      const side = i < SHORING_SLICES ? -1 : 1;
      const sd = sides[side];
      if (!sd) {
        b.want = false;
        return;
      }
      const k = i % SHORING_SLICES;
      const z0 = sd.z0 + ((sd.z1 - sd.z0) * k) / SHORING_SLICES, z1 = sd.z0 + ((sd.z1 - sd.z0) * (k + 1)) / SHORING_SLICES;
      const xa = side * sd.xin, xb = side * (sd.xin + 1.2);
      orientedAabb(b.box.box, slot.def.wall, slot.def.yaw, Math.min(xa, xb), Math.max(xa, xb), z0, z1, LEVEL_Y[slot.def.depth], LEVEL_Y[slot.def.depth] + 2.6);
      b.want = true;
    });
    if (animate) {
      this.ctx.audio.play("install", { pos: slot.def.anchor });
      for (let i = 0; i < 5; i++) this.ctx.fx.burst("dust", slot.def.anchor.clone().addScaledVector(slot.def.along, (i - 2) * 1.2).setY(LEVEL_Y[slot.def.depth] + 0.3), { count: 8, scale: 1.4 });
      await this.tweens.run(1.1, (k) => {
        const e = ease.back(k);
        o.scale.set(1, Math.max(0.02, e), 1);
        o.position.y = LEVEL_Y[slot.def.depth];
      });
    }
  }

  private async setMachine(slot: Slot, id: MachineId | null, animate: boolean) {
    const gen = this.gen;
    if (slot.pending) await slot.pending;
    if (gen !== this.gen && slot.state?.machine !== id) return;
    if (slot.machine) this.removeMachine(slot, animate);
    if (!id) return;
    const run = (async () => {
      // the cavern alcoves are 12 m deep: smaller machines move up to the rock so they work the face, not air
      const fwd = slot.def.depth === 4 && MACHINES[id].minDepth < 4 ? 1.5 : 0;
      const faceZ = (slot.def.depth === 4 ? 6.0 : 4.5) - fwd - 0.1;
      const rig = await loadMachine(this.ctx, id, faceZ);
      const holder = new THREE.Group();
      holder.position.copy(slot.def.anchor).addScaledVector(slot.def.dir, fwd);
      holder.rotation.y = slot.def.yaw;
      holder.add(rig.root);
      this.groups[slot.def.depth].add(holder);
      holder.updateMatrixWorld(true);
      const find = (n: string) => rig.root.getObjectByName(n) ?? null;
      const crew: Rig[] = [];
      for (const n of ["crew_0", "crew_1", "crew_2"]) {
        const e = find(n);
        if (!e) continue;
        // the sluice crew shovels gravel, the powder crew drills the round, everyone else swings a pick
        const m = id === "sluice" ? await loadMiner(this.ctx, "Swing", "shovel") : id === "powder" ? await loadMiner(this.ctx, "Drill") : await loadMiner(this.ctx, "Swing");
        e.add(m.root);
        crew.push(m);
      }
      const op = find("op");
      if (op && id !== "pick_crew") {
        const seated = ["cm12", "lhd", "roadheader", "jumbo", "tbm"].includes(id);
        const m = await loadMiner(this.ctx, seated ? "Sit" : "Operate");
        op.add(m.root);
        crew.push(m);
      }
      // work lights at light_*: aim in MACHINE space (the empties' rotations aren't reliable): toward the
      // working end (+Z) and a little down, unless the lamp sits clearly behind the centre (a rear light)
      const lights: WorkLight[] = [];
      const bounds = new THREE.Box3().setFromObject(rig.root);
      const inv = new THREE.Matrix4().copy(rig.root.matrixWorld).invert();
      const len = Math.max(1, (bounds.max.clone().applyMatrix4(inv).z - bounds.min.clone().applyMatrix4(inv).z) || 6);
      rig.root.traverse((o) => {
        if (!/^light_\d+$/.test(o.name)) return;
        o.updateWorldMatrix(true, false);
        const lp = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(inv);
        const rear = lp.z < -Math.abs(len) * 0.15;
        const local = new THREE.Vector3(0, -0.28, rear ? -1 : 1).normalize();
        const wl: WorkLight = { obj: o, frame: rig.root, localDir: local, color: new THREE.Color().setStyle("#fff1dc", THREE.SRGBColorSpace), intensity: 60, active: false, level: slot.def.depth as MineLevel };
        lights.push(wl);
        this.lights.work.push(wl);
      });
      const box = bounds.clone();
      const glow: THREE.MeshStandardMaterial[] = [];
      rig.root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        for (const mat of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[]) {
          if (!/^custom_(screen|molten)/.test(mat.name) || !mat.emissive || glow.includes(mat)) continue;
          mat.userData.baseEmissive ??= mat.emissiveIntensity;
          glow.push(mat);
        }
      });
      const inst: MachineInst = { id, rig, crew, holder, work01: 0, emitter: null, fxWork: find("fx_work"), fxOre: find("fx_ore"), snd: find("snd"), loop: null, lights, box, glow };
      slot.machine = inst;
      // collider: the machine's footprint (in its own frame, a little inset), cut into slices along the bay
      footprintColliders(rig.root, holder, slot.colliders, LEVEL_Y[slot.def.depth]);
      if (animate) {
        this.ctx.audio.play("install", { pos: slot.def.anchor });
        const c = slot.def.anchor.clone().setY(LEVEL_Y[slot.def.depth] + 0.4);
        for (let i = 0; i < 6; i++) this.ctx.fx.burst("dust", c.clone().add(new THREE.Vector3((Math.random() - 0.5) * 3, 0, (Math.random() - 0.5) * 3)), { count: 10, scale: 1.6 });
        await this.tweens.run(1.3, (k) => {
          const e = ease.out(k);
          holder.position.y = LEVEL_Y[slot.def.depth] + (1 - e) * 1.2 + Math.sin(k * Math.PI * 3) * 0.04 * (1 - k);
          const s = 0.9 + 0.1 * e;
          holder.scale.setScalar(s);
        });
        this.ctx.fx.burst("dust", c, { count: 18, scale: 2 });
        this.onShake?.(0.25);
      }
    })();
    slot.pending = run;
    await run;
    slot.pending = null;
  }

  private removeMachine(slot: Slot, animate: boolean) {
    const m = slot.machine;
    if (!m) return;
    slot.machine = null;
    for (const c of slot.colliders) c.enabled = false;
    m.emitter?.stop();
    m.loop?.stop(0.4);
    for (const wl of m.lights) {
      const i = this.lights.work.indexOf(wl);
      if (i >= 0) this.lights.work.splice(i, 1);
    }
    if (animate) {
      this.ctx.fx.burst("dust", slot.def.anchor.clone().setY(LEVEL_Y[slot.def.depth] + 0.5), { count: 24, scale: 2 });
      void this.tweens.run(0.6, (k) => m.holder.scale.setScalar(Math.max(0.001, 1 - ease.in(k)))).then(() => m.holder.removeFromParent());
    } else m.holder.removeFromParent();
  }

  /** where coins fly from for a face */
  orePoint(slot: Slot, out: THREE.Vector3) {
    const m = slot.machine;
    if (m?.fxOre) return m.fxOre.getWorldPosition(out);
    return out.copy(slot.def.anchor).setY(LEVEL_Y[slot.def.depth] + 1.5);
  }

  update(dt: number, power: number, camLevel: MineLevel, cam: THREE.Vector3) {
    const now = performance.now();
    const running = this.powered && power > 0.5;
    this.shakeT -= dt;
    this.stampT -= dt;
    this.camLevel = camLevel;
    this.cam.copy(cam);
    for (const d of DEPTHS)
      for (const slot of this.slots[d]) {
        const here = d === camLevel;
        const p = slot.props;
        p.board.box.enabled = here && p.board.want;
        p.stencil.box.enabled = here && p.stencil.want;
        for (const b of p.shoring) b.box.enabled = here && b.want;
      }
    for (const d of DEPTHS) {
      const onLevel = camLevel === d;
      for (const slot of this.slots[d]) {
        if (!slot.open) continue;
        const m = slot.machine;
        // cycle clock
        if (m && running) {
          const before = slot.base + slot.elapsed;
          slot.elapsed += dt * 1000;
          const after = slot.base + slot.elapsed;
          if (Math.floor(after / CYCLE_MS) > Math.floor(before / CYCLE_MS) && now - slot.lastPayoutAt > 60_000) {
            slot.lastPayoutAt = now;
            this.payout(slot);
          }
          // powder crew: "fire in the hole" countdown in the last three seconds of the cycle
          if (m.id === "powder") {
            const cyc = Math.floor(after / CYCLE_MS);
            const left = CYCLE_MS - (((after % CYCLE_MS) + CYCLE_MS) % CYCLE_MS);
            if (left < 3200 && slot.warnedCycle !== cyc) {
              slot.warnedCycle = cyc;
              void this.countdown(slot);
            }
          }
        }
        const progress = m ? (((slot.base + slot.elapsed) % CYCLE_MS) + CYCLE_MS) % CYCLE_MS / CYCLE_MS : 0;
        if (onLevel) slot.board.draw(m?.id ?? null, !slot.state?.shored ? "unshored" : !m ? "empty" : running ? "running" : "nogas", progress, power);
        if (!m) continue;
        // work ⇄ idle
        const target = running ? 1 : 0;
        m.work01 += (target - m.work01) * Math.min(1, dt * (target ? 0.9 : 1.6));
        const w = m.work01;
        if (m.rig.work) {
          m.rig.work.weight = w;
          if (m.rig.idle) m.rig.idle.weight = 1 - w;
          m.rig.work.timeScale = 0.35 + 0.65 * w;
        }
        if (onLevel) {
          m.rig.mixer?.update(dt);
          m.rig.procedural?.(dt, w);
          for (const c of m.crew) {
            c.mixer?.update(dt * (0.25 + 0.75 * w));
            c.procedural?.(dt, w);
          }
        }
        for (const wl of m.lights) wl.active = w > 0.3;
        for (const g of m.glow) g.emissiveIntensity = (g.userData.baseEmissive as number) * (0.04 + 0.96 * w);
        // dust at the cutting point while working (only where someone can see it)
        if (onLevel && w > 0.5 && m.fxWork) {
          if (!m.emitter) {
            const tier = MACHINES[m.id].tier;
            m.emitter = this.ctx.fx.emitter("dust", m.fxWork.getWorldPosition(new THREE.Vector3()), { rate: 1.5 + tier * 1.2, scale: 0.8 + tier * 0.2, dir: slot.def.dir.clone().negate() });
          }
          // some cutting points move (the longwall shearer, the longhole drill): the dust follows them
          m.fxWork.getWorldPosition(m.emitter.pos);
          if (Math.random() < dt * 1.2) this.ctx.fx.burst("debris", m.fxWork.getWorldPosition(this.tmp), { count: 3, normal: slot.def.dir.clone().negate() });
        } else if (m.emitter) {
          m.emitter.stop();
          m.emitter = null;
        }
        // machine sound
        if (onLevel && w > 0.05) {
          const p = m.snd ? m.snd.getWorldPosition(new THREE.Vector3()) : slot.def.anchor.clone();
          if (!m.loop) m.loop = this.ctx.audio.loop(`machine_${m.id}` as never, { pos: p, volume: 0 });
          m.loop.setVolume(w);
          m.loop.setRate(0.6 + 0.4 * w);
        } else if (m.loop) {
          m.loop.stop(0.5);
          m.loop = null;
        }
        // the stamp mill: a dust puff on every drop, a faint thump underfoot when you stand close
        if (m.id === "stampmill" && onLevel && w > 0.5) {
          const thumps = m.rig.root.userData.thumps as number[] | undefined;
          if (thumps?.length) {
            thumps.length = 0;
            if (m.fxWork && Math.random() < 0.6) this.ctx.fx.burst("dust", m.fxWork.getWorldPosition(this.tmp), { count: 2, scale: 0.6 });
          }
          if (this.stampT <= 0) {
            this.stampT = 0.62;
            const dist = slot.def.anchor.distanceTo(this.tmp.set(cam.x, slot.def.anchor.y, cam.z));
            if (dist < 7) this.onShake?.(0.025 + 0.035 * (1 - dist / 7));
          }
        }
        // heavy machines shake the ground near them
        if (onLevel && w > 0.6 && MACHINES[m.id].tier >= 3 && m.id !== "stampmill" && this.shakeT <= 0) {
          const dist = slot.def.anchor.distanceTo(this.tmp.set(cam.x, slot.def.anchor.y, cam.z));
          if (dist < 10) {
            this.onShake?.(0.05 + 0.1 * (1 - dist / 10));
            this.shakeT = 0.7;
          }
        }
      }
    }
    // floating payout text
    for (let i = this.floats.length - 1; i >= 0; i--) {
      const f = this.floats[i];
      f.t += dt;
      f.s.position.y = f.y0 + ease.out(Math.min(1, f.t / 2.2)) * 1.3;
      (f.s.material as THREE.SpriteMaterial).opacity = Math.min(1, f.t * 4) * (1 - Math.max(0, (f.t - 1.4) / 0.9));
      if (f.t > 2.3) {
        f.s.removeFromParent();
        (f.s.material as THREE.SpriteMaterial).map?.dispose();
        (f.s.material as THREE.SpriteMaterial).dispose();
        this.floats.splice(i, 1);
      }
    }
  }

  private payout(slot: Slot) {
    const m = slot.machine!;
    if (m.id === "powder") {
      void this.blast(slot).then(() => this.coins(slot));
      return;
    }
    this.coins(slot);
  }

  /** the coin burst + floating "+2.50 $RUSH" (the level's richness applied) + on.payout */
  private coins(slot: Slot) {
    const m = slot.machine;
    if (!m) return;
    const micro = yieldAt(m.id, slot.def.depth);
    const p = this.orePoint(slot, new THREE.Vector3());
    this.ctx.fx.burst("coins", p, { count: 26, color: "#ffd35a" });
    this.ctx.audio.play("coin", { pos: p });
    const s = floatText(`+${fmtLode(micro)} $${GAME.ticker}`);
    s.position.copy(p).add(new THREE.Vector3(0, 0.6, 0));
    this.groups[slot.def.depth].add(s);
    this.floats.push({ s, t: 0, y0: s.position.y });
    this.onPayout?.(slot.def.depth, slot.def.index, micro);
  }

  /** where a face's blast goes off: the rig's fx_work, else the rock face itself */
  private blastPoint(slot: Slot, out: THREE.Vector3) {
    const m = slot.machine;
    if (m?.fxWork) return m.fxWork.getWorldPosition(out);
    return out.copy(slot.def.anchor).addScaledVector(slot.def.dir, slot.def.depth === 4 ? 5.6 : 4.2).setY(LEVEL_Y[slot.def.depth] + 1.5);
  }

  /** three warning beeps before the powder crew fires (only worth hearing on that level) */
  private async countdown(slot: Slot) {
    if (this.camLevel !== slot.def.depth) return;
    const p = this.blastPoint(slot, new THREE.Vector3());
    const t0 = CYCLE_MS - ((((slot.base + slot.elapsed) % CYCLE_MS) + CYCLE_MS) % CYCLE_MS);
    await this.tweens.wait(Math.max(0, (t0 - 3000) / 1000));
    for (let i = 0; i < 3; i++) {
      if (slot.machine?.id !== "powder") return;
      this.ctx.audio.play("notify", { pos: p, rate: 0.9 + i * 0.2, volume: 1 });
      await this.tweens.wait(1);
    }
  }

  /** FIRE IN THE HOLE: plunger, a flash that lights the whole drift, the round going off, rock and dust */
  private async blast(slot: Slot) {
    const m = slot.machine;
    if (!m) return;
    const d = slot.def.depth;
    const here = this.camLevel === d;
    const fx = this.ctx.fx;
    const p = this.blastPoint(slot, new THREE.Vector3());
    const out = slot.def.dir.clone().negate();
    m.rig.fire?.();
    await this.tweens.wait(0.22);
    this.ctx.audio.play("blast", { pos: p, volume: 1 });
    if (here) {
      const flash: LiveLamp = this.lights.addLamp({ pos: p.clone().addScaledVector(out, 1.6), color: new THREE.Color(1, 0.74, 0.42), intensity: 1100, range: 30, level: d, on: 1, powered: false, flicker: 0, bulbs: [], bulbBase: 0, priority: 5 });
      void this.tweens.run(0.9, (k) => (flash.intensity = 1100 * Math.pow(1 - k, 3) * (k < 0.12 ? 1 : 0.85 + 0.15 * Math.sin(k * 60)))).then(() => {
        const i = this.lights.lamps.indexOf(flash);
        if (i >= 0) this.lights.lamps.splice(i, 1);
      });
      fx.burst("blast", p, { normal: out, count: 95, scale: 1.45 });
      fx.burst("sparks", p, { normal: out, count: 60, color: "#ffcf7a", scale: 1.5 });
      fx.burst("debris", p, { normal: out, count: 70, scale: 2.0 });
      fx.burst("ore", p, { normal: out, count: 6, color: "#f2b705", scale: 1.1 });
      fx.burst("smoke", p, { normal: out, count: 10, scale: 1.2 });
      const dist = p.distanceTo(this.cam);
      this.onShake?.(Math.max(0.12, 0.85 * (1 - Math.min(1, dist / 32))));
    }
    // the drift answers: a rumble, grit raining from the back, dust rolling out of the alcove
    await this.tweens.wait(0.55);
    if (this.camLevel === d) {
      this.ctx.audio.play("rumble", { pos: p, volume: 0.8 });
      const roof = slot.def.mouth.clone().addScaledVector(slot.def.dir, 1.5).setY(LEVEL_Y[d] + (d === 4 ? 6 : 4.1));
      fx.burst("debris", roof, { normal: new THREE.Vector3(0, -1, 0), count: 14, scale: 1.1 });
      fx.burst("dust", roof, { normal: new THREE.Vector3(0, -1, 0), count: 6, scale: 1.2 });
      const roll = fx.emitter("dust", slot.def.mouth.clone().addScaledVector(slot.def.dir, 2).setY(LEVEL_Y[d] + 1.0), { rate: 16, scale: 1.8, dir: out });
      void this.tweens.wait(2.4).then(() => roll.stop());
    }
    await this.tweens.wait(0.3);
  }

  /** dev/test: jump a face's cycle clock to `msBeforeWrap` before its next payout */
  fastForward(depth: Depth, face: number, msBeforeWrap: number) {
    const slot = this.slots[depth][face];
    const now = slot.base + slot.elapsed;
    const target = (Math.floor(now / CYCLE_MS) + 1) * CYCLE_MS - msBeforeWrap;
    slot.base = target - slot.elapsed;
    slot.lastPayoutAt = -1e9;
    slot.warnedCycle = -1;
  }

  dispose() {
    for (const d of DEPTHS) for (const s of this.slots[d]) {
      s.board.dispose();
      s.machine?.loop?.stop(0);
      s.machine?.emitter?.stop();
    }
  }
}

/**
 * Fill `out` with world boxes covering the machine: its bounds measured in the holder's frame (x across the bay,
 * z along it), inset 15 cm, cut into slices along z; each slice's four corners go to world space and get their
 * own axis-aligned box. Skinned crew are left out (their bind-pose bounds are meaningless).
 */
function footprintColliders(root: THREE.Object3D, holder: THREE.Object3D, out: DynamicBox[], floorY: number) {
  holder.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(holder.matrixWorld).invert();
  const lb = new THREE.Box3();
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh || !mesh.geometry) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox!;
    m.multiplyMatrices(inv, mesh.matrixWorld);
    for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) lb.expandByPoint(v.set(x, y, z).applyMatrix4(m));
  });
  if (lb.isEmpty()) {
    for (const c of out) c.enabled = false;
    return;
  }
  const x0 = lb.min.x + 0.15, x1 = lb.max.x - 0.15;
  const z0 = lb.min.z + 0.15, z1 = lb.max.z - 0.15;
  const top = v.set(0, lb.max.y, 0).applyMatrix4(holder.matrixWorld).y;
  out.forEach((c, i) => {
    const za = z0 + ((z1 - z0) * i) / out.length, zb = z0 + ((z1 - z0) * (i + 1)) / out.length;
    c.box.makeEmpty();
    for (const x of [x0, x1]) for (const z of [za, zb]) c.box.expandByPoint(v.set(x, 0, z).applyMatrix4(holder.matrixWorld));
    c.box.min.y = floorY;
    c.box.max.y = top;
    c.enabled = x1 > x0 && z1 > z0;
  });
}

const shoringCache = new Map<string, Record<number, { xin: number; z0: number; z1: number } | null>>();
/**
 * The inside faces of a shoring kit's side frames, in its own frame (x across the bay, z into it): for each side,
 * the innermost x of everything between knee and head height that stands off the centre, and the z it spans.
 * Measured once per kit node.
 */
function shoringSides(o: THREE.Object3D, key: string): Record<number, { xin: number; z0: number; z1: number } | null> {
  const hit = shoringCache.get(key);
  if (hit) return hit;
  const pos = o.position.clone(), rot = o.rotation.y, scl = o.scale.clone();
  o.position.set(0, 0, 0);
  o.rotation.y = 0;
  o.scale.set(1, 1, 1);
  o.updateMatrixWorld(true);
  const acc: Record<number, { xin: number; z0: number; z1: number; n: number }> = { [-1]: { xin: 99, z0: 99, z1: -99, n: 0 }, 1: { xin: 99, z0: 99, z1: -99, n: 0 } };
  // every triangle that crosses the knee-to-head band (a post's faces span floor to cap, so test spans, not
  // vertices) and lies wholly on one side of the bay
  const t = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  o.traverse((m) => {
    const mesh = m as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry;
    const p = g.attributes.position as THREE.BufferAttribute;
    const idx = g.index;
    const n = idx ? idx.count : p.count;
    for (let i = 0; i + 2 < n; i += 3) {
      for (let k = 0; k < 3; k++) t[k].fromBufferAttribute(p, idx ? idx.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld);
      const y0 = Math.min(t[0].y, t[1].y, t[2].y), y1 = Math.max(t[0].y, t[1].y, t[2].y);
      if (y1 < 0.5 || y0 > 1.8) continue;
      const sx = Math.sign(t[0].x);
      if (!t.every((q) => Math.sign(q.x) === sx && Math.abs(q.x) > 2.0)) continue;
      const a = acc[sx];
      for (const q of t) {
        a.xin = Math.min(a.xin, Math.abs(q.x));
        a.z0 = Math.min(a.z0, q.z);
        a.z1 = Math.max(a.z1, q.z);
      }
      a.n++;
    }
  });
  o.position.copy(pos);
  o.rotation.y = rot;
  o.scale.copy(scl);
  o.updateMatrixWorld(true);
  const out: Record<number, { xin: number; z0: number; z1: number } | null> = {};
  for (const sd of [-1, 1]) {
    const a = acc[sd];
    out[sd] = a.n > 8 && a.z1 - a.z0 > 0.2 ? { xin: a.xin, z0: a.z0, z1: a.z1 } : null;
  }
  shoringCache.set(key, out);
  return out;
}
