// Flat-colour stand-in for the PBR material library, used only until src/core/materials.ts (photoscanned
// texture sets) exists. Same interface, same names, so nothing else changes when the real one lands.
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { MaterialLibrary, MaterialOpts, Quality } from "./types";

type Spec = { color: string; rough: number; metal?: number; emissive?: string; transparent?: boolean; opacity?: number };

const SPECS: Record<string, Spec> = {
  paint_yellow: { color: "#e8b400", rough: 0.55 }, paint_orange: { color: "#e06a12", rough: 0.55 }, paint_red: { color: "#b3261e", rough: 0.55 },
  paint_white: { color: "#e6e4dc", rough: 0.6 }, paint_black: { color: "#1c1d1f", rough: 0.55 }, paint_green: { color: "#2f5d3a", rough: 0.6 },
  paint_blue: { color: "#1f4e8c", rough: 0.55 }, paint_grey: { color: "#6b6f74", rough: 0.6 },
  steel: { color: "#8c9196", rough: 0.42, metal: 1 }, steel_dark: { color: "#3c3f43", rough: 0.5, metal: 1 }, galvanized: { color: "#a9adb0", rough: 0.5, metal: 1 },
  chrome: { color: "#d7dbe0", rough: 0.12, metal: 1 }, rust: { color: "#7a3d1c", rough: 0.85, metal: 0.4 }, cast_iron: { color: "#2e2f31", rough: 0.7, metal: 0.8 },
  copper: { color: "#b8683f", rough: 0.35, metal: 1 }, brass: { color: "#b5953f", rough: 0.35, metal: 1 }, gold: { color: "#f2c14e", rough: 0.22, metal: 1 },
  aluminium: { color: "#c4c8cc", rough: 0.4, metal: 1 },
  rubber: { color: "#151515", rough: 0.9 }, hose_red: { color: "#9e1f1a", rough: 0.6 }, hose_yellow: { color: "#d9a400", rough: 0.6 }, cable: { color: "#111111", rough: 0.7 },
  plastic_black: { color: "#1a1a1a", rough: 0.5 }, plastic_yellow: { color: "#e8b400", rough: 0.45 },
  wood_timber: { color: "#8a6a45", rough: 0.85 }, wood_planks: { color: "#7d6650", rough: 0.85 }, wood_dark: { color: "#4a3626", rough: 0.8 },
  wood_painted_white: { color: "#d8d2c4", rough: 0.8 }, wood_painted_red: { color: "#8e2f24", rough: 0.8 }, wood_painted_green: { color: "#3d5a3c", rough: 0.8 },
  concrete: { color: "#8f8c86", rough: 0.9 }, brick: { color: "#8a4a36", rough: 0.9 }, corrugated: { color: "#8d8f8e", rough: 0.55, metal: 0.8 },
  roof_shingle: { color: "#4b4642", rough: 0.9 }, canvas: { color: "#b9ab8c", rough: 0.95 },
  glass: { color: "#c9dbe6", rough: 0.05, transparent: true, opacity: 0.25 }, glass_dark: { color: "#1b2026", rough: 0.08 },
  rock: { color: "#6e665c", rough: 0.92 }, rock_dark: { color: "#3b3a38", rough: 0.9 }, rock_red: { color: "#7c4a35", rough: 0.92 }, rock_pale: { color: "#a39e94", rough: 0.88 },
  gravel: { color: "#7a7268", rough: 0.95 }, dirt: { color: "#6b5640", rough: 0.95 },
  coal_ore: { color: "#141416", rough: 0.35 }, iron_ore: { color: "#8a3f26", rough: 0.6, metal: 0.3 }, silver_ore: { color: "#cfd5da", rough: 0.3, metal: 0.8 },
  gold_ore: { color: "#e3b23c", rough: 0.3, metal: 1 },
  skin: { color: "#c69476", rough: 0.6 }, fabric_hivis: { color: "#f26b1d", rough: 0.8 }, fabric_shirt: { color: "#5c6f86", rough: 0.85 },
  fabric_denim: { color: "#33465e", rough: 0.85 }, leather: { color: "#5a3b26", rough: 0.6 }, helmet_yellow: { color: "#f2c200", rough: 0.35 },
  helmet_white: { color: "#ecebe6", rough: 0.35 }, fabric_glove: { color: "#a8875a", rough: 0.85 },
  emit_warm: { color: "#ffd9a0", rough: 0.4, emissive: "#ffb46b" }, emit_white: { color: "#ffffff", rough: 0.4, emissive: "#f2f6ff" },
  emit_red: { color: "#ff3b30", rough: 0.4, emissive: "#ff2a1f" }, emit_green: { color: "#3dff7a", rough: 0.4, emissive: "#2bff6a" },
  emit_amber: { color: "#ffb000", rough: 0.4, emissive: "#ff9a00" }, emit_screen: { color: "#0b1418", rough: 0.2, emissive: "#0d2a33" },
  sign_face: { color: "#d8cbb0", rough: 0.85 },
};

export function createFallbackMaterials(renderer: THREE.WebGLRenderer, _quality: Quality): MaterialLibrary {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const cache = new Map<string, THREE.Material>();

  function make(name: string, opts?: MaterialOpts): THREE.Material {
    const s = SPECS[name];
    if (!s) {
      console.warn(`[materials] unknown library material "${name}"`);
      return new THREE.MeshStandardMaterial({ color: 0x888888, roughness: 0.7, name });
    }
    const m = new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(s.color),
      roughness: s.rough,
      metalness: s.metal ?? 0,
      transparent: !!s.transparent,
      opacity: s.opacity ?? 1,
    });
    if (opts?.tint) m.color.multiply(new THREE.Color(opts.tint));
    if (s.emissive) {
      m.emissive = new THREE.Color(s.emissive);
      m.emissiveIntensity = opts?.emissive ?? 2;
    }
    return m;
  }

  const lib: MaterialLibrary = {
    ready: Promise.resolve(),
    envMap: env,
    get(name, opts) {
      const key = `${name}|${opts?.tint ?? ""}|${opts?.emissive ?? ""}`;
      let m = cache.get(key);
      if (!m) {
        m = make(name, opts);
        cache.set(key, m);
      }
      return m;
    },
    apply(root) {
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const swap = (mat: THREE.Material) => {
          const n = mat.name.replace(/\.\d+$/, "");
          if (n.startsWith("label_") || n.startsWith("custom_") || !SPECS[n]) return mat;
          const lm = lib.get(n);
          return n === "sign_face" || n === "emit_screen" ? lm.clone() : lm;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
      });
    },
    triplanar(name, opts) {
      return lib.get(name, opts);
    },
    async sky() {
      const bg = new THREE.Color("#c9b393");
      const t = new THREE.DataTexture(new Uint8Array([bg.r * 255, bg.g * 255, bg.b * 255, 255]), 1, 1);
      t.needsUpdate = true;
      return { background: t, environment: env };
    },
  };
  return lib;
}
