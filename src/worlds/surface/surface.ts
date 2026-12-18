// GoldRush surface: Eureka Gulch (formerly Motherlode Gulch) at golden hour. Builds the terrain, sky + sun, vegetation, the town
// and the 50 claims, and implements the SurfaceWorld contract (src/core/types.ts).
import * as THREE from "three";
import { flashlight } from "../../core/flashlight";
import { PLOTS, VALLEY, plotById } from "../../../shared/plots";
import type { LeaderRow, PublicClaim } from "../../../shared/types";
import { Physics } from "../../core/physics";
import type { GasBoard, Interactable, PostSettings, RayHit, SurfaceInit, SurfaceWorld, WorldContext } from "../../core/types";
import { createSkyDome, createSunRig, makeAtmoUniforms, nearCasters, patchTree, setupSky } from "./atmosphere";
import { createClaims } from "./claims";
import { loadFonts } from "./signs";
import { buildTerrain, TerrainField } from "./terrain";
import { createTerrainMaterial, libraryTerrainTextures } from "./terrainMaterial";
import { createTown, type TownSystem } from "./town";
import { raceView } from "../../race/view";
import { buildVegetation, type Vegetation } from "./vegetation";
import { createSoundscape } from "./soundscape";
import { createCreek } from "./water";
import { createWaypoint } from "./waypoint";

/**
 * The surface look in one place. History: the first pass ran sun 6 (later 3.88 from the library), env 1.3,
 * bloom threshold 0.92 / intensity 0.45, ACES at exposure 1, haze sun-glow 1.3 and the raw HDR sun disc in the
 * background: facing west, bloom smeared the disc into a screen-wide glare and the haze washed out toward the
 * sun, while shadows crushed to black.
 */
export const LOOK = {
  /** max radiance of the sky dome (the sun disc is clamped to this) */
  skyClamp: 14,
  /** DirectionalLight multiplier on the library's sun intensity */
  sunScale: 1.0,
  envIntensity: 1.65,
  hemiIntensity: 1.0,
  /** forward-scatter glow toward the sun in the aerial haze (× sun colour) */
  hazeSunGlow: 0.32,
  post: {
    exposure: 1.1,
    bloomIntensity: 0.28,
    bloomThreshold: 1.3,
    bloomRadius: 0.6,
    aoIntensity: 1.2,
    aoRadius: 1.8,
    vignette: 0.34,
    grain: 0.03,
    saturation: 1.06,
    contrast: 1.04,
    warmth: 0.22,
    tone: "aces",
  } as Partial<PostSettings>,
};

export interface SurfaceDebug {
  field: TerrainField;
  timings: Record<string, number>;
  /** triangles per top-level group (upper bound: ignores frustum culling) */
  tris(): Record<string, number>;
  /** placed town props + the decks they stand on (placement checks) */
  town: TownSystem["debug"];
  /** the vegetation scatter (placement checks) */
  veg: Vegetation["debug"];
}

function triCount(root: THREE.Object3D): number {
  let n = 0;
  root.traverseVisible((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry?.attributes?.position) return;
    const per = (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
    const inst = (m as unknown as THREE.InstancedMesh).isInstancedMesh ? (m as unknown as THREE.InstancedMesh).count : 1;
    n += per * inst;
  });
  return Math.round(n);
}

/**
 * Static collision (terrain, town, trees, portals: built once) plus a small second BVH for whatever the
 * claims put on the pads (rebuilt when claims change). The player calls collideCapsule / raycast on this.
 */
class SurfacePhysics extends Physics {
  /** the claims' own BVH (rebuilt by the claims system) */
  layer: Physics | null = null;
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, far: number): RayHit | null {
    const a = super.raycast(origin, dir, far);
    const b = this.layer ? this.layer.raycast(origin, dir, far) : null;
    if (!a) return b;
    if (!b) return a;
    return a.distance <= b.distance ? a : b;
  }
  collideCapsule(seg: THREE.Line3, r: number): boolean {
    const a = super.collideCapsule(seg, r);
    const b = this.layer ? this.layer.collideCapsule(seg, r) : false;
    return a || b;
  }
}

export async function createSurface(ctx: WorldContext, init: SurfaceInit): Promise<SurfaceWorld & { debug: SurfaceDebug }> {
  const timings: Record<string, number> = {};
  const mark = (k: string, t0: number) => (timings[k] = Math.round(performance.now() - t0));
  const scene = new THREE.Scene();
  scene.name = "surface";
  const physics = new SurfacePhysics();
  const atmo = makeAtmoUniforms();
  scene.onBeforeRender = () => (atmo.uAtmoOn.value = 1);
  scene.onAfterRender = () => (atmo.uAtmoOn.value = 0);
  const interactables: Interactable[] = [];
  const on: SurfaceWorld["on"] = {};
  let world!: SurfaceWorld & { debug: SurfaceDebug };
  const getOn = () => world?.on ?? on;
  const fonts = loadFonts();

  // ---------------- sky + sun
  let t0 = performance.now();
  const sky = await setupSky(ctx.renderer, ctx.materials);
  // the sky is our own dome (same HDRI, sun disc clamped: the raw HDR disc made bloom flood the screen)
  scene.background = null;
  scene.add(createSkyDome(sky, { clamp: LOOK.skyClamp }));
  scene.environment = sky.environment;
  scene.environmentRotation.set(0, sky.rotationY, 0);
  scene.environmentIntensity = LOOK.envIntensity;
  atmo.uSunDir.value.copy(sky.sunDir);
  // the haze leans warm (golden hour), never teal
  atmo.uHorizon.value = sky.horizon.map((v) => v.clone().multiply(new THREE.Vector3(1.07, 1.0, 0.86)));
  atmo.uSunGlow.value.copy(sky.sunColor).multiplyScalar(LOOK.hazeSunGlow);
  // three's fog is only the switch (USE_FOG); colour + falloff come from the aerial uniforms
  const avgHz = sky.horizon.reduce((a, v) => a.add(v), new THREE.Vector3()).divideScalar(sky.horizon.length);
  scene.fog = new THREE.Fog(new THREE.Color(avgHz.x, avgHz.y, avgHz.z), 200, 8000);
  const rig = createSunRig(scene, sky, ctx.quality);
  rig.sun.intensity = sky.sunIntensity * LOOK.sunScale;
  rig.hemi.intensity = LOOK.hemiIntensity;
  // GoldRush Downs (the Saloon screen + the Races app) races under the same sky
  raceView.init({ gl: ctx.renderer, quality: ctx.quality, materials: ctx.materials, assets: ctx.assets, sky, atmo, terrainTextures: libraryTerrainTextures(ctx.materials), audio: ctx.audio });
  mark("sky", t0);

  // ---------------- terrain
  t0 = performance.now();
  const sunAz = Math.atan2(sky.sunDir.z, sky.sunDir.x);
  const field = new TerrainField(sunAz);
  const tmat = createTerrainMaterial(atmo, libraryTerrainTextures(ctx.materials));
  const terrain = buildTerrain(field, tmat, { quality: ctx.quality.level === "low" ? 0.75 : 1 });
  for (const c of terrain.chunks) {
    c.updateMatrix();
    scene.add(c);
  }
  mark("terrain", t0);
  timings.terrainTris = terrain.stats.tris;

  // ---------------- vegetation, town, claims (in parallel where they can be)
  t0 = performance.now();
  await fonts;
  const [veg, town, claims] = await Promise.all([
    buildVegetation(ctx, field, atmo, tmat.userData.uniforms.uNoise.value),
    createTown(ctx, atmo, field, interactables, getOn, { gas: init.gas, leaders: init.leaderboard }),
    createClaims(ctx, atmo, interactables, getOn),
  ]);
  scene.add(veg.group, town.group, claims.group);
  // the player's flashlight (F): a warm spot from the eye, mostly felt in shade and at dusk
  const torch = new THREE.SpotLight(0xfff1d6, 0, 38, 0.42, 0.55, 2);
  torch.castShadow = false;
  scene.add(torch, torch.target);
  const torchDir = new THREE.Vector3();
  mark("content", t0);
  timings.trees = veg.stats.trees;

  const creek = createCreek(ctx, field);
  // the town's sounds: the saloon, the windmill, the creek, the engine at the platform (soundscape.ts)
  const soundscape = createSoundscape(ctx.audio, { ground: (x, z) => field.height(x, z), windmill: town.sounds.windmill, loco: town.sounds.loco });
  scene.add(creek.group);

  // ---------------- waypoint
  const waypoint = createWaypoint();
  scene.add(waypoint.group);

  // ---------------- physics: terrain, trees, town, portals + a wall at the valley boundary
  t0 = performance.now();
  physics.add(new THREE.Mesh(terrain.collision));
  physics.add(veg.colliders);
  physics.add(town.colliders);
  physics.add(claims.staticColliders);
  physics.add(creek.colliders);
  physics.add(new THREE.Mesh(new THREE.CylinderGeometry(VALLEY.boundaryR, VALLEY.boundaryR, 300, 160, 1, true).translate(0, 110, 0)));
  physics.build();
  mark("physics", t0);

  // claims (fills the claims BVH)
  claims.set(init.claims, init.myPlotId);
  physics.layer = claims.physics;

  ctx.fx.setGround?.((x, _y, z) => field.height(x, z));
  patchTree(scene, atmo);
  // crisp per-frame shadows from what stands near you; terrain + small props only cast into the far map
  nearCasters(town.group);
  nearCasters(claims.group, (o) => !/claim_(headframe|mill|shack|hoist|ore_bin|conveyor)/.test(o.name));
  nearCasters(veg.group, (o) => (o as THREE.Mesh).material && /^(rock|bush)/.test(((o as THREE.Mesh).material as THREE.Material).name));
  nearCasters(creek.group);

  // ---------------- look
  const post: Partial<PostSettings> = { ...LOOK.post };

  // snap from just above the empty (a higher ray would land on the platform canopy)
  const spawn = { pos: town.spawn.pos.clone(), yaw: town.spawn.yaw };
  const g = physics.groundAt(spawn.pos.x, spawn.pos.z, spawn.pos.y + 1.2);
  if (g !== null) spawn.pos.y = g + 0.02;
  timings.spawnX = +spawn.pos.x.toFixed(2);
  timings.spawnY = +spawn.pos.y.toFixed(2);
  timings.spawnZ = +spawn.pos.z.toFixed(2);

  // ---------------- a few real warm lights that follow the nearest lamps (fixed count: no recompiles)
  const poolN = Math.max(0, Math.min(6, ctx.quality.dynamicLights - 2));
  const lampLights: THREE.PointLight[] = [];
  for (let i = 0; i < poolN; i++) {
    const l = new THREE.PointLight(0xffb066, 0, 18, 1.7);
    l.castShadow = false;
    scene.add(l);
    lampLights.push(l);
  }
  let lampT = 0;
  const lampScratch: Array<{ p: THREE.Vector3; d: number }> = [];
  const updateLamps = (cam: THREE.Vector3) => {
    const all = [...town.lamps, ...claims.lamps];
    lampScratch.length = 0;
    for (const p of all) {
      const d = p.distanceToSquared(cam);
      if (d < 70 * 70) lampScratch.push({ p, d });
    }
    lampScratch.sort((a, b) => a.d - b.d);
    for (let i = 0; i < lampLights.length; i++) {
      const e = lampScratch[i];
      const l = lampLights[i];
      if (!e) {
        l.intensity = 0;
        continue;
      }
      l.position.copy(e.p).y -= 0.25;
      l.intensity = 26 * (1 - Math.sqrt(e.d) / 75);
    }
  };

  let gas: GasBoard = init.gas;
  let leaders: LeaderRow[] = init.leaderboard;
  let claimsNow: PublicClaim[] = init.claims;
  let myPlot = init.myPlotId;
  const camPos = new THREE.Vector3();

  world = {
    kind: "surface",
    scene,
    physics,
    spawn,
    interactables,
    post,
    on,
    debug: {
      field,
      timings,
      town: town.debug,
      veg: veg.debug,
      tris() {
        const out: Record<string, number> = {};
        for (const c of scene.children) {
          const k = c.name.startsWith("terrain") ? "terrain" : c.name || c.type;
          out[k] = (out[k] ?? 0) + triCount(c);
        }
        for (const c of veg.group.children) {
          const k = `veg:${(c as THREE.Mesh).material && ((c as THREE.Mesh).material as THREE.Material).name}`;
          out[k] = (out[k] ?? 0) + triCount(c);
        }
        return out;
      },
    },
    setClaims(c, my) {
      claimsNow = c;
      myPlot = my;
      claims.set(c, my);
      patchTree(claims.group, atmo);
      nearCasters(claims.group, (o) => !/claim_(headframe|mill|shack|hoist|ore_bin|conveyor)/.test(o.name));
      if (claims.dirtyShadows) {
        rig.refreshFar();
        claims.dirtyShadows = false;
      }
    },
    setGasBoard(gb) {
      gas = gb;
      town.setGas(gb);
    },
    setLeaderboard(rows) {
      leaders = rows;
      town.setLeaders(rows);
    },
    portalExit(plotId) {
      const p = plotById(plotId) ?? PLOTS[0];
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
      const pos = new THREE.Vector3(p.portal.x + fx * 3, p.portal.y, p.portal.z + fz * 3);
      const gy = physics.groundAt(pos.x, pos.z, pos.y + 4);
      if (gy !== null) pos.y = gy + 0.02;
      return { pos, yaw: p.yaw };
    },
    update(dt, t, camera) {
      if (camera.far < 3200) {
        camera.far = 3600;
        camera.updateProjectionMatrix();
      }
      camPos.setFromMatrixPosition(camera.matrixWorld);
      torch.intensity = flashlight.on ? 60 : 0;
      if (flashlight.on) {
        camera.getWorldDirection(torchDir);
        torch.position.copy(camPos).addScaledVector(torchDir, 0.2);
        torch.target.position.copy(camPos).addScaledVector(torchDir, 10);
        torch.target.updateMatrixWorld();
      }
      rig.update(camera);
      tmat.userData.uniforms.uTime.value = t;
      veg.update(camera, t);
      town.update(dt, t);
      claims.update(dt, t, camPos);
      waypoint.update(t, camPos);
      creek.update(t);
      soundscape.update(dt, camPos);
      lampT -= dt;
      if (lampT <= 0) {
        lampT = 0.25;
        updateLamps(camPos);
      }
    },
    setWaypoint(pos, label) {
      if (!pos) return waypoint.set(null, label);
      // the ring lies on whatever you'd stand on there (the land office porch, a pad), not on the dirt under it
      const g = field.height(pos.x, pos.z);
      const top = physics.groundAt(pos.x, pos.z, g + 0.9);
      waypoint.set(pos.clone().setY(top !== null && top > g && top < g + 0.85 ? top : g), label);
    },
    dispose() {
      town.dispose();
      soundscape.dispose();
      claims.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.geometry?.dispose();
      });
      tmat.dispose();
      ctx.fx.setGround?.(null);
    },
  };
  // the far shadow map once everything stands
  rig.refreshFar();
  void gas;
  void leaders;
  void claimsNow;
  void myPlot;
  return world;
}
