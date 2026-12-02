// Model + texture loading. Every Blender export is meshopt-compressed; materials are swapped to the PBR
// library once per file (shared by all clones), except sign_face / emit_screen which each instance gets its
// own copy of (every sign and screen shows different content).
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import type { Assets, GLTF, MaterialLibrary, Quality } from "./types";

const PER_INSTANCE = /^(sign_face|emit_screen)/;

export function createAssets(materials: MaterialLibrary, quality: Quality, base = "/models/"): Assets {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const texLoader = new THREE.TextureLoader();
  const files = new Map<string, Promise<GLTF | null>>();
  const loaded = new Map<string, GLTF | null>();
  const textures = new Map<string, Promise<THREE.Texture>>();

  function glbOrNull(path: string): Promise<GLTF | null> {
    let p = files.get(path);
    if (!p) {
      p = loader.loadAsync(base + path).then(
        (g) => {
          materials.apply(g.scene);
          g.scene.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
              m.castShadow = true;
              m.receiveShadow = true;
            }
          });
          loaded.set(path, g);
          return g;
        },
        (e) => {
          console.warn(`[assets] couldn't load ${path}:`, e?.message ?? e);
          loaded.set(path, null);
          return null;
        },
      );
      files.set(path, p);
    }
    return p;
  }

  function findNode(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
    return root.getObjectByName(name) ?? root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name));
  }

  function placeholder(ref: string): THREE.Object3D {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ color: 0xff00ff, roughness: 0.6 }));
    m.name = `missing:${ref}`;
    m.userData.placeholder = true;
    return m;
  }

  function uniquify(root: THREE.Object3D) {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const swap = (mat: THREE.Material) => (PER_INSTANCE.test(mat.name) ? mat.clone() : mat);
      m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
    });
  }

  return {
    async glb(path) {
      const g = await glbOrNull(path);
      if (!g) throw new Error(`model ${path} unavailable`);
      return g;
    },
    async model(ref) {
      const [path, node] = ref.split("#");
      const g = await glbOrNull(path);
      if (!g) return placeholder(ref);
      const src = node ? findNode(g.scene, node) : g.scene;
      if (!src) {
        console.warn(`[assets] ${path} has no node "${node}"`);
        return placeholder(ref);
      }
      let skinned = false;
      src.traverse((o) => ((o as THREE.SkinnedMesh).isSkinnedMesh ? (skinned = true) : undefined));
      const clone = skinned ? SkeletonUtils.clone(src) : src.clone(true);
      if (node) clone.position.set(0, 0, 0); // kit nodes may be laid out anywhere in the file
      // GLTFLoader makes repeated names unique ("bulb", "bulb_1", ...) and keeps the exported one in
      // userData.name. Static kits get their exact names back so per-model lookups ("bulb") work; files with
      // animations keep the unique names their tracks are bound to.
      if (!g.animations.length) clone.traverse((o) => {
        const n = o.userData?.name;
        if (o !== clone && typeof n === "string" && n) o.name = THREE.PropertyBinding.sanitizeNodeName(n);
      });
      uniquify(clone);
      return clone;
    },
    async clips(path) {
      const g = await glbOrNull(path);
      return g ? g.animations : [];
    },
    texture(url, opts) {
      const key = `${url}|${opts?.srgb ?? true}|${opts?.repeat ?? 1}|${opts?.flipY ?? true}`;
      let p = textures.get(key);
      if (!p) {
        p = texLoader.loadAsync(url).then((t) => {
          t.colorSpace = opts?.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
          t.anisotropy = quality.anisotropy;
          t.flipY = opts?.flipY ?? true;
          if (opts?.repeat) {
            t.wrapS = t.wrapT = THREE.RepeatWrapping;
            t.repeat.set(opts.repeat, opts.repeat);
          }
          return t;
        });
        textures.set(key, p);
      }
      return p;
    },
    has(path, name) {
      const g = loaded.get(path);
      if (!g) return false;
      return name ? !!findNode(g.scene, name) : true;
    },
  };
}
