// The developer's statue in the town square: the team's X pfp (TekTonXyz) as a big painted vinyl-figure bust
// (public/models/statue/tekton.glb, built by assets/statue/build.py) on the monument pedestal, facing Main Street
// (west), where the train brings everyone in. His name is on a bronze plaque on the monument's west face and on
// the bust's own base. With the crosshair on either, the lettering glows gold and the bust lights up with a gold
// rim; E or a left click opens his X profile (SurfaceWorld.on.devLink → DEV.url, wired by the game).
import * as THREE from "three";
import { DEV } from "../../../shared/catalog";
import type { Interactable, SurfaceWorld, WorldContext } from "../../core/types";
import { canvasTexture, paintDevNameplate, paintDevPlaque, type DevPlaqueMaps } from "./signs";

export interface DevStatue {
  group: THREE.Group;
  update(dt: number, t: number): void;
  dispose(): void;
}

/** monument-local numbers (town.glb `monument`: +Z is the leaderboard front, the west face is local -Z) */
const PEDESTAL_TOP = 4.52;
const DIE_WEST_Z = -1.25;
/** the plaque: outer size incl. its brass frame, centre height, frame width, face + frame depth. Covers the old dedication. */
const PLAQUE = { w: 2.9, h: 1.66, y: 2.3, frame: 0.07, face: 0.05, depth: 0.09 };
const GOLD = new THREE.Color("#ffc35a");

export async function createDevStatue(
  ctx: WorldContext,
  monument: THREE.Object3D,
  interactables: Interactable[],
  getOn: () => SurfaceWorld["on"],
): Promise<DevStatue> {
  const group = new THREE.Group();
  group.name = "dev_statue";
  monument.updateMatrixWorld(true);
  const facing = monument.rotation.y + Math.PI; // the monument's west face (local -Z)
  const textures: THREE.Texture[] = [];
  const materials: THREE.Material[] = [];
  const rim = { hi: { value: 0 }, color: { value: GOLD.clone() } };

  const tex = (c: HTMLCanvasElement, srgb: boolean, flipY: boolean) => {
    const t = canvasTexture(c, ctx.quality.anisotropy);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.flipY = flipY;
    t.needsUpdate = true;
    textures.push(t);
    return t;
  };
  /** raised gold lettering on bronze: albedo, gold glow on hover, bump for the relief, roughness/metalness per letter */
  const plateMaterial = (maps: DevPlaqueMaps, flipY: boolean, bumpScale: number) => {
    const orm = tex(maps.orm, false, flipY);
    const m = new THREE.MeshStandardMaterial({
      map: tex(maps.color, true, flipY),
      emissiveMap: tex(maps.glow, true, flipY),
      emissive: GOLD,
      emissiveIntensity: 0,
      roughnessMap: orm,
      metalnessMap: orm,
      roughness: 1,
      metalness: 1,
      bumpMap: tex(maps.bump, false, flipY),
      bumpScale,
    });
    m.name = "dev_plaque";
    materials.push(m);
    return m;
  };

  // ---------------- the bust, on the pedestal, facing west
  const statue = await ctx.assets.model("statue/tekton.glb");
  statue.name = "tekton_statue";
  statue.position.copy(monument.localToWorld(new THREE.Vector3(0, PEDESTAL_TOP, 0)));
  statue.rotation.set(0, facing, 0);
  group.add(statue);
  statue.updateMatrixWorld(true);

  let plateMat: THREE.MeshStandardMaterial | null = null;
  const rimmed = new Map<THREE.Material, THREE.Material>();
  statue.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = mesh.receiveShadow = true;
    if (mesh.name === "nameplate_face") {
      mesh.geometry.computeBoundingBox();
      const s = mesh.geometry.boundingBox!.getSize(new THREE.Vector3());
      const w = Math.max(s.x, s.z);
      plateMat = plateMaterial(paintDevNameplate(DEV, w > 1e-3 ? s.y / w : 0.2), false, 1.2);
      mesh.material = plateMat;
      return;
    }
    const swap = (m: THREE.Material) => {
      let r = rimmed.get(m);
      if (!r) {
        r = withRim(m, rim.hi, rim.color);
        rimmed.set(m, r);
        materials.push(r);
      }
      return r;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  });

  // ---------------- the plaque on the monument's west face (in front of the old dedication plaque)
  const plaque = new THREE.Group();
  plaque.name = "dev_plaque";
  plaque.position.copy(monument.localToWorld(new THREE.Vector3(0, PLAQUE.y, DIE_WEST_Z)));
  plaque.rotation.set(0, facing, 0);
  const pw = PLAQUE.w - 2 * PLAQUE.frame;
  const ph = PLAQUE.h - 2 * PLAQUE.frame;
  const plaqueMat = plateMaterial(paintDevPlaque(DEV, ph / pw), true, 2.2);
  const edge = new THREE.MeshStandardMaterial({ color: "#3a2a1b", metalness: 0.75, roughness: 0.5 });
  materials.push(edge);
  // BoxGeometry groups: +x, -x, +y, -y, +z (the face), -z
  const face = new THREE.Mesh(new THREE.BoxGeometry(pw, ph, PLAQUE.face), [edge, edge, edge, edge, plaqueMat, edge]);
  face.position.z = PLAQUE.face / 2;
  const brass = ctx.materials.get("brass");
  const bar = (w: number, h: number, x: number, y: number) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, PLAQUE.depth), brass);
    b.position.set(x, y, PLAQUE.depth / 2);
    return b;
  };
  const fy = (PLAQUE.h - PLAQUE.frame) / 2, fx = (PLAQUE.w - PLAQUE.frame) / 2;
  plaque.add(face, bar(PLAQUE.w, PLAQUE.frame, 0, fy), bar(PLAQUE.w, PLAQUE.frame, 0, -fy), bar(PLAQUE.frame, ph, -fx, 0), bar(PLAQUE.frame, ph, fx, 0));
  plaque.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = true;
  });
  group.add(plaque);
  plaque.updateMatrixWorld(true);

  // ---------------- interactables: one shared hover state, so moving between them never flickers
  const hovered = new Set<string>();
  const add = (id: string, position: THREE.Vector3, radius: number) => {
    interactables.push({
      id,
      position,
      radius,
      click: true,
      prompt: () => `Open ${DEV.handle} on X`,
      onHover: (on) => {
        if (on) hovered.add(id);
        else hovered.delete(id);
      },
      onInteract: () => getOn().devLink?.(),
    });
  };
  // slightly in front of the surfaces (the picker's occlusion ray must not start inside the plinth)
  const front = PLAQUE.depth + 0.3;
  add("dev_plaque", plaque.localToWorld(new THREE.Vector3(0, 0.08, front)), 10);
  add("dev_plaque_l", plaque.localToWorld(new THREE.Vector3(-0.95, -0.05, front)), 10);
  add("dev_plaque_r", plaque.localToWorld(new THREE.Vector3(0.95, -0.05, front)), 10);
  const anchor = (name: string, fallback: THREE.Vector3) => {
    const o = statue.getObjectByName(name);
    return o ? o.getWorldPosition(new THREE.Vector3()) : statue.localToWorld(fallback);
  };
  add("dev_statue", anchor("head_anchor", new THREE.Vector3(0, 1.93, 0.76)), 16);
  add("dev_statue_chest", statue.localToWorld(new THREE.Vector3(0, 0.8, 0.58)), 14);
  add("dev_statue_plate", anchor("plate_anchor", new THREE.Vector3(0, 0.18, 0.9)), 12);

  let glow = 0;
  return {
    group,
    update(dt, t) {
      const target = hovered.size ? 1 : 0;
      glow += (target - glow) * (1 - Math.exp(-dt * 9));
      if (glow < 1e-3 && target === 0) glow = 0;
      rim.hi.value = glow;
      const pulse = 1 + 0.12 * Math.sin(t * 5.5);
      plaqueMat.emissiveIntensity = glow * 2.8 * pulse;
      if (plateMat) plateMat.emissiveIntensity = glow * 2.6 * pulse;
    },
    dispose() {
      for (const t of textures) t.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

/**
 * A copy of a lit material with a gold fresnel rim + a soft emissive lift, driven by one shared uniform (0..1) so the
 * whole bust lights up together. The surface's atmosphere patch chains on top (patchMaterial keeps onBeforeCompile).
 */
function withRim(src: THREE.Material, hi: { value: number }, color: { value: THREE.Color }): THREE.Material {
  const m = src.clone();
  if (!(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return m;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    shader.uniforms.uDevHi = hi;
    shader.uniforms.uDevHiColor = color;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uDevHi;\nuniform vec3 uDevHiColor;")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
	float devRim = pow( 1.0 - saturate( dot( normal, normalize( vViewPosition ) ) ), 2.0 );
	totalEmissiveRadiance += uDevHiColor * uDevHi * ( 0.06 + 3.4 * devRim );`,
      );
  };
  const key = m.customProgramCacheKey();
  m.customProgramCacheKey = () => `${key}|devrim`;
  return m;
}
