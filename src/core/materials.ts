// MOTHERLODE material library: every Blender material name in docs/CONTRACTS.md becomes a photoscanned PBR
// material (CC0 Poly Haven / ambientCG sets in public/textures, built by tools/textures/build.mjs).
//
// - get(name, opts)     shared MeshStandard/MeshPhysical material, textures tiled by real-world size (UVs in metres)
// - apply(root)         swaps library-named materials under a glTF scene; picks the vertex-colour (grime) variant
//                       per mesh, an object-space triplanar variant for meshes without UVs, clones sign_face /
//                       emit_screen per mesh, keeps label_* / custom_* (colour spaces + anisotropy fixed)
// - triplanar(name)     world-space triplanar (terrain, tunnels). Extra composite names: "terrain",
//                       "terrain_splat" (vertex colour R road, G forest floor, B rock), "tunnel_coal",
//                       "tunnel_iron", "tunnel_silver", "tunnel_gold", "tunnel" (rock walls + gravel/dirt floor + wet)
// - envMap / sky()      dim neutral RoomEnvironment (mine) / 4K HDR golden-hour sky (surface)
//
// Textures stream in lazily: every material starts with 1x1 average-colour placeholders and its maps are
// swapped in place when the WebP files arrive (no recompiles, no black pop). `ready` waits for everything
// requested so far.
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import type { MaterialLibrary, MaterialOpts, Quality } from "./types";

// ------------------------------------------------------------------ texture sets + sky (generated)

interface SetInfo {
  /** metres per texture tile */
  tile: number;
  /** pixel size of the main files */
  res: number;
  /** pixel size of the *_1k fallback files (hero sets only; used on low / medium quality) */
  low?: number;
  /** average albedo (sRGB hex): the placeholder colour while the set streams in */
  albedo: string;
  /** average AO, roughness, metalness (0..1) */
  orm: [number, number, number];
  /** tintable sets: linear mean the albedo was normalised to (paint areas only for masked sets) */
  neutral?: number;
}

interface SkyInfo {
  /** RGBM pair: <base>_rgb.webp (sqrt-encoded colour / multiplier) + <base>_m.webp (log2 multiplier, lossless) */
  base: string;
  width: number;
  height: number;
  /** log2 range of the multiplier */
  mLo: number;
  mHi: number;
  /** the source .hdr (fallback) */
  hdr: string;
  sun: {
    /** three.js world direction towards the sun with scene.backgroundRotation / environmentRotation = 0 */
    direction: [number, number, number];
    elevationDeg: number;
    azimuthDeg: number;
    /** sun colour (sRGB hex) and the DirectionalLight intensity that matches environmentIntensity = 1 */
    color: string;
    intensity: number;
  };
  /** sRGB hex: horizon towards / away from the sun, zenith (fog + ambient matching) */
  horizonSun: string;
  horizonAway: string;
  zenith: string;
}

// <generated:sets> (tools/textures/build.mjs rewrites this block)
const SETS: Record<string, SetInfo> = {
  rock: {tile: 2.7, res: 2048, low: 1024, albedo: "#856b52", orm: [0.915,0.818,0.005]},
  rock_dark: {tile: 2.4, res: 2048, low: 1024, albedo: "#221d18", orm: [0.897,0.797,0.003]},
  rock_red: {tile: 2.5, res: 2048, low: 1024, albedo: "#7d5538", orm: [0.894,0.755,0]},
  rock_pale: {tile: 1.8, res: 2048, low: 1024, albedo: "#aa9e8f", orm: [0.929,0.633,0.005]},
  rock_warm: {tile: 2.5, res: 2048, low: 1024, albedo: "#322b24", orm: [0.894,0.698,0]},
  grass: {tile: 2.5, res: 2048, low: 1024, albedo: "#6f613f", orm: [0.798,0.937,0.008]},
  gravel: {tile: 3, res: 2048, low: 1024, albedo: "#867d74", orm: [0.736,0.877,0.008]},
  dirt_road: {tile: 4, res: 2048, low: 1024, albedo: "#997854", orm: [0.463,0.812,0.011]},
  dirt: {tile: 1.3, res: 1024, albedo: "#7a6144", orm: [0.586,0.527,0.009]},
  forest_floor: {tile: 1.5, res: 1024, albedo: "#866443", orm: [0.598,0.759,0.014]},
  timber: {tile: 0.7, res: 1024, albedo: "#6a5543", orm: [0.774,0.591,0]},
  planks: {tile: 2, res: 1024, albedo: "#51443b", orm: [0.894,0.737,0.003]},
  wood_dark: {tile: 0.7, res: 1024, albedo: "#453023", orm: [0.715,0.648,0]},
  painted_wood: {tile: 1.6, res: 1024, albedo: "#b5b3b0", orm: [0.992,0.857,0.347], neutral: 0.6},
  bark: {tile: 2, res: 1024, albedo: "#685442", orm: [0.858,0.707,0.005]},
  paint: {tile: 1.6, res: 1024, albedo: "#cbcbcb", orm: [0.896,0.439,0.038], neutral: 0.5999},
  steel: {tile: 1, res: 1024, albedo: "#bec0c0", orm: [0.973,0.366,0.986]},
  steel_dark: {tile: 1, res: 1024, albedo: "#3f3f40", orm: [0.866,0.354,0.83]},
  galvanized: {tile: 1, res: 1024, albedo: "#7e8080", orm: [0.973,0.636,1]},
  smudge: {tile: 1, res: 1024, albedo: "#cbcbcb", orm: [0.987,0.12,0.999], neutral: 0.6},
  copper: {tile: 1, res: 1024, albedo: "#cacaca", orm: [0.863,0.447,0.873], neutral: 0.5931},
  aluminium: {tile: 1, res: 1024, albedo: "#f5f7f6", orm: [0.99,0.115,1]},
  rust: {tile: 2.2, res: 1024, albedo: "#653b21", orm: [0.936,0.777,0.006]},
  corrugated: {tile: 1.8, res: 1024, albedo: "#7a7876", orm: [0.875,0.617,0.004]},
  concrete: {tile: 2, res: 1024, albedo: "#7c725f", orm: [0.827,0.517,0.005]},
  brick: {tile: 2, res: 1024, albedo: "#a7967e", orm: [0.869,0.789,0.005]},
  shingle: {tile: 1.4, res: 1024, albedo: "#675946", orm: [0.818,0.658,0]},
  canvas: {tile: 0.6, res: 512, albedo: "#cbcbcb", orm: [0.968,0.807,0], neutral: 0.6},
  hivis: {tile: 0.4, res: 512, albedo: "#c8c8c8", orm: [0.789,0.839,0], neutral: 0.5789},
  shirt: {tile: 0.4, res: 512, albedo: "#cbcbcb", orm: [0.922,0.728,0], neutral: 0.5985},
  denim: {tile: 0.3, res: 512, albedo: "#3b5877", orm: [0.939,0.69,0.232]},
  leather: {tile: 0.5, res: 512, albedo: "#4f3633", orm: [0.803,0.549,0]},
  glove: {tile: 0.4, res: 512, albedo: "#402912", orm: [0.894,0.491,0]},
  plastic: {tile: 1, res: 512, albedo: "#cbcbcb", orm: [0.969,0.455,0], neutral: 0.6},
  plastic_black: {tile: 1, res: 512, albedo: "#2b2928", orm: [0.986,0.453,0]},
  rubber: {tile: 0.75, res: 512, albedo: "#2a2c32", orm: [0.967,0.591,0]},
};
const SKY: SkyInfo = {base: "hdri/sky", width: 4096, height: 2048, mLo: -10, mHi: 17, hdr: "hdri/table_mountain_2_puresky_2k.hdr", sun: {direction: [0.6404,0.1262,0.7576], elevationDeg: 7.25, azimuthDeg: 49.79, color: "#ffedad", intensity: 3.878}, horizonSun: "#fff9cd", horizonAway: "#e8fff8", zenith: "#d2deff"};
// </generated:sets>

// ------------------------------------------------------------------ library names

type OreKind = 1 | 2 | 3 | 4; // coal, iron, silver, gold

interface Def {
  set?: string;
  /** sRGB colour: multiplier on the texture (tintable sets: the paint/fabric colour), or flat colour */
  color?: string;
  /** roughness multiplier on the ORM map (flat value without a set) */
  rough?: number;
  /** metalness multiplier on the ORM map (flat value without a set) */
  metal?: number;
  normal?: number;
  ao?: number;
  /** metres per tile (default: the set's) */
  tile?: number;
  /** brightness multiplier on the albedo (dark source textures) */
  gain?: number;
  /** tint only paint areas; ORM.B marks bare (untinted) metal chips or bare wood */
  mask?: boolean;
  /** opts.tint replaces `color` instead of multiplying it (neutral fabric/paint/plastic sets) */
  tintable?: boolean;
  phys?: {
    clearcoat?: number;
    clearcoatRoughness?: number;
    sheen?: number;
    sheenColor?: string;
    sheenRoughness?: number;
    iridescence?: number;
    ior?: number;
    specularIntensity?: number;
    retroreflectivity?: number;
  };
  /** clearcoat only when quality is high/ultra (paint) */
  coatHQ?: number;
  emissive?: string;
  emissiveIntensity?: number;
  /** transparent glass with full-strength reflections (opacity) */
  glass?: number;
  ore?: OreKind;
  /** fluorescent pigment: diffuse response boost (hi-vis) */
  fluor?: number;
  /** wet streaks amount (rock) */
  wet?: number;
  /** cloned per mesh by apply() (the game paints canvases onto them) */
  perMesh?: "sign" | "screen";
}

const PAINT = (color: string): Def => ({ set: "paint", color, mask: true, tintable: true, rough: 1, metal: 1, normal: 0.6, coatHQ: 0.12 });
const WOODPAINT = (color: string): Def => ({ set: "painted_wood", color, mask: true, tintable: true, metal: 0, normal: 1 });

const DEFS: Record<string, Def> = {
  // painted metal (tintable, worn: chips show bare steel)
  paint_yellow: PAINT("#e8b400"),
  paint_orange: PAINT("#e2591b"),
  paint_red: PAINT("#a8211b"),
  paint_white: PAINT("#e4e2dc"),
  paint_black: PAINT("#1d1d1e"),
  paint_green: PAINT("#2e5a39"),
  paint_blue: PAINT("#1f4c88"),
  paint_grey: PAINT("#7d8084"),
  // metals
  steel: { set: "steel", metal: 1, normal: 0.8, rough: 1.35 },
  steel_dark: { set: "steel_dark", metal: 1, normal: 0.8, rough: 1.3 },
  galvanized: { set: "galvanized", metal: 1, normal: 0.6 },
  chrome: { set: "smudge", color: "#e6e8ea", metal: 1, rough: 0.35, normal: 0.3 },
  rust: { set: "rust", normal: 1.1 },
  cast_iron: { set: "steel", color: "#6b6b6b", metal: 1, rough: 1.35, normal: 1.2 },
  copper: { set: "copper", color: "#f0b49a", metal: 1, rough: 1.1 },
  brass: { set: "smudge", color: "#f0d690", metal: 1, rough: 2.2, normal: 0.5 },
  gold: { set: "smudge", color: "#ffe29c", metal: 1, rough: 1.1, normal: 0.3 },
  aluminium: { set: "aluminium", metal: 1, normal: 0.6, rough: 3.2 },
  // rubber / plastic
  rubber: { set: "rubber", rough: 1.45, normal: 0.6 },
  hose_red: { set: "plastic", color: "#9e1f1a", tintable: true, rough: 1.5, normal: 0.5 },
  hose_yellow: { set: "plastic", color: "#d9a300", tintable: true, rough: 1.5, normal: 0.5 },
  cable: { set: "plastic_black", rough: 1.1, normal: 0.4 },
  plastic_black: { set: "plastic_black" },
  plastic_yellow: { set: "plastic", color: "#e8b400", tintable: true },
  // wood
  wood_timber: { set: "timber", normal: 1.2, rough: 1.3 },
  wood_planks: { set: "planks" },
  wood_dark: { set: "wood_dark", normal: 1.1, rough: 1.2 },
  wood_painted_white: WOODPAINT("#e2ddd0"),
  wood_painted_red: WOODPAINT("#8a2a20"),
  wood_painted_green: WOODPAINT("#3c5a3a"),
  // building
  concrete: { set: "concrete", rough: 1.6 },
  brick: { set: "brick" },
  corrugated: { set: "corrugated" },
  roof_shingle: { set: "shingle", normal: 1.2, rough: 1.25 },
  canvas: { set: "canvas", color: "#bfb391", tintable: true },
  glass: { color: "#e8f0f2", rough: 0.04, glass: 0.18 },
  glass_dark: { color: "#20262b", rough: 0.06, glass: 0.72 },
  // ground / rock
  rock: { set: "rock", normal: 1.15 },
  rock_dark: { set: "rock_dark", normal: 1.15 },
  rock_red: { set: "rock_red", color: "#f0d6cc", normal: 1.15 },
  rock_pale: { set: "rock_pale", normal: 1.15 },
  rock_warm: { set: "rock_warm", normal: 1.15 },
  gravel: { set: "gravel" },
  dirt: { set: "dirt", rough: 1.35 },
  coal_ore: { set: "rock_dark", ore: 1, phys: { ior: 1.9, iridescence: 0.25 } },
  iron_ore: { set: "rock_red", ore: 2 },
  silver_ore: { set: "rock_pale", ore: 3 },
  gold_ore: { set: "rock_warm", ore: 4 },
  // extra (beyond CONTRACTS): terrain + nature
  grass: { set: "grass" },
  forest_floor: { set: "forest_floor" },
  dirt_road: { set: "dirt_road" },
  cliff: { set: "rock", tile: 5.5, normal: 1.2 },
  bark: { set: "bark", normal: 1.2 },
  // characters
  skin: { color: "#b98264", rough: 0.55, phys: { sheen: 0.35, sheenColor: "#ff9a80", sheenRoughness: 0.55, specularIntensity: 0.55 } },
  fabric_hivis: { set: "hivis", color: "#ff5f0a", tintable: true, fluor: 1.45 },
  fabric_reflective: { color: "#c3c7ca", rough: 0.45, metal: 0, phys: { retroreflectivity: 1 } },
  fabric_shirt: { set: "shirt", color: "#5b6e84", tintable: true, rough: 1.2 },
  fabric_denim: { set: "denim", rough: 1.25 },
  leather: { set: "leather" },
  helmet_yellow: { set: "plastic", color: "#e8b400", tintable: true, rough: 0.9, normal: 0.4, phys: { clearcoat: 0.6, clearcoatRoughness: 0.25 } },
  helmet_white: { set: "plastic", color: "#ecebe6", tintable: true, rough: 0.9, normal: 0.4, phys: { clearcoat: 0.6, clearcoatRoughness: 0.25 } },
  fabric_glove: { set: "glove", normal: 1.1, gain: 1.9, rough: 1.3 },
  // emissive (the game drives emissiveIntensity)
  emit_warm: { color: "#3a342c", rough: 0.35, emissive: "#ffa957", emissiveIntensity: 4 },
  emit_white: { color: "#3a3a3a", rough: 0.35, emissive: "#fff3e6", emissiveIntensity: 4 },
  emit_red: { color: "#2a0d0b", rough: 0.35, emissive: "#ff1e0e", emissiveIntensity: 4 },
  emit_green: { color: "#0b2a12", rough: 0.35, emissive: "#22ff4a", emissiveIntensity: 4 },
  emit_amber: { color: "#2e1d06", rough: 0.35, emissive: "#ff9a00", emissiveIntensity: 4 },
  emit_screen: { color: "#040506", rough: 0.12, emissive: "#ffffff", emissiveIntensity: 1.2, perMesh: "screen" },
  // special
  sign_face: { color: "#ffffff", rough: 0.8, perMesh: "sign" },
};

/** composite triplanar shaders (triplanar() only; get() returns their main layer) */
const COMPOSITES: Record<string, { kind: "terrain" | "tunnel"; rock: string; splat?: boolean; wet?: number; fallback: string }> = {
  terrain: { kind: "terrain", rock: "rock", fallback: "grass" },
  terrain_splat: { kind: "terrain", rock: "rock", splat: true, fallback: "grass" },
  tunnel: { kind: "tunnel", rock: "rock", wet: 0.6, fallback: "rock" },
  tunnel_coal: { kind: "tunnel", rock: "rock_dark", wet: 0.75, fallback: "rock_dark" },
  tunnel_iron: { kind: "tunnel", rock: "rock_red", wet: 0.55, fallback: "rock_red" },
  tunnel_silver: { kind: "tunnel", rock: "rock_pale", wet: 0.55, fallback: "rock_pale" },
  tunnel_gold: { kind: "tunnel", rock: "rock_warm", wet: 0.7, fallback: "rock_warm" },
};

/** Every name the library understands (CONTRACTS names + extras + composites). */
export const LIBRARY_NAMES: readonly string[] = [...Object.keys(DEFS), ...Object.keys(COMPOSITES)];

/** Sky facts for lining up the surface lighting with the HDRI (see SkyInfo). */
export const SKY_INFO: Readonly<SkyInfo> = SKY;

/** Direction towards the sun when the sky is rotated by `rotationY` (scene.backgroundRotation.y = environmentRotation.y). */
export function sunDirection(rotationY = 0, target = new THREE.Vector3()): THREE.Vector3 {
  const [x, y, z] = SKY.sun.direction;
  return target.set(x, y, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotationY).normalize();
}

/**
 * Put a canvas/texture on a per-mesh `emit_screen` material (a monitor): it glows with the texture.
 * glTF UVs need `flipY = false` on the texture.
 */
export function setScreenTexture(mat: THREE.Material, tex: THREE.Texture, intensity = 1.2): void {
  const m = mat as THREE.MeshStandardMaterial;
  tex.colorSpace = THREE.SRGBColorSpace;
  m.emissiveMap = tex;
  m.map = tex;
  m.color.set("#0a0a0a");
  m.emissive.set("#ffffff");
  m.emissiveIntensity = intensity;
}

/** Put a canvas/texture on a per-mesh `sign_face` material (painted sign). glTF UVs need `flipY = false`. */
export function setSignTexture(mat: THREE.Material, tex: THREE.Texture): void {
  const m = mat as THREE.MeshStandardMaterial;
  tex.colorSpace = THREE.SRGBColorSpace;
  m.map = tex;
  m.color.set("#ffffff");
}

// ------------------------------------------------------------------ GLSL

const GLSL_NOISE = /* glsl */ `
float mlHash13( vec3 p3 ) {
  p3 = fract( p3 * 0.1031 );
  p3 += dot( p3, p3.zyx + 31.32 );
  return fract( ( p3.x + p3.y ) * p3.z );
}
vec3 mlHash33( vec3 p3 ) {
  p3 = fract( p3 * vec3( 0.1031, 0.1030, 0.0973 ) );
  p3 += dot( p3, p3.yxz + 33.33 );
  return fract( ( p3.xxy + p3.yxx ) * p3.zyx );
}
float mlNoise( vec3 p ) {
  vec3 i = floor( p );
  vec3 f = fract( p );
  vec3 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( mlHash13( i ), mlHash13( i + vec3( 1.0, 0.0, 0.0 ) ), u.x ),
                   mix( mlHash13( i + vec3( 0.0, 1.0, 0.0 ) ), mlHash13( i + vec3( 1.0, 1.0, 0.0 ) ), u.x ), u.y ),
              mix( mix( mlHash13( i + vec3( 0.0, 0.0, 1.0 ) ), mlHash13( i + vec3( 1.0, 0.0, 1.0 ) ), u.x ),
                   mix( mlHash13( i + vec3( 0.0, 1.0, 1.0 ) ), mlHash13( i + vec3( 1.0, 1.0, 1.0 ) ), u.x ), u.y ), u.z );
}
float mlFbm( vec3 p ) {
  return mlNoise( p ) * 0.5 + mlNoise( p * 2.03 + 17.1 ) * 0.3 + mlNoise( p * 4.11 + 31.7 ) * 0.2;
}
`;

const GLSL_TRI = /* glsl */ `
struct MlTri { vec2 x; vec2 y; vec2 z; vec3 w; vec3 s; };
MlTri mlTri( vec3 p, vec3 n, float k ) {
  MlTri t;
  vec3 w = pow( abs( n ), vec3( 4.0 ) );
  t.w = w / ( w.x + w.y + w.z );
  t.s = vec3( n.x < 0.0 ? -1.0 : 1.0, n.y < 0.0 ? -1.0 : 1.0, n.z < 0.0 ? -1.0 : 1.0 );
  vec3 q = p * k;
  t.x = vec2( q.z * t.s.x, q.y );
  t.y = vec2( q.x * t.s.y, q.z );
  t.z = vec2( -q.x * t.s.z, q.y );
  return t;
}
vec4 mlTriTex( sampler2D tex, MlTri t ) {
  return texture2D( tex, t.x ) * t.w.x + texture2D( tex, t.y ) * t.w.y + texture2D( tex, t.z ) * t.w.z;
}
// whiteout-blended triplanar normal (Ben Golus), returns a world/object-space normal
vec3 mlTriNormal( sampler2D tex, MlTri t, vec3 n, float scale ) {
  vec3 tx = texture2D( tex, t.x ).xyz * 2.0 - 1.0;
  vec3 ty = texture2D( tex, t.y ).xyz * 2.0 - 1.0;
  vec3 tz = texture2D( tex, t.z ).xyz * 2.0 - 1.0;
  tx.x *= t.s.x; ty.x *= t.s.y; tz.x *= -t.s.z;
  tx.xy *= scale; ty.xy *= scale; tz.xy *= scale;
  tx = vec3( tx.xy + n.zy, abs( tx.z ) * n.x );
  ty = vec3( ty.xy + n.xz, abs( ty.z ) * n.y );
  tz = vec3( tz.xy + n.xy, abs( tz.z ) * n.z );
  return normalize( tx.zyx * t.w.x + ty.xzy * t.w.y + tz.xyz * t.w.z );
}
// one top-down (Y) projection, tangent normal -> world (whiteout around n)
vec3 mlTopNormal( vec3 tn, vec3 n ) {
  vec3 t = vec3( tn.xy + n.xz, abs( tn.z ) * n.y );
  return normalize( t.xzy );
}
vec3 mlHeightBlend( vec3 h, vec3 w, float sharp ) {
  vec3 hw = h + w * 2.0;
  float m = max( max( hw.x, hw.y ), hw.z ) - sharp;
  vec3 b = max( hw - m, 0.0 ) * step( 0.001, w );
  return b / max( b.x + b.y + b.z, 1e-4 );
}
`;

const GLSL_FLAKES = /* glsl */ `
// glittering mirror flakes (3D cells); fades out when a cell gets smaller than a pixel
float mlFlakes( vec3 p, float density, float frac, out vec3 fn ) {
  vec3 q = p * density;
  vec3 c = floor( q );
  fn = normalize( mlHash33( c ) * 2.0 - 1.0 );
  float on = step( 1.0 - frac, mlHash13( c + 7.13 ) );
  float fp = length( fwidth( q ) );
  return on * ( 1.0 - smoothstep( 0.6, 1.5, fp ) );
}
`;

// ore: computes mlAlbedo/mlOreRough/mlOreGloss/mlOreMetal/mlFlake/mlFlakeN/mlOreCol from base albedo + vMlPos
const GLSL_ORE = /* glsl */ `
  vec3 mlOp = vMlPos * mlOreFreq;
  float mlN1 = mlFbm( mlOp );
  float mlN2 = mlNoise( mlOp * 2.7 + 5.3 );
  float mlRidge = 1.0 - abs( mlFbm( mlOp * 0.8 + vec3( mlN1 * 1.7 ) ) * 2.0 - 1.0 );
  float mlOreGloss = 0.0;
  float mlOreRough = 1.0;
  float mlOreMetal = 0.0;
  vec3 mlOreCol = vec3( 1.0 );
  vec3 mlFlakeN = vec3( 0.0, 1.0, 0.0 );
  float mlFlake = 0.0;
  #if ML_ORE == 1
    // anthracite: glossy black, conchoidal, a little rock left in it
    float mlCoal = smoothstep( 0.32, 0.52, mlN1 + 0.18 );
    mlAlbedo = mix( mlAlbedo * 0.5, vec3( 0.014, 0.014, 0.016 ) * ( 0.8 + 0.4 * mlN2 ), mlCoal );
    mlOreGloss = mlCoal;
    mlOreRough = 0.16 + 0.18 * mlN2;
    mlOreCol = vec3( 0.6, 0.65, 0.75 );
    mlFlake = mlFlakes( vMlPos, 140.0, 0.05, mlFlakeN ) * mlCoal * 0.6;
  #elif ML_ORE == 2
    // red ochre / limonite host with botryoidal specular hematite: dark steel-grey, satin metallic
    float mlRust = smoothstep( 0.3, 0.7, mlNoise( mlOp * 1.7 + 2.0 ) );
    vec3 mlBase = mix( mlAlbedo * vec3( 1.0, 0.82, 0.72 ), vec3( 0.34, 0.1, 0.035 ), 0.45 + 0.35 * mlRust );
    float mlHem = smoothstep( 0.5, 0.64, mlN1 + mlN2 * 0.25 );
    mlAlbedo = mix( mlBase, vec3( 0.17, 0.165, 0.17 ) * ( 0.85 + 0.3 * mlN2 ), mlHem );
    mlOreMetal = mlHem * 0.75;
    mlOreGloss = mlHem;
    mlOreRough = 0.42 + 0.16 * mlN2;
    mlOreCol = vec3( 0.8, 0.74, 0.7 );
    mlFlake = mlFlakes( vMlPos, 160.0, 0.07, mlFlakeN ) * mlHem;
  #elif ML_ORE == 3
    // pale granite, grey-milky quartz veins, native silver in the vein centres + scattered specks
    float mlVein = smoothstep( 0.84, 0.94, mlRidge );
    float mlHalo = smoothstep( 0.68, 0.9, mlRidge );
    mlAlbedo = mix( mlAlbedo, vec3( 0.58, 0.59, 0.58 ) * ( 0.85 + 0.15 * mlN2 ), mlHalo * 0.75 );
    float mlAg = smoothstep( 0.45, 0.62, mlNoise( mlOp * 5.0 + 9.0 ) ) * smoothstep( 0.76, 0.9, mlRidge );
    mlAg = max( mlAg, smoothstep( 0.8, 0.88, mlNoise( mlOp * 9.0 ) ) * ( 0.5 + 0.5 * mlHalo ) );
    mlAg = max( mlAg, smoothstep( 0.9, 0.95, mlNoise( mlOp * 17.0 + 4.0 ) ) );
    mlAlbedo = mix( mlAlbedo, vec3( 0.93, 0.93, 0.9 ), mlAg );
    mlOreMetal = mlAg * 0.65;
    mlOreGloss = max( mlHalo * 0.6, mlAg );
    mlOreRough = mix( 0.32, 0.24, mlAg );
    mlOreCol = vec3( 0.95, 0.97, 1.0 );
    mlFlake = mlFlakes( vMlPos, 220.0, 0.3, mlFlakeN ) * max( mlAg, mlHalo * 0.25 );
  #elif ML_ORE == 4
    // dark host rock, smoky quartz veins carrying gold, nuggets and fine flecks
    float mlVein = smoothstep( 0.82, 0.93, mlRidge );
    float mlHalo = smoothstep( 0.66, 0.9, mlRidge );
    mlAlbedo = mix( mlAlbedo * 0.9, vec3( 0.46, 0.43, 0.38 ) * ( 0.8 + 0.2 * mlN2 ), mlHalo * 0.65 );
    float mlAu = mlVein * smoothstep( 0.3, 0.55, mlN2 );
    mlAu = max( mlAu, smoothstep( 0.71, 0.8, mlNoise( mlOp * 6.0 + 3.0 ) ) );
    mlAu = max( mlAu, smoothstep( 0.9, 0.95, mlNoise( mlOp * 14.0 + 1.0 ) ) * 0.9 );
    vec3 mlAuCol = vec3( 1.0, 0.766, 0.336 );
    mlAlbedo = mix( mlAlbedo, mlAuCol, mlAu );
    mlOreMetal = mlAu * 0.85;
    mlOreGloss = max( mlAu, mlHalo * 0.45 );
    mlOreRough = mix( 0.36, 0.27, mlAu );
    mlOreCol = vec3( 1.0, 0.72, 0.3 );
    mlFlake = mlFlakes( vMlPos, 200.0, 0.32, mlFlakeN ) * max( mlAu, mlHalo * 0.15 );
    mlAlbedo = mix( mlAlbedo, mlAuCol, mlFlake );
    mlOreMetal = max( mlOreMetal, mlFlake );
  #endif
`;

// ------------------------------------------------------------------ implementation

type Mode = "uv" | "obj" | "world";
interface Variant {
  vc: boolean;
  mode: Mode;
  side: THREE.Side;
  /** metres per tile for triplanar */
  scale?: number;
}
type U = { value: unknown };
interface MlData {
  name: string;
  uniforms: Record<string, U>;
}

const BASE = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
const url = (p: string) => `${BASE}${p}`.replace(/\/{2,}/g, "/");

function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = "async";
  img.crossOrigin = "anonymous";
  img.src = src;
  return img.decode().then(() => img);
}

export function createMaterials(renderer: THREE.WebGLRenderer, quality: Quality): MaterialLibrary {
  const maxAniso = Math.max(1, renderer.capabilities.getMaxAnisotropy());
  const aniso = Math.max(1, Math.min(quality.anisotropy || 1, maxAniso));
  const hq = quality.level === "high" || quality.level === "ultra";
  const useLow = quality.level === "low" || quality.level === "medium";
  const pending = new Set<Promise<unknown>>();
  const warned = new Set<string>();
  const warn = (msg: string) => {
    if (warned.has(msg)) return;
    warned.add(msg);
    console.warn(`[materials] ${msg}`);
  };
  const track = <T>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    p.finally(() => pending.delete(p)).catch(() => undefined);
    return p;
  };

  // ---------------------------------------------------------------- textures
  // Every set gets three PERMANENT texture objects (plus repeat-specific clones sharing their Source). They start
  // as 1x1 average-colour images and are upgraded in place when the WebP files arrive, so anything that grabbed
  // a texture early (materials, custom shaders reading lib.get(name).map) sees the real maps without re-querying.
  type Kind = "albedo" | "normal" | "orm";
  interface SetTex {
    albedo: THREE.Texture;
    normal: THREE.Texture;
    orm: THREE.Texture;
  }
  const bases = new Map<string, SetTex>();
  const users = new Map<string, THREE.Texture[]>(); // set id -> every texture object sharing its sources
  const clones = new Map<string, THREE.Texture>();
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));

  const pixel = (r: number, g: number, b: number): ImageData => new ImageData(new Uint8ClampedArray([r, g, b, 255]), 1, 1);
  const solid = (r: number, g: number, b: number, srgb: boolean) => {
    const t = new THREE.Texture(pixel(r, g, b));
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.needsUpdate = true;
    return t;
  };

  function setTextures(id: string): SetTex {
    let t = bases.get(id);
    if (t) return t;
    const s = SETS[id];
    const c = new THREE.Color(s?.albedo ?? "#808080").convertLinearToSRGB();
    const o = s?.orm ?? [1, 0.8, 0];
    const mk = (img: ImageData, srgb: boolean) => {
      const x = new THREE.Texture(img);
      x.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      x.wrapS = x.wrapT = THREE.RepeatWrapping;
      x.anisotropy = aniso;
      x.needsUpdate = true;
      return x;
    };
    t = {
      albedo: mk(pixel(byte(c.r), byte(c.g), byte(c.b)), true),
      normal: mk(pixel(128, 128, 255), false),
      orm: mk(pixel(byte(o[0]), byte(o[1]), byte(o[2])), false),
    };
    bases.set(id, t);
    users.set(id, [t.albedo, t.normal, t.orm]);
    if (s) void loadSet(id, s, t);
    else warn(`unknown texture set "${id}"`);
    return t;
  }

  function loadSet(id: string, s: SetInfo, t: SetTex) {
    const suffix = useLow && s.low ? "_1k" : "";
    const file = (k: Kind) => url(`textures/${id}/${k}${k === "orm" ? "" : suffix}.webp`);
    return track(
      Promise.all([loadImage(file("albedo")), loadImage(file("normal")), loadImage(file("orm"))])
        .then(([a, n, o]) => {
          t.albedo.source.data = a;
          t.normal.source.data = n;
          t.orm.source.data = o;
          // new dimensions: drop the 1x1 GPU textures, every user re-uploads from the shared sources
          for (const x of users.get(id) ?? []) {
            x.dispose();
            x.needsUpdate = true;
          }
        })
        .catch((e) => warn(`texture set "${id}" not available (${(e as Error)?.message ?? e}); using its average colour`)),
    );
  }

  /** a repeat-specific clone (shares the Source, so the GPU texture is shared and upgrades with the set) */
  function tiled(id: string, kind: Kind, repeat: number): THREE.Texture {
    const key = `${id}|${kind}|${repeat.toFixed(5)}`;
    let t = clones.get(key);
    if (!t) {
      t = setTextures(id)[kind].clone();
      t.repeat.set(repeat, repeat);
      t.needsUpdate = true;
      clones.set(key, t);
      users.get(id)?.push(t);
    }
    return t;
  }

  // ---------------------------------------------------------------- environment
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  room.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined;
    if (m && "emissiveIntensity" in m && m.emissiveIntensity > 0) m.emissiveIntensity *= 0.35;
    const l = o as THREE.Light;
    if (l.isLight) l.intensity *= 0.35;
  });
  const envMap = pmrem.fromScene(room, 0.04).texture;
  room.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  });

  // ---------------------------------------------------------------- material construction
  const cache = new Map<string, THREE.Material>();
  const grimeTint = new THREE.Vector3(0.3, 0.25, 0.2);

  function resolve(name: string): Def | null {
    return DEFS[name] ?? null;
  }

  function baseColor(def: Def, opts?: MaterialOpts): THREE.Color {
    const c = new THREE.Color(def.color ?? "#ffffff");
    if (opts?.tint) {
      const t = new THREE.Color(opts.tint);
      if (def.tintable) c.copy(t);
      else c.multiply(t);
    }
    const s = def.set ? SETS[def.set] : undefined;
    if (s?.neutral) c.multiplyScalar(1 / s.neutral);
    if (def.gain) c.multiplyScalar(def.gain);
    return c;
  }

  function build(name: string, def: Def, opts: MaterialOpts | undefined, v: Variant): THREE.Material {
    const physical = !!def.phys || def.glass !== undefined || (hq && !!def.coatHQ);
    const m: THREE.MeshStandardMaterial = physical ? new THREE.MeshPhysicalMaterial() : new THREE.MeshStandardMaterial();
    m.name = name;
    m.side = v.side;
    m.vertexColors = v.vc;
    m.color.copy(baseColor(def, opts));
    const set = def.set ? SETS[def.set] : undefined;
    m.roughness = def.rough ?? (set ? 1 : 0.6);
    m.metalness = def.metal ?? (set ? 1 : 0);
    if (set && def.metal === undefined) m.metalness = 1; // ORM.B carries the real metalness
    if (def.mask && def.set === "painted_wood") m.metalness = 0;
    const ns = def.normal ?? 1;
    m.normalScale.set(ns, ns);
    m.aoMapIntensity = def.ao ?? 1;

    if (physical) {
      const p = m as THREE.MeshPhysicalMaterial;
      const ph = def.phys ?? {};
      if (ph.clearcoat !== undefined) p.clearcoat = ph.clearcoat;
      if (def.coatHQ && hq) {
        p.clearcoat = def.coatHQ;
        p.clearcoatRoughness = 0.35;
      }
      if (ph.clearcoatRoughness !== undefined) p.clearcoatRoughness = ph.clearcoatRoughness;
      if (ph.sheen !== undefined) {
        p.sheen = ph.sheen;
        p.sheenColor.set(ph.sheenColor ?? "#ffffff");
        p.sheenRoughness = ph.sheenRoughness ?? 0.5;
      }
      if (ph.iridescence !== undefined && hq) {
        p.iridescence = ph.iridescence;
        p.iridescenceIOR = 1.6;
        p.iridescenceThicknessRange = [180, 520];
      }
      if (ph.ior !== undefined) p.ior = ph.ior;
      if (ph.specularIntensity !== undefined) p.specularIntensity = ph.specularIntensity;
      if (ph.retroreflectivity !== undefined) p.retroreflectivity = ph.retroreflectivity;
      if (def.glass !== undefined) {
        p.transparent = true;
        p.opacity = def.glass;
        p.depthWrite = false;
        p.premultipliedAlpha = true;
        p.ior = 1.5;
        p.metalness = 0;
      }
    }

    if (def.emissive) {
      m.emissive.set(def.emissive);
      m.emissiveIntensity = opts?.emissive ?? def.emissiveIntensity ?? 1;
    }
    if (def.perMesh === "screen") {
      m.emissiveMap = solid(12, 24, 30, true);
      m.emissiveIntensity = opts?.emissive ?? def.emissiveIntensity ?? 1;
    }
    if (def.perMesh === "sign") m.map = solid(232, 226, 212, true);

    const data: MlData = { name, uniforms: {} };
    m.userData.ml = data;
    m.userData.mlName = name;

    // --- textures
    if (def.set && set) {
      const id = def.set;
      const tile = def.tile ?? set.tile;
      if (v.mode === "uv") {
        const repeat = opts?.repeat ?? 1 / tile;
        m.map = tiled(id, "albedo", repeat);
        m.normalMap = tiled(id, "normal", repeat);
        m.roughnessMap = m.metalnessMap = m.aoMap = tiled(id, "orm", repeat);
      } else {
        const scale = v.scale ?? (opts?.repeat ? 1 / opts.repeat : tile);
        const t = setTextures(id);
        const u = data.uniforms;
        u.mlA = { value: t.albedo };
        u.mlN = { value: t.normal };
        u.mlO = { value: t.orm };
        u.mlK = { value: 1 / scale };
        u.mlNs = { value: ns };
        u.mlAo = { value: def.ao ?? 1 };
      }
    }
    patch(m, def, v, data);
    return m;
  }

  /** composite triplanar (terrain / tunnel) */
  function buildComposite(name: string, opts: (MaterialOpts & { scale?: number }) | undefined): THREE.Material {
    const c = COMPOSITES[name];
    const m = new THREE.MeshStandardMaterial({ name, side: THREE.DoubleSide, roughness: 1, metalness: 1 });
    if (opts?.tint) m.color.set(opts.tint);
    m.vertexColors = !!c.splat;
    const data: MlData = { name, uniforms: {} };
    m.userData.ml = data;
    m.userData.mlName = name;
    const u = data.uniforms;
    const k = opts?.scale ? opts.scale / 2.5 : 1; // scale stretches every layer relative to its default
    const bind = (prefix: string, id: string, tile: number, withOrm = true) => {
      const t = setTextures(id);
      u[`${prefix}A`] = { value: t.albedo };
      u[`${prefix}N`] = { value: t.normal };
      if (withOrm) u[`${prefix}O`] = { value: t.orm };
      u[`${prefix}K`] = { value: 1 / (tile * k) };
    };
    if (c.kind === "terrain") {
      bind("g", "grass", SETS.grass.tile);
      bind("r", "dirt_road", SETS.dirt_road.tile);
      bind("f", "forest_floor", SETS.forest_floor.tile, false);
      bind("c", c.rock, 5.5);
    } else {
      bind("c", c.rock, SETS[c.rock].tile);
      bind("g", "gravel", SETS.gravel.tile);
      bind("d", "dirt", SETS.dirt.tile, false);
      u.mlWet = { value: c.wet ?? 0.5 };
    }
    patchComposite(m, c.kind, !!c.splat, data);
    return m;
  }

  // ---------------------------------------------------------------- shader patches
  function patch(m: THREE.MeshStandardMaterial, def: Def, v: Variant, data: MlData) {
    const tri = v.mode !== "uv" && !!def.set;
    const grime = v.vc;
    const ore = def.ore ?? 0;
    const mask = !!def.mask;
    const glass = def.glass !== undefined;
    const fluor = def.fluor ?? 0;
    const wet = def.wet ?? 0;
    const needPos = tri || ore > 0 || wet > 0;
    const keyParts = [tri ? `tri-${v.mode}` : "", grime ? "grime" : "", ore ? `ore${ore}` : "", mask ? "mask" : "", glass ? "glass" : "", fluor ? "fluor" : "", wet ? "wet" : ""].filter(Boolean);
    if (!keyParts.length) return;
    const key = `ml:${keyParts.join(",")}`;
    const u = data.uniforms;
    if (grime) u.mlGrime = { value: grimeTint };
    if (ore) u.mlOreFreq = { value: 3.0 };
    if (ore) u.mlTwinkle = { value: ore === 4 ? 1.2 : ore === 3 ? 1.0 : 0.25 };
    if (fluor) u.mlFluor = { value: fluor };
    if (wet) u.mlWet = { value: wet };

    m.customProgramCacheKey = () => key;
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      let vs = shader.vertexShader;
      let fs = shader.fragmentShader;
      const defines: string[] = [];
      if (v.mode === "world") defines.push("#define ML_WORLD");
      if (ore) defines.push(`#define ML_ORE ${ore}`);
      if (needPos) {
        vs = vs.replace("#include <common>", `#include <common>\nvarying vec3 vMlPos;\nvarying vec3 vMlNrm;\nvarying vec3 vMlB0;\nvarying vec3 vMlB1;\nvarying vec3 vMlB2;`);
        vs = vs.replace(
          "#include <worldpos_vertex>",
          /* glsl */ `#include <worldpos_vertex>
#ifdef ML_WORLD
  vec4 mlWp = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    mlWp = batchingMatrix * mlWp;
  #endif
  #ifdef USE_INSTANCING
    mlWp = instanceMatrix * mlWp;
  #endif
  vMlPos = ( modelMatrix * mlWp ).xyz;
  vMlNrm = normalize( ( vec4( transformedNormal, 0.0 ) * viewMatrix ).xyz );
  vMlB0 = vec3( 1.0, 0.0, 0.0 ); vMlB1 = vec3( 0.0, 1.0, 0.0 ); vMlB2 = vec3( 0.0, 0.0, 1.0 );
#else
  vMlPos = position;
  vMlNrm = normal;
  #ifdef FLIP_SIDED
    vMlNrm = - vMlNrm;
  #endif
  // object -> view basis (normalMatrix is vertex-only)
  mat3 mlM = normalMatrix;
  #ifdef USE_INSTANCING
    mlM = mlM * mat3( instanceMatrix );
  #endif
  vMlB0 = mlM[ 0 ]; vMlB1 = mlM[ 1 ]; vMlB2 = mlM[ 2 ];
#endif`,
        );
      }
      vs = defines.join("\n") + "\n" + vs;

      // ---- fragment header
      let head = `${defines.join("\n")}\n`;
      if (needPos) head += "varying vec3 vMlPos;\nvarying vec3 vMlNrm;\nvarying vec3 vMlB0;\nvarying vec3 vMlB1;\nvarying vec3 vMlB2;\n" + GLSL_NOISE;
      if (tri) head += GLSL_TRI + "uniform sampler2D mlA;\nuniform sampler2D mlN;\nuniform sampler2D mlO;\nuniform float mlK;\nuniform float mlNs;\nuniform float mlAo;\n";
      if (ore) head += GLSL_FLAKES + "uniform float mlOreFreq;\nuniform float mlTwinkle;\n";
      if (grime) head += "uniform vec3 mlGrime;\n";
      if (fluor) head += "uniform float mlFluor;\n";
      if (wet) head += "uniform float mlWet;\n";
      fs = fs.replace("#include <common>", `#include <common>\n${head}`);

      // ---- albedo
      let albedo = "";
      if (tri) {
        albedo = /* glsl */ `
  vec3 mlN0 = normalize( vMlNrm );
  #ifdef DOUBLE_SIDED
    mlN0 *= gl_FrontFacing ? 1.0 : - 1.0;
  #endif
  MlTri mlT = mlTri( vMlPos, mlN0, mlK );
  vec3 mlAlbedo = mlTriTex( mlA, mlT ).rgb;
  vec3 mlOrm = mlTriTex( mlO, mlT ).rgb;
  vec3 mlWN = mlTriNormal( mlN, mlT, mlN0, mlNs );
  ${mask ? "float mlBare = mlOrm.b;" : ""}`;
      } else {
        albedo = /* glsl */ `
  vec3 mlAlbedo = vec3( 1.0 );
  #ifdef USE_MAP
    mlAlbedo = texture2D( map, vMapUv ).rgb;
  #endif
  ${mask ? "float mlBare = 0.0;\n  #ifdef USE_METALNESSMAP\n    mlBare = texture2D( metalnessMap, vMetalnessMapUv ).b;\n  #endif" : ""}`;
      }
      if (ore) albedo += GLSL_ORE;
      albedo += mask ? "\n  diffuseColor.rgb = mix( diffuse * mlAlbedo, mlAlbedo, mlBare );" : "\n  diffuseColor.rgb *= mlAlbedo;";
      if (wet) {
        albedo += /* glsl */ `
  float mlWetM = smoothstep( 0.58, 0.8, mlFbm( vec3( vMlPos.x * 0.7, vMlPos.y * 0.09, vMlPos.z * 0.7 ) ) ) * mlWet;
  diffuseColor.rgb *= mix( 1.0, 0.6, mlWetM );`;
      }
      fs = fs.replace("#include <map_fragment>", albedo);

      // ---- vertex-colour grime (1 = clean, darker = crevices; COLOR_0 from Blender)
      if (grime) {
        fs = fs.replace(
          "#include <color_fragment>",
          /* glsl */ `
  float mlCav = clamp( dot( vColor.rgb, vec3( 0.3333 ) ), 0.0, 1.0 );
  diffuseColor.rgb *= mix( mlGrime, vec3( 1.0 ), mlCav );`,
        );
      }

      // ---- roughness / metalness
      let rough = tri ? "float roughnessFactor = roughness * mlOrm.g;" : "#include <roughnessmap_fragment>";
      if (grime) rough += "\n  roughnessFactor = mix( roughnessFactor, 1.0, ( 1.0 - mlCav ) * 0.35 );";
      if (ore) rough += "\n  roughnessFactor = mix( roughnessFactor, mlOreRough, mlOreGloss );\n  roughnessFactor = mix( roughnessFactor, 0.07, mlFlake );";
      if (wet) rough += "\n  roughnessFactor = mix( roughnessFactor, 0.1, mlWetM );";
      fs = fs.replace("#include <roughnessmap_fragment>", rough);
      let metal = tri ? "float metalnessFactor = metalness * mlOrm.b;" : "#include <metalnessmap_fragment>";
      if (ore) metal += "\n  metalnessFactor = max( metalnessFactor, mlOreMetal );";
      fs = fs.replace("#include <metalnessmap_fragment>", metal);

      // ---- normal
      let nrm = tri ? "#ifdef ML_WORLD\n  normal = normalize( mat3( viewMatrix ) * mlWN );\n#else\n  normal = normalize( mat3( vMlB0, vMlB1, vMlB2 ) * mlWN );\n#endif" : "#include <normal_fragment_maps>";
      if (ore) {
        nrm += /* glsl */ `
  #ifdef ML_WORLD
    vec3 mlFv = normalize( mat3( viewMatrix ) * mlFlakeN );
  #else
    vec3 mlFv = normalize( mat3( vMlB0, vMlB1, vMlB2 ) * mlFlakeN );
  #endif
  normal = normalize( normal + mlFv * mlFlake * 0.6 );`;
      }
      fs = fs.replace("#include <normal_fragment_maps>", nrm);

      // ---- emissive twinkle (the player's headlamp sits at the eye, so flakes facing the eye glint)
      if (ore) {
        fs = fs.replace(
          "#include <emissivemap_fragment>",
          /* glsl */ `#include <emissivemap_fragment>
  float mlTw = pow( saturate( dot( normal, normalize( vViewPosition ) ) ), 24.0 ) * mlFlake;
  totalEmissiveRadiance += mlOreCol * mlTw * mlTwinkle;`,
        );
      }

      // ---- fluorescence (hi-vis)
      if (fluor) fs = fs.replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\n  material.diffuseContribution *= mlFluor;");

      // ---- AO
      let ao = tri
        ? /* glsl */ `
  float ambientOcclusion = ( mlOrm.r - 1.0 ) * mlAo + 1.0;
  reflectedLight.indirectDiffuse *= ambientOcclusion;
  #if defined( USE_CLEARCOAT )
    clearcoatSpecularIndirect *= ambientOcclusion;
  #endif
  #if defined( USE_SHEEN )
    sheenSpecularIndirect *= ambientOcclusion;
  #endif
  #if defined( USE_ENVMAP ) && defined( STANDARD )
    float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
  #endif`
        : "#include <aomap_fragment>";
      if (grime) ao += "\n  reflectedLight.indirectSpecular *= mix( 0.3, 1.0, mlCav );\n  reflectedLight.indirectDiffuse *= mix( 0.7, 1.0, mlCav );";
      fs = fs.replace("#include <aomap_fragment>", ao);

      // ---- glass: diffuse fades with opacity, reflections stay full strength (premultiplied output)
      if (glass) {
        fs = fs.replace(
          "#include <opaque_fragment>",
          /* glsl */ `
  float mlFres = pow( 1.0 - saturate( dot( normal, normalize( vViewPosition ) ) ), 5.0 );
  float mlAlpha = saturate( diffuseColor.a + mlFres * 0.6 );
  gl_FragColor = vec4( totalDiffuse * mlAlpha + totalSpecular + totalEmissiveRadiance, mlAlpha );`,
        );
        fs = fs.replace("#include <premultiplied_alpha_fragment>", "");
      }
      shader.vertexShader = vs;
      shader.fragmentShader = fs;
    };
  }

  function patchComposite(m: THREE.MeshStandardMaterial, kind: "terrain" | "tunnel", splat: boolean, data: MlData) {
    const u = data.uniforms;
    const key = `ml:comp-${kind}${splat ? "-splat" : ""}${hq ? "-hq" : ""}`;
    m.customProgramCacheKey = () => key;
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      let vs = shader.vertexShader;
      let fs = shader.fragmentShader;
      vs = vs.replace("#include <common>", "#include <common>\nvarying vec3 vMlPos;\nvarying vec3 vMlNrm;");
      vs = vs.replace(
        "#include <worldpos_vertex>",
        /* glsl */ `#include <worldpos_vertex>
  vec4 mlWp = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    mlWp = batchingMatrix * mlWp;
  #endif
  #ifdef USE_INSTANCING
    mlWp = instanceMatrix * mlWp;
  #endif
  vMlPos = ( modelMatrix * mlWp ).xyz;
  vMlNrm = normalize( ( vec4( transformedNormal, 0.0 ) * viewMatrix ).xyz );`,
      );
      const samplers = Object.keys(u)
        .filter((k) => /^[a-z][ANO]$/.test(k))
        .map((k) => `uniform sampler2D ${k};`)
        .join("\n");
      const floats = Object.keys(u)
        .filter((k) => /^[a-z]K$/.test(k) || k === "mlWet")
        .map((k) => `uniform float ${k};`)
        .join("\n");
      let head = `varying vec3 vMlPos;\nvarying vec3 vMlNrm;\n${GLSL_NOISE}${GLSL_TRI}${samplers}\n${floats}\n`;
      if (hq) head += "#define ML_HQ\n";
      if (splat) head += "#define ML_SPLAT\n";
      fs = fs.replace("#include <common>", `#include <common>\n${head}`);

      const body =
        kind === "terrain"
          ? /* glsl */ `
  vec3 mlN0 = normalize( vMlNrm );
  #ifdef DOUBLE_SIDED
    mlN0 *= gl_FrontFacing ? 1.0 : - 1.0;
  #endif
  vec3 P = vMlPos;
  float mlMacro = mlFbm( P * 0.045 );
  float mlDetail = mlNoise( P * 0.4 );
  vec4 mlSplat = vec4( 0.0 );
  #ifdef ML_SPLAT
    mlSplat = vColor;
  #endif
  // cliff where it is steep (or painted rock)
  float mlSlope = 1.0 - mlN0.y;
  float mlCliffW = max( smoothstep( 0.24, 0.42, mlSlope + ( mlMacro - 0.5 ) * 0.22 + ( mlDetail - 0.5 ) * 0.08 ), mlSplat.b );
  // ground layers, top projection
  vec2 mlUv = P.xz;
  vec4 mlGA = texture2D( gA, mlUv * gK );
  #ifdef ML_HQ
    // anti-tiling: a rotated, larger second sample blended by noise
    vec2 mlUv2 = mat2( 0.8253, -0.5646, 0.5646, 0.8253 ) * mlUv * gK * 0.37 + 0.31;
    mlGA.rgb = mix( mlGA.rgb, texture2D( gA, mlUv2 ).rgb, smoothstep( 0.35, 0.65, mlNoise( P * 0.09 + 4.0 ) ) * 0.55 );
  #endif
  // big soft patches: lusher / drier / sun-bleached grass so it never reads as felt
  mlGA.rgb *= mix( vec3( 0.78, 0.86, 0.66 ), vec3( 1.16, 1.06, 0.86 ), mlFbm( P * 0.028 + 9.0 ) );
  mlGA.rgb *= mix( 0.86, 1.1, mlFbm( P * 0.12 + 2.0 ) );
  mlGA.rgb = mix( mlGA.rgb, mlGA.rgb * vec3( 1.18, 1.05, 0.72 ), smoothstep( 0.55, 0.75, mlFbm( P * 0.05 + 21.0 ) ) * 0.6 );
  vec4 mlRA = texture2D( rA, mlUv * rK );
  vec4 mlFA = texture2D( fA, mlUv * fK );
  vec3 mlGO = texture2D( gO, mlUv * gK ).rgb;
  vec3 mlRO = texture2D( rO, mlUv * rK ).rgb;
  float mlRoadW = clamp( mlSplat.r + smoothstep( 0.66, 0.8, mlMacro + mlDetail * 0.12 ) * 0.8 * ( 1.0 - mlSplat.g ), 0.0, 1.0 );
  mlRoadW = max( mlRoadW, smoothstep( 0.12, 0.3, mlSlope ) * 0.6 * ( 1.0 - mlSplat.g ) );
  float mlForestW = mlSplat.g * ( 1.0 - mlSplat.r );
  vec3 mlH = vec3( mlGO.r, mlRO.r, dot( mlFA.rgb, vec3( 0.6 ) ) );
  vec3 mlW = mlHeightBlend( mlH, vec3( max( 1.0 - mlRoadW - mlForestW, 0.0 ), mlRoadW, mlForestW ), 0.25 );
  vec3 mlGroundA = mlGA.rgb * mlW.x + mlRA.rgb * mlW.y + mlFA.rgb * mlW.z;
  vec3 mlGroundO = mlGO * mlW.x + mlRO * mlW.y + vec3( 0.85, 0.95, 0.0 ) * mlW.z;
  vec3 mlTn = ( texture2D( gN, mlUv * gK ).xyz * mlW.x + texture2D( rN, mlUv * rK ).xyz * mlW.y + texture2D( fN, mlUv * fK ).xyz * mlW.z ) * 2.0 - 1.0;
  vec3 mlGroundN = mlTopNormal( mlTn, mlN0 );
  // cliff layer, full triplanar on domain-warped coordinates (breaks the visible repeat of big cracks)
  vec3 mlWarp = vec3( mlNoise( P * 0.045 + 1.3 ), mlNoise( P * 0.045 + 7.9 ), mlNoise( P * 0.045 + 4.1 ) ) - 0.5;
  MlTri mlT = mlTri( P + mlWarp * 2.6, mlN0, cK );
  vec3 mlCA = mlTriTex( cA, mlT ).rgb;
  vec3 mlCO = mlTriTex( cO, mlT ).rgb;
  vec3 mlCN = mlTriNormal( cN, mlT, mlN0, 1.25 );
  #ifdef ML_HQ
    // a second, larger and offset projection blended in by noise: the crack pattern stops repeating
    MlTri mlT2 = mlTri( P * 0.53 + vec3( 31.7, 13.3, 7.1 ) + mlWarp * 3.0, mlN0, cK );
    float mlMix2 = smoothstep( 0.32, 0.68, mlFbm( P * 0.022 + 5.0 ) );
    mlCA = mix( mlCA, mlTriTex( cA, mlT2 ).rgb, mlMix2 );
    mlCO = mix( mlCO, mlTriTex( cO, mlT2 ).rgb, mlMix2 );
    mlCN = normalize( mix( mlCN, mlTriNormal( cN, mlT2, mlN0, 1.4 ), mlMix2 ) );
  #endif
  mlCA *= mix( 0.85, 1.12, mlMacro );
  vec3 mlAlbedo = mix( mlGroundA, mlCA, mlCliffW );
  vec3 mlOrm = mix( mlGroundO, mlCO, mlCliffW );
  vec3 mlWN = normalize( mix( mlGroundN, mlCN, mlCliffW ) );
  mlAlbedo *= mix( 0.9, 1.08, mlFbm( P * 0.013 ) );
  float mlWetM = 0.0;`
          : /* glsl */ `
  vec3 mlN0 = normalize( vMlNrm );
  #ifdef DOUBLE_SIDED
    mlN0 *= gl_FrontFacing ? 1.0 : - 1.0;
  #endif
  vec3 P = vMlPos;
  float mlDetail = mlNoise( P * 0.5 );
  float mlFloorW = smoothstep( 0.74, 0.9, mlN0.y + ( mlDetail - 0.5 ) * 0.16 );
  // walls + ceiling: drift rock (lightly domain-warped against repetition along the drift)
  vec3 mlWarp = vec3( mlNoise( P * 0.11 + 1.3 ), mlNoise( P * 0.11 + 7.9 ), mlNoise( P * 0.11 + 4.1 ) ) - 0.5;
  MlTri mlT = mlTri( P + mlWarp * 1.1, mlN0, cK );
  vec3 mlCA = mlTriTex( cA, mlT ).rgb * mix( 0.82, 1.1, mlFbm( P * 0.12 ) );
  vec3 mlCO = mlTriTex( cO, mlT ).rgb;
  vec3 mlCN = mlTriNormal( cN, mlT, mlN0, 1.25 );
  // floor: gravel and trodden dirt
  vec2 mlUv = P.xz;
  vec3 mlGA = texture2D( gA, mlUv * gK ).rgb;
  vec3 mlGO = texture2D( gO, mlUv * gK ).rgb;
  vec3 mlDA = texture2D( dA, mlUv * dK ).rgb;
  float mlDirtW = smoothstep( 0.42, 0.68, mlFbm( P * 0.22 ) );
  vec3 mlFA = mix( mlGA * 0.85, mlDA * 0.8, mlDirtW );
  vec3 mlFO = mix( mlGO, vec3( mlGO.r, 0.95, 0.0 ), mlDirtW );
  vec3 mlTn = mix( texture2D( gN, mlUv * gK ).xyz, texture2D( dN, mlUv * dK ).xyz, mlDirtW ) * 2.0 - 1.0;
  vec3 mlFN = mlTopNormal( mlTn, mlN0 );
  vec3 mlAlbedo = mix( mlCA, mlFA, mlFloorW );
  vec3 mlOrm = mix( mlCO, mlFO, mlFloorW );
  vec3 mlWN = normalize( mix( mlCN, mlFN, mlFloorW ) );
  // wet: drip streaks on the walls, puddles on the floor
  float mlStreak = smoothstep( 0.6, 0.82, mlFbm( vec3( P.x * 0.7, P.y * 0.08, P.z * 0.7 ) ) ) * ( 1.0 - mlFloorW );
  float mlPuddle = smoothstep( 0.6, 0.68, mlFbm( P * 0.16 + 3.1 ) ) * mlFloorW;
  float mlWetM = max( mlStreak, mlPuddle ) * mlWet;
  mlAlbedo *= mix( 1.0, 0.55, mlWetM );
  mlWN = normalize( mix( mlWN, mlN0, mlPuddle * mlWet ) );`;
      fs = fs.replace("#include <map_fragment>", body + "\n  diffuseColor.rgb *= mlAlbedo;");
      if (splat) fs = fs.replace("#include <color_fragment>", "");
      fs = fs.replace("#include <roughnessmap_fragment>", "float roughnessFactor = roughness * mix( mlOrm.g, 0.08, mlWetM );");
      fs = fs.replace("#include <metalnessmap_fragment>", "float metalnessFactor = 0.0;");
      fs = fs.replace("#include <normal_fragment_maps>", "normal = normalize( mat3( viewMatrix ) * mlWN );");
      fs = fs.replace(
        "#include <aomap_fragment>",
        /* glsl */ `
  float ambientOcclusion = mlOrm.r;
  reflectedLight.indirectDiffuse *= ambientOcclusion;
  #if defined( USE_ENVMAP ) && defined( STANDARD )
    float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
  #endif`,
      );
      shader.vertexShader = vs;
      shader.fragmentShader = fs;
    };
  }

  // ---------------------------------------------------------------- lookups
  const optKey = (o?: MaterialOpts & { scale?: number }) => (o ? `${o.tint ?? ""}|${o.repeat ?? ""}|${o.emissive ?? ""}|${o.scale ?? ""}` : "");

  function variant(name: string, opts: MaterialOpts | undefined, v: Variant): THREE.Material {
    const def = resolve(name);
    if (!def) {
      const comp = COMPOSITES[name];
      if (comp) return variant(comp.fallback, opts, v);
      warn(`unknown library material "${name}" (neutral grey)`);
      const key = `?|${name}`;
      let g = cache.get(key);
      if (!g) {
        g = new THREE.MeshStandardMaterial({ name, color: 0x8a8a8a, roughness: 0.7 });
        cache.set(key, g);
      }
      return g;
    }
    const key = `${name}|${optKey(opts)}|${v.vc ? 1 : 0}|${v.mode}|${v.side}|${v.scale ?? ""}`;
    let m = cache.get(key);
    if (!m) {
      m = build(name, def, opts, v);
      cache.set(key, m);
    }
    return m;
  }

  const fixTex = (t: THREE.Texture | null | undefined, srgb: boolean) => {
    if (!t) return;
    const cs = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (t.colorSpace !== cs || t.anisotropy !== aniso) {
      t.colorSpace = cs;
      t.anisotropy = aniso;
      t.needsUpdate = true;
    }
  };

  function swap(mat: THREE.Material, mesh: THREE.Mesh): THREE.Material {
    if (!mat) return mat;
    const raw = (mat.userData?.mlName as string | undefined) ?? mat.name ?? "";
    const name = raw.replace(/\.\d+$/, "");
    if (name.startsWith("label_") || name.startsWith("custom_")) {
      const s = mat as THREE.MeshStandardMaterial;
      fixTex(s.map, true);
      fixTex(s.emissiveMap, true);
      fixTex(s.normalMap, false);
      fixTex(s.roughnessMap, false);
      fixTex(s.metalnessMap, false);
      fixTex(s.aoMap, false);
      fixTex(s.alphaMap, false);
      return mat;
    }
    const def = resolve(name);
    if (!def) {
      if (name && !COMPOSITES[name]) warn(`"${name}" is not a library name; kept as exported`);
      return COMPOSITES[name] ? lib.triplanar(name) : mat;
    }
    const g = mesh.geometry as THREE.BufferGeometry | undefined;
    const v: Variant = {
      vc: !!g?.getAttribute("color"),
      mode: g?.getAttribute("uv") || !def.set ? "uv" : "obj",
      side: mat.side ?? THREE.FrontSide,
    };
    if (def.perMesh) return build(name, def, undefined, v);
    return variant(name, undefined, v);
  }

  const lib: MaterialLibrary = {
    get ready(): Promise<void> {
      return (async () => {
        while (pending.size) await Promise.allSettled([...pending]);
      })();
    },
    envMap,
    get(name, opts) {
      return variant(name, opts, { vc: false, mode: "uv", side: THREE.FrontSide });
    },
    apply(root) {
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map((mt) => swap(mt, mesh)) : swap(mesh.material, mesh);
      });
    },
    triplanar(name, opts) {
      if (COMPOSITES[name]) {
        const key = `comp|${name}|${optKey(opts)}`;
        let m = cache.get(key);
        if (!m) {
          m = buildComposite(name, opts);
          cache.set(key, m);
        }
        return m;
      }
      const def = resolve(name);
      if (!def || !def.set) return lib.get(name, opts);
      const scale = opts?.scale ?? (opts?.repeat ? 1 / opts.repeat : def.tile ?? SETS[def.set].tile);
      return variant(name, opts, { vc: false, mode: "world", side: THREE.DoubleSide, scale });
    },
    sky() {
      skyPromise ??= track(loadSky());
      return skyPromise;
    },
  };
  let skyPromise: Promise<{ background: THREE.Texture; environment: THREE.Texture }> | null = null;

  // ---------------------------------------------------------------- sky
  async function loadSky(): Promise<{ background: THREE.Texture; environment: THREE.Texture }> {
    try {
      return await skyFromRGBM();
    } catch (e) {
      warn(`4K sky not available (${(e as Error)?.message ?? e}); trying the 2K .hdr`);
    }
    try {
      const hdr = await new HDRLoader().setDataType(THREE.HalfFloatType).loadAsync(url(SKY.hdr));
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      const env = pmrem.fromEquirectangular(hdr).texture;
      return { background: hdr, environment: env };
    } catch (e) {
      warn(`sky .hdr not available (${(e as Error)?.message ?? e}); flat sky`);
    }
    const c = new THREE.Color(SKY.horizonSun);
    const bg = new THREE.DataTexture(new Float32Array([c.r, c.g, c.b, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
    bg.needsUpdate = true;
    return { background: bg, environment: envMap };
  }

  async function skyFromRGBM(): Promise<{ background: THREE.Texture; environment: THREE.Texture }> {
    const [rgbImg, mImg] = await Promise.all([loadImage(url(`${SKY.base}_rgb.webp`)), loadImage(url(`${SKY.base}_m.webp`))]);
    const src = (img: HTMLImageElement) => {
      const t = new THREE.Texture(img);
      t.colorSpace = THREE.NoColorSpace;
      t.minFilter = t.magFilter = THREE.NearestFilter;
      t.generateMipmaps = false;
      t.needsUpdate = true;
      return t;
    };
    const tRGB = src(rgbImg);
    const tM = src(mImg);
    const decode = new THREE.ShaderMaterial({
      uniforms: { tRGB: { value: tRGB }, tM: { value: tM }, lo: { value: SKY.mLo }, hi: { value: SKY.mHi }, clampMax: { value: 1e9 } },
      vertexShader: "varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }",
      fragmentShader: /* glsl */ `
        uniform sampler2D tRGB; uniform sampler2D tM; uniform float lo; uniform float hi; uniform float clampMax;
        varying vec2 vUv;
        void main() {
          vec3 c = texture2D( tRGB, vUv ).rgb;
          float m = texture2D( tM, vUv ).r;
          vec3 hdr = c * c * exp2( mix( lo, hi, m ) );
          gl_FragColor = vec4( min( hdr, vec3( clampMax ) ), 1.0 );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), decode);
    quad.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.add(quad);
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const rtOpts = { type: THREE.HalfFloatType, depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping };
    const full = new THREE.WebGLRenderTarget(SKY.width, SKY.height, { ...rtOpts, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    const small = new THREE.WebGLRenderTarget(1024, 512, { ...rtOpts, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const prevTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    renderer.setRenderTarget(full);
    renderer.render(scene, cam);
    // env source: the sun disc clamped (the surface world's DirectionalLight is the sun)
    decode.uniforms.clampMax.value = 40;
    renderer.setRenderTarget(small);
    renderer.render(scene, cam);
    renderer.setRenderTarget(prevTarget);
    renderer.xr.enabled = prevXr;

    // CPU copy of the 1024x512 sky (row 0 = bottom, half floats, RGBA) for horizon / fog colour sampling
    let analysis: Uint16Array | null = null;
    try {
      analysis = new Uint16Array(1024 * 512 * 4);
      renderer.readRenderTargetPixels(small, 0, 0, 1024, 512, analysis);
    } catch {
      analysis = null;
    }

    full.texture.mapping = THREE.EquirectangularReflectionMapping;
    const face = quality.level === "ultra" || quality.level === "high" ? 1024 : quality.level === "medium" ? 768 : 512;
    const bg = new THREE.WebGLCubeRenderTarget(face, { type: THREE.HalfFloatType });
    bg.fromEquirectangularTexture(renderer, full.texture);
    small.texture.mapping = THREE.EquirectangularReflectionMapping;
    const env = pmrem.fromEquirectangular(small.texture).texture;
    // The background is a cube (crisp 4K source, ~67 MB VRAM instead of the 200 MB three would allocate for a
    // 4K equirect). Its image also carries the equirect readback in the HDRLoader DataTexture shape
    // ({ width, height, data }, half floats, flipY false) so code that samples sky colours keeps working.
    if (analysis) Object.assign(bg.texture.image as object, { width: 1024, height: 512, data: analysis });
    bg.texture.userData.equirect = analysis ? { width: 1024, height: 512, data: analysis, rowZeroIsBottom: true } : null;
    bg.texture.userData.sun = SKY.sun;

    full.dispose();
    small.dispose();
    tRGB.dispose();
    tM.dispose();
    decode.dispose();
    quad.geometry.dispose();
    return { background: bg.texture, environment: env };
  }

  return lib;
}
