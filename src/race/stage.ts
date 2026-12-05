// GoldRush Downs on screen: the scene (scenery.ts), the five runners (horses.ts), kicked-up dust, the sun + sky
// shared with the surface, and the broadcast director. update() poses everything for a server time; render()
// draws the picture into an HDR target and finishes it (tone map, grade, vignette, grain, the photo's sepia,
// optionally the broadcast graphics) into a render target or a region of the screen.
import * as THREE from "three";
import { HORSE_COUNT, RACE_EVERY_MS, RACE_RUN_MS, nextRaceId, raceStart, type RaceBoard } from "../../shared/race";
import type { Assets, MaterialLibrary, Quality } from "../core/types";
import { createSkyDome, patchTree, type AtmoUniforms, type SkySetup } from "../worlds/surface/atmosphere";
import type { TerrainTextures } from "../worlds/surface/terrainMaterial";
import { Director, planShot, type ShotPlan } from "./director";
import { Dust } from "./dust";
import { loadRunners, type Runner } from "./horses";
import type { BroadcastInfo, Tag } from "./overlay";
import { buildScenery, type Scenery } from "./scenery";
import { momentOf, paradePose, postPose, type RaceMoment, type RunnerPose } from "./timeline";
import { TRACK } from "./track";

export interface StageDeps {
  materials: MaterialLibrary;
  assets: Assets;
  quality: Quality;
  sky: SkySetup;
  atmo: AtmoUniforms;
  terrainTextures: TerrainTextures | null;
}

export interface RenderOut {
  /** null = the screen (a region of the canvas, in drawing-buffer pixels from the bottom left) */
  target: THREE.WebGLRenderTarget | null;
  x: number;
  y: number;
  w: number;
  h: number;
  /** broadcast graphics composited over the picture (straight alpha, sRGB) */
  overlay: THREE.Texture | null;
}

const FINISH_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tOverlay;
  uniform float uOverlay, uExposure, uSepia, uEncode, uTime;
  uniform vec2 uRes;
  varying vec2 vUv;
  vec3 aces( vec3 x ) { return clamp( ( x * ( 2.51 * x + 0.03 ) ) / ( x * ( 2.43 * x + 0.59 ) + 0.14 ), 0.0, 1.0 ); }
  vec3 toSRGB( vec3 c ) { return mix( c * 12.92, 1.055 * pow( c, vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, c ) ); }
  void main() {
    vec3 c = texture2D( tScene, vUv ).rgb * uExposure;
    c = aces( c );
    float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
    c = max( mix( vec3( l ), c, 1.07 ), 0.0 );
    c *= vec3( 1.035, 1.0, 0.94 );
    // the photo: a warm monochrome print
    c = mix( c, vec3( l * 1.08, l * 0.96, l * 0.8 ), uSepia );
    vec2 q = vUv - 0.5;
    c *= 1.0 - dot( q, q ) * 0.6;
    float n = fract( sin( dot( floor( vUv * uRes ) + fract( uTime ) * 91.0, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
    c += ( n - 0.5 ) * 0.018;
    if ( uOverlay > 0.5 ) {
      vec4 o = texture2D( tOverlay, vUv );
      c = mix( c, o.rgb, o.a );
    }
    c = clamp( c, 0.0, 1.0 );
    gl_FragColor = vec4( uEncode > 0.5 ? toSRGB( c ) : c, 1.0 );
  }`;

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export class RaceStage {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.3, 5200);
  info: BroadcastInfo | null = null;
  /** QA: force a camera (dev/race.html?shot=) */
  debugKind: ShotPlan["kind"] | null = null;
  private root = new THREE.Group();
  private director = new Director();
  private dust = new Dust();
  private sun: THREE.DirectionalLight;
  private poses: RunnerPose[] = [...Array(HORSE_COUNT)].map(() => ({ s: 0, off: 0, speed: 0, d: -1 }));
  private emitAcc = new Float64Array(HORSE_COUNT);
  private lastKey = "";
  private crowdT = 0;
  private sepia = 0;
  private hdr: THREE.WebGLRenderTarget | null = null;
  private finish: THREE.ShaderMaterial;
  private finishScene = new THREE.Scene();
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private sunDir: THREE.Vector3;
  private tmp = new THREE.Vector3();
  private look = new THREE.Vector3();
  private blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);

  private constructor(private deps: StageDeps, private runners: Runner[], private scenery: Scenery) {
    const { sky, atmo, quality } = deps;
    this.scene.name = "race";
    this.blank.needsUpdate = true;
    // turn the whole place so the sun sits behind the main broadcast cameras (they look toward −Z), off to one side
    this.sunDir = sky.sunDir.clone().normalize();
    this.root.rotation.y = Math.atan2(this.sunDir.x, this.sunDir.z) - Math.atan2(0.77, 0.64);
    this.scene.add(this.root);
    this.root.add(scenery.group);
    for (const r of runners) this.root.add(r.root);
    this.root.add(this.dust.mesh);

    this.scene.add(createSkyDome(sky, { clamp: 14, radius: 5000 }));
    this.scene.environment = sky.environment;
    this.scene.environmentRotation.set(0, sky.rotationY, 0);
    this.scene.environmentIntensity = 1.65;
    const avg = sky.horizon.reduce((a, v) => a.add(v), new THREE.Vector3()).divideScalar(sky.horizon.length);
    this.scene.fog = new THREE.Fog(new THREE.Color(avg.x, avg.y, avg.z), 400, 9000);
    this.scene.onBeforeRender = () => (atmo.uAtmoOn.value = 1);
    this.scene.onAfterRender = () => (atmo.uAtmoOn.value = 0);

    this.sun = new THREE.DirectionalLight(sky.sunColor, sky.sunIntensity);
    this.sun.castShadow = quality.shadows;
    const size = quality.level === "low" ? 1024 : 2048;
    this.sun.shadow.mapSize.set(size, size);
    const sc = this.sun.shadow.camera;
    sc.left = -42;
    sc.right = 42;
    sc.top = 42;
    sc.bottom = -42;
    sc.near = 1;
    sc.far = 700;
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.035;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(new THREE.HemisphereLight(0xa8bcd8, 0x705a42, 0.9));
    this.dust.uniforms.uSun.value.copy(sky.sunColor);

    this.finish = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null },
        tOverlay: { value: this.blank },
        uOverlay: { value: 0 },
        uExposure: { value: 1.1 },
        uSepia: { value: 0 },
        uEncode: { value: 0 },
        uTime: { value: 0 },
        uRes: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }",
      fragmentShader: FINISH_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.finish);
    quad.frustumCulled = false;
    this.finishScene.add(quad);
  }

  static async create(deps: StageDeps): Promise<RaceStage> {
    const [runners, scenery] = await Promise.all([
      loadRunners(),
      buildScenery({ materials: deps.materials, assets: deps.assets, atmo: deps.atmo, terrainTextures: deps.terrainTextures, quality: deps.quality }),
    ]);
    patchTree(scenery.group, deps.atmo);
    return new RaceStage(deps, runners, scenery);
  }

  /** pose everything for server time `now`; dt = real seconds since the last update */
  update(boardIn: RaceBoard | null, now: number, myHorse: number | null, dt: number): BroadcastInfo {
    // no board yet: the schedule alone still gives the parade + post
    const nid = nextRaceId(now);
    const board: RaceBoard = boardIn ?? { everyMs: RACE_EVERY_MS, runMs: RACE_RUN_MS, next: { id: nid, startAt: raceStart(nid) }, live: null, recent: [] };
    const m: RaceMoment = momentOf(board, now);
    let plan: ShotPlan = planShot(m, now);
    if (this.debugKind) plan = { ...plan, kind: this.debugKind, key: `dbg-${this.debugKind}` };
    const cut = plan.key !== this.lastKey;
    if (cut) {
      for (const r of this.runners) r.reset();
      // jumps in time (into the photo, the replay, the next phase) leave no stale dust behind
      if (!(this.lastKey.startsWith("run-") && plan.key.startsWith("run-")) && !(this.lastKey === "off" && plan.key.startsWith("run-"))) this.dust.clear();
    }
    this.lastKey = plan.key;
    const run = m.run;
    const T = plan.raceT;
    const racing = !!run && T !== null && T >= 0 && (m.phase === "running" || m.phase === "results");
    for (let h = 0; h < HORSE_COUNT; h++) {
      if (racing) run!.pose(h, T!, this.poses[h]);
      else if (m.phase === "post") postPose(h, this.poses[h]);
      else paradePose(h, now, this.poses[h]);
    }
    const animDt = cut ? 0 : dt * plan.rate;
    for (let h = 0; h < HORSE_COUNT; h++) this.runners[h].update(this.poses[h], animDt);

    // gate, crowd, dust
    this.scenery.setGate(racing ? T! : -1, m.phase !== "results" && (!racing || T! < 25_000));
    let cheer = 0.06;
    if (m.phase === "post") cheer = m.toOff < 12_000 ? 0.35 : 0.14;
    if (racing) {
      const home = run!.firstHome;
      cheer = T! < home ? 0.2 + 0.8 * smooth(home - 16_000, home, T!) : 1 - 0.85 * smooth(home + 2500, home + 22_000, T!);
    }
    this.crowdT += animDt;
    this.scenery.setCrowd(this.crowdT, cheer);
    for (let h = 0; h < HORSE_COUNT; h++) {
      const r = this.runners[h];
      if (r.speed < 5 || animDt <= 0) continue;
      this.emitAcc[h] += r.speed * 1.9 * animDt;
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
      while (this.emitAcc[h] >= 1) {
        this.emitAcc[h] -= 1;
        this.dust.emit(r.root.position.x, r.root.position.z, fx, fz, r.speed, 0.7 + r.speed / 30);
      }
    }
    this.dust.update(animDt);

    // camera (local → world through the turned root), a breath of handheld on the tracking shots
    const cam = this.director.frame(plan, this.poses, run?.winner ?? null, now, dt);
    this.root.updateMatrixWorld();
    const shake = plan.kind === "back-track" || plan.kind === "stretch" || plan.kind === "replay" || plan.kind === "card" ? 0.03 : 0;
    const t = now / 1000;
    this.camera.position.copy(cam.pos).add(this.tmp.set(Math.sin(t * 1.7) * shake, Math.sin(t * 2.3 + 1) * shake, Math.sin(t * 1.3 + 2) * shake));
    this.root.localToWorld(this.camera.position);
    this.root.localToWorld(this.look.copy(cam.look));
    this.camera.lookAt(this.look);
    this.camera.fov = cam.fov;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    // the sun's shadow box follows what we're looking at
    this.sun.target.position.copy(this.look).setY(0);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir, 320);
    this.sun.target.updateMatrixWorld();
    this.sepia += ((plan.label === "PHOTO FINISH" ? 1 : 0) - this.sepia) * (cut ? 1 : Math.min(1, dt * 6));

    // what the graphics need
    const order = racing ? run!.orderAt(T!) : [...Array(HORSE_COUNT).keys()];
    const lead = racing ? Math.max(...this.poses.map((p) => p.d)) : 0;
    const result = run && m.phase === "results" ? { order: run.order, margin: (((run.finishT[run.order[1]] - run.finishT[run.order[0]]) / 1000) * 16.5) / 2.4 } : null;
    const tags: Tag[] = this.runners.map((r, h) => {
      r.root.updateMatrixWorld();
      r.tagAt(this.tmp);
      const dist = this.tmp.distanceTo(this.camera.position);
      this.tmp.project(this.camera);
      return { h, x: (this.tmp.x + 1) / 2, y: (1 - this.tmp.y) / 2, dist, visible: this.tmp.z < 1 && Math.abs(this.tmp.x) < 1.05 && Math.abs(this.tmp.y) < 1.05 && dist < 260 };
    });
    this.info = {
      phase: m.phase,
      raceId: m.raceId,
      plan,
      toOff: m.toOff,
      raceT: racing ? T : null,
      order,
      result,
      togo: racing ? Math.max(0, TRACK.raceLen - lead) : null,
      tags,
      myHorse,
      recent: board.recent,
      nextIn: board.next.startAt - now,
    };
    return this.info;
  }

  render(gl: THREE.WebGLRenderer, out: RenderOut) {
    const w = Math.max(16, Math.round(out.w)), h = Math.max(16, Math.round(out.h));
    if (Math.abs(this.camera.aspect - w / h) > 1e-4) {
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    if (!this.hdr) {
      this.hdr = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: this.deps.quality.level === "low" ? 0 : 4, depthBuffer: true });
      this.hdr.texture.name = "race_hdr";
    } else if (this.hdr.width !== w || this.hdr.height !== h) this.hdr.setSize(w, h);
    const prevTarget = gl.getRenderTarget();
    const prevAuto = gl.autoClear;
    const vp = gl.getViewport(new THREE.Vector4());
    const sc = gl.getScissor(new THREE.Vector4());
    const scTest = gl.getScissorTest();
    gl.autoClear = true;
    gl.setRenderTarget(this.hdr);
    gl.render(this.scene, this.camera);
    const u = this.finish.uniforms;
    u.tScene.value = this.hdr.texture;
    u.tOverlay.value = out.overlay ?? this.blank;
    u.uOverlay.value = out.overlay ? 1 : 0;
    u.uSepia.value = this.sepia;
    u.uEncode.value = out.target ? 0 : 1;
    u.uTime.value = performance.now() / 1000;
    (u.uRes.value as THREE.Vector2).set(w, h);
    gl.setRenderTarget(out.target);
    if (!out.target) {
      const pr = gl.getPixelRatio();
      gl.setViewport(out.x / pr, out.y / pr, w / pr, h / pr);
      gl.setScissor(out.x / pr, out.y / pr, w / pr, h / pr);
      gl.setScissorTest(true);
    }
    gl.render(this.finishScene, this.ortho);
    gl.setRenderTarget(prevTarget);
    gl.setViewport(vp);
    gl.setScissor(sc);
    gl.setScissorTest(scTest);
    gl.autoClear = prevAuto;
  }
}
