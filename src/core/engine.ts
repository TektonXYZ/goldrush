// Boots everything a world needs: quality → renderer → material library → assets → particles → audio →
// input → the first-person body. Used by the game (src/main.ts) and by every dev page (dev/harness.ts).
import type * as THREE from "three";
import { createAssets } from "./assets";
import { createAudio } from "./audio";
import { createFx } from "./fx";
import { Input } from "./input";
import { createFallbackMaterials } from "./materials-fallback";
import { Physics } from "./physics";
import { Player } from "./player";
import { detectQuality } from "./quality";
import { Renderer } from "./renderer";
import type { MaterialLibrary, Quality, WorldContext } from "./types";

export interface Engine {
  renderer: Renderer;
  input: Input;
  player: Player;
  ctx: WorldContext;
  quality: Quality;
}

/** The photoscanned library (src/core/materials.ts) when it exists, else flat colours. */
export async function loadMaterials(gl: THREE.WebGLRenderer, quality: Quality): Promise<MaterialLibrary> {
  const mods = import.meta.glob("./materials.ts");
  const load = mods["./materials.ts"];
  if (load) {
    try {
      const m = (await load()) as { createMaterials?: (gl: THREE.WebGLRenderer, q: Quality) => MaterialLibrary };
      if (typeof m.createMaterials === "function") return m.createMaterials(gl, quality);
    } catch (e) {
      console.warn("[engine] material library failed to load, using flat colours", e);
    }
  }
  return createFallbackMaterials(gl, quality);
}

export async function createEngine(canvas: HTMLCanvasElement, quality: Quality = detectQuality()): Promise<Engine> {
  const renderer = new Renderer(canvas, quality);
  const materials = await loadMaterials(renderer.gl, quality);
  const assets = createAssets(materials, quality);
  const fx = createFx(quality);
  const audio = createAudio();
  const input = new Input(canvas);
  const player = new Player(new Physics());
  return { renderer, input, player, quality, ctx: { renderer: renderer.gl, quality, assets, materials, audio, fx } };
}
