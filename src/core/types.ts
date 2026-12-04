// Engine contracts. Worlds, UI and game code talk to each other only through these interfaces, so each part
// can be built and tested on its own dev page. Change this file only through the orchestrator.
import type * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Depth } from "../../shared/catalog";
import type { LeaderRow, MineView, PublicClaim } from "../../shared/types";

// ------------------------------------------------------------------ quality

export type QualityLevel = "low" | "medium" | "high" | "ultra";

export interface Quality {
  level: QualityLevel;
  pixelRatio: number;
  shadows: boolean;
  shadowMapSize: number;
  /** screen-space ambient occlusion */
  ao: boolean;
  bloom: boolean;
  /** 0..1: grass / trees / rocks density multiplier */
  vegetation: number;
  /** metres: fog + far plane + instancing cull distance */
  drawDistance: number;
  /** max simultaneous dynamic point/spot lights near the player (mine lanterns etc.) */
  dynamicLights: number;
  /** texture anisotropy */
  anisotropy: number;
}

// ------------------------------------------------------------------ post-processing look (per world)

export interface PostSettings {
  exposure: number;
  bloomIntensity: number;
  bloomThreshold: number;
  bloomRadius: number;
  aoIntensity: number;
  /** world-space AO radius in metres */
  aoRadius: number;
  vignette: number;
  grain: number;
  saturation: number;
  contrast: number;
  /** warm/cool split toning: -1 cool .. +1 warm */
  warmth: number;
  /** tone curve: "aces" (punchy filmic contrast), "agx" (soft, desaturated highlights), "neutral" (Khronos PBR Neutral) */
  tone: "aces" | "agx" | "neutral";
}

// ------------------------------------------------------------------ assets + materials

export interface Assets {
  /** raw glTF, cached per url (url relative to /models/, e.g. "mine-kit.glb") */
  glb(path: string): Promise<GLTF>;
  /**
   * A fresh clone of a model, materials swapped to the library. `ref` = "file.glb" (whole scene) or
   * "file.glb#node" (one named node). Skinned models are cloned with SkeletonUtils. Missing file/node →
   * a magenta placeholder box (and a console warning), never a throw.
   */
  model(ref: string): Promise<THREE.Object3D>;
  /** animation clips of a file (for AnimationMixer) */
  clips(path: string): Promise<THREE.AnimationClip[]>;
  texture(url: string, opts?: { srgb?: boolean; repeat?: number; flipY?: boolean }): Promise<THREE.Texture>;
  /** true once `path` loaded and (if given) contains node `name` */
  has(path: string, name?: string): boolean;
}

export interface MaterialOpts {
  /** CSS colour multiplied into the albedo (paint colours, shirt tints) */
  tint?: string;
  /** texture repeats per metre (default: set per material) */
  repeat?: number;
  /** emissive strength for emit_* materials */
  emissive?: number;
}

export interface MaterialLibrary {
  /** resolves when every texture set is loaded (materials returned earlier update in place) */
  ready: Promise<void>;
  /** shared material for a library name (see docs/CONTRACTS.md); unknown names → neutral grey + warning */
  get(name: string, opts?: MaterialOpts): THREE.Material;
  /** replace every mesh material under `root` whose name is a library name (label_/custom_ are kept) */
  apply(root: THREE.Object3D): void;
  /** world-space triplanar version (terrain, tunnels: no UVs needed). `scale` = metres per texture tile */
  triplanar(name: string, opts?: MaterialOpts & { scale?: number }): THREE.Material;
  /** the environment map (PMREM) used for reflections, if any */
  envMap: THREE.Texture | null;
  /** load the sky HDRI as scene background + environment (surface) */
  sky(): Promise<{ background: THREE.Texture; environment: THREE.Texture }>;
}

// ------------------------------------------------------------------ physics

export interface RayHit {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
}

/** A box the player collides with that can move / switch on and off (gates, the elevator cage floor). */
export interface DynamicBox {
  box: THREE.Box3;
  enabled: boolean;
}

export interface PhysicsWorld {
  /** add static collision meshes (world transforms are baked in at build time) */
  add(obj: THREE.Object3D): void;
  /** (re)build the BVH after adding */
  build(): void;
  dynamic: DynamicBox[];
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, far: number): RayHit | null;
  /** highest walkable surface under (x, z) starting from `fromY`, or null */
  groundAt(x: number, z: number, fromY: number): number | null;
}

// ------------------------------------------------------------------ particles + audio

export type FxKind = "dust" | "debris" | "sparks" | "ore" | "smoke" | "blast" | "drip" | "coins" | "exhaust" | "steam";

export interface Fx {
  burst(kind: FxKind, pos: THREE.Vector3, opts?: { normal?: THREE.Vector3; count?: number; color?: string; scale?: number }): void;
  emitter(kind: FxKind, pos: THREE.Vector3, opts?: { rate?: number; color?: string; scale?: number; dir?: THREE.Vector3 }): FxEmitter;
  /** call every frame */
  update(dt: number, camera: THREE.Camera): void;
  /** the particle system draws into this scene (call on world switch) */
  attach(scene: THREE.Scene): void;
  /** where falling chunks (ore, debris) come to rest: ground height under (x, z) for a chunk spawned at y */
  setGround?(fn: ((x: number, y: number, z: number) => number) | null): void;
}

export interface FxEmitter {
  pos: THREE.Vector3;
  rate: number;
  stop(): void;
}

export type SfxName =
  | "step_gravel" | "step_wood" | "step_rock" | "step_metal"
  | "pick_whoosh" | "pick_hit_rock" | "pick_hit_ore" | "vein_break" | "lump_pickup" | "ore_dump"
  | "cash" | "coin" | "purchase" | "levelup" | "notify" | "error"
  | "ui_click" | "ui_open" | "ui_close" | "ui_type"
  | "generator_start" | "generator_stop" | "elevator_start" | "elevator_stop" | "gate"
  | "blast" | "rumble" | "install" | "door" | "train_whistle" | "sit" | "stand"
  // the duel, stingers, UI extras, the town
  | "gunshot" | "bell_toll" | "spurs" | "sting_win" | "sting_lose"
  | "ui_toast" | "ui_warn" | "tutorial_step" | "portal" | "gas_fill" | "stamp" | "wagon"
  // GoldRush Downs (the Saloon projector + the Races app)
  | "race_bugle" | "race_gate" | "race_cheer" | "race_shutter" | "race_bell" | "race_fanfare"
  | "race_snort" | "race_whinny" | "race_stall";

export type LoopName =
  | "hammer" | "drill" | "generator" | "alarm" | "elevator" | "train" | "wind" | "fire"
  | "machine_pick_crew" | "machine_sluice" | "machine_jackleg" | "machine_cm12"
  | "machine_lhd" | "machine_powder" | "machine_roadheader" | "machine_jumbo"
  | "machine_raiseborer" | "machine_stampmill" | "machine_longwall" | "machine_longhole"
  | "machine_tbm" | "machine_washplant" | "machine_motherlode"
  | "race_crowd" | "race_roar" | "race_gallop" | "race_walk"
  | "saloon" | "windmill" | "creek" | "loco_idle";

/** mixer channels, each with its own volume in Settings: effects, ambience + machines, the races, interface */
export type AudioBus = "sfx" | "amb" | "race" | "ui";

export interface LoopHandle {
  setVolume(v: number): void;
  setRate(r: number): void;
  setPos(p: THREE.Vector3): void;
  stop(fadeS?: number): void;
}

export interface AudioEngine {
  /** call from the first user gesture (browsers block audio until then) */
  unlock(): void;
  /** `bus` overrides the sound's own channel (a stinger played for a race goes on the races channel) */
  play(name: SfxName, opts?: { pos?: THREE.Vector3; volume?: number; rate?: number; bus?: AudioBus }): void;
  loop(name: LoopName, opts?: { pos?: THREE.Vector3; volume?: number; rate?: number }): LoopHandle;
  /** render these sounds now (in the background) so their first play isn't skipped */
  prepare(names: SfxName[]): void;
  /** one channel's volume 0..1 (Settings) */
  setBusVolume(bus: AudioBus, v: number): void;
  /** silence everything (keeps the volumes) */
  setMuted(muted: boolean): void;
  /** the Races app is open: the races channel skips the muffle that menus put on the world */
  focusRaces(on: boolean): void;
  /** background bed: wind + birds on the surface, drone + drips in the mine */
  ambience(kind: "surface" | "mine" | "none"): void;
  /** follow the camera (call every frame) */
  update(camera: THREE.Camera): void;
  setMaster(v: number): void;
  /** muffle everything (computer open, menus): 0 = clear, 1 = fully muffled */
  setMuffle(v: number): void;
}

// ------------------------------------------------------------------ worlds

export interface Interactable {
  id: string;
  /** world position; the prompt shows when the player looks at it from within `radius` metres */
  position: THREE.Vector3;
  radius: number;
  /** optional mesh for precise picking (otherwise a sphere around `position`) */
  object?: THREE.Object3D;
  /** prompt text under the crosshair ("Sit at computer"); null = hide */
  prompt(): string | null;
  /** key hint, default "E" */
  key?: string;
  /** a left click works as well as the key (links) */
  click?: boolean;
  /** the crosshair moved onto (true) or off (false) this interactable: highlight it */
  onHover?(on: boolean): void;
  onInteract(): void;
}

export interface WorldContext {
  renderer: THREE.WebGLRenderer;
  quality: Quality;
  assets: Assets;
  materials: MaterialLibrary;
  audio: AudioEngine;
  fx: Fx;
}

export interface World {
  readonly kind: "surface" | "mine";
  readonly scene: THREE.Scene;
  readonly physics: PhysicsWorld;
  /** where the player appears; yaw = OBJECT yaw (facing direction) */
  spawn: { pos: THREE.Vector3; yaw: number };
  interactables: Interactable[];
  /** this world's look (merged over the renderer defaults) */
  post?: Partial<PostSettings>;
  update(dt: number, time: number, camera: THREE.PerspectiveCamera, playerPos: THREE.Vector3): void;
  /** show / hide a waypoint beacon (tutorial) */
  setWaypoint(pos: THREE.Vector3 | null, label?: string): void;
  dispose(): void;
}

// ------------------------------------------------------------------ the surface

/** the gas station's price board: gas tokens per gallon */
export interface GasBoard {
  tokensPerGallon: number;
  /** the gas token's ticker (null until it launches) */
  symbol: string | null;
  launched: boolean;
  tankMax: number;
}

export interface SurfaceInit {
  claims: PublicClaim[];
  myPlotId: number | null;
  gas: GasBoard;
  leaderboard: LeaderRow[];
}

export interface SurfaceWorld extends World {
  readonly kind: "surface";
  /** repaint signs, swap FOR SALE signs, grow surface buildings to each claim's depth */
  setClaims(claims: PublicClaim[], myPlotId: number | null): void;
  setGasBoard(g: GasBoard): void;
  setLeaderboard(rows: LeaderRow[]): void;
  /** where you stand when you walk out of a plot's mine (object yaw) */
  portalExit(plotId: number): { pos: THREE.Vector3; yaw: number };
  /** the game wires these; the world's interactables call them */
  on: {
    landOffice?: () => void;
    forSale?: (plotId: number) => void;
    /** your own portal → enter; someone else's → request a tour */
    portal?: (plotId: number) => void;
    gasBoard?: () => void;
    monument?: () => void;
    /** the race projector on the Saloon */
    races?: () => void;
    /** the developer's statue in the square: opens DEV.url (shared/catalog.ts) */
    devLink?: () => void;
  };
}

// ------------------------------------------------------------------ the mine

export interface MineInit {
  mine: MineView;
  role: "owner" | "visitor";
}

export interface VeinHit {
  veinId: string;
  /** every vein is gold; the level it's on sets what its lumps are worth (DEPTH_DEFS[depth].mult) */
  depth: Depth;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  /** the vein broke on this hit and dropped `lumps` lumps (0 otherwise) */
  broken: boolean;
  lumps: number;
  /** 0..1 damage after the hit */
  damage: number;
}

/** depth 0 = the control room / shaft collar */
export type MineLevel = 0 | Depth;

export interface MineWorld extends World {
  readonly kind: "mine";
  /** apply a new server view: animates newly shored faces / installed machines, opens drifts, power */
  setMine(mine: MineView): void;
  setPowered(powered: boolean, animate: boolean): void;
  /** 0..1 fuel left, drives the gauge needle */
  setGasGauge(fraction: number): void;
  /** the level the player is currently on (by height) */
  levelAt(playerPos: THREE.Vector3): MineLevel;
  /** ride the cage to a level; resolves on arrival. The game freezes walking and calls cageOffset() each frame */
  rideTo(level: MineLevel): Promise<void>;
  /** how far the cage floor moved since the ride started (the game moves the player by this) */
  cageFloorY(): number;
  isInCage(playerPos: THREE.Vector3): boolean;
  /** hand mining: ray from the eye; returns null if no vein within maxDist */
  hitVein(ray: THREE.Ray, power: number, maxDist: number): VeinHit | null;
  /** plays the blast and opens the drift (call after the server accepted the excavation) */
  playExcavation(depth: Depth): Promise<void>;
  faceAnchor(depth: Depth, face: number): { pos: THREE.Vector3; yaw: number };
  /** 0..1 how full the ore bin looks */
  setOreBin(fraction: number): void;
  /** camera pose when seated at the computer, and the monitor's screen mesh (for the UI to draw on) */
  computerView(): { eye: THREE.Vector3; target: THREE.Vector3; screen: THREE.Mesh | null };
  landmarks: {
    computer: THREE.Vector3;
    toolRack: THREE.Vector3;
    oreBin: THREE.Vector3;
    generator: THREE.Vector3;
    elevator: THREE.Vector3;
    exit: THREE.Vector3;
    face(depth: Depth, face: number): THREE.Vector3;
  };
  on: {
    computer?: () => void;
    exit?: () => void;
    toolRack?: () => void;
    oreBin?: () => void;
    generator?: () => void;
    face?: (depth: Depth, face: number) => void;
    /** E at a call panel: the game opens the level picker */
    elevator?: (from: MineLevel) => void;
    /** E at a rubble wall (locked drift) */
    blocked?: (depth: Depth) => void;
    /** the world wants the camera shaken (blasts, heavy machines nearby): 0..1 */
    shake?: (strength: number) => void;
    /** a machine finished a cycle (for HUD toasts): depth, face, micro-coins mined (gross, level multiplier included) */
    payout?: (depth: Depth, face: number, micro: number) => void;
  };
}

export type { GLTF };
