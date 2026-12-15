// GoldRush: the mine world. Assembles the procedural cave, lights, props, control room, shaft + cage,
// work faces, veins, carts and the blast, and implements the MineWorld contract (src/core/types.ts).
import * as THREE from "three";
import { flashlight } from "../../core/flashlight";
import { DEPTHS, DEPTH_DEFS, type Depth } from "../../../shared/catalog";
import type { MineView } from "../../../shared/types";
import { Physics } from "../../core/physics";
import type { Interactable, LoopHandle, MineInit, MineLevel, MineWorld, PostSettings, VeinHit, WorldContext } from "../../core/types";
import { buildCave } from "./cavegen";
import { Carts } from "./carts";
import { buildControlRoom } from "./control";
import { Elevator } from "./elevator";
import { Excavation } from "./excavation";
import { Faces } from "./faces";
import { Kit, boxGeo } from "./kit";
import { LEVEL_DEFS, LEVEL_Y, LEVELS, PORTAL, SPAWN, faceDef, levelOfY } from "./layout";
import { MineLights, compileLikeComposer } from "./lights";
import { buildProps } from "./props";
import { ROCK_LOOKS, SHARED, createRockMaterial, type RockMaterial } from "./rockmat";
import { Tweens } from "./tween";
import { Veins } from "./veins";
import { Waypoint } from "./waypoint";
import { LightTiers } from "./tiers";

export const MINE_POST: Partial<PostSettings> = {
  exposure: 1.95,
  bloomIntensity: 1.05,
  bloomThreshold: 0.62,
  bloomRadius: 0.78,
  aoIntensity: 1.4,
  aoRadius: 1.0,
  vignette: 0.45,
  grain: 0.065,
  saturation: 1.03,
  contrast: 1.08,
  warmth: 0.36,
  tone: "aces",
};

export async function createMine(ctx: WorldContext, init: MineInit): Promise<MineWorld> {
  const t0 = performance.now();
  const scene = new THREE.Scene();
  scene.name = "mine";
  scene.background = new THREE.Color(0x020203);
  const fog = new THREE.FogExp2(0x040404, 0.03);
  scene.fog = fog;
  const FOG_DARK = new THREE.Color(0x040404);
  const FOG_GOLD = new THREE.Color().setRGB(0.03, 0.019, 0.01);
  const FOG_LIT = new THREE.Color().setRGB(0.026, 0.026, 0.03);
  let fogK = 0;
  // a dim neutral environment so steel, wet rock and paint have something to reflect
  scene.environment = ctx.materials.envMap;
  scene.environmentIntensity = 0.12;
  const physics = new Physics();
  const owner = init.role === "owner";
  let view: MineView = init.mine;
  const tweens = new Tweens();
  const kit = new Kit(ctx);

  // ---------------------------------------------------------------- groups
  const groups = LEVELS.map((l) => {
    const g = new THREE.Group();
    g.name = `level${l}`;
    scene.add(g);
    return g;
  });
  const shaftGroup = new THREE.Group();
  shaftGroup.name = "shaft";
  scene.add(shaftGroup);

  // ---------------------------------------------------------------- rock
  const rock: RockMaterial[] = ROCK_LOOKS.map((look) => createRockMaterial(ctx.materials, look));
  const cave = await buildCave();
  for (const c of cave.chunks) {
    const lvl = c.group === "shaft" ? levelOfY(c.geometry.boundingBox!.min.y + 0.5) : c.group;
    const mesh = new THREE.Mesh(c.geometry, rock[lvl].material);
    mesh.name = `rock:${c.group}`;
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    (c.group === "shaft" ? shaftGroup : groups[c.group]).add(mesh);
    physics.add(mesh);
  }

  // ---------------------------------------------------------------- lights, props, rooms
  // lighting upgrades: more real lights per tier, within what the quality preset allows
  const q = ctx.quality;
  const poolCap = q.dynamicLights + (q.level === "low" ? 1 : q.level === "medium" ? 2 : 4);
  const poolFor = (t: number) => Math.min(poolCap, q.dynamicLights + [0, 1, 2, 4][Math.max(0, Math.min(3, t))]);
  let tier = Math.max(0, Math.min(3, Math.round(view.lighting ?? 0)));
  const lights = new MineLights(ctx.quality, poolFor(tier));
  scene.add(lights.group);
  const props = await buildProps(ctx, kit, cave.field, lights, groups, shaftGroup, physics);
  const control = await buildControlRoom(ctx, kit, groups[0], view);
  for (const c of control.colliders) physics.add(c);
  lights.addLamp({ pos: control.deskLampPos, color: new THREE.Color().setStyle("#ffc68a", THREE.SRGBColorSpace), intensity: 1.6, range: 4.5, level: 0, on: 1, powered: true, flicker: 0, bulbs: control.deskLampBulbs, bulbBase: 4 });
  lights.addLamp({ pos: control.officeLampPos, color: new THREE.Color().setStyle("#f4f7ff", THREE.SRGBColorSpace), intensity: 2.4, range: 6, level: 0, on: 1, powered: true, flicker: 0, bulbs: [control.officeTube], bulbBase: 2.2 });
  lights.addLamp({ pos: control.screenGlowPos, color: new THREE.Color().setStyle("#8fd8ff", THREE.SRGBColorSpace), intensity: 0.7, range: 3, level: 0, on: 1, powered: true, flicker: 0, bulbs: [], bulbBase: 0 });
  const elevator = await Elevator.build(ctx, kit, tweens, lights, shaftGroup, groups, physics);
  const faces = new Faces(ctx, kit, tweens, lights, groups);
  const veins = new Veins(ctx, cave.field, groups);
  const carts = await Carts.build(ctx, kit, groups);
  const excavation = await Excavation.build(ctx, kit, groups);
  const tiers = await LightTiers.build(ctx, kit, lights, groups);
  const tierW = [1, 0, 0, 0];
  const tierAnim: Array<number | null> = [null, null, null, null];
  for (let t = 1; t <= 3; t++) tierW[t] = tier >= t ? 1 : 0;
  lights.tierW = tierW;
  const waypoint = new Waypoint();
  scene.add(waypoint.group);
  buildPortal(ctx, groups[0], physics);
  {
    const b = carts.parkedBox, size = b.getSize(new THREE.Vector3());
    const m = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z));
    b.getCenter(m.position);
    m.updateMatrixWorld();
    physics.add(m);
  }
  physics.build();
  physics.dynamic.push(...elevator.dynamicBoxes, ...faces.colliders, ...excavation.boxes, ...carts.boxes, ...tiers.boxes);
  ctx.fx.setGround?.((x, y, z) => physics.groundAt(x, z, y + 0.25) ?? LEVEL_Y[levelOfY(y)]);
  // dust hanging in the headlamp beam (the fx system only shows it in this scene)
  (ctx.fx as { setMotes?: (d: number, s?: THREE.Scene | null) => void }).setMotes?.(1, scene);
  const spinners: THREE.Object3D[] = [];
  scene.traverse((o) => {
    if (o.userData.spin) spinners.push(o.userData.spin as THREE.Object3D);
  });

  // ---------------------------------------------------------------- state
  const on: MineWorld["on"] = {};
  faces.onPayout = (d, f, micro) => on.payout?.(d, f, micro);
  faces.onShake = (s) => on.shake?.(s);
  let powered = view.powered;
  let gauge = 0;
  let gaugeShown = 0;
  let oreFill = 0;
  let camLevel: MineLevel = 0;
  let genLoop: LoopHandle | null = null;
  let alarm: LoopHandle | null = null;
  let genAnim: { kind: "start" | "stop"; t: number } | null = null;
  let exhaustEm: ReturnType<typeof ctx.fx.emitter> | null = null;
  let ambienceSet = false;
  const opened = new Set<Depth>();
  const revealZ: Record<Depth, number> = { 1: 1e4, 2: 1e4, 3: 1e4, 4: 1e4 };

  function applyDrift(d: Depth, open: boolean) {
    excavation.setLocked(d, !open);
    revealZ[d] = open ? 1e4 : -1.5;
    rock[d].uniforms.uRevealZ.value = revealZ[d];
    for (const l of props.lamps) if (l.def.drift === d) l.live.on = open ? 1 : 0;
    for (const b of lights.beacons) if (b.level === d && b.pos.z > -1) b.enabled = open;
    if (open) opened.add(d);
    else opened.delete(d);
  }

  /** switch the lighting tier; going up, the new fixtures stutter on one tier after another */
  function setTier(next: number, animate: boolean) {
    const prev = tier;
    tier = next;
    for (let t = 1; t <= 3; t++) {
      if (next < t) {
        tierW[t] = 0;
        tierAnim[t] = null;
      } else if (tierW[t] < 1) {
        if (animate) tierAnim[t] = -0.55 * Math.max(0, t - prev - 1);
        else tierW[t] = 1;
      }
    }
    if (animate && next > prev) ctx.audio.play("install", { volume: 0.8 });
    // (the real-light pool is sized for the tier the mine loaded with: adding lights mid-session recompiles
    // every shader, a multi-second freeze on GL backends without truly parallel shader compilation)
  }

  function applyView(v: MineView, animate: boolean) {
    view = v;
    for (const d of DEPTHS) {
      const open = v.depthsOpen.includes(d);
      if (open !== opened.has(d) || !animate) applyDrift(d, open);
    }
    veins.setOpen(v.depthsOpen);
    carts.setOpen(v.depthsOpen);
    const next = Math.max(0, Math.min(3, Math.round(v.lighting ?? 0)));
    if (next !== tier) setTier(next, animate);
    tiers.setVisible(tier, opened);
    faces.setMine(v, animate);
    elevator.open = [0, ...v.depthsOpen];
    for (const d of DEPTHS) {
      const st = v.faces[d] ?? [];
      carts.setRunning(d, v.depthsOpen.includes(d) ? st.map((s, i) => (s?.machine ? faceDef(d, i).railS : -1)).filter((s) => s >= 0) : []);
    }
    control.setMap(v);
  }
  applyView(view, false);

  function setPowered(onNow: boolean, animate: boolean) {
    const was = powered;
    powered = onNow;
    faces.powered = onNow;
    lights.setPowered(onNow, animate);
    if (animate && was !== onNow) {
      genAnim = { kind: onNow ? "start" : "stop", t: 0 };
      ctx.audio.play(onNow ? "generator_start" : "generator_stop", { pos: control.genSnd });
    }
  }
  setPowered(powered, false);

  // ---------------------------------------------------------------- interactables
  const interactables: Interactable[] = [];
  const ownerOnly = (text: string) => () => (owner ? text : null);
  interactables.push(
    { id: "computer", position: control.anchors.computer, radius: 2.6, prompt: ownerOnly("Sit at computer"), onInteract: () => on.computer?.() },
    { id: "toolRack", position: control.anchors.toolRack, radius: 2.6, prompt: ownerOnly("Grab a tool"), onInteract: () => on.toolRack?.() },
    { id: "oreBin", position: control.anchors.oreBin, radius: 2.8, prompt: ownerOnly("Drop ore in the bin"), onInteract: () => on.oreBin?.() },
    { id: "generator", position: control.anchors.generator, radius: 2.8, prompt: ownerOnly("Check the generator"), onInteract: () => on.generator?.() },
    { id: "fuelTank", position: control.anchors.fuelTank, radius: 2.4, prompt: ownerOnly("Check the generator"), onInteract: () => on.generator?.() },
    { id: "exit", position: new THREE.Vector3(0, 1.6, PORTAL.mouthZ - 0.9), radius: 3.4, prompt: () => "Back to the surface", onInteract: () => on.exit?.() },
  );
  for (const level of LEVELS) {
    interactables.push({
      id: `elevator:${level}`,
      position: elevator.panelPos(level),
      radius: 2.6,
      prompt: () => (elevator.moving ? null : elevator.level === level ? "Ride the cage" : "Call the cage"),
      onInteract: () => on.elevator?.(level),
    });
  }
  interactables.push({
    id: "elevator:cage",
    position: elevator.innerPanel,
    radius: 1.8,
    prompt: () => (elevator.moving ? null : "Ride the cage"),
    onInteract: () => on.elevator?.(elevator.level),
  });
  for (const d of DEPTHS) {
    for (let f = 0; f < 4; f++) {
      const fd = faceDef(d, f);
      interactables.push({
        id: `face:${d}:${f}`,
        // just inside the bay's mouth: in front of the machine, so its own collision box can't hide the prompt
        position: fd.wall.clone().addScaledVector(fd.dir, 0.25).setY(LEVEL_Y[d] + 1.5),
        radius: d === 4 ? 6 : 4.5,
        prompt: () => (owner && opened.has(d) ? `Face ${f + 1} · ${DEPTH_DEFS[d].name}` : null),
        onInteract: () => on.face?.(d, f),
      });
    }
    const r = excavation.rubble[d]!;
    interactables.push({
      id: `rubble:${d}`,
      position: r.front,
      radius: 4,
      prompt: () => (owner && r.present ? `Blasted rubble · excavate the ${DEPTH_DEFS[d].name}` : null),
      onInteract: () => on.blocked?.(d),
    });
  }

  // ---------------------------------------------------------------- precompile every level's shaders once
  {
    const cam = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 400);
    cam.position.set(0, 1.6, 30);
    for (const g of groups) g.visible = true;
    await compileLikeComposer(ctx.renderer, scene, cam);
    // upload every texture now (behind the loading fade) instead of on the first visit to each level
    const seen = new Set<THREE.Texture>();
    const warm = (t: unknown) => {
      const tex = t as THREE.Texture | null;
      if (!tex || !(tex as THREE.Texture).isTexture || seen.has(tex)) return;
      seen.add(tex);
      try {
        ctx.renderer.initTexture(tex);
      } catch {
        /* not uploadable yet (still streaming) */
      }
    };
    scene.traverse((o) => {
      const mats = (o as THREE.Mesh).material;
      if (!mats) return;
      for (const m of Array.isArray(mats) ? mats : [mats]) {
        const sm = m as THREE.MeshStandardMaterial;
        for (const k of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "alphaMap"] as const) warm(sm[k]);
        const u = (m.userData?.ml as { uniforms?: Record<string, { value: unknown }> } | undefined)?.uniforms;
        if (u) for (const key of Object.keys(u)) warm(u[key].value);
      }
    });
  }
  console.info(`[mine] ready in ${(performance.now() - t0).toFixed(0)} ms · cave ${cave.chunks.length} chunks ${(cave.chunks.reduce((a, c) => a + c.tris, 0) / 1000).toFixed(0)}k tris (${cave.ms.toFixed(0)} ms, ${cave.workers} workers) · kit real: ${kit.real.size}`);

  const tmp = new THREE.Vector3();

  const world: MineWorld = {
    kind: "mine",
    scene,
    physics,
    spawn: { pos: SPAWN.pos.clone(), yaw: SPAWN.yaw },
    interactables,
    post: MINE_POST,
    landmarks: {
      computer: control.anchors.computer.clone(),
      toolRack: control.anchors.toolRack.clone(),
      oreBin: control.anchors.oreBin.clone(),
      generator: control.anchors.generator.clone(),
      elevator: elevator.panelPos(0).clone(),
      exit: new THREE.Vector3(0, 1.4, PORTAL.mouthZ - 1.2),
      face: (d: Depth, f: number) => faceDef(d, f).mouth.clone().setY(LEVEL_Y[d] + 1.2),
    },
    on,
    setMine(m: MineView) {
      applyView(m, true);
      if (m.powered !== powered) setPowered(m.powered, true);
    },
    setPowered,
    setGasGauge(fraction: number) {
      gauge = THREE.MathUtils.clamp(fraction, 0, 1);
    },
    levelAt(p: THREE.Vector3) {
      return levelOfY(p.y);
    },
    rideTo(level: MineLevel) {
      on.shake?.(0.12);
      return elevator.rideTo(level).then(() => on.shake?.(0.1));
    },
    cageFloorY() {
      return elevator.floorY;
    },
    isInCage(p: THREE.Vector3) {
      return elevator.isInCage(p);
    },
    hitVein(ray: THREE.Ray, power: number, maxDist: number): VeinHit | null {
      const rockHit = physics.raycast(ray.origin, ray.direction, maxDist + 0.5);
      return veins.hit(ray, power, maxDist, rockHit ? rockHit.distance : Infinity);
    },
    async playExcavation(depth: Depth) {
      if (opened.has(depth) && !excavation.rubble[depth]!.present) return;
      const lampsOf = props.lamps.filter((l) => l.def.drift === depth);
      await excavation.blast(depth, tweens, lights, (s) => on.shake?.(s), (k) => {
        const z = -1.5 + k * 82;
        rock[depth].uniforms.uRevealZ.value = k >= 1 ? 1e4 : z;
        for (const l of lampsOf) if (l.live.pos.z < z && l.live.on < 1) l.live.on = 1;
      });
      applyDrift(depth, true);
      if (!view.depthsOpen.includes(depth)) {
        view = { ...view, depthsOpen: [...view.depthsOpen, depth].sort() as Depth[] };
        applyView(view, true);
      }
    },
    faceAnchor(d: Depth, f: number) {
      const fd = faceDef(d, f);
      return { pos: fd.anchor.clone(), yaw: fd.yaw };
    },
    setOreBin(fraction: number) {
      oreFill = THREE.MathUtils.clamp(fraction, 0, 1);
    },
    computerView() {
      return { eye: control.eye.clone(), target: control.target.clone(), screen: control.screen };
    },
    update(dt: number, time: number, camera: THREE.PerspectiveCamera) {
      if (!ambienceSet) {
        ambienceSet = true;
        ctx.audio.ambience("mine");
      }
      tweens.update(dt);
      SHARED.uTime.value = time;
      camLevel = levelOfY(camera.position.y);
      groups.forEach((g, i) => (g.visible = i === camLevel));
      // the Motherlode chamber hangs in a warm dusty murk (the space reads as volume, not void)
      const murk = camLevel === 4 ? 1 : 0;
      fogK += (murk - fogK) * Math.min(1, dt * 3);
      const lit = Math.min(1, 0.35 * tierW[1] + 0.3 * tierW[2] + 0.7 * tierW[3]) * lights.power;
      fog.color.copy(FOG_DARK).lerp(FOG_GOLD, fogK).lerp(FOG_LIT, lit * (1 - fogK));
      fog.density = (0.03 - 0.008 * fogK) * (1 - 0.3 * lit);
      (scene.background as THREE.Color).copy(fog.color);
      const visibleOf = (lvl: MineLevel | "shaft") => lvl === "shaft" || lvl === camLevel;
      lights.headlampOn = flashlight.on && camera.position.distanceTo(control.eye) > 0.45;
      lights.update(dt, time, camera, visibleOf, camLevel);
      SHARED.uHeadPos.value.copy(lights.headlamp.position);
      camera.getWorldDirection(SHARED.uHeadDir.value);
      for (let t = 1; t <= 3; t++) {
        const a = tierAnim[t];
        if (a === null) continue;
        const k = a + dt;
        tierAnim[t] = k;
        if (k <= 0) {
          tierW[t] = 0;
          continue;
        }
        // stutter on: a few dropouts while the ballast warms up, then full
        const ramp = Math.min(1, k / 1.8);
        const drop = k < 1.4 && Math.sin(k * 41 + t * 7) + Math.sin(k * 23.3 + t) > 1.1 ? 0.15 : 1;
        tierW[t] = ramp * ramp * drop;
        if (k >= 1.8) {
          tierW[t] = 1;
          tierAnim[t] = null;
        }
      }
      tiers.drive(tierW, lights.power);
      for (const r of rock) {
        r.uniforms.uLamp.value = lights.power;
        r.uniforms.uEmerg.value = lights.emerg;
        r.uniforms.uTierW.value.set(tierW[1], tierW[2], tierW[3]);
      }
      elevator.update(dt, camLevel);
      faces.update(dt, lights.power, camLevel, camera.position);
      veins.update(dt, camLevel);
      carts.update(dt, powered && lights.power > 0.5, camLevel, (pos, d) => {
        ctx.fx.burst("dust", tmp.copy(pos).setY(LEVEL_Y[d] + 0.8), { count: 10, scale: 1.4 });
        ctx.audio.play("ore_dump", { pos });
      });
      for (const s of spinners) s.rotation.z += dt * 9 * lights.power;
      // generator: hums + shakes + smokes while it runs; coughs on the way down, cranks on the way up
      const running = powered && lights.power > 0.3;
      const g = control.generator;
      let jitter = running ? 0.0035 : 0;
      if (genAnim) {
        genAnim.t += dt;
        const t = genAnim.t;
        if (genAnim.kind === "stop") {
          jitter = t < 1.7 ? 0.012 * (1 - t / 1.7) : 0;
          for (const at of [0.25, 0.55, 0.95, 1.4]) if (t - dt < at && t >= at) ctx.fx.burst("exhaust", control.exhaust, { count: 8, color: "#151412", scale: 1.6 });
          if (t > 2) genAnim = null;
        } else {
          jitter = t < 1.35 ? 0.016 * Math.abs(Math.sin(t * 22)) : 0.006;
          if (t - dt < 1.35 && t >= 1.35) ctx.fx.burst("exhaust", control.exhaust, { count: 18, color: "#111", scale: 2 });
          if (t > 2.4) genAnim = null;
        }
      }
      g.position.set(control.genBase.x + (Math.random() - 0.5) * jitter, control.genBase.y + (Math.random() - 0.5) * jitter * 0.5, control.genBase.z + (Math.random() - 0.5) * jitter);
      if (control.statusLight) {
        control.statusLight.emissive.setRGB(running ? 0.13 : 1, running ? 1 : 0.06, running ? 0.29 : 0.03);
        control.statusLight.emissiveIntensity = running ? 4 : 3 * (0.5 + 0.5 * Math.sign(Math.sin(time * 6)));
      }
      if (running && camLevel === 0) {
        if (!exhaustEm) exhaustEm = ctx.fx.emitter("exhaust", control.exhaust, { rate: 6, scale: 0.9, dir: new THREE.Vector3(0, 1, 0) });
        if (!genLoop) genLoop = ctx.audio.loop("generator", { pos: control.genSnd, volume: 0.8 });
      } else {
        exhaustEm?.stop();
        exhaustEm = null;
        genLoop?.stop(0.8);
        genLoop = null;
      }
      // no-gas alarm follows you around the mine
      if (!powered) {
        if (!alarm) alarm = ctx.audio.loop("alarm", { pos: camera.position, volume: 0.45 });
        alarm.setPos(camera.position);
      } else if (alarm) {
        alarm.stop(0.6);
        alarm = null;
      }
      // gauge needle + ore bin
      gaugeShown += (gauge - gaugeShown) * Math.min(1, dt * 2.5);
      if (control.needle) control.needle.rotation.z = THREE.MathUtils.degToRad(-120 + 240 * gaugeShown);
      if (control.oreFill) {
        const f = control.oreFill;
        f.visible = oreFill > 0.01;
        f.scale.set(0.6 + 0.4 * oreFill, Math.max(0.01, oreFill), 0.6 + 0.4 * oreFill);
      }
      waypoint.update(dt, camera.position, waypointLevel === camLevel);
    },
    setWaypoint(pos: THREE.Vector3 | null, label?: string) {
      if (!pos) {
        waypoint.set(null, undefined, 0);
        return;
      }
      waypointLevel = levelOfY(pos.y);
      const floor = physics.groundAt(pos.x, pos.z, pos.y + 0.5) ?? LEVEL_Y[waypointLevel];
      waypoint.set(pos, label, floor);
    },
    dispose() {
      genLoop?.stop(0);
      alarm?.stop(0);
      exhaustEm?.stop();
      faces.dispose();
      ctx.fx.setGround?.(null);
      (ctx.fx as { setMotes?: (d: number, s?: THREE.Scene | null) => void }).setMotes?.(0, null);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.name.startsWith("rock:")) m.geometry.dispose();
      });
      for (const r of rock) r.material.dispose();
    },
  };
  let waypointLevel: MineLevel = 0;
  void LEVEL_DEFS;
  // dev/test hooks (not part of the contract)
  Object.assign(world, { __veins: () => veins.list(), __elevator: elevator, __lights: lights, __faces: faces, __tiers: tiers });
  return world;
}

/** the adit mouth: timber portal frame, a blinding golden-hour opening, ground outside, an invisible stop */
function buildPortal(ctx: WorldContext, g: THREE.Group, physics: Physics) {
  const z = PORTAL.mouthZ - 0.35;
  const timber = ctx.materials.get("wood_timber");
  for (const s of [-1, 1]) {
    const post = new THREE.Mesh(boxGeo(0.4, 3.9, 0.4), timber);
    post.position.set(s * 2.05, 1.95, z);
    post.castShadow = post.receiveShadow = true;
    g.add(post);
  }
  const header = new THREE.Mesh(boxGeo(5.0, 0.45, 0.45), timber);
  header.position.set(0, 3.95, z);
  header.castShadow = true;
  g.add(header);
  // the bright world outside: sky glow + sunlit ground (unfogged, HDR so it blooms)
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(60, 30), new THREE.ShaderMaterial({
    uniforms: {},
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: "varying vec2 vUv; void main(){ vec3 hor = vec3(4.2,3.4,2.3); vec3 top = vec3(1.6,2.1,2.9); vec3 c = mix(hor, top, smoothstep(0.42, 0.95, vUv.y)); gl_FragColor = vec4(c, 1.0); }",
    fog: false,
  }));
  sky.position.set(0, 10, PORTAL.outerZ + 9);
  sky.rotation.y = Math.PI;
  g.add(sky);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 18).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.2, 0.85), fog: false }));
  ground.position.set(0, -0.02, PORTAL.outerZ + 6);
  g.add(ground);
  const stop = new THREE.Mesh(new THREE.BoxGeometry(5, 4.5, 0.3));
  stop.position.set(0, 2.2, PORTAL.mouthZ + 0.55);
  stop.updateMatrixWorld();
  physics.add(stop);
}
