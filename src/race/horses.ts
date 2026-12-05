// The five runners: one rigged racehorse + jockey (public/models/race/horse.glb, built in Blender by
// assets/race/horse.py) cloned five times, each with its own coat (bay, chestnut, palomino, dapple grey, black),
// markings painted from the bind pose, satin silks in its colours and a numbered saddlecloth. Gaits blend by
// ground speed and every clip's playback rate is locked to the stride, so hooves don't skate.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { HORSES } from "../../shared/race";
import type { RunnerPose } from "./timeline";
import { curvatureAt, trackAt, type XZ } from "./track";

const COND = '"Barlow Condensed", "Arial Narrow", sans-serif';

interface HorseInfo {
  clips: Record<string, { duration: number; strideLength?: number }>;
  landmarks: {
    withersY: number;
    kneeY: number;
    hockY: number;
    fetlockY: number;
    muzzle: [number, number, number];
    eye: [number, number, number];
    pollY: number;
    girthZ: [number, number];
    frontHoofZ: number;
    hindHoofZ: number;
    bodyHalfWidth: number;
  };
}

const DEFAULT_INFO: HorseInfo = {
  clips: { Gallop: { duration: 0.42, strideLength: 7 }, Canter: { duration: 0.6, strideLength: 3.6 }, Walk: { duration: 1.1, strideLength: 1.8 }, Idle: { duration: 4 } },
  landmarks: { withersY: 1.62, kneeY: 0.5, hockY: 0.6, fetlockY: 0.2, muzzle: [0, 1.25, 1.4], eye: [0.1, 1.55, 1.15], pollY: 1.8, girthZ: [-0.2, 0.2], frontHoofZ: 0.65, hindHoofZ: -0.75, bodyHalfWidth: 0.3 },
};

/** coat + markings per runner (index = HORSES order); socks = [front left, front right, hind left, hind right] */
const COATS = [
  // Dusty Dan: chestnut, blaze, two hind socks
  { coat: "#7a3a1c", mane: "#8a4a22", points: 0, socks: [0, 0, 1, 1], blaze: 1, dapple: 0 },
  // Gold Fever: palomino, cream mane, star + one sock
  { coat: "#c79a55", mane: "#efe3c2", points: 0, socks: [0, 1, 0, 0], blaze: 0.4, dapple: 0 },
  // Black Bart: black, no white
  { coat: "#141213", mane: "#0c0b0b", points: 0, socks: [0, 0, 0, 0], blaze: 0, dapple: 0 },
  // Prairie Ghost: dapple grey, darker knees, silver mane
  { coat: "#b9b5ad", mane: "#d8d4cc", points: 0.45, socks: [0, 0, 0, 0], blaze: 0, dapple: 1 },
  // Lucky Strike: bay, black points, a star
  { coat: "#5e3218", mane: "#120e0c", points: 1, socks: [0, 0, 0, 0], blaze: 0.3, dapple: 0 },
] as const;

/** silks: base colour (the board's colour) + a second colour and a pattern */
const SILKS: Array<{ second: string; pattern: "hoops" | "diamonds" | "chevrons" | "stripes" | "stars"; cap: "quarters" | "plain" | "star" }> = [
  { second: "#f4efe2", pattern: "hoops", cap: "quarters" },
  { second: "#1d1a17", pattern: "diamonds", cap: "plain" },
  { second: "#e9e4d4", pattern: "chevrons", cap: "star" },
  { second: "#4f8fc9", pattern: "stripes", cap: "quarters" },
  { second: "#f4efe2", pattern: "stars", cap: "star" },
];
export const SILK_INFO = SILKS;
/** saddlecloth colours by number */
export const CLOTH = [
  { bg: "#b3261e", ink: "#f8f4ea" },
  { bg: "#f2eee4", ink: "#151311" },
  { bg: "#22407a", ink: "#f8f4ea" },
  { bg: "#e6b400", ink: "#151311" },
  { bg: "#2c6a3c", ink: "#f8f4ea" },
];
export const COAT_NAMES = ["chestnut", "palomino", "black", "dapple grey", "bay"];

function canvasTex(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  paint(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false; // glTF UVs
  t.anisotropy = 8;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function star(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.42 : r;
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath();
  g.fill();
}

/** the silks pattern, also used for the broadcast graphics' swatches */
export function paintSilks(g: CanvasRenderingContext2D, i: number, w: number, h: number) {
  const s = SILKS[i];
  g.save();
  g.fillStyle = HORSES[i].color;
  g.fillRect(0, 0, w, h);
  g.scale(w / 512, h / 512);
  g.fillStyle = s.second;
  if (s.pattern === "hoops") for (let k = 0; k < 4; k++) g.fillRect(0, 40 + k * 128, 512, 52);
  if (s.pattern === "stripes") for (let k = 0; k < 8; k++) g.fillRect(k * 64 + 20, 0, 24, 512);
  if (s.pattern === "diamonds") for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const cx = x * 128 + 64, cy = y * 128 + 64;
    g.beginPath();
    g.moveTo(cx, cy - 46);
    g.lineTo(cx + 34, cy);
    g.lineTo(cx, cy + 46);
    g.lineTo(cx - 34, cy);
    g.fill();
  }
  if (s.pattern === "chevrons") for (let k = 0; k < 4; k++) {
    const y = 60 + k * 128;
    for (let x = 0; x < 512; x += 128) {
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + 64, y + 40);
      g.lineTo(x + 128, y);
      g.lineTo(x + 128, y + 30);
      g.lineTo(x + 64, y + 70);
      g.lineTo(x, y + 30);
      g.fill();
    }
  }
  if (s.pattern === "stars") for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) star(g, x * 128 + 64 + (y % 2) * 64 - 32, y * 128 + 64, 34);
  g.restore();
}

function silksTexture(i: number) {
  return canvasTex(512, 512, (g) => {
    paintSilks(g, i, 512, 512);
    const rnd = mulberry(i + 3);
    for (let k = 0; k < 40; k++) {
      g.fillStyle = `rgba(255,255,255,${rnd() * 0.05})`;
      g.fillRect(0, rnd() * 512, 512, 2 + rnd() * 10);
    }
  });
}

function capTexture(i: number) {
  const s = SILKS[i];
  return canvasTex(256, 256, (g) => {
    g.fillStyle = HORSES[i].color;
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = s.second;
    if (s.cap === "quarters") {
      g.fillRect(0, 0, 64, 256);
      g.fillRect(128, 0, 64, 256);
    }
    if (s.cap === "star") for (let k = 0; k < 4; k++) star(g, k * 64 + 32, 140, 22);
  });
}

function clothTexture(i: number) {
  const c = CLOTH[i];
  return canvasTex(512, 512, (g) => {
    g.fillStyle = c.bg;
    g.fillRect(0, 0, 512, 512);
    g.strokeStyle = c.ink;
    g.globalAlpha = 0.65;
    g.lineWidth = 10;
    g.strokeRect(22, 22, 468, 468);
    g.globalAlpha = 1;
    g.fillStyle = c.ink;
    g.font = `800 230px ${COND}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    // glTF UVs (flipY off): canvas y = 1 − v, so v 0.42 up from the hem is 58% down the canvas
    for (const u of [0.2, 0.8]) g.fillText(String(i + 1), 512 * u, 512 * 0.58);
  });
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ the coat shader

const NOISE_GLSL = /* glsl */ `
float rh3( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float rn3( vec3 x ) {
  vec3 i = floor( x ), f = fract( x );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( rh3( i ), rh3( i + vec3( 1, 0, 0 ) ), f.x ), mix( rh3( i + vec3( 0, 1, 0 ) ), rh3( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( rh3( i + vec3( 0, 0, 1 ) ), rh3( i + vec3( 1, 0, 1 ) ), f.x ), mix( rh3( i + vec3( 0, 1, 1 ) ), rh3( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
`;

function coatMaterial(i: number, info: HorseInfo): THREE.MeshPhysicalMaterial {
  const c = COATS[i];
  const lm = info.landmarks;
  const coat = new THREE.Color(c.coat);
  const m = new THREE.MeshPhysicalMaterial({
    name: `race_coat_${i}`,
    color: coat,
    roughness: 0.42,
    metalness: 0,
    sheen: 0.7,
    sheenRoughness: 0.32,
    sheenColor: coat.clone().lerp(new THREE.Color(1, 0.95, 0.85), 0.55),
    specularIntensity: 0.55,
    vertexColors: true,
  });
  const u = {
    uPoints: { value: c.points },
    uSocks: { value: new THREE.Vector4(...c.socks) },
    uBlaze: { value: c.blaze },
    uDapple: { value: c.dapple },
    uKnee: { value: lm.kneeY },
    uHock: { value: lm.hockY },
    uFetlock: { value: lm.fetlockY },
    uMuzzle: { value: new THREE.Vector3(...lm.muzzle) },
    uEye: { value: new THREE.Vector3(...lm.eye) },
    uPoll: { value: lm.pollY },
    uGirth: { value: (lm.girthZ[0] + lm.girthZ[1]) / 2 },
  };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRest;\nvarying vec3 vRestN;")
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
        #ifdef USE_SKINNING
          vRestN = normalize( mat3( bindMatrix ) * objectNormal );
        #else
          vRestN = objectNormal;
        #endif`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        #ifdef USE_SKINNING
          vRest = ( bindMatrix * vec4( position, 1.0 ) ).xyz;
        #else
          vRest = position;
        #endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vRest;
        varying vec3 vRestN;
        uniform float uPoints, uBlaze, uDapple, uKnee, uHock, uFetlock, uPoll, uGirth;
        uniform vec4 uSocks;
        uniform vec3 uMuzzle, uEye;
        ${NOISE_GLSL}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        {
          vec3 p = vRest;
          bool front = p.z > uGirth;
          float legTop = front ? uKnee : uHock;
          // dark points: lower legs (bays), darker knees for greys
          float lower = 1.0 - smoothstep( legTop - 0.12, legTop + 0.1, p.y );
          diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.025, 0.02, 0.018 ), lower * uPoints );
          // white socks: which leg = (front/hind, left (+x) / right)
          float sockOn = front ? ( p.x > 0.0 ? uSocks.x : uSocks.y ) : ( p.x > 0.0 ? uSocks.z : uSocks.w );
          float sock = 1.0 - smoothstep( uFetlock + 0.05, uFetlock + 0.2 + rn3( p * 30.0 ) * 0.05, p.y );
          diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.86, 0.84, 0.8 ), sock * sockOn );
          // blaze / star down the front of the face
          // the front of the face: facing along the head's forward-up normal (not the jaw or throat)
          vec3 axis = normalize( uMuzzle - vec3( 0.0, uEye.y, uEye.z ) );
          vec3 faceN = normalize( vec3( 0.0, -axis.z, axis.y ) * -1.0 );
          float onFace = step( uMuzzle.y - 0.06, p.y ) * step( p.y, uPoll - 0.05 ) * step( uEye.z - 0.12, p.z ) * smoothstep( 0.25, 0.55, dot( normalize( vRestN ), faceN ) );
          float width = mix( 0.035, 0.07, smoothstep( uMuzzle.y, uEye.y, p.y ) );
          float stripe = 1.0 - smoothstep( width * 0.7, width, abs( p.x ) );
          float starOnly = smoothstep( uEye.y - 0.12, uEye.y + 0.02, p.y ) * ( 1.0 - smoothstep( uEye.y + 0.04, uEye.y + 0.14, p.y ) );
          float blaze = onFace * stripe * mix( starOnly, 1.0, step( 0.9, uBlaze ) ) * step( 0.01, uBlaze );
          diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.88, 0.86, 0.82 ), blaze );
          // soft dark muzzle
          float muz = 1.0 - smoothstep( 0.05, 0.16, length( p - uMuzzle ) );
          diffuseColor.rgb *= 1.0 - 0.45 * muz;
          // dapples (greys) over the barrel and quarters, fading up the neck
          float n = rn3( p * 9.0 ) * 0.65 + rn3( p * 21.0 ) * 0.35;
          float dap = smoothstep( 0.42, 0.62, n ) * smoothstep( legTop, legTop + 0.35, p.y ) * ( 1.0 - smoothstep( 1.3, 1.9, p.y + p.z * 0.4 ) );
          diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * 0.62, dap * uDapple );
          diffuseColor.rgb *= 0.94 + 0.12 * rn3( p * 3.0 );
        }`);
  };
  m.customProgramCacheKey = () => "race_coat";
  return m;
}

// ------------------------------------------------------------------ runners

export interface Runner {
  index: number;
  /** placed on the track (position + heading) */
  root: THREE.Group;
  /** world-space point above the jockey's cap (number tags, camera aim) */
  tagAt(out: THREE.Vector3): THREE.Vector3;
  /** place + animate for this pose; dt = animation time step (0 when frozen) */
  update(pose: RunnerPose, dt: number): void;
  /** forget the previous position (after a time jump: replays, phase changes) */
  reset(): void;
  readonly speed: number;
  readonly yaw: number;
}

const GAITS = ["Idle", "Walk", "Canter", "Gallop"] as const;
type Gait = (typeof GAITS)[number];

function gaitWeights(v: number): Record<Gait, number> {
  const w: Record<Gait, number> = { Idle: 0, Walk: 0, Canter: 0, Gallop: 0 };
  const ramp = (a: number, b: number) => Math.min(1, Math.max(0, (v - a) / (b - a)));
  if (v < 1) {
    const k = ramp(0.15, 1);
    w.Idle = 1 - k;
    w.Walk = k;
  } else if (v < 4) {
    const k = ramp(2.6, 4);
    w.Walk = 1 - k;
    w.Canter = k;
  } else {
    const k = ramp(8, 11);
    w.Canter = 1 - k;
    w.Gallop = k;
  }
  return w;
}

function fallbackHorse(i: number): THREE.Group {
  // a stand-in if the model can't load: plain shapes in the right colours and sizes
  const g = new THREE.Group();
  const coat = new THREE.MeshStandardMaterial({ color: COATS[i].coat, roughness: 0.5 });
  const silks = new THREE.MeshStandardMaterial({ color: HORSES[i].color, roughness: 0.4 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 1.1, 6, 12).rotateX(Math.PI / 2), coat);
  body.position.set(0, 1.25, 0);
  const neck = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.6, 4, 8), coat);
  neck.position.set(0, 1.62, 0.78);
  neck.rotation.x = 0.7;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, 0.55), coat);
  head.position.set(0, 1.85, 1.12);
  head.rotation.x = 0.5;
  g.add(body, neck, head);
  for (const [x, z] of [[0.18, 0.55], [-0.18, 0.55], [0.18, -0.6], [-0.18, -0.6]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.05, 1.05, 6), coat);
    leg.position.set(x, 0.52, z);
    g.add(leg);
  }
  const jockey = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.35, 4, 8).rotateX(1.1), silks);
  jockey.position.set(0, 1.95, 0.05);
  g.add(jockey);
  g.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : null));
  return g;
}

export async function loadRunners(): Promise<Runner[]> {
  const loader = new GLTFLoader(new THREE.LoadingManager());
  loader.setMeshoptDecoder(MeshoptDecoder);
  let gltf: Awaited<ReturnType<GLTFLoader["loadAsync"]>> | null = null;
  let info = DEFAULT_INFO;
  try {
    const [g, j] = await Promise.all([
      loader.loadAsync("/models/race/horse.glb"),
      fetch("/models/race/horse.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    gltf = g;
    if (j?.landmarks) info = { clips: { ...DEFAULT_INFO.clips, ...(j.clips ?? {}) }, landmarks: { ...DEFAULT_INFO.landmarks, ...j.landmarks } };
  } catch (e) {
    console.warn("[race] horse model unavailable, using stand-ins", e);
  }

  return HORSES.map((_, i) => {
    const root = new THREE.Group();
    root.name = `runner_${i + 1}`;
    const lean = new THREE.Group();
    root.add(lean);
    let mixer: THREE.AnimationMixer | null = null;
    const actions = new Map<Gait, THREE.AnimationAction>();
    if (gltf) {
      const model = SkeletonUtils.clone(gltf.scene) as THREE.Group;
      const coat = coatMaterial(i, info);
      const silks = silksTexture(i), cap = capTexture(i), cloth = clothTexture(i);
      const mane = new THREE.Color(COATS[i].mane);
      const swap = (mat: THREE.Material): THREE.Material => {
        switch (mat.name) {
          case "horse_coat": return coat;
          case "horse_hair": return new THREE.MeshPhysicalMaterial({ color: mane, roughness: 0.55, sheen: 0.8, sheenRoughness: 0.4, sheenColor: mane.clone().lerp(new THREE.Color(1, 1, 1), 0.4), side: THREE.DoubleSide });
          case "horse_hoof": return new THREE.MeshStandardMaterial({ color: COATS[i].socks.some(Boolean) ? 0x6b5a48 : 0x2a2420, roughness: 0.55 });
          case "horse_eye": return new THREE.MeshPhysicalMaterial({ color: 0x0a0605, roughness: 0.05, clearcoat: 1 });
          case "tack": return new THREE.MeshStandardMaterial({ color: 0x2a1a10, roughness: 0.5 });
          case "tack_metal": return new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: 0.3, metalness: 1 });
          case "saddlecloth": return new THREE.MeshStandardMaterial({ map: cloth, roughness: 0.75, side: THREE.DoubleSide });
          case "jockey_silks": return new THREE.MeshPhysicalMaterial({ map: silks, roughness: 0.38, sheen: 1, sheenRoughness: 0.3, sheenColor: new THREE.Color(1, 1, 1) });
          case "jockey_cap": return new THREE.MeshPhysicalMaterial({ map: cap, roughness: 0.32, sheen: 1, sheenRoughness: 0.3, sheenColor: new THREE.Color(1, 1, 1) });
          case "jockey_breeches": return new THREE.MeshStandardMaterial({ color: 0xf1eee6, roughness: 0.7 });
          case "jockey_boots": return new THREE.MeshPhysicalMaterial({ color: 0x0d0c0c, roughness: 0.3, clearcoat: 0.8 });
          case "jockey_skin": return new THREE.MeshStandardMaterial({ color: 0xc08a68, roughness: 0.6 });
          case "jockey_goggles": return new THREE.MeshPhysicalMaterial({ color: 0x1a1a1c, roughness: 0.08, metalness: 0.4, clearcoat: 1 });
          default: return mat;
        }
      };
      model.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
      });
      lean.add(model);
      mixer = new THREE.AnimationMixer(model);
      for (const g of GAITS) {
        const clip = gltf.animations.find((a) => a.name === g);
        if (!clip) continue;
        const a = mixer.clipAction(clip);
        a.play();
        a.time = ((i * 0.37 + 0.13) % 1) * clip.duration;
        a.setEffectiveWeight(g === "Idle" ? 1 : 0);
        actions.set(g, a);
      }
    } else lean.add(fallbackHorse(i));

    const p: XZ = { x: 0, z: 0 }, t: XZ = { x: 0, z: 0 };
    let last: RunnerPose | null = null;
    let yaw = 0, speed = 0, leanAng = 0, bob = 0;
    const rate = (g: Gait, v: number) => {
      const c = info.clips[g];
      if (!c?.strideLength) return 1;
      return THREE.MathUtils.clamp((v / c.strideLength) * c.duration, 0.35, 1.8);
    };
    return {
      index: i,
      root,
      get speed() {
        return speed;
      },
      get yaw() {
        return yaw;
      },
      tagAt(out) {
        return out.set(0, 2.75, 0).applyMatrix4(root.matrixWorld);
      },
      reset() {
        last = null;
      },
      update(pose, dt) {
        trackAt(pose.s, pose.off, p, t);
        // heading: along the track, turned a touch by any sideways drift (+off = toward the horse's right)
        let ty = Math.atan2(t.x, t.z);
        if (last && dt > 0 && pose.speed > 0.5) ty -= Math.atan2((pose.off - last.off) / dt, pose.speed);
        if (!last) yaw = ty;
        else {
          const d = Math.atan2(Math.sin(ty - yaw), Math.cos(ty - yaw));
          yaw += d * Math.min(1, dt * 8);
        }
        speed = pose.speed;
        root.position.set(p.x, 0, p.z);
        root.rotation.y = yaw;
        // lean into the (left-hand) turns: top toward +X in the horse's frame
        const want = -Math.atan((speed * speed * curvatureAt(pose.s)) / 9.8) * 0.4;
        leanAng += (want - leanAng) * Math.min(1, dt * 4);
        lean.rotation.z = leanAng;
        if (mixer) {
          const w = gaitWeights(speed);
          for (const [g, a] of actions) {
            a.setEffectiveWeight(w[g]);
            if (g !== "Idle") a.setEffectiveTimeScale(rate(g, Math.max(speed, g === "Walk" ? 1 : g === "Canter" ? 4 : 8)));
          }
          mixer.update(dt);
        } else {
          bob += dt * speed * 1.2;
          lean.position.y = Math.abs(Math.sin(bob)) * Math.min(0.12, speed * 0.01);
        }
        last = { ...pose };
      },
    };
  });
}
