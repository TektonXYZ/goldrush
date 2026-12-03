// Particles. The mine agent owns this file; the API is the Fx interface in types.ts.
//  · soft particles (dust, smoke, blast, steam, exhaust, drips) are LIT: every frame the system gathers the
//    attached scene's lights (ambient / hemisphere / point / spot / directional) and shades each particle in
//    the vertex shader, so dust glows in a headlamp beam and vanishes in the dark instead of floating as grey
//  · ambient motes (opt-in per scene via setMotes): a camera-following cloud of specks, lit the same way, so
//    you see dust hanging in your light
//  · sparks / glints are additive, velocity-stretched streaks in HDR colours (bloom picks them up)
//  · chunks (debris, ore lumps) are faceted instanced meshes that tumble, bounce and settle on the ground
//    (setGround); ore picks a glossy or metallic look from its colour; coins are spinning gold discs
import * as THREE from "three";
import type { Fx, FxEmitter, FxKind, Quality } from "./types";

interface KindDef {
  mode: "soft" | "streak" | "chunk" | "coin";
  color: string;
  size: [number, number];
  grow: number;
  life: [number, number];
  speed: [number, number];
  spread: number;
  gravity: number;
  drag: number;
  alpha: number;
  rise?: number;
  /** soft: self-illumination (fire, blast core) */
  glow?: number;
}

const KINDS: Record<FxKind, KindDef> = {
  dust: { mode: "soft", color: "#a89a86", size: [0.3, 0.7], grow: 0.9, life: [1.6, 3.0], speed: [0.3, 1.2], spread: 0.9, gravity: -0.04, drag: 1.6, alpha: 0.2 },
  debris: { mode: "chunk", color: "#4a4540", size: [0.022, 0.06], grow: 0, life: [2.4, 3.6], speed: [1.5, 3.8], spread: 0.8, gravity: 9.8, drag: 0.2, alpha: 1 },
  sparks: { mode: "streak", color: "#ffb04a", size: [0.012, 0.022], grow: 0, life: [0.22, 0.6], speed: [3, 7.5], spread: 0.75, gravity: 7, drag: 0.8, alpha: 1 },
  ore: { mode: "chunk", color: "#222222", size: [0.05, 0.095], grow: 0, life: [5, 6.5], speed: [1.4, 2.8], spread: 0.6, gravity: 9.8, drag: 0.15, alpha: 1 },
  smoke: { mode: "soft", color: "#4a4744", size: [0.8, 1.6], grow: 0.9, life: [4, 7], speed: [0.4, 1], spread: 0.3, gravity: 0, drag: 0.4, alpha: 0.3, rise: 1.1 },
  blast: { mode: "soft", color: "#9a8f7e", size: [1.0, 2.4], grow: 1.7, life: [3.5, 6.5], speed: [3, 10], spread: 1, gravity: 0.15, drag: 1.5, alpha: 0.62, glow: 0.0 },
  drip: { mode: "streak", color: "#b9cad6", size: [0.006, 0.01], grow: 0, life: [0.8, 1.2], speed: [0, 0.1], spread: 0.05, gravity: 9.8, drag: 0, alpha: 0.7 },
  coins: { mode: "coin", color: "#ffd35a", size: [0.045, 0.06], grow: 0, life: [1.1, 1.8], speed: [1.2, 2.6], spread: 0.65, gravity: 1.2, drag: 1.4, alpha: 1 },
  exhaust: { mode: "soft", color: "#2f2d2b", size: [0.25, 0.5], grow: 0.8, life: [1.5, 2.5], speed: [0.8, 1.6], spread: 0.25, gravity: -0.3, drag: 0.8, alpha: 0.4, rise: 0.6 },
  steam: { mode: "soft", color: "#e9ecef", size: [0.4, 0.8], grow: 1, life: [2, 3.5], speed: [0.5, 1.2], spread: 0.3, gravity: -0.4, drag: 0.6, alpha: 0.2, rise: 0.8 },
};

// ------------------------------------------------------------------ scene lighting for particles

const MAX_P = 12, MAX_S = 6, MAX_D = 2;

function lightUniforms() {
  return {
    uAmb: { value: new THREE.Vector3(0.02, 0.02, 0.02) },
    uNP: { value: 0 },
    uPL: { value: Array.from({ length: MAX_P }, () => new THREE.Vector4()) },
    uPC: { value: Array.from({ length: MAX_P }, () => new THREE.Vector3()) },
    uNS: { value: 0 },
    uSL: { value: Array.from({ length: MAX_S }, () => new THREE.Vector4()) },
    uSD: { value: Array.from({ length: MAX_S }, () => new THREE.Vector4()) },
    uSC: { value: Array.from({ length: MAX_S }, () => new THREE.Vector4()) },
    uND: { value: 0 },
    uDL: { value: Array.from({ length: MAX_D }, () => new THREE.Vector3()) },
    uDC: { value: Array.from({ length: MAX_D }, () => new THREE.Vector3()) },
    uFogColor: { value: new THREE.Color(0, 0, 0) },
    uFogDensity: { value: 0 },
  };
}
type LightU = ReturnType<typeof lightUniforms>;

const GLSL_LIGHT = /* glsl */ `
  uniform vec3 uAmb;
  uniform int uNP;
  uniform vec4 uPL[${MAX_P}];
  uniform vec3 uPC[${MAX_P}];
  uniform int uNS;
  uniform vec4 uSL[${MAX_S}];
  uniform vec4 uSD[${MAX_S}];
  uniform vec4 uSC[${MAX_S}];
  uniform int uND;
  uniform vec3 uDL[${MAX_D}];
  uniform vec3 uDC[${MAX_D}];
  vec3 particleLight(vec3 wp) {
    vec3 e = uAmb;
    for (int i = 0; i < ${MAX_P}; i++) {
      if (i >= uNP) break;
      vec3 L = uPL[i].xyz - wp;
      float d2 = dot(L, L);
      float w = clamp(1.0 - pow(sqrt(d2) / uPL[i].w, 4.0), 0.0, 1.0);
      e += uPC[i] * w * w / max(d2, 0.3);
    }
    for (int i = 0; i < ${MAX_S}; i++) {
      if (i >= uNS) break;
      vec3 L = uSL[i].xyz - wp;
      float d2 = dot(L, L);
      float d = sqrt(d2);
      float w = clamp(1.0 - pow(d / uSL[i].w, 4.0), 0.0, 1.0);
      float c = dot(-L / max(d, 1e-3), uSD[i].xyz);
      float cone = smoothstep(uSD[i].w, uSC[i].w, c);
      e += uSC[i].rgb * cone * w * w / max(d2, 0.3);
    }
    for (int i = 0; i < ${MAX_D}; i++) {
      if (i >= uND) break;
      e += uDC[i];
    }
    return e;
  }
`;

class SceneLights {
  private list: THREE.Light[] = [];
  private scanT = 0;
  private scene: THREE.Scene | null = null;
  readonly u: LightU = lightUniforms();
  private wp = new THREE.Vector3();
  private wt = new THREE.Vector3();

  setScene(s: THREE.Scene | null) {
    this.scene = s;
    this.scanT = 0;
    this.list = [];
  }

  update(dt: number, camPos: THREE.Vector3) {
    const s = this.scene;
    if (!s) return;
    this.scanT -= dt;
    if (this.scanT <= 0) {
      this.scanT = 1;
      this.list = [];
      s.traverse((o) => {
        if ((o as THREE.Light).isLight) this.list.push(o as THREE.Light);
      });
    }
    const u = this.u;
    const amb = u.uAmb.value.set(0, 0, 0);
    const pts: Array<{ l: THREE.PointLight; d: number }> = [];
    const spots: Array<{ l: THREE.SpotLight; d: number }> = [];
    let nd = 0;
    for (const l of this.list) {
      if (!l.visible || l.intensity <= 0) continue;
      let p: THREE.Object3D | null = l;
      let vis = true;
      while (p) {
        if (!p.visible) {
          vis = false;
          break;
        }
        p = p.parent;
      }
      if (!vis) continue;
      const c = l.color;
      if ((l as THREE.AmbientLight).isAmbientLight) amb.add(new THREE.Vector3(c.r, c.g, c.b).multiplyScalar(l.intensity));
      else if ((l as THREE.HemisphereLight).isHemisphereLight) {
        const h = l as THREE.HemisphereLight;
        amb.add(new THREE.Vector3((c.r + h.groundColor.r) * 0.5, (c.g + h.groundColor.g) * 0.5, (c.b + h.groundColor.b) * 0.5).multiplyScalar(l.intensity));
      } else if ((l as THREE.PointLight).isPointLight) {
        l.getWorldPosition(this.wp);
        pts.push({ l: l as THREE.PointLight, d: this.wp.distanceToSquared(camPos) });
      } else if ((l as THREE.SpotLight).isSpotLight) {
        l.getWorldPosition(this.wp);
        spots.push({ l: l as THREE.SpotLight, d: this.wp.distanceToSquared(camPos) });
      } else if ((l as THREE.DirectionalLight).isDirectionalLight && nd < MAX_D) {
        const dl = l as THREE.DirectionalLight;
        dl.getWorldPosition(this.wp);
        dl.target.getWorldPosition(this.wt);
        u.uDL.value[nd].subVectors(this.wp, this.wt).normalize();
        u.uDC.value[nd].set(c.r, c.g, c.b).multiplyScalar(l.intensity * 0.3);
        nd++;
      }
    }
    // the sky / environment fills particles a little (keeps surface dust from going black)
    if (s.environment) amb.addScalar(0.15 * (s.environmentIntensity ?? 1) * (nd > 0 ? 1 : 0.15));
    u.uND.value = nd;
    pts.sort((a, b) => a.d - b.d);
    spots.sort((a, b) => a.d - b.d);
    u.uNP.value = Math.min(MAX_P, pts.length);
    for (let i = 0; i < u.uNP.value; i++) {
      const l = pts[i].l;
      l.getWorldPosition(this.wp);
      u.uPL.value[i].set(this.wp.x, this.wp.y, this.wp.z, l.distance > 0 ? l.distance : 1e4);
      u.uPC.value[i].set(l.color.r, l.color.g, l.color.b).multiplyScalar(l.intensity);
    }
    u.uNS.value = Math.min(MAX_S, spots.length);
    for (let i = 0; i < u.uNS.value; i++) {
      const l = spots[i].l;
      l.getWorldPosition(this.wp);
      l.target.getWorldPosition(this.wt);
      const dir = this.wt.sub(this.wp).normalize();
      u.uSL.value[i].set(this.wp.x, this.wp.y, this.wp.z, l.distance > 0 ? l.distance : 1e4);
      u.uSD.value[i].set(dir.x, dir.y, dir.z, Math.cos(l.angle));
      u.uSC.value[i].set(l.color.r * l.intensity, l.color.g * l.intensity, l.color.b * l.intensity, Math.cos(l.angle * (1 - l.penumbra)));
    }
    const fog = s.fog as THREE.FogExp2 | THREE.Fog | null;
    if (fog && (fog as THREE.FogExp2).isFogExp2) {
      u.uFogColor.value.copy(fog.color);
      u.uFogDensity.value = (fog as THREE.FogExp2).density;
    } else u.uFogDensity.value = 0;
  }
}

// ------------------------------------------------------------------ soft lit points

const SOFT_VERT = /* glsl */ `
  attribute float size;
  attribute float alpha;
  attribute vec3 tint;
  attribute float glow;
  attribute float seed;
  uniform float scale;
  uniform float uFogDensity;
  varying float vAlpha;
  varying vec3 vCol;
  varying float vFog;
  varying float vSeed;
  ${GLSL_LIGHT}
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = size * scale / max(0.05, -mv.z);
    vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
    vCol = tint * (particleLight(wp) * 0.2 + glow);
    vAlpha = alpha;
    vSeed = seed;
    float fd = uFogDensity * -mv.z;
    vFog = 1.0 - exp(-fd * fd);
  }`;
const SOFT_FRAG = /* glsl */ `
  uniform vec3 uFogColor;
  varying float vAlpha;
  varying vec3 vCol;
  varying float vFog;
  varying float vSeed;
  float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n2(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    float a = smoothstep(0.5, 0.0, d);
    a *= a;
    // break the disc into a billowy puff (rotated per particle so neighbours never match)
    float r = vSeed * 6.2831;
    vec2 q = vec2(c.x * cos(r) - c.y * sin(r), c.x * sin(r) + c.y * cos(r));
    float n = n2(q * 4.0 + vSeed * 31.0) * 0.6 + n2(q * 9.0 - vSeed * 17.0) * 0.4;
    a *= smoothstep(0.15, 0.85, n + a * 0.45);
    if (a * vAlpha < 0.002) discard;
    gl_FragColor = vec4(mix(vCol, uFogColor, vFog), a * vAlpha);
  }`;

class SoftCloud {
  readonly max: number;
  readonly points: THREE.Points;
  private geo = new THREE.BufferGeometry();
  pos: Float32Array;
  vel: Float32Array;
  life: Float32Array;
  maxLife: Float32Array;
  size: Float32Array;
  grow: Float32Array;
  alpha0: Float32Array;
  alpha: Float32Array;
  tint: Float32Array;
  glow: Float32Array;
  seed: Float32Array;
  grav: Float32Array;
  drag: Float32Array;
  rise: Float32Array;
  count = 0;
  readonly mat: THREE.ShaderMaterial;

  constructor(max: number, lights: LightU) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.size = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.alpha0 = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.tint = new Float32Array(max * 3);
    this.glow = new Float32Array(max);
    this.seed = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.rise = new Float32Array(max);
    this.geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("size", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("alpha", new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("tint", new THREE.BufferAttribute(this.tint, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("glow", new THREE.BufferAttribute(this.glow, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("seed", new THREE.BufferAttribute(this.seed, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: SOFT_VERT,
      fragmentShader: SOFT_FRAG,
      uniforms: { scale: { value: 800 }, ...lights },
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
  }

  spawn(def: KindDef, p: THREE.Vector3, v: THREE.Vector3, color: THREE.Color, scale: number) {
    if (this.count >= this.max) return;
    const i = this.count++;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([v.x, v.y, v.z], i * 3);
    const life = THREE.MathUtils.lerp(def.life[0], def.life[1], Math.random());
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size[i] = THREE.MathUtils.lerp(def.size[0], def.size[1], Math.random()) * scale;
    this.grow[i] = def.grow * scale;
    this.alpha0[i] = def.alpha;
    this.alpha[i] = 0;
    this.tint.set([color.r, color.g, color.b], i * 3);
    this.glow[i] = def.glow ?? 0;
    this.seed[i] = Math.random();
    this.grav[i] = def.gravity;
    this.drag[i] = def.drag;
    this.rise[i] = def.rise ?? 0;
  }

  update(dt: number) {
    let n = this.count;
    for (let i = 0; i < n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        n--;
        this.copy(n, i);
        i--;
        continue;
      }
      const k = Math.exp(-this.drag[i] * dt);
      const j = i * 3;
      this.vel[j] *= k;
      this.vel[j + 1] = this.vel[j + 1] * k - this.grav[i] * dt + this.rise[i] * dt;
      this.vel[j + 2] *= k;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      this.size[i] = Math.max(0.005, this.size[i] + this.grow[i] * dt);
      const t = 1 - this.life[i] / this.maxLife[i];
      this.alpha[i] = this.alpha0[i] * Math.min(1, t * 7) * (1 - t * t);
      this.glow[i] *= Math.exp(-dt * 3);
    }
    this.count = n;
    this.geo.setDrawRange(0, n);
    for (const a of ["position", "size", "alpha", "tint", "glow", "seed"]) (this.geo.attributes[a] as THREE.BufferAttribute).needsUpdate = true;
  }

  private copy(from: number, to: number) {
    if (from === to) return;
    for (let c = 0; c < 3; c++) {
      this.pos[to * 3 + c] = this.pos[from * 3 + c];
      this.vel[to * 3 + c] = this.vel[from * 3 + c];
      this.tint[to * 3 + c] = this.tint[from * 3 + c];
    }
    this.life[to] = this.life[from];
    this.maxLife[to] = this.maxLife[from];
    this.size[to] = this.size[from];
    this.grow[to] = this.grow[from];
    this.alpha0[to] = this.alpha0[from];
    this.alpha[to] = this.alpha[from];
    this.glow[to] = this.glow[from];
    this.seed[to] = this.seed[from];
    this.grav[to] = this.grav[from];
    this.drag[to] = this.drag[from];
    this.rise[to] = this.rise[from];
  }
}

// ------------------------------------------------------------------ motes: dust hanging in your light

const MOTE_VERT = /* glsl */ `
  attribute float seed;
  uniform float scale;
  uniform float uTime;
  uniform vec3 uCam;
  uniform float uBox;
  uniform float uDensity;
  uniform float uFogDensity;
  varying vec3 vCol;
  varying float vAlpha;
  ${GLSL_LIGHT}
  void main() {
    // wrap the cloud around the camera; each mote drifts on its own slow orbit
    vec3 p = position + vec3(sin(uTime * 0.13 + seed * 6.0), sin(uTime * 0.09 + seed * 11.0) - uTime * 0.02, cos(uTime * 0.11 + seed * 3.0)) * 0.35;
    p = mod(p - uCam + uBox * 0.5, uBox) - uBox * 0.5 + uCam;
    vec4 mv = viewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = -mv.z;
    gl_PointSize = clamp((0.009 + 0.008 * fract(seed * 7.3)) * scale / max(0.1, dist), 1.0, 4.0);
    vec3 e = particleLight(p);
    float tw = 0.65 + 0.35 * sin(uTime * (1.5 + seed * 3.0) + seed * 40.0);
    vCol = e * 0.2 * tw;
    float fd = uFogDensity * dist;
    vAlpha = uDensity * smoothstep(0.15, 0.6, dist) * (1.0 - smoothstep(uBox * 0.35, uBox * 0.5, dist)) * exp(-fd * fd);
  }`;
const MOTE_FRAG = /* glsl */ `
  varying vec3 vCol;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float a = smoothstep(0.5, 0.1, length(c));
    if (a * vAlpha < 0.003) discard;
    gl_FragColor = vec4(vCol * a * vAlpha, 1.0);
  }`;

// ------------------------------------------------------------------ streaks (sparks, drips)

const STREAK_VERT = /* glsl */ `
  attribute vec3 iPos;
  attribute vec3 iVel;
  attribute vec4 iCol;
  attribute float iSize;
  uniform float uStretch;
  varying vec4 vCol;
  varying vec2 vUv;
  void main() {
    vec4 head = viewMatrix * vec4(iPos, 1.0);
    vec3 vdir = (viewMatrix * vec4(iVel, 0.0)).xyz;
    float speed = length(vdir);
    vec3 dir = speed > 1e-4 ? vdir / speed : vec3(0.0, 1.0, 0.0);
    float len = max(iSize * 2.0, speed * uStretch);
    vec3 side = normalize(cross(dir, normalize(head.xyz))) * iSize;
    // position.x: -1/1 across, position.y: 0 head .. 1 tail
    vec3 p = head.xyz + side * position.x - dir * len * position.y;
    gl_Position = projectionMatrix * vec4(p, 1.0);
    vCol = iCol;
    vUv = vec2(position.x, position.y);
  }`;
const STREAK_FRAG = /* glsl */ `
  varying vec4 vCol;
  varying vec2 vUv;
  void main() {
    float a = (1.0 - abs(vUv.x)) * (1.0 - vUv.y * 0.85);
    gl_FragColor = vec4(vCol.rgb * a * vCol.a, 1.0);
  }`;

class Streaks {
  readonly mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private base: Float32Array;
  private grav: Float32Array;
  private drag: Float32Array;
  count = 0;
  ground: ((x: number, y: number, z: number) => number) | null = null;

  constructor(readonly max: number) {
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
    this.geo.setIndex([0, 2, 1, 0, 3, 2]);
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.base = new Float32Array(max * 3);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.geo.setAttribute("iPos", new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("iVel", new THREE.InstancedBufferAttribute(this.vel, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("iCol", new THREE.InstancedBufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("iSize", new THREE.InstancedBufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      vertexShader: STREAK_VERT,
      fragmentShader: STREAK_FRAG,
      uniforms: { uStretch: { value: 0.045 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11;
  }

  spawn(def: KindDef, p: THREE.Vector3, v: THREE.Vector3, color: THREE.Color, scale: number, hot: number) {
    if (this.count >= this.max) return;
    const i = this.count++;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([v.x, v.y, v.z], i * 3);
    this.base.set([color.r * hot, color.g * hot, color.b * hot], i * 3);
    this.col.set([color.r * hot, color.g * hot, color.b * hot, 1], i * 4);
    this.size[i] = THREE.MathUtils.lerp(def.size[0], def.size[1], Math.random()) * scale;
    const life = THREE.MathUtils.lerp(def.life[0], def.life[1], Math.random());
    this.life[i] = life;
    this.maxLife[i] = life;
    this.grav[i] = def.gravity;
    this.drag[i] = def.drag;
  }

  update(dt: number) {
    let n = this.count;
    for (let i = 0; i < n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        n--;
        this.copy(n, i);
        i--;
        continue;
      }
      const j = i * 3;
      const k = Math.exp(-this.drag[i] * dt);
      this.vel[j] *= k;
      this.vel[j + 1] = this.vel[j + 1] * k - this.grav[i] * dt;
      this.vel[j + 2] *= k;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      if (this.ground) {
        const g = this.ground(this.pos[j], this.pos[j + 1] + 0.5, this.pos[j + 2]);
        if (this.pos[j + 1] < g) {
          this.pos[j + 1] = g;
          this.vel[j + 1] *= -0.3;
          this.vel[j] *= 0.5;
          this.vel[j + 2] *= 0.5;
        }
      }
      // white-hot → orange → dull red as it cools
      const t = 1 - this.life[i] / this.maxLife[i];
      const cool = Math.max(0, 1 - t * 1.4);
      const q = i * 4;
      this.col[q] = this.base[j] * (0.55 + 0.45 * cool) + cool * 0.6;
      this.col[q + 1] = this.base[j + 1] * (0.25 + 0.75 * cool) + cool * 0.4;
      this.col[q + 2] = this.base[j + 2] * (0.1 + 0.9 * cool) + cool * 0.2;
      this.col[q + 3] = 1 - t * t;
    }
    this.count = n;
    this.geo.instanceCount = n;
    for (const a of ["iPos", "iVel", "iCol", "iSize"]) (this.geo.attributes[a] as THREE.InstancedBufferAttribute).needsUpdate = true;
  }

  private copy(from: number, to: number) {
    if (from === to) return;
    for (let c = 0; c < 3; c++) {
      this.pos[to * 3 + c] = this.pos[from * 3 + c];
      this.vel[to * 3 + c] = this.vel[from * 3 + c];
      this.base[to * 3 + c] = this.base[from * 3 + c];
    }
    for (let c = 0; c < 4; c++) this.col[to * 4 + c] = this.col[from * 4 + c];
    this.size[to] = this.size[from];
    this.life[to] = this.life[from];
    this.maxLife[to] = this.maxLife[from];
    this.grav[to] = this.grav[from];
    this.drag[to] = this.drag[from];
  }
}

// ------------------------------------------------------------------ chunks + coins

interface Chunk {
  p: THREE.Vector3;
  v: THREE.Vector3;
  r: THREE.Euler;
  w: THREE.Vector3;
  s: number;
  life: number;
  floor: number;
  rest: boolean;
  color: THREE.Color;
  look: 0 | 1 | 2;
  coin: boolean;
}

function lumpGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 0).toNonIndexed();
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const seen = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const key = `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
    let r = seen.get(key);
    if (r === undefined) {
      r = 0.7 + Math.random() * 0.45;
      seen.set(key, r);
    }
    p.setXYZ(i, v.x * r, v.y * r * 0.8, v.z * r);
  }
  g.computeVertexNormals();
  return g;
}

export interface FxExtras {
  setGround(fn: ((x: number, y: number, z: number) => number) | null): void;
  /** dust specks hanging in the light around the camera, for the given scene only (0 = off) */
  setMotes(density: number, scene?: THREE.Scene | null): void;
}

export function createFx(quality: Quality): Fx & FxExtras {
  const budget = quality.level === "low" ? 1500 : quality.level === "medium" ? 2500 : 4000;
  const lights = new SceneLights();
  const soft = new SoftCloud(budget, lights.u);
  const streaks = new Streaks(quality.level === "low" ? 300 : 700);
  const chunkMax = 260;
  const lump = lumpGeometry();
  const chunkMats = [
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.05, flatShading: true }),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.18, metalness: 0.0, flatShading: true }),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.28, metalness: 0.95, flatShading: true }),
  ];
  const chunkMeshes = chunkMats.map((m) => {
    const im = new THREE.InstancedMesh(lump, m, chunkMax);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.count = 0;
    im.castShadow = true;
    im.receiveShadow = true;
    im.frustumCulled = false;
    return im;
  });
  const coinMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(1.0, 0.78, 0.32), roughness: 0.22, metalness: 1, emissive: new THREE.Color(0.55, 0.36, 0.05), emissiveIntensity: 0.6 });
  const coinMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 0.16, 18), coinMat, 160);
  coinMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  coinMesh.count = 0;
  coinMesh.frustumCulled = false;
  // motes
  const moteN = quality.level === "low" ? 300 : quality.level === "medium" ? 550 : 900;
  const moteGeo = new THREE.BufferGeometry();
  const mp = new Float32Array(moteN * 3), ms = new Float32Array(moteN);
  for (let i = 0; i < moteN; i++) {
    mp.set([(Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9], i * 3);
    ms[i] = Math.random();
  }
  moteGeo.setAttribute("position", new THREE.BufferAttribute(mp, 3));
  moteGeo.setAttribute("seed", new THREE.BufferAttribute(ms, 1));
  const moteMat = new THREE.ShaderMaterial({
    vertexShader: MOTE_VERT,
    fragmentShader: MOTE_FRAG,
    uniforms: { scale: { value: 800 }, uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uBox: { value: 9 }, uDensity: { value: 0 }, ...lights.u },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  motes.frustumCulled = false;
  motes.renderOrder = 9;
  motes.visible = false;
  let moteScene: THREE.Scene | null = null;
  let moteDensity = 0;
  let time = 0;

  const chunks: Chunk[] = [];
  const emitters = new Set<FxEmitter & { kind: FxKind; acc: number; color?: string; scale: number; dir?: THREE.Vector3 }>();
  let ground: ((x: number, y: number, z: number) => number) | null = null;
  let scene: THREE.Scene | null = null;
  const tmpV = new THREE.Vector3();
  const tmpC = new THREE.Color();
  const tmpM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpS = new THREE.Vector3();
  const hsl = { h: 0, s: 0, l: 0 };

  function randDir(normal: THREE.Vector3 | undefined, spread: number, out: THREE.Vector3) {
    out.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
    if (normal) out.multiplyScalar(spread).add(normal).normalize();
    return out;
  }

  function spawnOne(kind: FxKind, pos: THREE.Vector3, normal: THREE.Vector3 | undefined, color: string | undefined, scale: number) {
    const def = KINDS[kind];
    const speed = THREE.MathUtils.lerp(def.speed[0], def.speed[1], Math.random());
    randDir(normal, def.spread, tmpV).multiplyScalar(speed);
    tmpC.set(color ?? def.color);
    if (def.mode === "chunk" || def.mode === "coin") {
      if (chunks.length >= chunkMax) chunks.shift();
      const floor = ground ? ground(pos.x, pos.y, pos.z) : pos.y - 1.5;
      let look: 0 | 1 | 2 = 0;
      if (kind === "ore") {
        tmpC.getHSL(hsl);
        look = hsl.l < 0.12 ? 1 : 2;
      }
      if (def.mode === "coin") tmpV.y = Math.abs(tmpV.y) + 1.2;
      chunks.push({
        p: pos.clone(),
        v: tmpV.clone(),
        r: new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6),
        w: new THREE.Vector3(Math.random() * 10 - 5, Math.random() * 14 - 7, Math.random() * 10 - 5),
        s: THREE.MathUtils.lerp(def.size[0], def.size[1], Math.random()) * scale,
        life: THREE.MathUtils.lerp(def.life[0], def.life[1], Math.random()),
        floor,
        rest: false,
        color: tmpC.clone(),
        look,
        coin: def.mode === "coin",
      });
      // a few glints ride along with the coins
      if (def.mode === "coin" && Math.random() < 0.5) streaks.spawn(KINDS.sparks, pos, tmpV.clone().multiplyScalar(0.6), new THREE.Color(1, 0.85, 0.4), 0.7, 2.5);
      return;
    }
    if (def.mode === "streak") {
      streaks.spawn(def, pos, tmpV, tmpC, scale, kind === "sparks" ? 6 : 1.2);
      return;
    }
    soft.spawn(def, pos, tmpV, tmpC, scale);
  }

  return {
    setGround(fn) {
      ground = fn;
      streaks.ground = fn;
    },
    setMotes(density, s) {
      moteDensity = density;
      moteScene = density > 0 ? s ?? scene : null;
    },
    attach(s) {
      if (scene) scene.remove(soft.points, streaks.mesh, motes, coinMesh, ...chunkMeshes);
      scene = s;
      lights.setScene(s);
      s.add(soft.points, streaks.mesh, motes, coinMesh, ...chunkMeshes);
    },
    burst(kind, pos, opts) {
      const count = opts?.count ?? (kind === "blast" ? 60 : kind === "dust" ? 10 : kind === "sparks" ? 14 : 6);
      for (let i = 0; i < count; i++) spawnOne(kind, pos, opts?.normal, opts?.color, opts?.scale ?? 1);
      if (kind === "blast") {
        for (let i = 0; i < 40; i++) spawnOne("sparks", pos, opts?.normal, "#ffcf7a", 1.6);
        // a short fireball core: self-lit puffs
        for (let i = 0; i < 18; i++) {
          randDir(opts?.normal, 1, tmpV).multiplyScalar(2 + Math.random() * 4);
          soft.spawn({ ...KINDS.blast, life: [0.35, 0.7], size: [1.2, 2.2], glow: 9 }, pos, tmpV, tmpC.set("#ffb062"), 1);
        }
      }
    },
    emitter(kind, pos, opts) {
      const e = { kind, pos: pos.clone(), rate: opts?.rate ?? 10, acc: 0, color: opts?.color, scale: opts?.scale ?? 1, dir: opts?.dir?.clone(), stop: () => emitters.delete(e) };
      emitters.add(e);
      return e;
    },
    update(dt, camera) {
      time += dt;
      const cam = camera as THREE.PerspectiveCamera;
      const h = window.innerHeight * (window.devicePixelRatio || 1);
      const scale = cam.isPerspectiveCamera ? h / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) : 800;
      soft.mat.uniforms.scale.value = scale;
      moteMat.uniforms.scale.value = scale;
      lights.update(dt, camera.position);
      for (const e of emitters) {
        e.acc += e.rate * dt;
        while (e.acc >= 1) {
          e.acc -= 1;
          spawnOne(e.kind, e.pos, e.dir, e.color, e.scale);
        }
      }
      soft.update(dt);
      streaks.update(dt);
      // motes
      motes.visible = moteDensity > 0 && moteScene === scene;
      if (motes.visible) {
        moteMat.uniforms.uTime.value = time;
        moteMat.uniforms.uDensity.value = moteDensity;
        (moteMat.uniforms.uCam.value as THREE.Vector3).copy(camera.position);
      }
      // chunks
      const counts = [0, 0, 0];
      let nc = 0;
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i];
        c.life -= dt;
        if (c.life <= 0) {
          chunks.splice(i, 1);
          continue;
        }
        if (c.coin) {
          c.v.multiplyScalar(Math.exp(-1.4 * dt));
          c.v.y -= KINDS.coins.gravity * dt * 0.4;
          c.p.addScaledVector(c.v, dt);
          c.r.y += 9 * dt;
          c.r.x = 1.2;
          continue;
        }
        if (!c.rest) {
          c.v.y -= 9.8 * dt;
          c.p.addScaledVector(c.v, dt);
          c.r.x += c.w.x * dt;
          c.r.y += c.w.y * dt;
          c.r.z += c.w.z * dt;
          if (c.p.y < c.floor + c.s * 0.7) {
            c.p.y = c.floor + c.s * 0.7;
            if (Math.abs(c.v.y) < 0.9) {
              c.rest = true;
              c.v.set(0, 0, 0);
            } else {
              c.v.y *= -0.32;
              c.v.x *= 0.55;
              c.v.z *= 0.55;
              c.w.multiplyScalar(0.45);
            }
          }
        }
      }
      for (const c of chunks) {
        const fade = Math.min(1, c.life * (c.coin ? 3 : 1.5));
        tmpS.setScalar(c.s * fade);
        if (c.coin) {
          tmpS.set(c.s * fade, c.s * fade, c.s * fade);
          tmpM.compose(c.p, tmpQ.setFromEuler(c.r), tmpS);
          coinMesh.setMatrixAt(nc++, tmpM);
          continue;
        }
        tmpM.compose(c.p, tmpQ.setFromEuler(c.r), tmpS);
        const mesh = chunkMeshes[c.look];
        const k = counts[c.look]++;
        mesh.setMatrixAt(k, tmpM);
        mesh.setColorAt(k, c.color);
      }
      chunkMeshes.forEach((m, i) => {
        m.count = counts[i];
        m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) m.instanceColor.needsUpdate = true;
      });
      coinMesh.count = nc;
      coinMesh.instanceMatrix.needsUpdate = true;
    },
  };
}
