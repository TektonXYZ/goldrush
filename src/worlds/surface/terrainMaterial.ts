// The terrain splat shader: a MeshStandardMaterial whose albedo / roughness / normal come from per-vertex
// surface masks (roads, gravel, creek, scree, cut walls, forest density, AO) blended with slope-driven grass vs
// rock. Detail comes from a tiling noise texture sampled at several scales (never the same scale twice, so no
// visible tiling), macro tint variation over hundreds of metres, rock strata on cut walls, and derivative bump
// mapping in true metres. When the photoscanned texture sets exist (public/textures/manifest.json) they're
// packed into texture arrays and blended with the same weights (see TEXTURED below).
import * as THREE from "three";
import { AERIAL_GLSL, applySurfacePatch, markPatched, type AtmoUniforms } from "./atmosphere";
import { mulberry32 } from "./noise";

/** tiling 256² RGBA noise: R,G = fbm (two seeds), B = cellular (pebbles), A = fine noise */
export function makeNoiseTexture(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const rnd = mulberry32(4242);
  const lattice = (P: number) => {
    const L = new Float32Array(P * P);
    for (let i = 0; i < L.length; i++) L[i] = rnd();
    return L;
  };
  const q = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const vnoise = (L: Float32Array, P: number, u: number, v: number) => {
    const x = u * P, y = v * P;
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = q(x - ix), fy = q(y - iy);
    const x0 = ((ix % P) + P) % P, y0 = ((iy % P) + P) % P, x1 = (x0 + 1) % P, y1 = (y0 + 1) % P;
    const a = L[y0 * P + x0], b = L[y0 * P + x1], c = L[y1 * P + x0], d = L[y1 * P + x1];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  const octs = (base: number, n: number) => Array.from({ length: n }, (_, i) => ({ P: base << i, L: lattice(base << i) }));
  const fa = octs(4, 6), fb = octs(5, 6), ff = octs(32, 3);
  const fbm = (o: { P: number; L: Float32Array }[], u: number, v: number) => {
    let s = 0, a = 1, n = 0;
    for (const { P, L } of o) {
      s += vnoise(L, P, u, v) * a;
      n += a;
      a *= 0.5;
    }
    return s / n;
  };
  // cellular: 16×16 cells, one jittered point each
  const C = 16;
  const pts = new Float32Array(C * C * 2);
  for (let i = 0; i < C * C; i++) {
    pts[i * 2] = rnd();
    pts[i * 2 + 1] = rnd();
  }
  const cell = (u: number, v: number) => {
    const x = u * C, y = v * C;
    const ix = Math.floor(x), iy = Math.floor(y);
    let d1 = 9, d2 = 9;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx, cy = iy + dy;
        const wx = ((cx % C) + C) % C, wy = ((cy % C) + C) % C;
        const px = cx + pts[(wy * C + wx) * 2], py = cy + pts[(wy * C + wx) * 2 + 1];
        const d = Math.hypot(px - x, py - y);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) d2 = d;
      }
    }
    return Math.min(1, (d2 - d1) * 1.6); // 0 at cell borders (cracks between pebbles)
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const i = (y * size + x) * 4;
      const a = fbm(fa, u, v), b = fbm(fb, u + 0.31, v + 0.17), c = cell(u, v), f = fbm(ff, u, v);
      data[i] = Math.round(THREE.MathUtils.clamp((a - 0.5) * 1.9 + 0.5, 0, 1) * 255);
      data[i + 1] = Math.round(THREE.MathUtils.clamp((b - 0.5) * 1.9 + 0.5, 0, 1) * 255);
      data[i + 2] = Math.round(c * 255);
      data[i + 3] = Math.round(THREE.MathUtils.clamp((f - 0.5) * 2.2 + 0.5, 0, 1) * 255);
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

const VERT_PARS = /* glsl */ `
attribute vec4 aSplat;
attribute vec4 aMisc;
varying vec4 vSplat;
varying vec4 vMisc;
varying vec3 vWPos;
varying vec3 vWNrm;
`;

const VERT_MAIN = /* glsl */ `
vSplat = aSplat;
vMisc = aMisc;
vWPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vWNrm = normalize( mat3( modelMatrix ) * objectNormal );
`;

const FRAG_PARS = /* glsl */ `
varying vec4 vSplat;
varying vec4 vMisc;
varying vec3 vWPos;
varying vec3 vWNrm;
uniform sampler2D uNoise;
uniform float uTime;
#ifdef SURF_TEX
uniform sampler2D tGA;
uniform sampler2D tGN;
uniform sampler2D tRA;
uniform sampler2D tRN;
uniform sampler2D tFA;
uniform sampler2D tCA;
uniform sampler2D tCN;
uniform sampler2D tCO;
uniform sampler2D tVA;
uniform sampler2D tVN;
uniform float tGK;
uniform float tRK;
uniform float tFK;
uniform float tCK;
uniform float tVK;
vec3 surfWorldN;
// top projection: tangent normal (0..1 encoded) → world, whiteout-style around the geometric normal
vec3 topN( vec3 tn, vec3 n ) { tn = tn * 2.0 - 1.0; return normalize( vec3( tn.x + n.x, abs( tn.z ) * n.y, tn.y + n.z ) ); }
#endif
float surfRough;
float surfAO;
float surfH;
float surfWet;
vec4 nz( vec2 p, float scale, vec2 off ) { return texture2D( uNoise, p / scale + off ); }
// rotate a 2D coordinate to break alignment between scales
vec2 rot( vec2 p, float a ) { float c = cos( a ), s = sin( a ); return vec2( c * p.x - s * p.y, s * p.x + c * p.y ); }
vec3 surfBump( vec3 surfPos, vec3 n, float h ) {
  vec3 dpdx = dFdx( surfPos );
  vec3 dpdy = dFdy( surfPos );
  vec3 r1 = cross( dpdy, n );
  vec3 r2 = cross( n, dpdx );
  float det = dot( dpdx, r1 );
  vec3 grad = sign( det ) * ( dFdx( h ) * r1 + dFdy( h ) * r2 );
  return normalize( abs( det ) * n - grad );
}
`;

/** the splat: writes diffuseColor.rgb, surfRough, surfAO, surfH */
const FRAG_SPLAT = /* glsl */ `
{
  vec3 wn = normalize( vWNrm );
  float slopeY = wn.y;
  vec2 p = vWPos.xz;
  float dist = length( vWPos - cameraPosition );
  float near = 1.0 - smoothstep( 40.0, 160.0, dist );   // fine detail fades out with distance
  float mid = 1.0 - smoothstep( 160.0, 700.0, dist );

  vec4 nM = nz( p, 610.0, vec2( 0.13, 0.71 ) );          // macro tint (hundreds of metres)
  vec4 nA = nz( rot( p, 0.6 ), 83.0, vec2( 0.37, 0.11 ) );
  vec4 nB = nz( rot( p, 1.7 ), 17.0, vec2( 0.59, 0.83 ) );
  vec4 nC = nz( rot( p, 2.9 ), 3.7, vec2( 0.21, 0.47 ) );
  vec4 nD = nz( rot( p, 4.1 ), 0.83, vec2( 0.77, 0.29 ) );

  float road = vSplat.x;
  float gravel = vSplat.y;
  float wet = vSplat.z;
  float scree = vSplat.w;
  float ao = vMisc.x;
  float forest = vMisc.y;
  float wallM = vMisc.z;

  // ---- rock: steep slopes and cut walls, with a noisy edge
  float edge = ( nB.r - 0.5 ) * 0.22 + ( nC.g - 0.5 ) * 0.08 * near;
  float mtn = smoothstep( 225.0, 300.0, length( vWPos.xz ) );
  // outcrop bands: harder strata break through the mountainsides every few tens of metres
  float strataBand = smoothstep( 0.62, 0.9, sin( vWPos.y * 0.07 + nA.r * 9.0 + nB.g * 2.5 + nM.g * 7.0 ) * 0.5 + 0.5 ) * smoothstep( 0.9, 0.78, slopeY ) * mtn * smoothstep( 0.35, 0.65, nA.b );
  float rock = smoothstep( 0.80 + 0.08 * mtn, 0.64 + 0.1 * mtn, slopeY + edge - mtn * smoothstep( 120.0, 320.0, vWPos.y ) * 0.06 );
  rock = max( rock, strataBand * 0.6 );
  rock = max( rock, wallM * smoothstep( 0.95, 0.72, slopeY + edge * 0.5 ) );
  rock = clamp( rock - road * 0.9, 0.0, 1.0 );

  // ---- grass: lush green ↔ golden dry, patchy at several scales
  float creekNear = 1.0 - smoothstep( 0.4, 2.5, vMisc.w * 10.0 / 4.0 );
  float dry = clamp( 0.36 + ( nM.r - 0.5 ) * 1.4 + ( nA.g - 0.5 ) * 0.6 + ( vWPos.y - 30.0 ) * 0.003 - creekNear * 0.4, 0.0, 1.0 );
  vec3 gLush = vec3( 0.062, 0.098, 0.03 );
  vec3 gMid = vec3( 0.14, 0.15, 0.058 );
  vec3 gDry = vec3( 0.30, 0.245, 0.11 );
  vec3 grass = mix( mix( gLush, gMid, smoothstep( 0.0, 0.5, dry ) ), gDry, smoothstep( 0.5, 1.0, dry ) );
  grass *= 0.78 + 0.42 * nB.g;
  grass *= mix( 1.0, 0.72 + 0.56 * nC.r, near );
  grass = mix( grass, grass * vec3( 1.1, 1.0, 0.75 ), smoothstep( 0.62, 0.9, nA.r ) * 0.6 );   // sun-bleached clumps
  float grassH = ( nC.r * 0.06 + nD.a * 0.025 * near );

  // ---- forest floor: needles + duff
  vec3 duff = mix( vec3( 0.10, 0.072, 0.045 ), vec3( 0.17, 0.13, 0.075 ), nB.r ) * ( 0.8 + 0.4 * nC.g );

  // ---- packed dirt (roads, pads, town)
  vec3 dirt = mix( vec3( 0.30, 0.225, 0.15 ), vec3( 0.40, 0.32, 0.22 ), nA.r ) * ( 0.85 + 0.3 * nB.g );
  float pebble = smoothstep( 0.6, 0.9, nD.b ) * smoothstep( 0.3, 0.8, nB.r );
  dirt = mix( dirt, vec3( 0.42, 0.39, 0.34 ), pebble * 0.55 * near );
  dirt *= mix( 1.0, 0.85 + 0.3 * nD.a, near );
  float dirtH = pebble * 0.03 + nC.r * 0.02;

  // ---- gravel / ballast
  float g1 = nz( rot( p, 0.9 ), 0.37, vec2( 0.3, 0.6 ) ).b;
  vec3 grav = mix( vec3( 0.25, 0.235, 0.215 ), vec3( 0.46, 0.43, 0.39 ), g1 ) * ( 0.85 + 0.3 * nC.a );
  float gravH = g1 * 0.045;

  // ---- rock: strata on the cut walls, triplanar-ish detail on any slope
  vec3 an = abs( wn );
  vec2 pr = an.x > an.z ? vWPos.zy : vWPos.xy;
  vec4 r1 = nz( pr, 6.3, vec2( 0.1, 0.4 ) );
  vec4 r2 = nz( pr, 1.7, vec2( 0.6, 0.2 ) );
  float strata = sin( vWPos.y * 2.1 + r1.r * 5.0 + nM.g * 12.0 ) * 0.5 + 0.5;
  vec3 rockC = mix( vec3( 0.13, 0.125, 0.118 ), vec3( 0.27, 0.25, 0.225 ), r1.g );
  rockC = mix( rockC, rockC * vec3( 1.22, 0.98, 0.78 ), smoothstep( 0.5, 0.85, nM.b ) * 0.55 );   // iron staining
  rockC = mix( rockC, rockC * vec3( 0.85, 0.95, 0.8 ), smoothstep( 0.55, 0.8, nA.b ) * 0.4 );     // lichen
  rockC *= 0.78 + 0.34 * strata;
  float crack = smoothstep( 0.12, 0.02, r2.b );
  rockC *= 1.0 - crack * 0.55 * near;
  float rockH = r1.r * 0.4 + strata * 0.12 + r2.r * 0.12 - crack * 0.08;

  // ---- scree: rubble at wall feet and in cuttings
  float sb = nz( rot( p, 2.2 ), 1.3, vec2( 0.5, 0.1 ) ).b;
  vec3 scr = mix( grav, rockC, 0.55 ) * ( 0.8 + 0.35 * sb );
  float scrH = sb * 0.14;

  #ifdef SURF_TEX
  // ---- photoscanned layers (the procedural colours above become macro tints)
  vec2 uvG = p * tGK;
  vec3 tg1 = texture2D( tGA, uvG ).rgb;
  vec3 tg2 = texture2D( tGA, rot( p, 0.83 ) * tGK * 0.31 + 0.37 ).rgb;
  vec3 tGrass = mix( tg1, tg2, smoothstep( 0.3, 0.7, nA.b ) * 0.6 );
  vec3 grassTint = grass / max( vec3( 0.12, 0.14, 0.06 ), vec3( 1e-3 ) );
  grass = tGrass * mix( vec3( 1.0 ), clamp( grassTint, 0.45, 1.8 ), 0.55 );
  duff = texture2D( tFA, p * tFK ).rgb * ( 0.85 + 0.3 * nB.r );
  vec3 tDirt = texture2D( tRA, p * tRK ).rgb;
  dirt = tDirt * ( 0.88 + 0.24 * nB.g ) * ( 0.9 + 0.2 * nA.r );
  vec3 tGrav = texture2D( tVA, p * tVK ).rgb;
  grav = tGrav * ( 0.85 + 0.3 * nC.a );
  // rock: triplanar
  vec3 bw = pow( abs( wn ), vec3( 4.0 ) );
  bw /= bw.x + bw.y + bw.z;
  vec3 rcx = texture2D( tCA, vWPos.zy * tCK ).rgb;
  vec3 rcy = texture2D( tCA, vWPos.xz * tCK ).rgb;
  vec3 rcz = texture2D( tCA, vWPos.xy * tCK ).rgb;
  vec3 tRock = rcx * bw.x + rcy * bw.y + rcz * bw.z;
  vec3 rTint = rockC / vec3( 0.2, 0.188, 0.172 );
  rockC = tRock * mix( vec3( 1.0 ), clamp( rTint, 0.5, 1.6 ), 0.45 );
  scr = mix( grav, rockC, 0.55 ) * ( 0.8 + 0.35 * sb );
  // normals
  vec3 nG = topN( texture2D( tGN, uvG ).rgb, wn );
  vec3 nR = topN( texture2D( tRN, p * tRK ).rgb, wn );
  vec3 nV = topN( texture2D( tVN, p * tVK ).rgb, wn );
  vec3 tnx = texture2D( tCN, vWPos.zy * tCK ).rgb * 2.0 - 1.0;
  vec3 tny = texture2D( tCN, vWPos.xz * tCK ).rgb * 2.0 - 1.0;
  vec3 tnz = texture2D( tCN, vWPos.xy * tCK ).rgb * 2.0 - 1.0;
  tnx = vec3( tnx.xy + wn.zy, abs( tnx.z ) * wn.x );
  tny = vec3( tny.xy + wn.xz, abs( tny.z ) * wn.y );
  tnz = vec3( tnz.xy + wn.xy, abs( tnz.z ) * wn.z );
  vec3 nC2 = normalize( tnx.zyx * bw.x + tny.xzy * bw.y + tnz.xyz * bw.z );
  vec3 rockO = texture2D( tCO, vWPos.xz * tCK ).rgb * bw.y + texture2D( tCO, vWPos.zy * tCK ).rgb * bw.x + texture2D( tCO, vWPos.xy * tCK ).rgb * bw.z;
  #endif

  // ---- blend: grass ← forest floor; then dirt, gravel, scree, rock on top
  vec3 col = mix( grass, duff, smoothstep( 0.15, 0.6, forest + ( nB.b - 0.5 ) * 0.25 ) );
  float h = grassH;
  float rgh = 0.92;
  // height-blend the road edge: grass gives way unevenly
  float rd = clamp( road * 1.15 + ( nB.r - 0.5 ) * 0.5 * ( 1.0 - road ) + ( nC.g - 0.5 ) * 0.25 * near * ( 1.0 - road ), 0.0, 1.0 );
  rd = smoothstep( 0.3, 0.7, rd );
  col = mix( col, dirt, rd );
  h = mix( h, dirtH, rd );
  rgh = mix( rgh, 0.88, rd );
  float gv = smoothstep( 0.25, 0.7, gravel + ( nC.b - 0.5 ) * 0.3 );
  col = mix( col, grav, gv );
  h = mix( h, gravH, gv );
  float sc = smoothstep( 0.2, 0.7, scree + ( nB.g - 0.5 ) * 0.4 ) * ( 1.0 - rd );
  col = mix( col, scr, sc );
  h = mix( h, scrH, sc );
  col = mix( col, rockC, rock );
  h = mix( h, rockH, rock );
  rgh = mix( rgh, 0.82, rock );

  #ifdef SURF_TEX
  {
    vec3 nGround = normalize( mix( mix( nG, nR, rd ), nV, gv ) );
    vec3 nScree = normalize( mix( nV, nC2, 0.5 ) );
    nGround = normalize( mix( nGround, nScree, sc ) );
    surfWorldN = normalize( mix( nGround, nC2, rock ) );
    surfWorldN = normalize( mix( wn, surfWorldN, mid * 0.85 + 0.15 ) );
    rgh = mix( rgh, rockO.g, rock );
    ao *= mix( 1.0, rockO.r, rock * 0.8 );
  }
  #endif
  // ---- creek bed: dark wet pebbles
  float wt = smoothstep( 0.1, 0.6, wet );
  col = mix( col, mix( vec3( 0.07, 0.065, 0.055 ), vec3( 0.16, 0.15, 0.13 ), g1 ), wt );
  col *= 1.0 - 0.35 * smoothstep( 0.0, 0.9, 1.0 - clamp( vMisc.w * 10.0 / 3.8, 0.0, 1.0 ) ) * ( 1.0 - wt ); // damp banks
  rgh = mix( rgh, 0.35, wt );
  surfWet = wt;

  // macro variation over everything (never two hillsides the same)
  col *= 0.86 + 0.28 * nM.a;
  col = mix( col, col * vec3( 1.04, 0.98, 0.9 ), nA.b * 0.5 );
  // mountains: olive meadows low down, darker patches, cooler grey rock and dry grass up high
  float alt = smoothstep( 80.0, 340.0, vWPos.y );
  vec3 mtnTint = mix( vec3( 0.78, 0.9, 0.62 ), vec3( 1.0, 0.94, 0.86 ), smoothstep( 0.35, 0.75, nM.b + alt * 0.5 ) );
  mtnTint *= 0.82 + 0.3 * smoothstep( 0.2, 0.8, nA.g );
  col = mix( col, col * mtnTint, mtn * ( 1.0 - rock ) );
  col = mix( col, col * vec3( 0.92, 0.95, 1.02 ), mtn * rock * alt );

  surfRough = rgh;
  surfAO = ao * mix( 1.0, 0.9 + 0.1 * nC.r, near );
  surfH = h * mix( 0.15, 1.0, near ) * mid;
  diffuseColor.rgb = col;
}
`;

export interface TerrainMaterial extends THREE.MeshStandardMaterial {
  userData: { uniforms: { uNoise: { value: THREE.Texture }; uTime: { value: number } } };
}

/** live texture uniforms ({value: Texture}) taken from the library's composite materials */
export interface TerrainTextures {
  tGA: { value: THREE.Texture | null };
  tGN: { value: THREE.Texture | null };
  tRA: { value: THREE.Texture | null };
  tRN: { value: THREE.Texture | null };
  tFA: { value: THREE.Texture | null };
  tCA: { value: THREE.Texture | null };
  tCN: { value: THREE.Texture | null };
  tCO: { value: THREE.Texture | null };
  tVA: { value: THREE.Texture | null };
  tVN: { value: THREE.Texture | null };
  tGK: { value: number };
  tRK: { value: number };
  tFK: { value: number };
  tCK: { value: number };
  tVK: { value: number };
}

type U = Record<string, { value: unknown }>;

/**
 * Borrow the photoscanned sets from the library's composite triplanar materials ("terrain": grass / dirt_road /
 * forest_floor / rock, "tunnel": gravel / dirt). Their uniform objects get the full-res maps swapped in as they
 * stream, so sharing the objects keeps us in sync. Null with the flat-colour fallback library.
 */
export function libraryTerrainTextures(materials: { triplanar(name: string): THREE.Material }): TerrainTextures | null {
  try {
    const t = materials.triplanar("terrain") as THREE.Material & { userData: { ml?: { uniforms?: U } } };
    const g = materials.triplanar("tunnel") as THREE.Material & { userData: { ml?: { uniforms?: U } } };
    const a = t.userData?.ml?.uniforms, b = g.userData?.ml?.uniforms;
    if (!a?.gA || !a.rA || !a.fA || !a.cA || !b?.gA) return null;
    const tex = (u: { value: unknown } | undefined) => (u ?? { value: null }) as { value: THREE.Texture | null };
    const k = (u: { value: unknown } | undefined, d: number) => (u ?? { value: d }) as { value: number };
    return {
      tGA: tex(a.gA), tGN: tex(a.gN), tRA: tex(a.rA), tRN: tex(a.rN), tFA: tex(a.fA),
      tCA: tex(a.cA), tCN: tex(a.cN), tCO: tex(a.cO), tVA: tex(b.gA), tVN: tex(b.gN),
      tGK: k(a.gK, 0.4), tRK: k(a.rK, 0.25), tFK: k(a.fK, 0.66), tCK: { value: 1 / 7.5 }, tVK: k(b.gK, 0.33),
    };
  } catch {
    return null;
  }
}

export function createTerrainMaterial(atmo: AtmoUniforms, textures: TerrainTextures | null = null): TerrainMaterial {
  const mat = new THREE.MeshStandardMaterial({ name: "surface_terrain", roughness: 0.9, metalness: 0, color: 0xffffff }) as TerrainMaterial;
  const uniforms = { uNoise: { value: makeNoiseTexture() as THREE.Texture }, uTime: { value: 0 } };
  mat.userData.uniforms = uniforms;
  markPatched(mat);
  if (textures) mat.defines = { ...(mat.defines ?? {}), SURF_TEX: "" };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNoise = uniforms.uNoise;
    shader.uniforms.uTime = uniforms.uTime;
    if (textures) Object.assign(shader.uniforms, textures);
    shader.vertexShader = VERT_PARS + shader.vertexShader.replace("#include <fog_vertex>", `#include <fog_vertex>\n${VERT_MAIN}`);
    let fs = FRAG_PARS + shader.fragmentShader;
    fs = fs.replace("#include <map_fragment>", FRAG_SPLAT);
    fs = fs.replace("#include <roughnessmap_fragment>", "float roughnessFactor = surfRough;");
    fs = fs.replace(
      "#include <normal_fragment_maps>",
      `#ifdef SURF_TEX
        normal = normalize( mat3( viewMatrix ) * surfWorldN );
        normal = surfBump( - vViewPosition, normal, surfH * 0.35 );
      #else
        normal = surfBump( - vViewPosition, normal, surfH );
      #endif`,
    );
    fs = fs.replace(
      "#include <aomap_fragment>",
      /* glsl */ `
      {
        float ambientOcclusion = surfAO;
        reflectedLight.indirectDiffuse *= ambientOcclusion;
        reflectedLight.directDiffuse *= mix( 1.0, ambientOcclusion, 0.5 );
        #if defined( USE_ENVMAP ) && defined( STANDARD )
          float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
          reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
        #endif
      }`,
    );
    fs = fs.replace(
      "#include <fog_fragment>",
      /* glsl */ `
      #ifdef USE_FOG
        if ( uAtmoOn > 0.5 ) gl_FragColor.rgb = surfAerial( gl_FragColor.rgb, vWPos );
      #endif`,
    );
    shader.fragmentShader = fs;
    applySurfacePatch(shader, atmo, { fog: false });
  };
  mat.customProgramCacheKey = () => `surface_terrain_v2${textures ? "_tex" : ""}`;
  return mat;
}

export { AERIAL_GLSL };
