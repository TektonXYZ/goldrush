// The renderer and the post chain:
//   world scene → N8AO ambient occlusion → (clear depth) first-person viewmodel → bloom → exposure →
//   AgX tone mapping → colour grade (saturation / contrast / warm-cool split) → vignette → film grain → SMAA.
// Worlds hand in their own look (PostSettings) on switch; the mine runs brighter exposure + stronger bloom.
import * as THREE from "three";
import {
  BlendFunction, BloomEffect, ClearPass, Effect, EffectComposer, EffectPass, NoiseEffect, RenderPass, SMAAEffect,
  SMAAPreset, ToneMappingEffect, ToneMappingMode, VignetteEffect,
} from "postprocessing";
import { N8AOPostPass } from "n8ao";
import type { PostSettings, Quality } from "./types";

export const DEFAULT_POST: PostSettings = {
  exposure: 1,
  bloomIntensity: 0.55,
  bloomThreshold: 0.85,
  bloomRadius: 0.7,
  aoIntensity: 2.4,
  aoRadius: 1.4,
  vignette: 0.42,
  grain: 0.05,
  saturation: 1.06,
  contrast: 1.05,
  warmth: 0.15,
  tone: "aces",
};

const TONE: Record<PostSettings["tone"], ToneMappingMode> = { aces: ToneMappingMode.ACES_FILMIC, agx: ToneMappingMode.AGX, neutral: ToneMappingMode.NEUTRAL };

class ExposureEffect extends Effect {
  constructor() {
    super("ExposureEffect", /* glsl */ `
      uniform float exposure;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        outputColor = vec4(inputColor.rgb * exposure, inputColor.a);
      }`, { uniforms: new Map([["exposure", new THREE.Uniform(1)]]) });
  }
}

/** Display-referred grade after tone mapping. `flash` tints the whole frame (level-up, blasts). */
class GradeEffect extends Effect {
  constructor() {
    super("GradeEffect", /* glsl */ `
      uniform float saturation;
      uniform float contrast;
      uniform float warmth;
      uniform float flash;
      uniform vec3 flashColor;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 c = inputColor.rgb;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, saturation);
        c = (c - 0.5) * contrast + 0.5;
        float w = clamp(warmth, -1.0, 1.0);
        vec3 shadowTint = w >= 0.0 ? vec3(0.95, 0.98, 1.06) : vec3(1.05, 1.0, 0.95);
        vec3 highTint = w >= 0.0 ? vec3(1.06, 1.0, 0.91) : vec3(0.93, 1.0, 1.07);
        vec3 tint = mix(mix(vec3(1.0), shadowTint, abs(w)), mix(vec3(1.0), highTint, abs(w)), smoothstep(0.08, 0.85, l));
        c *= tint;
        c = mix(c, flashColor, flash);
        outputColor = vec4(max(c, 0.0), inputColor.a);
      }`, {
      uniforms: new Map<string, THREE.Uniform>([
        ["saturation", new THREE.Uniform(1)],
        ["contrast", new THREE.Uniform(1)],
        ["warmth", new THREE.Uniform(0)],
        ["flash", new THREE.Uniform(0)],
        ["flashColor", new THREE.Uniform(new THREE.Color(1, 1, 1))],
      ]),
    });
  }
}

export class Renderer {
  readonly gl: THREE.WebGLRenderer;
  /** the player's eyes */
  readonly camera = new THREE.PerspectiveCamera(72, 1, 0.05, 1200);
  /** first-person hands + tool, drawn over the world with their own camera and a cleared depth buffer */
  readonly vmScene = new THREE.Scene();
  readonly vmCamera = new THREE.PerspectiveCamera(60, 1, 0.01, 20);
  scene: THREE.Scene = new THREE.Scene();
  post: PostSettings = { ...DEFAULT_POST };
  readonly stats = { fps: 0, ms: 0, calls: 0, tris: 0 };
  private composer: EffectComposer;
  private renderPass: RenderPass;
  private aoPass: N8AOPostPass | null = null;
  private bloom: BloomEffect;
  private exposure = new ExposureEffect();
  private grade = new GradeEffect();
  private vignette: VignetteEffect;
  private noise: NoiseEffect;
  private tone: ToneMappingEffect;
  private frames = 0;
  private fpsT = 0;
  private flashT = 0;
  private flashDur = 0;

  constructor(canvas: HTMLCanvasElement, public quality: Quality) {
    const gl = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      stencil: false,
      depth: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: new URLSearchParams(location.search).has("shot"),
    });
    this.gl = gl;
    gl.setPixelRatio(quality.pixelRatio);
    gl.outputColorSpace = THREE.SRGBColorSpace;
    gl.toneMapping = THREE.NoToneMapping;
    gl.shadowMap.enabled = quality.shadows;
    gl.shadowMap.type = THREE.PCFShadowMap;
    gl.info.autoReset = false;

    this.composer = new EffectComposer(gl, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    if (quality.ao) {
      const ao = new N8AOPostPass(this.scene, this.camera, 512, 512);
      ao.configuration.gammaCorrection = false;
      ao.setQualityMode(quality.level === "ultra" ? "High" : quality.level === "high" ? "Medium" : "Low");
      ao.configuration.halfRes = quality.level !== "ultra";
      ao.configuration.screenSpaceRadius = false;
      this.aoPass = ao;
      this.composer.addPass(ao);
    }
    this.composer.addPass(new ClearPass(false, true, false));
    const vm = new RenderPass(this.vmScene, this.vmCamera);
    vm.clearPass.enabled = false;
    vm.ignoreBackground = true;
    this.composer.addPass(vm);

    this.bloom = new BloomEffect({ mipmapBlur: true, intensity: this.post.bloomIntensity, luminanceThreshold: this.post.bloomThreshold, luminanceSmoothing: 0.25, radius: this.post.bloomRadius, levels: 7 });
    const tone = new ToneMappingEffect({ mode: TONE[this.post.tone] });
    this.tone = tone;
    this.vignette = new VignetteEffect({ offset: 0.32, darkness: this.post.vignette });
    this.noise = new NoiseEffect({ blendFunction: BlendFunction.OVERLAY, premultiply: false });
    this.noise.blendMode.opacity.value = this.post.grain;
    const effects: Effect[] = quality.bloom ? [this.bloom] : [];
    this.composer.addPass(new EffectPass(this.camera, ...effects, this.exposure, tone, this.grade, this.vignette, this.noise));
    this.composer.addPass(new EffectPass(this.camera, new SMAAEffect({ preset: quality.level === "low" ? SMAAPreset.MEDIUM : SMAAPreset.HIGH })));

    this.vmScene.add(this.vmCamera);
    this.resize();
    window.addEventListener("resize", () => this.resize());
    this.applyPost();
  }

  /** Switch the world being rendered, with that world's look. */
  setScene(scene: THREE.Scene, post?: Partial<PostSettings>) {
    this.scene = scene;
    (this.renderPass as unknown as { mainScene: THREE.Scene }).mainScene = scene;
    (this.renderPass as unknown as { scene: THREE.Scene }).scene = scene;
    if (this.aoPass) this.aoPass.scene = scene;
    this.post = { ...DEFAULT_POST, ...(post ?? {}) };
    this.applyPost();
  }

  setPost(p: Partial<PostSettings>) {
    Object.assign(this.post, p);
    this.applyPost();
  }

  /** Brief full-screen flash (fades out over `seconds`). */
  flash(color: THREE.ColorRepresentation, strength = 0.6, seconds = 0.5) {
    (this.grade.uniforms.get("flashColor")!.value as THREE.Color).set(color);
    this.grade.uniforms.get("flash")!.value = strength;
    this.flashT = seconds;
    this.flashDur = seconds;
  }

  private applyPost() {
    const p = this.post;
    this.exposure.uniforms.get("exposure")!.value = p.exposure;
    this.bloom.intensity = p.bloomIntensity;
    this.bloom.luminanceMaterial.threshold = p.bloomThreshold;
    (this.bloom as unknown as { mipmapBlurPass?: { radius: number } }).mipmapBlurPass && ((this.bloom as unknown as { mipmapBlurPass: { radius: number } }).mipmapBlurPass.radius = p.bloomRadius);
    this.grade.uniforms.get("saturation")!.value = p.saturation;
    this.grade.uniforms.get("contrast")!.value = p.contrast;
    this.grade.uniforms.get("warmth")!.value = p.warmth;
    this.vignette.darkness = p.vignette;
    this.noise.blendMode.opacity.value = p.grain;
    this.tone.mode = TONE[p.tone] ?? ToneMappingMode.ACES_FILMIC;
    if (this.aoPass) {
      this.aoPass.configuration.intensity = p.aoIntensity;
      this.aoPass.configuration.aoRadius = p.aoRadius;
      this.aoPass.configuration.distanceFalloff = 1;
    }
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.gl.setSize(w, h, false);
    this.composer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.vmCamera.aspect = w / h;
    this.vmCamera.updateProjectionMatrix();
  }

  render(dt: number) {
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - dt);
      const u = this.grade.uniforms.get("flash")!;
      u.value = (u.value as number) * (this.flashDur > 0 ? this.flashT / Math.max(this.flashT + dt, 1e-4) : 0);
    }
    const t0 = performance.now();
    this.gl.info.reset();
    this.composer.render(dt);
    this.stats.calls = this.gl.info.render.calls;
    this.stats.tris = this.gl.info.render.triangles;
    this.stats.ms = performance.now() - t0;
    this.frames++;
    this.fpsT += dt;
    if (this.fpsT >= 0.5) {
      this.stats.fps = Math.round(this.frames / this.fpsT);
      this.frames = 0;
      this.fpsT = 0;
    }
  }
}
