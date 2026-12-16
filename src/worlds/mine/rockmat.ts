// The rock shader. A MeshStandardMaterial patched with:
//  · world-space triplanar albedo / normal / roughness from the photoscanned library set (procedural colour +
//    bump until those textures exist), a gravel floor blended in by the baked floor mask
//  · gold-bearing quartz drawn in the rock itself, richer every level: thin stringers (L1), white quartz
//    veins (L2), a gold reef (L3), big glittering veins (L4); gold flecks glint in the headlamp
//  · wetness (darker albedo, mirror-ish roughness, flattened bumps) from the baked wet mask
//  · baked lamp irradiance + emergency irradiance as indirect light, scaled by the power state, revealed
//    along the drift after a blast
//  · point lights only add their SPECULAR to baked rock (their diffuse is already in the bake)
import * as THREE from "three";
import type { MaterialLibrary } from "../../core/types";
import { TIER_COLOR } from "./levels";

/** uniforms every mine material shares (updated once per frame by the mine) */
export const SHARED = {
  uTime: { value: 0 },
  uHeadPos: { value: new THREE.Vector3() },
  uHeadDir: { value: new THREE.Vector3(0, 0, -1) },
  uHeadOn: { value: 1 },
};

export interface RockLook {
  /** sRGB albedo used when there is no photo texture */
  tint: string;
  /** multiplier over the photo texture */
  texTint: string;
  floorTint: string;
  /** multiplier over the photo gravel */
  floorTexTint: string;
  /** albedo gain over the photo texture (very dark sets need lifting to read) */
  texGain: number;
  rough: number;
  /** 0 none · 1..4 gold richness (quartz stringers → reef → the Motherlode) */
  seam: 0 | 1 | 2 | 3 | 4;
  tex: string;
  floorTex: string;
  /** metres per texture tile */
  scale: number;
  floorY: number;
  sparkle: number;
  /** multiplier on the baked lamp light (big dark spaces need more fill) */
  bakeGain: number;
}

export interface RockMaterial {
  material: THREE.MeshStandardMaterial;
  uniforms: {
    uLamp: { value: number };
    uEmerg: { value: number };
    uRevealZ: { value: number };
    uPointDiffuse: { value: number };
    /** 0..1 weight of each lighting-upgrade layer (already includes its flicker-on animation) */
    uTierW: { value: THREE.Vector3 };
  };
}

const LIGHTS_BEGIN = THREE.ShaderChunk.lights_fragment_begin
  // the light probe is the props' stand-in for the bake; baked rock must not count that light twice
  .replace("irradiance += getLightProbeIrradiance( lightProbe, geometryNormal );", "")
  .replace("#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )", "vec3 mlDiffuse0 = reflectedLight.directDiffuse;\n#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )")
  .replace("#if ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )", "reflectedLight.directDiffuse = mix( mlDiffuse0, reflectedLight.directDiffuse, uPointDiffuse );\n#if ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )");

export const GLSL_NOISE = /* glsl */ `
float mhash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(mhash(i), mhash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(mhash(i + vec3(0.0, 1.0, 0.0)), mhash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
             mix(mix(mhash(i + vec3(0.0, 0.0, 1.0)), mhash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(mhash(i + vec3(0.0, 1.0, 1.0)), mhash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
float fbm3(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 11.7; a *= 0.5; } return s / 0.9375; }
float fbm2o(vec3 p) { return (vnoise(p) * 0.66 + vnoise(p * 2.07 + 5.3) * 0.34); }
`;

const FRAG_HEAD = /* glsl */ `
uniform float uLamp;
uniform float uBakeGain;
uniform vec3 uTierW;
uniform vec3 uTierC1;
uniform vec3 uTierC2;
uniform vec3 uTierC3;
uniform float uEmerg;
uniform float uRevealZ;
uniform float uPointDiffuse;
uniform float uTime;
uniform float uScale;
uniform float uFloorScale;
uniform float uFloorY;
uniform float uSparkle;
uniform float uNormalScale;
uniform vec3 uEmergColor;
uniform vec3 uTint;
uniform vec3 uTexTint;
uniform float uTexGain;
uniform vec3 uFloorTint;
uniform vec3 uFloorTexTint;
uniform vec3 uHeadPos;
uniform vec3 uHeadDir;
uniform float uHeadOn;
#ifdef ROCK_TEX
uniform sampler2D tMap;
#endif
#ifdef ROCK_TEX_N
uniform sampler2D tNormal;
#endif
#ifdef ROCK_TEX_R
uniform sampler2D tRough;
#endif
#ifdef FLOOR_TEX
uniform sampler2D tFloorMap;
#endif
#ifdef FLOOR_TEX_N
uniform sampler2D tFloorNormal;
#endif
varying vec3 vWPos;
varying vec3 vWNrm;
varying vec3 vBake;
varying vec4 vMisc;
varying vec3 vTier;
${GLSL_NOISE}
vec3 triW(vec3 n) { vec3 w = pow(abs(n), vec3(4.0)); return w / (w.x + w.y + w.z); }
vec4 triTex(sampler2D t, vec3 p, vec3 w, float s) {
  return texture2D(t, p.zy / s) * w.x + texture2D(t, p.xz / s) * w.y + texture2D(t, p.xy / s) * w.z;
}
vec3 triNormal(sampler2D t, vec3 p, vec3 n, vec3 w, float s, float k) {
  vec3 tx = texture2D(t, p.zy / s).xyz * 2.0 - 1.0;
  vec3 ty = texture2D(t, p.xz / s).xyz * 2.0 - 1.0;
  vec3 tz = texture2D(t, p.xy / s).xyz * 2.0 - 1.0;
  tx.xy *= k; ty.xy *= k; tz.xy *= k;
  tx = vec3(tx.xy + n.zy, abs(tx.z) * n.x);
  ty = vec3(ty.xy + n.xz, abs(ty.z) * n.y);
  tz = vec3(tz.xy + n.xy, abs(tz.z) * n.z);
  return normalize(tx.zyx * w.x + ty.xzy * w.y + tz.xyz * w.z);
}
float headLight(vec3 p) {
  vec3 d = p - uHeadPos;
  float l = length(d);
  float c = dot(d / max(l, 1e-3), uHeadDir);
  return uHeadOn * smoothstep(0.8, 0.94, c) / (1.0 + l * l * 0.06);
}
`;

const MAP = /* glsl */ `
vec3 mW = normalize(vWNrm);
vec3 mTw = triW(mW);
float mWet = vMisc.x;
float mFloor = vMisc.y;
vec3 mAlb;
#ifdef ROCK_TEX
  mAlb = triTex(tMap, vWPos, mTw, uScale).rgb * uTexTint * uTexGain;
  #ifdef ROCK_TEX_R
    vec3 mOrm = triTex(tRough, vWPos, mTw, uScale).rgb;
    mAlb *= mix(1.0, mOrm.r, 0.85);
  #endif
#else
  float mn = fbm3(vWPos * 1.7);
  float mn2 = vnoise(vWPos * 8.3);
  mAlb = uTint * (0.62 + 0.62 * mn) * (0.86 + 0.28 * mn2);
#endif
#ifdef FLOOR_TEX
  vec3 mFl = texture2D(tFloorMap, vWPos.xz / uFloorScale).rgb * uFloorTexTint;
#else
  float fq = vnoise(vWPos * 5.0) * 0.55 + vnoise(vWPos * 17.0) * 0.45;
  vec3 mFl = uFloorTint * (0.55 + 0.75 * fq);
#endif
mAlb = mix(mAlb, mFl, mFloor);
float mSeam = 0.0;
float mMetal = 0.0;
float mSeamRough = 0.5;
float hy = vWPos.y - uFloorY;
#if SEAM >= 1
  // Gold-bearing quartz in the rock, richer every level (SEAM = richness 1..4):
  //  1 thin, sparse stringers with a few flecks · 2 chunkier white quartz, more gold ·
  //  3 a gold reef band through the granite + fat veinlets · 4 big glittering veins (kept in reach)
  #if SEAM == 1
    const float QSA = 3.4; const float QSB = 4.6; const float QW0 = 0.003; const float QW1 = 0.011; const float QRUN = 0.5;
    const float BLEB = 0.86; const float FLECK = 0.94; const vec3 QUARTZ = vec3(0.66, 0.62, 0.54); const float QOP = 0.7;
  #elif SEAM == 2
    const float QSA = 2.8; const float QSB = 3.7; const float QW0 = 0.005; const float QW1 = 0.02; const float QRUN = 0.46;
    const float BLEB = 0.76; const float FLECK = 0.89; const vec3 QUARTZ = vec3(0.66, 0.66, 0.65); const float QOP = 0.72;
  #elif SEAM == 3
    const float QSA = 2.5; const float QSB = 3.3; const float QW0 = 0.008; const float QW1 = 0.028; const float QRUN = 0.4;
    const float BLEB = 0.62; const float FLECK = 0.83; const vec3 QUARTZ = vec3(0.74, 0.72, 0.67); const float QOP = 0.82;
  #else
    const float QSA = 2.6; const float QSB = 3.4; const float QW0 = 0.01; const float QW1 = 0.036; const float QRUN = 0.42;
    const float BLEB = 0.52; const float FLECK = 0.78; const vec3 QUARTZ = vec3(0.72, 0.68, 0.6); const float QOP = 0.7;
  #endif
  float qa = dot(vWPos, vec3(0.62, 0.55, 0.56)) + (fbm2o(vWPos * 0.35) - 0.5) * 1.6;
  float qb = dot(vWPos, vec3(-0.5, 0.25, 0.83)) + (fbm2o(vWPos * 0.3 + 7.0) - 0.5) * 1.8;
  #if SEAM == 1
    // schist: the stringers follow the foliation (near-horizontal)
    qa = vWPos.y * 1.0 + (fbm2o(vWPos * vec3(0.3, 0.1, 0.3)) - 0.5) * 0.9;
  #endif
  float rag = (vnoise(vWPos * 9.0) - 0.5) * 0.014 + (vnoise(vWPos * 23.0) - 0.5) * 0.006;
  float da = abs(fract(qa / QSA) - 0.5) * QSA + rag;
  float db = abs(fract(qb / QSB) - 0.5) * QSB - rag;
  float wa = QW0 + QW1 * smoothstep(0.3, 0.8, vnoise(vWPos * 0.9 + 3.0));
  float wb = (QW0 + QW1 * smoothstep(0.3, 0.8, vnoise(vWPos * 1.1 + 9.0))) * 0.7;
  float aa = fwidth(qa) * 0.7 + 0.003;
  float runA = smoothstep(QRUN, QRUN + 0.15, vnoise(vWPos * 0.45 + 1.0));
  float runB = smoothstep(QRUN + 0.07, QRUN + 0.22, vnoise(vWPos * 0.5 + 5.0));
  #if SEAM == 4
    float reach = 1.0 - smoothstep(3.2, 5.0, hy);
  #else
    float reach = 1.0;
  #endif
  float va = (1.0 - smoothstep(wa - aa, wa + aa * 2.0, da)) * runA;
  float vb = (1.0 - smoothstep(wb - aa, wb + aa * 2.0, db)) * runB;
  float vein = max(va, vb) * (1.0 - mFloor) * reach * (0.6 + 0.4 * vnoise(vWPos * 6.0));
  mAlb = mix(mAlb, QUARTZ * (0.82 + 0.18 * vnoise(vWPos * 14.0)), vein * QOP);
  // gold: blebs along the vein spines + flecks scattered beside them
  float spine = (1.0 - smoothstep(wa * 0.35, wa * 0.8 + aa, da)) * runA * step(BLEB, vnoise(vWPos * 4.5 + 1.3));
  vec3 gc = floor(vWPos * 24.0);
  vec3 go = fract(vWPos * 24.0) - 0.5;
  float near = smoothstep(0.18, 0.0, min(da - wa, db - wb)) * max(runA, runB);
  float fleck = step(FLECK, mhash(gc)) * (1.0 - smoothstep(0.14, 0.26, length(go))) * near;
  #if SEAM == 3
    // the reef: a gold-soaked band a metre or two up the wall, wandering along the drift
    float band = 1.0 - smoothstep(0.18, 0.5, abs(hy - 1.5 - (vnoise(vWPos * vec3(0.12, 0.0, 0.12)) - 0.5) * 1.4));
    band *= smoothstep(0.3, 0.45, vnoise(vWPos * 0.2 + 2.0));
    mAlb = mix(mAlb, vec3(0.66, 0.58, 0.44), band * 0.35 * (1.0 - mFloor));
    fleck = max(fleck, step(0.8, mhash(gc + 3.1)) * (1.0 - smoothstep(0.12, 0.24, length(go))) * band);
    vein = max(vein, band * 0.4);
  #endif
  float g = clamp(max(spine, fleck) * (1.0 - mFloor) * reach, 0.0, 1.0);
  mAlb = mix(mAlb, vec3(1.0, 0.71, 0.25), g);
  mMetal = g;
  mSeam = max(vein * 0.55, g);
  mSeamRough = mix(0.26, 0.2, g);
#endif
mAlb *= mix(1.0, 0.56, mWet);
diffuseColor.rgb *= mAlb;
`;

const ROUGH = /* glsl */ `
float roughnessFactor = roughness;
#ifdef ROCK_TEX_R
  roughnessFactor *= mix(1.0, mOrm.g * 1.12, 1.0 - mFloor);
#else
  roughnessFactor *= 0.85 + 0.3 * vnoise(vWPos * 3.7);
#endif
roughnessFactor = mix(roughnessFactor, mSeamRough, mSeam);
roughnessFactor = mix(roughnessFactor, 0.14, clamp(mWet * 1.05, 0.0, 0.95));
`;

const METAL = /* glsl */ `
float metalnessFactor = max(metalness, mMetal);
`;

const NORMAL = /* glsl */ `
vec3 mN = mW;
#ifdef ROCK_TEX_N
  mN = triNormal(tNormal, vWPos, mW, mTw, uScale, uNormalScale * (1.0 - 0.65 * mWet));
#else
  vec3 bp = vWPos * 2.6;
  float be = 0.07;
  float b0 = fbm2o(bp);
  vec3 grad = vec3(fbm2o(bp + vec3(be, 0.0, 0.0)) - b0, fbm2o(bp + vec3(0.0, be, 0.0)) - b0, fbm2o(bp + vec3(0.0, 0.0, be)) - b0) / be;
  vec3 bp2 = vWPos * 9.0;
  float c0 = vnoise(bp2);
  grad += 0.35 * vec3(vnoise(bp2 + vec3(be, 0.0, 0.0)) - c0, vnoise(bp2 + vec3(0.0, be, 0.0)) - c0, vnoise(bp2 + vec3(0.0, 0.0, be)) - c0) / be;
  grad -= dot(grad, mW) * mW;
  mN = normalize(mW - grad * 0.05 * (1.0 - 0.75 * mWet));
#endif
#ifdef FLOOR_TEX_N
  if (mFloor > 0.01) {
    vec3 fnm = texture2D(tFloorNormal, vWPos.xz / uFloorScale).xyz * 2.0 - 1.0;
    vec3 fN = normalize(vec3(fnm.x * uNormalScale, 1.0, -fnm.y * uNormalScale));
    mN = normalize(mix(mN, fN, mFloor * (1.0 - mWet * 0.8)));
  }
#endif
normal = normalize((viewMatrix * vec4(mN, 0.0)).xyz);
`;

const BAKED = /* glsl */ `
#include <lights_fragment_maps>
float mReveal = 1.0 - smoothstep(uRevealZ - 4.0, uRevealZ, vWPos.z);
vec3 mTierL = vTier.x * uTierW.x * uTierC1 + vTier.y * uTierW.y * uTierC2 + vTier.z * uTierW.z * uTierC3;
irradiance += ((vBake + mTierL) * uLamp * mReveal * uBakeGain + vMisc.z * uEmerg * uEmergColor) * (0.6 + 0.4 * vMisc.w);
`;

const SPARK = /* glsl */ `
#include <emissivemap_fragment>
#if SEAM >= 1
{
  vec3 toEye = normalize(cameraPosition - vWPos);
  vec3 cellp = floor(vWPos * 70.0);
  float hh = mhash(cellp);
  vec3 rn = normalize(vec3(mhash(cellp + 1.3), mhash(cellp + 2.7), mhash(cellp + 4.1)) * 2.0 - 1.0 + mW * 1.1);
  float spark = pow(max(dot(rn, toEye), 0.0), 160.0) * step(0.8, hh);
  spark *= 1.0 - smoothstep(0.35, 1.0, length(fwidth(vWPos * 70.0)));
  vec3 sc = vec3(1.0, 0.74, 0.32);
  totalEmissiveRadiance += sc * spark * mSeam * headLight(vWPos) * uSparkle;
}
#endif
`;

const VERT_HEAD = /* glsl */ `
attribute vec3 aLight;
attribute vec4 aMisc;
attribute vec3 aTier;
varying vec3 vWPos;
varying vec3 vWNrm;
varying vec3 vBake;
varying vec4 vMisc;
varying vec3 vTier;
`;

const VERT_BODY = /* glsl */ `
#include <worldpos_vertex>
vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vWNrm = normalize(mat3(modelMatrix) * objectNormal);
vBake = aLight;
vMisc = aMisc;
vTier = aTier;
`;

function texOf(lib: MaterialLibrary, name: string): { map?: THREE.Texture; normal?: THREE.Texture; rough?: THREE.Texture } {
  const out: { map?: THREE.Texture; normal?: THREE.Texture; rough?: THREE.Texture } = {};
  const look = (m: THREE.Material | undefined) => {
    const s = m as THREE.MeshStandardMaterial | undefined;
    if (!s) return;
    out.map ??= s.map ?? undefined;
    out.normal ??= s.normalMap ?? undefined;
    out.rough ??= s.roughnessMap ?? undefined;
  };
  try {
    look(lib.triplanar(name, {}));
  } catch {
    /* library without triplanar */
  }
  look(lib.get(name));
  for (const t of [out.map, out.normal, out.rough]) {
    if (t) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.needsUpdate = true;
    }
  }
  return out;
}

export function createRockMaterial(lib: MaterialLibrary, look: RockLook): RockMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: look.rough, metalness: 0, vertexColors: true });
  mat.name = `mine_rock_${look.seam}`;
  const uniforms = {
    uLamp: { value: 1 },
    uEmerg: { value: 0 },
    uRevealZ: { value: 1e4 },
    uPointDiffuse: { value: 0.3 },
    uTierW: { value: new THREE.Vector3(0, 0, 0) },
  };
  const tint = new THREE.Color().setStyle(look.tint, THREE.SRGBColorSpace);
  const texTint = new THREE.Color().setStyle(look.texTint, THREE.SRGBColorSpace);
  const floorTint = new THREE.Color().setStyle(look.floorTint, THREE.SRGBColorSpace);
  const tex: { rock: ReturnType<typeof texOf>; floor: ReturnType<typeof texOf> } = { rock: {}, floor: {} };
  const refresh = () => {
    tex.rock = texOf(lib, look.tex);
    tex.floor = texOf(lib, look.floorTex);
    mat.defines = {
      SEAM: look.seam,
      ...(tex.rock.map ? { ROCK_TEX: 1 } : {}),
      ...(tex.rock.normal ? { ROCK_TEX_N: 1 } : {}),
      ...(tex.rock.rough ? { ROCK_TEX_R: 1 } : {}),
      ...(tex.floor.map ? { FLOOR_TEX: 1 } : {}),
      ...(tex.floor.normal ? { FLOOR_TEX_N: 1 } : {}),
    };
    mat.needsUpdate = true;
  };
  refresh();
  void lib.ready.then(() => {
    const had = !!tex.rock.map;
    const now = texOf(lib, look.tex);
    if (!had && now.map) refresh();
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, {
      uTime: SHARED.uTime,
      uHeadPos: SHARED.uHeadPos,
      uHeadDir: SHARED.uHeadDir,
      uHeadOn: SHARED.uHeadOn,
      uScale: { value: look.scale },
      uFloorScale: { value: 2.6 },
      uFloorY: { value: look.floorY },
      uSparkle: { value: look.sparkle },
      uBakeGain: { value: look.bakeGain },
      uTierC1: { value: TIER_COLOR[1] },
      uTierC2: { value: TIER_COLOR[2] },
      uTierC3: { value: TIER_COLOR[3] },
      uNormalScale: { value: 1.0 },
      uEmergColor: { value: new THREE.Color(1, 0.06, 0.03) },
      uTint: { value: tint },
      uTexTint: { value: texTint },
      uTexGain: { value: look.texGain },
      uFloorTint: { value: floorTint },
      uFloorTexTint: { value: new THREE.Color().setStyle(look.floorTexTint, THREE.SRGBColorSpace) },
      tMap: { value: tex.rock.map ?? null },
      tNormal: { value: tex.rock.normal ?? null },
      tRough: { value: tex.rock.rough ?? null },
      tFloorMap: { value: tex.floor.map ?? null },
      tFloorNormal: { value: tex.floor.normal ?? null },
    });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERT_HEAD}`)
      .replace("#include <worldpos_vertex>", VERT_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAG_HEAD}`)
      .replace("#include <map_fragment>", MAP)
      .replace("#include <roughnessmap_fragment>", ROUGH)
      .replace("#include <metalnessmap_fragment>", METAL)
      .replace("#include <normal_fragment_maps>", NORMAL)
      .replace("#include <lights_fragment_begin>", LIGHTS_BEGIN)
      .replace("#include <lights_fragment_maps>", BAKED)
      .replace("#include <emissivemap_fragment>", SPARK);
  };
  mat.customProgramCacheKey = () => `mine_rock_${look.seam}_${tex.rock.map ? 1 : 0}${tex.rock.normal ? 1 : 0}${tex.floor.map ? 1 : 0}`;
  return { material: mat, uniforms };
}

/** the look of each level's rock */
export const ROCK_LOOKS: RockLook[] = [
  // 0 adit + control room: weathered country rock
  { tint: "#6d665d", texTint: "#d9d3cc", floorTint: "#8d8780", floorTexTint: "#c9c0b6", texGain: 1.0, rough: 0.95, seam: 0, tex: "rock", floorTex: "gravel", scale: 3.1, floorY: 0, sparkle: 0, bakeGain: 1.0 },
  // 1 Shallow Drift: warm brown-ochre schist, thin quartz-gold stringers along the foliation
  { tint: "#8a6a48", texTint: "#e8cf9e", floorTint: "#7a6450", floorTexTint: "#b3a088", texGain: 1.0, rough: 0.93, seam: 1, tex: "rock", floorTex: "gravel", scale: 2.6, floorY: -20, sparkle: 0.7, bakeGain: 1.15 },
  // 2 Quartz Drift: grey slate cut by white quartz veins
  { tint: "#55585c", texTint: "#c4cad2", floorTint: "#5d5f62", floorTexTint: "#8e9196", texGain: 3.6, rough: 0.9, seam: 2, tex: "rock_dark", floorTex: "gravel", scale: 2.4, floorY: -40, sparkle: 1.1, bakeGain: 1.35 },
  // 3 Deep Reef: pale granite with a gold reef band
  { tint: "#9c978e", texTint: "#eef0f4", floorTint: "#9a958e", floorTexTint: "#d6d3ce", texGain: 1.15, rough: 0.9, seam: 3, tex: "rock_pale", floorTex: "gravel", scale: 2.4, floorY: -60, sparkle: 1.6, bakeGain: 1.1 },
  // 4 The Motherlode: the cavern, the richest gold
  { tint: "#6e5a44", texTint: "#b2a494", floorTint: "#7d6c5c", floorTexTint: "#a8988a", texGain: 1.0, rough: 0.92, seam: 4, tex: "rock", floorTex: "gravel", scale: 3.0, floorY: -80, sparkle: 2.4, bakeGain: 2.8 },
];
