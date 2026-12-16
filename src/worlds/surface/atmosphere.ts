// Sky, sun, shadows and aerial perspective for the surface.
//
// Shadows: two directional lights. Light 0 is the sun (warm, full intensity) with a tight shadow box that
// follows the camera (crisp contact shadows). Light 1 has zero intensity and a static shadow map covering the
// whole valley + the first ridge, rendered ONCE (and again when buildings change): long golden-hour shadows of
// terraces, headframes and trees across the valley at no per-frame cost. A small per-material patch (built from
// the stock r186 lights chunk, so nothing else changes) picks the near map inside its box and the far map
// outside. Unpatched materials still get the near shadows. The patch is inert in any scene that doesn't have
// exactly two shadow-casting directional lights (the mine).
//
// Fog: an exponential height fog whose colour comes from the sky's own horizon (sampled per azimuth from the
// HDRI / procedural sky) plus forward scattering toward the sun, so distant ridges dissolve into the sky.
import * as THREE from "three";
import type { MaterialLibrary, Quality } from "../../core/types";
import { DEG, SUN_DEFAULT } from "./layout";
import { Simplex } from "./noise";

export const HORIZON_BINS = 16;

export interface AtmoUniforms {
  uAtmoOn: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunGlow: { value: THREE.Color };
  uHorizon: { value: THREE.Vector3[] };
  /** x density (1/m at y=0), y height falloff (1/m), z max opacity, w start distance (m) */
  uFog: { value: THREE.Vector4 };
}

export function makeAtmoUniforms(): AtmoUniforms {
  return {
    uAtmoOn: { value: 0 },
    uSunDir: { value: new THREE.Vector3(-0.96, 0.19, 0.2).normalize() },
    uSunGlow: { value: new THREE.Color(1.6, 0.9, 0.45) },
    uHorizon: { value: Array.from({ length: HORIZON_BINS }, () => new THREE.Vector3(0.8, 0.75, 0.7)) },
    uFog: { value: new THREE.Vector4(1 / 2300, 1 / 300, 0.82, 90) },
  };
}

/** GLSL: uniforms + surfAerial(color, worldPos). Shared by the terrain, vegetation and patched materials. */
export const AERIAL_GLSL = /* glsl */ `
uniform float uAtmoOn;
uniform vec3 uSunDir;
uniform vec3 uSunGlow;
uniform vec3 uHorizon[ ${HORIZON_BINS} ];
uniform vec4 uFog;
vec3 surfHorizon( vec3 dir ) {
  float u = atan( dir.z, dir.x ) / 6.28318530718 + 0.5;
  float f = u * float( ${HORIZON_BINS} ) - 0.5;
  int i0 = int( floor( f ) );
  float t = f - floor( f );
  int a = i0 < 0 ? ${HORIZON_BINS - 1} : i0;
  int b = i0 + 1 >= ${HORIZON_BINS} ? 0 : i0 + 1;
  return mix( uHorizon[ a ], uHorizon[ b ], t );
}
float surfFogAmount( vec3 worldPos ) {
  vec3 d = worldPos - cameraPosition;
  float dist = length( d );
  float k = uFog.y;
  float h0 = cameraPosition.y;
  float dy = d.y;
  float fh = abs( dy ) > 0.05 ? ( exp( -k * h0 ) - exp( -k * ( h0 + dy ) ) ) / ( k * dy ) : exp( -k * h0 );
  float od = uFog.x * max( dist - uFog.w, 0.0 ) * fh;
  return ( 1.0 - exp( -od ) ) * uFog.z;
}
vec3 surfFogColor( vec3 dir ) {
  vec3 hz = surfHorizon( dir );
  float sd = max( dot( dir, uSunDir ), 0.0 );
  return hz + uSunGlow * ( pow( sd, 6.0 ) * 0.8 + pow( sd, 48.0 ) * 0.6 );
}
vec3 surfAerial( vec3 col, vec3 worldPos ) {
  vec3 d = worldPos - cameraPosition;
  vec3 dir = normalize( d );
  return mix( col, surfFogColor( dir ), surfFogAmount( worldPos ) );
}
`;

// ------------------------------------------------------------------ the material patch

const PATCHED = new WeakSet<THREE.Material>();
let LIGHTS_PATCHED: string | null = null;

function patchedLightsChunk(): string {
  if (LIGHTS_PATCHED) return LIGHTS_PATCHED;
  const src = THREE.ShaderChunk.lights_fragment_begin;
  const startTok = "#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )";
  const s = src.indexOf(startTok);
  const loopEnd = s >= 0 ? src.indexOf("#pragma unroll_loop_end", s) : -1;
  const e = loopEnd >= 0 ? src.indexOf("#endif", loopEnd) : -1;
  if (s < 0 || e < 0) {
    console.warn("[surface] couldn't find the directional light block; far shadows disabled");
    LIGHTS_PATCHED = src;
    return src;
  }
  const stock = src.slice(s, e + "#endif".length);
  const mine = /* glsl */ `
#if defined( RE_Direct ) && defined( USE_SHADOWMAP ) && ( NUM_DIR_LIGHTS == 2 ) && ( NUM_DIR_LIGHT_SHADOWS == 2 )
	{
		DirectionalLight surfSun = directionalLights[ 0 ];
		getDirectionalLightInfo( surfSun, directLight );
		DirectionalLightShadow surfNear = directionalLightShadows[ 0 ];
		DirectionalLightShadow surfFar = directionalLightShadows[ 1 ];
		vec3 surfCN = vDirectionalShadowCoord[ 0 ].xyz / vDirectionalShadowCoord[ 0 ].w;
		vec2 surfEN = min( surfCN.xy, 1.0 - surfCN.xy );
		float surfWN = smoothstep( 0.0, 0.08, min( surfEN.x, surfEN.y ) ) * step( surfCN.z, 1.0 );
		float surfShN = 1.0;
		float surfShF = 1.0;
		if ( receiveShadow ) {
			if ( surfWN > 0.0 ) surfShN = getShadow( directionalShadowMap[ 0 ], surfNear.shadowMapSize, surfNear.shadowIntensity, surfNear.shadowBias, surfNear.shadowRadius, vDirectionalShadowCoord[ 0 ] );
			surfShF = getShadow( directionalShadowMap[ 1 ], surfFar.shadowMapSize, surfFar.shadowIntensity, surfFar.shadowBias, surfFar.shadowRadius, vDirectionalShadowCoord[ 1 ] );
		}
		// near map: crisp local casters; far map: everything (ridges, terraces) — a point is lit only if both agree
		directLight.color *= mix( surfShF, min( surfShN, surfShF ), surfWN );
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
#else
${stock}
#endif`;
  LIGHTS_PATCHED = src.slice(0, s) + mine + src.slice(e + "#endif".length);
  return LIGHTS_PATCHED;
}

const FOG_PATCH = /* glsl */ `
#ifdef USE_FOG
	if ( uAtmoOn > 0.5 ) {
		vec3 surfWP = cameraPosition + transpose( mat3( viewMatrix ) ) * ( - vViewPosition );
		gl_FragColor.rgb = surfAerial( gl_FragColor.rgb, surfWP );
	} else {
		${THREE.ShaderChunk.fog_fragment}
	}
#endif`;

/**
 * The shader edits behind patchMaterial, for materials that build their own onBeforeCompile (terrain,
 * vegetation): far-shadow selection, the aerial GLSL, and (optionally) the stock fog swapped for aerial fog.
 */
export function applySurfacePatch(shader: THREE.WebGLProgramParametersWithUniforms, u: AtmoUniforms, opts: { fog: boolean }) {
  shader.uniforms.uAtmoOn = u.uAtmoOn;
  shader.uniforms.uSunDir = u.uSunDir;
  shader.uniforms.uSunGlow = u.uSunGlow;
  shader.uniforms.uHorizon = u.uHorizon;
  shader.uniforms.uFog = u.uFog;
  let fs = shader.fragmentShader;
  fs = fs.replace("#include <lights_fragment_begin>", patchedLightsChunk());
  if (fs.includes("#include <fog_pars_fragment>")) fs = fs.replace("#include <fog_pars_fragment>", `#include <fog_pars_fragment>\n${AERIAL_GLSL}`);
  else fs = AERIAL_GLSL + fs;
  if (opts.fog) fs = fs.replace("#include <fog_fragment>", FOG_PATCH);
  shader.fragmentShader = fs;
}

/** mark a material as already carrying the surface patch (it calls applySurfacePatch itself) */
export function markPatched(m: THREE.Material) {
  PATCHED.add(m);
}

/**
 * Patch a lit material for the surface (far shadows + aerial fog). Idempotent; chains any existing
 * onBeforeCompile. Library materials are shared with the mine: both parts are inert there.
 */
export function patchMaterial(m: THREE.Material, u: AtmoUniforms) {
  if (PATCHED.has(m)) return;
  const any = m as THREE.Material & { isMeshStandardMaterial?: boolean; isMeshLambertMaterial?: boolean; isMeshPhongMaterial?: boolean; isMeshToonMaterial?: boolean };
  if (!(any.isMeshStandardMaterial || any.isMeshLambertMaterial || any.isMeshPhongMaterial || any.isMeshToonMaterial)) return;
  if (m.userData?.noSurfacePatch) return;
  PATCHED.add(m);
  const baseKey = m.customProgramCacheKey();
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    applySurfacePatch(shader, u, { fog: true });
  };
  m.customProgramCacheKey = () => `${baseKey}|surf2`;
  m.needsUpdate = true;
}

export function patchTree(root: THREE.Object3D, u: AtmoUniforms) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) mesh.material.forEach((m) => patchMaterial(m, u));
    else if (mesh.material) patchMaterial(mesh.material, u);
  });
}

// ------------------------------------------------------------------ sky

export interface SkySetup {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  /** DirectionalLight intensity that matches environmentIntensity = 1 */
  sunIntensity: number;
  background: THREE.Texture;
  environment: THREE.Texture;
  /** linear radiance at ~1.5° above the horizon, per azimuth bin */
  horizon: THREE.Vector3[];
  procedural: boolean;
  rotationY: number;
}

/** Golden-hour sky as a float equirect texture: gradient, Mie glow around a low sun, sun disc, wispy cirrus. */
function proceduralSky(sun: THREE.Vector3, w = 1024, h = 512): { tex: THREE.DataTexture; data: Float32Array } {
  const data = new Float32Array(w * h * 4);
  const n = new Simplex(9);
  const zen = new THREE.Color(0.075, 0.16, 0.38);
  const midSky = new THREE.Color(0.28, 0.42, 0.66);
  const hzCool = new THREE.Color(0.86, 0.82, 0.8);
  const hzWarm = new THREE.Color(1.9, 1.08, 0.52);
  const below = new THREE.Color(0.32, 0.27, 0.23);
  const sunCol = new THREE.Color(1.0, 0.72, 0.42);
  const d = new THREE.Vector3();
  const c = new THREE.Color();
  const tmp = new THREE.Color();
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    const el = (v - 0.5) * Math.PI;
    const ce = Math.cos(el), se = Math.sin(el);
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const az = (u - 0.5) * Math.PI * 2;
      d.set(Math.cos(az) * ce, se, Math.sin(az) * ce);
      const cosg = d.dot(sun);
      const toward = Math.max(0, cosg);
      // azimuthal warmth: the horizon glows in the sun's half of the sky
      const azDot = (Math.cos(az) * sun.x + Math.sin(az) * sun.z) / Math.max(1e-4, Math.hypot(sun.x, sun.z));
      const warm = Math.pow(Math.max(0, azDot * 0.5 + 0.5), 2.2);
      const hz = tmp.copy(hzCool).lerp(hzWarm, warm);
      if (se >= 0) {
        const t1 = Math.pow(Math.min(1, se / 0.32), 0.62);
        c.copy(hz).lerp(midSky, t1);
        c.lerp(zen, Math.pow(Math.max(0, (se - 0.25) / 0.75), 0.8));
        // horizon haze band
        const band = Math.exp(-se * 16);
        c.lerp(hz, band * 0.65);
        // Mie forward scattering
        c.r += sunCol.r * (Math.pow(toward, 9) * 1.2 + Math.pow(toward, 80) * 5);
        c.g += sunCol.g * (Math.pow(toward, 9) * 1.2 + Math.pow(toward, 80) * 5);
        c.b += sunCol.b * (Math.pow(toward, 9) * 1.2 + Math.pow(toward, 80) * 5);
        // cirrus: streaks stretched across the sky, lit gold toward the sun
        const px = (d.x / (se + 0.12)) * 1.6, pz = (d.z / (se + 0.12)) * 1.6;
        const sx = px * 0.55 + pz * 0.25, sz = pz * 2.4 - px * 0.6;
        let cl = n.fbm(sx * 0.9, sz * 0.9, 5) * 0.75 + n.fbm(sx * 3.1 + 5, sz * 2.6, 3) * 0.35;
        cl = Math.max(0, cl - 0.18) * 1.6 * Math.min(1, se * 6) * (1 - Math.min(1, se * 1.1));
        if (cl > 0) {
          const lit = 0.55 + 1.9 * Math.pow(toward, 3) + 0.5 * warm;
          c.r = c.r * (1 - cl * 0.7) + cl * 0.95 * lit * 1.0;
          c.g = c.g * (1 - cl * 0.7) + cl * 0.95 * lit * 0.78;
          c.b = c.b * (1 - cl * 0.7) + cl * 0.95 * lit * 0.62;
        }
        // the disc itself
        if (cosg > Math.cos(0.32 * DEG)) {
          c.r += 900 * sunCol.r;
          c.g += 900 * sunCol.g;
          c.b += 900 * sunCol.b;
        }
      } else {
        // below the horizon: dim warm haze (hidden by mountains anyway; it lights the IBL from below)
        c.copy(hz).lerp(below, Math.min(1, -se * 8));
      }
      const i = (y * w + x) * 4;
      data[i] = c.r;
      data[i + 1] = c.g;
      data[i + 2] = c.b;
      data[i + 3] = 1;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return { tex, data };
}

/** read float RGB out of an equirect DataTexture (Float32 / half float), or null */
function readEquirect(tex: THREE.Texture): { w: number; h: number; get: (u: number, v: number) => [number, number, number] } | null {
  const img = tex.image as { data?: ArrayLike<number>; width?: number; height?: number } | undefined;
  if (!img?.data || !img.width || !img.height) return null;
  const { data, width: w, height: h } = img as { data: ArrayLike<number>; width: number; height: number };
  const ch = Math.round(data.length / (w * h));
  if (ch < 3) return null;
  const half = tex.type === THREE.HalfFloatType;
  const f = half ? (i: number) => THREE.DataUtils.fromHalfFloat(data[i]) : (i: number) => data[i];
  // DataTextures from HDR/EXR loaders store row 0 at the top when flipY = true
  const flip = tex.flipY;
  return {
    w,
    h,
    get(u, v) {
      const x = Math.min(w - 1, Math.max(0, Math.floor(u * w)));
      const yy = Math.min(h - 1, Math.max(0, Math.floor(v * h)));
      const y = flip ? h - 1 - yy : yy;
      const i = (y * w + x) * ch;
      return [f(i), f(i + 1), f(i + 2)];
    },
  };
}

function horizonFrom(get: (u: number, v: number) => [number, number, number], rotY: number): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let b = 0; b < HORIZON_BINS; b++) {
    const acc = new THREE.Vector3();
    let n = 0;
    for (let s = 0; s < 8; s++) {
      // world azimuth of this sample → texture azimuth
      const azW = ((b + (s + 0.5) / 8) / HORIZON_BINS - 0.5) * Math.PI * 2;
      const azT = azW + rotY;
      let u = azT / (Math.PI * 2) + 0.5;
      u -= Math.floor(u);
      for (const elDeg of [1, 2.5, 4]) {
        const v = 0.5 + elDeg / 180;
        const [r, g, bb] = get(u, v);
        acc.x += Math.min(r, 8);
        acc.y += Math.min(g, 8);
        acc.z += Math.min(bb, 8);
        n++;
      }
    }
    out.push(acc.divideScalar(n));
  }
  return out;
}

/** the library's sky facts (src/core/materials.ts SKY_INFO), if the library is present */
interface LibSky {
  sun: { direction: [number, number, number]; elevationDeg: number; azimuthDeg: number; color: string; intensity: number };
  horizonSun: string;
  horizonAway: string;
  zenith: string;
}

async function librarySky(): Promise<LibSky | null> {
  try {
    const mods = import.meta.glob("../../core/materials.ts");
    const load = mods["../../core/materials.ts"];
    if (!load) return null;
    const m = (await load()) as { SKY_INFO?: LibSky };
    return m.SKY_INFO ?? null;
  } catch {
    return null;
  }
}

/**
 * Radiance along the horizon (1–4.5° up) per azimuth bin, read back from the GPU: works for equirect and cube
 * backgrounds alike (the library's 4K sky is a cube render target). `rotY` = scene.backgroundRotation.y.
 */
function sampleHorizonGPU(renderer: THREE.WebGLRenderer, tex: THREE.Texture, rotY: number): THREE.Vector3[] | null {
  try {
    const W = HORIZON_BINS * 4, H = 3;
    const cube = (tex as THREE.CubeTexture).isCubeTexture === true;
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, rotY: { value: rotY } },
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }",
      fragmentShader: /* glsl */ `
        ${cube ? "uniform samplerCube map;" : "uniform sampler2D map;"}
        uniform float rotY;
        varying vec2 vUv;
        void main() {
          float az = ( vUv.x - 0.5 ) * 6.28318530718 + rotY;
          float el = radians( mix( 1.0, 4.5, vUv.y ) );
          vec3 d = vec3( cos( az ) * cos( el ), sin( el ), sin( az ) * cos( el ) );
          ${cube ? "vec3 c = textureCube( map, d ).rgb;" : "vec2 uv = vec2( atan( d.z, d.x ) / 6.28318530718 + 0.5, asin( clamp( d.y, -1.0, 1.0 ) ) / 3.14159265359 + 0.5 ); vec3 c = texture2D( map, uv ).rgb;"}
          gl_FragColor = vec4( min( c, vec3( 12.0 ) ), 1.0 );
        }`,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    quad.frustumCulled = false;
    const sc = new THREE.Scene();
    sc.add(quad);
    const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, depthBuffer: false });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    renderer.render(sc, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
    const px = new Float32Array(W * H * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, W, H, px);
    renderer.setRenderTarget(prev);
    rt.dispose();
    mat.dispose();
    quad.geometry.dispose();
    const out: THREE.Vector3[] = [];
    for (let b = 0; b < HORIZON_BINS; b++) {
      const acc = new THREE.Vector3();
      for (let y = 0; y < H; y++) for (let k = 0; k < 4; k++) {
        const i = (y * W + b * 4 + k) * 4;
        acc.x += px[i];
        acc.y += px[i + 1];
        acc.z += px[i + 2];
      }
      out.push(acc.divideScalar(H * 4));
    }
    if (out.every((v) => v.lengthSq() < 1e-8) || out.some((v) => !Number.isFinite(v.x))) return null;
    return out;
  } catch (e) {
    console.warn("[surface] horizon readback failed", e);
    return null;
  }
}

/**
 * Load the sky. With the real HDRI: take its sun (library SKY_INFO, else the brightest texel), rotate the HDRI so
 * the sun sets over the railway pass (SUN_DEFAULT azimuth), keep its elevation. Without it: a procedural sky.
 */
export async function setupSky(renderer: THREE.WebGLRenderer, materials: MaterialLibrary): Promise<SkySetup> {
  let lib: { background: THREE.Texture; environment: THREE.Texture } | null = null;
  try {
    lib = await materials.sky();
  } catch (e) {
    console.warn("[surface] sky() failed, using the procedural sky", e);
  }
  const bg = lib?.background as (THREE.Texture & { isDataTexture?: boolean }) | undefined;
  const bgImg = bg?.image as { width?: number } | undefined;
  const isFallback = !lib || !bg || (bg.isDataTexture === true && (bgImg?.width ?? 0) <= 8);
  const wantAz = SUN_DEFAULT.azimuth;
  const info = await librarySky();
  if (!isFallback && lib) {
    let texSun: THREE.Vector3 | null = info ? new THREE.Vector3(...info.sun.direction).normalize() : null;
    const reader = readEquirect(lib.background);
    if (!texSun && reader) {
      let best = -1, bu = 0.5, bv = 0.6;
      const W = Math.min(reader.w, 1024), H = Math.min(reader.h, 512);
      for (let y = Math.floor(H / 2); y < H; y++) {
        for (let x = 0; x < W; x++) {
          const u = (x + 0.5) / W, v = (y + 0.5) / H;
          const [r, g, b] = reader.get(u, v);
          const l = r * 0.2126 + g * 0.7152 + b * 0.0722;
          if (l > best) {
            best = l;
            bu = u;
            bv = v;
          }
        }
      }
      const az = (bu - 0.5) * Math.PI * 2, el = (bv - 0.5) * Math.PI;
      texSun = new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    }
    const s = texSun ?? new THREE.Vector3(Math.cos(wantAz), Math.sin(SUN_DEFAULT.elevation), Math.sin(wantAz)).normalize();
    const texAz = Math.atan2(s.z, s.x);
    const elevation = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(s.y, -1, 1)), 3 * DEG, 40 * DEG);
    // texture azimuth = world azimuth + rotY (three rotates the lookup by R^T), so this puts the sun at wantAz
    const rotY = texAz - wantAz;
    const sunDir = new THREE.Vector3(Math.cos(wantAz) * Math.cos(elevation), Math.sin(elevation), Math.sin(wantAz) * Math.cos(elevation));
    const horizon = sampleHorizonGPU(renderer, lib.background, rotY) ?? (reader ? horizonFrom(reader.get, rotY) : defaultHorizon(sunDir, info));
    const sunColor = info ? new THREE.Color(info.sun.color) : new THREE.Color(1, 0.8, 0.58);
    return { sunDir, sunColor, sunIntensity: info?.sun.intensity ?? 5, background: lib.background, environment: lib.environment, horizon, procedural: false, rotationY: rotY };
  }
  // no HDRI yet: a procedural sky with the same sun height as the real one (when the library says)
  const elev = info ? THREE.MathUtils.clamp(info.sun.elevationDeg, 3, 40) * DEG : SUN_DEFAULT.elevation;
  const sunDir = new THREE.Vector3(Math.cos(wantAz) * Math.cos(elev), Math.sin(elev), Math.sin(wantAz) * Math.cos(elev));
  const { tex, data } = proceduralSky(sunDir);
  const W = tex.image.width, H = tex.image.height;
  const get = (u: number, v: number): [number, number, number] => {
    const x = Math.min(W - 1, Math.max(0, Math.floor(u * W)));
    const y = Math.min(H - 1, Math.max(0, Math.floor(v * H)));
    const i = (y * W + x) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const pmrem = new THREE.PMREMGenerator(renderer);
  // the environment without the blinding disc (the sun light does that job)
  const envData = new Float32Array(data);
  for (let i = 0; i < envData.length; i += 4) {
    if (envData[i] > 40) {
      envData[i] = Math.min(envData[i], 40);
      envData[i + 1] = Math.min(envData[i + 1], 30);
      envData[i + 2] = Math.min(envData[i + 2], 20);
    }
  }
  const envTex = new THREE.DataTexture(envData, W, H, THREE.RGBAFormat, THREE.FloatType);
  envTex.mapping = THREE.EquirectangularReflectionMapping;
  envTex.colorSpace = THREE.LinearSRGBColorSpace;
  envTex.needsUpdate = true;
  const environment = pmrem.fromEquirectangular(envTex).texture;
  pmrem.dispose();
  envTex.dispose();
  return {
    sunDir,
    sunColor: info ? new THREE.Color(info.sun.color) : new THREE.Color(1.0, 0.7, 0.44),
    sunIntensity: info?.sun.intensity ?? 3.6,
    background: tex,
    environment,
    horizon: horizonFrom(get, 0),
    procedural: true,
    rotationY: 0,
  };
}

function defaultHorizon(sun: THREE.Vector3, info: LibSky | null): THREE.Vector3[] {
  const toward = info ? new THREE.Color(info.horizonSun) : new THREE.Color(1.6, 1.1, 0.7);
  const away = info ? new THREE.Color(info.horizonAway) : new THREE.Color(0.7, 0.75, 0.82);
  const out: THREE.Vector3[] = [];
  for (let b = 0; b < HORIZON_BINS; b++) {
    const az = ((b + 0.5) / HORIZON_BINS - 0.5) * Math.PI * 2;
    const w = Math.pow(Math.max(0, (Math.cos(az) * sun.x + Math.sin(az) * sun.z) * 0.5 + 0.5), 2);
    const c = away.clone().lerp(toward, w);
    out.push(new THREE.Vector3(c.r, c.g, c.b));
  }
  return out;
}

// ------------------------------------------------------------------ sky dome

/**
 * The sky drawn by us instead of scene.background: the same HDRI (cube or equirect, same rotation), but with
 * the sun disc clamped. The library decodes the background unclamped, so the disc is thousands of times
 * brighter than the scene and bloom smeared it across the whole screen whenever you faced west. Clamped, the
 * sun stays a visible, soft-edged disc with a warm halo and no glare wash.
 */
export function createSkyDome(sky: SkySetup, opts: { clamp: number; radius?: number }): THREE.Mesh {
  const cube = (sky.background as THREE.CubeTexture).isCubeTexture === true;
  const mat = new THREE.ShaderMaterial({
    name: "surface_sky",
    uniforms: {
      map: { value: sky.background },
      rotY: { value: sky.rotationY },
      clampMax: { value: opts.clamp },
      sunDir: { value: sky.sunDir.clone().normalize() },
      sunCol: { value: sky.sunColor.clone() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize( ( modelMatrix * vec4( position, 1.0 ) ).xyz - cameraPosition );
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4( position, 1.0 );
        gl_Position.z = gl_Position.w * 0.99999;
      }`,
    fragmentShader: /* glsl */ `
      ${cube ? "uniform samplerCube map;" : "uniform sampler2D map;"}
      uniform float rotY;
      uniform float clampMax;
      uniform vec3 sunDir;
      uniform vec3 sunCol;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize( vDir );
        float c = cos( rotY ), s = sin( rotY );
        vec3 t = vec3( d.x * c - d.z * s, d.y, d.x * s + d.z * c );
        ${cube ? "vec3 col = textureCube( map, t ).rgb;" : "vec2 uv = vec2( atan( t.z, t.x ) / 6.28318530718 + 0.5, asin( clamp( t.y, -1.0, 1.0 ) ) / 3.14159265359 + 0.5 ); vec3 col = texture2D( map, uv ).rgb;"}
        // tame the disc + its hot core; keep a soft halo so the sun still reads
        float l = max( max( col.r, col.g ), col.b );
        col *= min( 1.0, clampMax / max( l, 1e-4 ) );
        float sd = max( dot( d, sunDir ), 0.0 );
        col += sunCol * ( pow( sd, 900.0 ) * clampMax * 0.6 + pow( sd, 40.0 ) * 0.25 );
        gl_FragColor = vec4( col, 1.0 );
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(opts.radius ?? 3000, 64, 32), mat);
  mesh.name = "sky_dome";
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.onBeforeRender = (_r, _s, cam) => {
    mesh.position.copy(cam.position);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// ------------------------------------------------------------------ sun + shadows

/** objects that also cast into the crisp per-frame near shadow map (everything else casts into the far map only) */
export const NEAR_SHADOW_LAYER = 3;

/** let everything that casts shadows under `root` cast into the near map too, except what `skip` rejects */
export function nearCasters(root: THREE.Object3D, skip: (o: THREE.Object3D) => boolean = () => false) {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o.castShadow && !skip(o)) o.layers.enable(NEAR_SHADOW_LAYER);
  });
}

export interface SunRig {
  sun: THREE.DirectionalLight;
  far: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** re-render the static valley shadow map (after buildings change) */
  refreshFar(): void;
  update(camera: THREE.Camera): void;
}

export function createSunRig(scene: THREE.Scene, sky: SkySetup, quality: Quality): SunRig {
  const dir = sky.sunDir.clone().normalize();
  const sun = new THREE.DirectionalLight(sky.sunColor, sky.sunIntensity);
  sun.name = "sun";
  const far = new THREE.DirectionalLight(0xffffff, 0);
  far.name = "sun_far_shadow";
  const hemi = new THREE.HemisphereLight(0xa8bcd8, 0x705a42, 0.75);
  scene.add(sun, sun.target, far, far.target, hemi);

  const nearSize = quality.level === "low" ? 1024 : quality.level === "medium" ? 2048 : quality.shadowMapSize >= 4096 ? 4096 : 2048;
  const nearHalf = quality.level === "ultra" ? 50 : 40;
  // the near (per-frame) map only renders objects on NEAR_SHADOW_LAYER; the static far map renders layer 0
  sun.shadow.camera.layers.set(NEAR_SHADOW_LAYER);
  sun.castShadow = quality.shadows;
  sun.shadow.mapSize.set(nearSize, nearSize);
  const nc = sun.shadow.camera;
  nc.left = -nearHalf;
  nc.right = nearHalf;
  nc.top = nearHalf;
  nc.bottom = -nearHalf;
  nc.near = 1;
  nc.far = 250;
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 2.5;
  // almost everything is static: re-render the near map only when the box has to move (or once a second
  // for the turning sheaves / windmill / waving flag)
  sun.shadow.autoUpdate = false;
  sun.shadow.needsUpdate = true;

  // static far map: the valley + first ridge, seen from the sun
  const farSize = quality.level === "low" ? 2048 : 4096;
  far.castShadow = quality.shadows;
  far.shadow.mapSize.set(farSize, farSize);
  far.shadow.autoUpdate = false;
  far.shadow.needsUpdate = true;
  far.shadow.bias = -0.0005;
  far.shadow.normalBias = 0.22;
  far.shadow.radius = 3;
  far.target.position.set(0, 20, 0);
  far.position.copy(far.target.position).addScaledVector(dir, 1400);
  // fit the ortho box to the valley's bounding cylinder in light space
  const fc = far.shadow.camera;
  far.updateMatrixWorld();
  far.target.updateMatrixWorld();
  const look = new THREE.Matrix4().lookAt(far.position, far.target.position, new THREE.Vector3(0, 1, 0));
  const inv = look.clone().invert();
  const pts: THREE.Vector3[] = [];
  const R = quality.level === "low" ? 320 : 600;
  for (let k = 0; k < 32; k++) {
    const a = (k / 32) * Math.PI * 2;
    for (const y of [-5, 120, 380]) pts.push(new THREE.Vector3(Math.cos(a) * R, y, Math.sin(a) * R));
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of pts) {
    const q = p.clone().sub(far.position).applyMatrix4(inv);
    minX = Math.min(minX, q.x);
    maxX = Math.max(maxX, q.x);
    minY = Math.min(minY, q.y);
    maxY = Math.max(maxY, q.y);
    minZ = Math.min(minZ, -q.z);
    maxZ = Math.max(maxZ, -q.z);
  }
  fc.left = minX;
  fc.right = maxX;
  fc.bottom = minY;
  fc.top = maxY;
  fc.near = Math.max(1, minZ - 900); // casters toward the sun (the ridge over the pass)
  fc.far = maxZ + 50;
  fc.updateProjectionMatrix();

  const tmp = new THREE.Vector3();
  const lightSpace = new THREE.Matrix4();
  const lightSpaceInv = new THREE.Matrix4();
  const up = new THREE.Vector3(0, 1, 0);
  const lastCenter = new THREE.Vector3(1e9, 0, 0);
  let sinceUpdate = 0;
  let lastT = performance.now();
  return {
    sun,
    far,
    hemi,
    refreshFar() {
      far.shadow.needsUpdate = true;
    },
    update(camera) {
      const now = performance.now();
      sinceUpdate += (now - lastT) / 1000;
      lastT = now;
      // centre the near box on the eye (so turning the head never forces a re-render), texel-snapped
      tmp.setFromMatrixPosition(camera.matrixWorld);
      if (tmp.distanceToSquared(lastCenter) < 4 && sinceUpdate < 1) return;
      lastCenter.copy(tmp);
      sinceUpdate = 0;
      sun.shadow.needsUpdate = true;
      lightSpace.lookAt(new THREE.Vector3(0, 0, 0), dir.clone().negate(), up);
      lightSpaceInv.copy(lightSpace).invert();
      const ls = tmp.clone().applyMatrix4(lightSpaceInv);
      const texel = (nearHalf * 2) / nearSize;
      ls.x = Math.round(ls.x / texel) * texel;
      ls.y = Math.round(ls.y / texel) * texel;
      ls.applyMatrix4(lightSpace);
      sun.target.position.copy(ls);
      sun.position.copy(ls).addScaledVector(dir, 120);
      sun.target.updateMatrixWorld();
      sun.updateMatrixWorld();
    },
  };
}
