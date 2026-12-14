// Machines at the work faces. Real models come from machines/<id>.glb (Work / Idle clips, empties fx_work,
// fx_ore, light_*, op, crew_*, snd); until a model exists an animated procedural stand-in of the right kind
// and size takes its place. Crews/operators come from characters/miner.glb (Swing / Drill / Operate / Sit, with
// the pickaxe, shovel or jackhammer in hand), with a procedural miner as the stand-in.
import * as THREE from "three";
import { MACHINES, type MachineId } from "../../../shared/catalog";
import type { MaterialLibrary, WorldContext } from "../../core/types";
import { boxGeo, cylGeo } from "./kit";

export interface Rig {
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer | null;
  work: THREE.AnimationAction | null;
  idle: THREE.AnimationAction | null;
  /** procedural animation for stand-ins: (dt, working 0..1) */
  procedural: ((dt: number, w: number) => void) | null;
  standIn: boolean;
  /** the rig's optional one-shot "Fire" clip (the Powder Crew's blast), or the stand-in's version of it */
  fire?: (() => void) | null;
}

export type MinerPose = "Swing" | "Drill" | "Operate" | "Sit";
export type HeldProp = "pickaxe" | "shovel" | "jackhammer" | null;

// ---------------------------------------------------------------- miner

export async function loadMiner(ctx: WorldContext, pose: MinerPose, held: HeldProp = pose === "Swing" ? "pickaxe" : pose === "Drill" ? "jackhammer" : null): Promise<Rig> {
  const root = await ctx.assets.model("characters/miner.glb");
  if (!root.userData.placeholder) {
    const clips = await ctx.assets.clips("characters/miner.glb");
    const mixer = new THREE.AnimationMixer(root);
    const clip = clips.find((c) => c.name === pose) ?? clips.find((c) => c.name === (pose === "Sit" || pose === "Drill" ? "Operate" : "Idle")) ?? clips[0];
    const act = clip ? mixer.clipAction(clip) : null;
    if (act) {
      act.time = Math.random() * clip!.duration;
      act.play();
    }
    // held props: only the one this job needs
    const grip = root.getObjectByName("grip_r");
    for (const n of ["held_pickaxe", "held_jackhammer", "held_shovel"]) {
      const o = root.getObjectByName(n);
      if (!o) continue;
      const keep = held !== null && n === `held_${held}`;
      o.visible = keep;
      if (keep && grip && !isDescendant(o, grip)) {
        grip.add(o);
        o.position.set(0, 0, 0);
        o.quaternion.identity();
      }
    }
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
      }
    });
    return { root, mixer, work: act, idle: null, procedural: null, standIn: false };
  }
  return standInMiner(ctx.materials, pose === "Drill" ? "Operate" : pose, held);
}

function isDescendant(o: THREE.Object3D, parent: THREE.Object3D) {
  let p = o.parent;
  while (p) {
    if (p === parent) return true;
    p = p.parent;
  }
  return false;
}

function standInMiner(lib: MaterialLibrary, pose: "Swing" | "Operate" | "Sit", held: HeldProp = pose === "Swing" ? "pickaxe" : null): Rig {
  const root = new THREE.Group();
  const mk = (geo: THREE.BufferGeometry, mat: string, x: number, y: number, z: number, parent: THREE.Object3D = root) => {
    const m = new THREE.Mesh(geo, lib.get(mat));
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const hips = new THREE.Group();
  hips.position.y = pose === "Sit" ? 0.55 : 0.95;
  root.add(hips);
  const legs: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const leg = new THREE.Group();
    leg.position.set(s * 0.1, 0, 0);
    hips.add(leg);
    mk(boxGeo(0.14, 0.88, 0.16), "fabric_denim", 0, -0.44, 0, leg);
    mk(boxGeo(0.15, 0.1, 0.27), "leather", 0, -0.9, 0.04, leg);
    if (pose === "Sit") leg.rotation.x = -Math.PI / 2;
    legs.push(leg);
  }
  const torso = new THREE.Group();
  hips.add(torso);
  mk(boxGeo(0.4, 0.58, 0.24), "fabric_hivis", 0, 0.3, 0, torso);
  mk(boxGeo(0.42, 0.04, 0.25), "fabric_reflective", 0, 0.22, 0, torso);
  const head = new THREE.Group();
  head.position.y = 0.72;
  torso.add(head);
  mk(new THREE.SphereGeometry(0.11, 14, 10), "skin", 0, 0, 0, head);
  const helmet = mk(new THREE.SphereGeometry(0.135, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), "helmet_yellow", 0, 0.02, 0, head);
  helmet.scale.set(1, 0.85, 1.12);
  const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.04, 10).rotateX(Math.PI / 2), (lib.get("emit_white") as THREE.MeshStandardMaterial).clone());
  lamp.position.set(0, 0.07, 0.14);
  head.add(lamp);
  const arms: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(s * 0.25, 0.55, 0);
    torso.add(arm);
    mk(boxGeo(0.11, 0.6, 0.12), "fabric_hivis", 0, -0.28, 0, arm);
    mk(boxGeo(0.1, 0.1, 0.1), "fabric_glove", 0, -0.62, 0, arm);
    arms.push(arm);
  }
  let pick: THREE.Group | null = null;
  if (pose === "Swing" && held) {
    pick = new THREE.Group();
    pick.position.set(0.25, -0.62, 0);
    torso.add(pick);
    mk(boxGeo(0.04, 0.04, 0.85), "wood_timber", 0, 0, 0.3, pick);
    if (held === "shovel") mk(boxGeo(0.24, 0.02, 0.28), "steel", 0, 0, 0.82, pick);
    else mk(boxGeo(0.06, 0.55, 0.06), "steel_dark", 0, 0, 0.72, pick).rotation.x = 0.0;
  }
  let t = Math.random() * 10;
  const procedural = (dt: number, w: number) => {
    t += dt * (0.4 + 0.6 * w);
    if (pose === "Swing") {
      // wind up over the shoulder, strike at the face
      const ph = (t * 0.85) % 1;
      const k = ph < 0.62 ? ph / 0.62 : 1 - (ph - 0.62) / 0.38;
      const strike = Math.pow(k, 1.6);
      const a = -2.6 * strike + 0.35;
      for (const arm of arms) arm.rotation.x = a * w + (1 - w) * 0.1;
      if (pick) {
        pick.position.set(0, 0.55 + Math.cos(a) * -0.62, Math.sin(-a) * 0.62);
        pick.rotation.x = a * w + (1 - w) * 0.1 + 0.15;
      }
      torso.rotation.x = 0.25 * (1 - strike) * w;
    } else {
      for (const [i, arm] of arms.entries()) arm.rotation.x = -1.0 + Math.sin(t * 2 + i) * 0.12 * w;
      head.rotation.y = Math.sin(t * 0.5) * 0.4;
    }
  };
  return { root, mixer: null, work: null, idle: null, procedural, standIn: true };
}

// ---------------------------------------------------------------- machines

/** `faceZ`: how far ahead of the machine's origin the rock face is (alcoves differ per level) */
export async function loadMachine(ctx: WorldContext, id: MachineId, faceZ = 4.4): Promise<Rig> {
  const path = `machines/${id}.glb`;
  const root = await ctx.assets.model(path);
  if (!root.userData.placeholder) {
    const clips = await ctx.assets.clips(path);
    const mixer = new THREE.AnimationMixer(root);
    const w = clips.find((c) => c.name === "Work");
    const i = clips.find((c) => c.name === "Idle");
    const work = w ? mixer.clipAction(w) : null;
    const idle = i ? mixer.clipAction(i) : null;
    work?.play();
    idle?.play();
    if (work) work.weight = 0;
    if (idle) idle.weight = 1;
    // everything mined is gold now: older models' coal / iron / silver loads become gold-bearing ore
    const goldOre = ctx.materials.get("gold_ore");
    const toGold = (mat: THREE.Material) => (/^(coal|iron|silver)_ore/.test(mat.name) ? goldOre : mat);
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.material = Array.isArray(m.material) ? m.material.map(toGold) : toGold(m.material);
        m.castShadow = true;
        m.receiveShadow = true;
      }
    });
    const f = clips.find((c) => c.name === "Fire");
    const fireAct = f ? mixer.clipAction(f) : null;
    if (fireAct) {
      fireAct.setLoop(THREE.LoopOnce, 1);
      fireAct.clampWhenFinished = false;
    }
    const fire = fireAct ? () => fireAct.reset().setEffectiveWeight(1).play() : null;
    // the sluice / stamp-mill water sheets (custom_sluice_water) flow downstream while the machine works; each
    // machine gets its own copy of the texture so two sluices don't scroll each other twice as fast
    const water = new Map<THREE.Material, THREE.MeshStandardMaterial>();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const swap = (mat: THREE.Material) => {
        const map = (mat as THREE.MeshStandardMaterial).map;
        if (!mat.name.startsWith("custom_sluice_water") || !map) return mat;
        let own = water.get(mat);
        if (!own) {
          own = (mat as THREE.MeshStandardMaterial).clone();
          own.map = map.clone();
          own.map.needsUpdate = true;
          water.set(mat, own);
        }
        return own;
      };
      m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
    });
    const flows = [...water.values()].map((mat) => mat.map!);
    const procedural = flows.length
      ? (dt: number, w: number) => {
          for (const t of flows) t.offset.y = (t.offset.y + 0.8 * dt * w) % 1;
        }
      : null;
    return { root, mixer, work, idle, procedural, standIn: false, fire };
  }
  return standInMachine(ctx.materials, id, faceZ);
}

type Head = "crew" | "sluice" | "jackleg" | "drum" | "bucket" | "powder" | "cone" | "drills" | "borer" | "stamps" | "shearer" | "mast" | "disc" | "plant" | "rig";
const KIND: Record<MachineId, { head: Head; L: number; W: number; H: number }> = {
  pick_crew: { head: "crew", L: 3, W: 3, H: 1 },
  sluice: { head: "sluice", L: 6.4, W: 2.2, H: 1.9 },
  jackleg: { head: "jackleg", L: 4.4, W: 2.2, H: 1.8 },
  cm12: { head: "drum", L: 7.2, W: 3.2, H: 1.5 },
  lhd: { head: "bucket", L: 7.4, W: 2.6, H: 2.4 },
  powder: { head: "powder", L: 7.6, W: 4.2, H: 2.6 },
  roadheader: { head: "cone", L: 7.4, W: 2.8, H: 2.2 },
  jumbo: { head: "drills", L: 7.4, W: 2.6, H: 2.6 },
  raiseborer: { head: "borer", L: 5.0, W: 3.4, H: 3.8 },
  stampmill: { head: "stamps", L: 4.4, W: 3.8, H: 3.85 },
  longwall: { head: "shearer", L: 6.0, W: 5.4, H: 3.0 },
  longhole: { head: "mast", L: 6.6, W: 2.6, H: 3.8 },
  tbm: { head: "disc", L: 9.4, W: 5.2, H: 5.2 },
  washplant: { head: "plant", L: 9.0, W: 6.0, H: 4.6 },
  motherlode: { head: "rig", L: 9.5, W: 7.0, H: 5.5 },
};

function standInMachine(lib: MaterialLibrary, id: MachineId, faceZ: number): Rig {
  const k = KIND[id];
  let fire: (() => void) | null = null;
  const root = new THREE.Group();
  root.name = id;
  const mk = (geo: THREE.BufferGeometry, mat: string | THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = root) => {
    const m = new THREE.Mesh(geo, typeof mat === "string" ? lib.get(mat) : mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const empty = (name: string, x: number, y: number, z: number, parent: THREE.Object3D = root) => {
    const o = new THREE.Object3D();
    o.name = name;
    o.position.set(x, y, z);
    parent.add(o);
    return o;
  };
  const yellow = "paint_yellow";
  const spin: Array<{ o: THREE.Object3D; axis: "x" | "y" | "z"; speed: number }> = [];
  const osc: Array<(t: number, w: number) => void> = [];
  const { L, W, H } = k;
  const tracks = (len: number, wid: number) => {
    for (const s of [-1, 1]) {
      mk(boxGeo(0.55, 0.62, len), "rubber", s * (wid / 2 - 0.28), 0.31, 0);
      for (let z = -len / 2 + 0.3; z < len / 2; z += 0.6) mk(boxGeo(0.6, 0.08, 0.14), "steel_dark", s * (wid / 2 - 0.28), 0.64, z);
    }
  };
  const lightAt = (x: number, y: number, z: number, i: number) => {
    mk(boxGeo(0.26, 0.18, 0.12), "plastic_black", x, y, z);
    mk(new THREE.PlaneGeometry(0.2, 0.12), (lib.get("emit_white") as THREE.MeshStandardMaterial).clone(), x, y, z + 0.065);
    empty(`light_${i}`, x, y, z + 0.1);
  };
  switch (k.head) {
    case "crew": {
      empty("crew_0", -0.85, 0, 2.6).rotation.y = 0.15;
      empty("crew_1", 0.9, 0, 3.0).rotation.y = -0.25;
      const wb = new THREE.Group();
      wb.position.set(0.2, 0, 0.6);
      root.add(wb);
      mk(boxGeo(0.62, 0.3, 0.82), "paint_green", 0, 0.55, 0, wb).rotation.x = 0.12;
      mk(cylGeo(0.18, 0.18, 0.08, 12).rotateZ(Math.PI / 2), "rubber", 0, 0.18, 0.55, wb);
      const heap = new THREE.Mesh(new THREE.SphereGeometry(0.33, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), lib.get("gold_ore"));
      heap.position.set(0, 0.68, 0);
      heap.scale.set(0.9, 0.5, 1.1);
      wb.add(heap);
      empty("fx_work", 0, 1.0, 3.6);
      empty("fx_ore", 0.2, 0.8, 0.6);
      empty("snd", 0, 1, 2.8);
      break;
    }
    case "sluice": {
      // a riffled wooden sluice on trestles, sloping down away from the face; a little gas pump feeds the head box
      const slope = 0.09;
      const trough = new THREE.Group();
      trough.position.set(0, 0, 0.2);
      trough.rotation.x = slope;
      root.add(trough);
      const L2 = 5.4;
      mk(boxGeo(0.9, 0.05, L2), "wood_planks", 0, 1.0, 0, trough);
      for (const sx of [-1, 1]) mk(boxGeo(0.05, 0.32, L2), "wood_planks", sx * 0.47, 1.16, 0, trough);
      for (let z = -L2 / 2 + 0.4; z < L2 / 2 - 0.6; z += 0.32) mk(boxGeo(0.86, 0.05, 0.04), "wood_dark", 0, 1.05, z, trough);
      // the water: a thin sheet scrolling down the trough, a white churn at the head
      const wc = document.createElement("canvas");
      wc.width = 64;
      wc.height = 256;
      const wg = wc.getContext("2d")!;
      wg.fillStyle = "#3b4a52";
      wg.fillRect(0, 0, 64, 256);
      for (let i = 0; i < 70; i++) {
        wg.fillStyle = `rgba(200,215,220,${0.08 + Math.random() * 0.22})`;
        wg.fillRect(Math.random() * 64, Math.random() * 256, 2 + Math.random() * 8, 6 + Math.random() * 30);
      }
      const wt = new THREE.CanvasTexture(wc);
      wt.wrapS = wt.wrapT = THREE.RepeatWrapping;
      wt.repeat.set(1, 3);
      wt.colorSpace = THREE.SRGBColorSpace;
      const water = new THREE.MeshStandardMaterial({ map: wt, color: 0xb8c8d0, roughness: 0.08, metalness: 0, transparent: true, opacity: 0.82, emissive: new THREE.Color(0.02, 0.025, 0.03), name: "custom_water" });
      const sheet = new THREE.Mesh(new THREE.PlaneGeometry(0.84, L2 - 0.3).rotateX(-Math.PI / 2), water);
      sheet.position.set(0, 1.085, -0.1);
      trough.add(sheet);
      // head box (gravel goes in here, by the face) + the tail where the tailings spill out
      mk(boxGeo(1.3, 0.55, 0.9), "wood_planks", 0, 1.3, L2 / 2 + 0.35, trough);
      mk(boxGeo(1.1, 0.06, 0.8), "galvanized", 0, 1.58, L2 / 2 + 0.35, trough);
      // trestles
      for (const z of [-2.2, -0.6, 1.0, 2.4]) {
        const y = 1.0 + Math.sin(slope) * (z + 0.2) - 0.05;
        for (const sx of [-1, 1]) {
          const leg = mk(boxGeo(0.1, y, 0.1), "wood_timber", sx * 0.5, y / 2, z, root);
          leg.rotation.z = sx * 0.12;
        }
        mk(boxGeo(1.25, 0.1, 0.12), "wood_timber", 0, y - 0.02, z, root);
      }
      // the gas pump with its suction hose and the delivery hose up to the head box
      const pump = new THREE.Group();
      pump.position.set(1.35, 0, 2.2);
      root.add(pump);
      mk(boxGeo(0.7, 0.08, 0.5), "steel_dark", 0, 0.04, 0, pump);
      mk(boxGeo(0.42, 0.34, 0.36), "paint_red", -0.05, 0.28, 0, pump);
      mk(cylGeo(0.14, 0.14, 0.26, 14).rotateZ(Math.PI / 2), "cast_iron", 0.25, 0.26, 0, pump);
      mk(cylGeo(0.12, 0.12, 0.2, 12), "paint_red", -0.05, 0.55, 0, pump);
      mk(cylGeo(0.035, 0.035, 1.4, 8), "hose_yellow", 0.25, 0.85, -0.05, pump).rotation.x = 0.5;
      mk(cylGeo(0.035, 0.035, 1.6, 8).rotateZ(Math.PI / 2), "rubber", 0.9, 0.12, 0, pump);
      // a gravel heap by the head box, a crew member shovelling it in
      const pile = new THREE.Mesh(new THREE.SphereGeometry(0.7, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), lib.get("gravel"));
      pile.position.set(-1.0, 0, 3.4);
      pile.scale.set(1, 0.55, 1);
      root.add(pile);
      empty("crew_0", -0.95, 0, 2.55).rotation.y = 0.9;
      empty("fx_work", 0, 1.6, 3.0);
      empty("fx_ore", 0, 0.75, -2.7);
      empty("snd", 0.9, 0.6, 2.0);
      osc.push((t, w) => {
        wt.offset.y = (wt.offset.y - 0.012 * w) % 1;
        pump.position.y = Math.sin(t * 60) * 0.004 * w;
      });
      break;
    }
    case "powder": {
      // the round: holes drilled in a burn-cut pattern on the face, each one charged and wired
      const face = new THREE.Group();
      face.position.set(0, 0, faceZ - 0.05);
      root.add(face);
      const holes: Array<[number, number]> = [];
      for (const [x, y] of [[0, 1.55], [0.18, 1.62], [-0.16, 1.45], [0.12, 1.38]] as Array<[number, number]>) holes.push([x, y]);
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        holes.push([Math.cos(a) * 0.75, 1.55 + Math.sin(a) * 0.62]);
      }
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2 + 0.2;
        holes.push([Math.cos(a) * 1.55, 1.6 + Math.sin(a) * 1.1]);
      }
      const holeMat = new THREE.MeshBasicMaterial({ color: 0x050403 });
      const stick = lib.get("paint_red");
      const wireMat = lib.get("hose_yellow");
      const pts: THREE.Vector3[] = [];
      for (const [x, y] of holes) {
        const h = new THREE.Mesh(new THREE.CircleGeometry(0.045, 10), holeMat);
        h.position.set(x, y, 0.02);
        h.rotation.y = Math.PI;
        face.add(h);
        const st = new THREE.Mesh(cylGeo(0.022, 0.022, 0.36, 8).rotateX(Math.PI / 2), stick);
        st.position.set(x, y, -0.05);
        face.add(st);
        // lead wire drooping down from each hole to the bus line
        const a = new THREE.Vector3(x, y, -0.25), b = new THREE.Vector3(x * 0.6, 0.55, -0.45);
        const curve = new THREE.QuadraticBezierCurve3(a, new THREE.Vector3(x * 0.9, (y + 0.55) / 2 - 0.25, -0.4), b);
        face.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 8, 0.006, 4, false), wireMat));
        pts.push(b);
      }
      // the firing line runs back to the plunger box near the alcove mouth
      const bus = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.55, faceZ - 0.5), new THREE.Vector3(0.6, 0.06, faceZ - 1.6), new THREE.Vector3(1.1, 0.04, 0), new THREE.Vector3(1.3, 0.04, -2.6), new THREE.Vector3(1.4, 0.5, -3.1)]);
      root.add(new THREE.Mesh(new THREE.TubeGeometry(bus, 40, 0.012, 5, false), lib.get("cable")));
      // the plunger box on a crate, its handle (pushed on fire)
      const box = new THREE.Group();
      box.position.set(1.4, 0.5, -3.2);
      root.add(box);
      mk(boxGeo(1.0, 0.5, 0.8), "wood_planks", 0, -0.25, 0, box);
      mk(boxGeo(0.34, 0.3, 0.24), "wood_dark", 0, 0.15, 0, box);
      mk(boxGeo(0.2, 0.02, 0.1), "brass", 0, 0.31, 0.06, box);
      const handle = new THREE.Group();
      handle.position.set(0, 0.32, 0);
      box.add(handle);
      mk(cylGeo(0.012, 0.012, 0.4, 6), "steel", 0, 0.2, 0, handle);
      mk(boxGeo(0.26, 0.035, 0.035), "wood_dark", 0, 0.41, 0, handle);
      // crates of dynamite, a coil of wire
      const label = document.createElement("canvas");
      label.width = 256;
      label.height = 96;
      const lg = label.getContext("2d")!;
      lg.fillStyle = "#7b5b38";
      lg.fillRect(0, 0, 256, 96);
      lg.fillStyle = "#b3261e";
      lg.font = "bold 42px Impact, sans-serif";
      lg.textAlign = "center";
      lg.fillText("DYNAMITE", 128, 52);
      lg.font = "bold 20px sans-serif";
      lg.fillText("40% · HANDLE WITH CARE", 128, 82);
      const lt = new THREE.CanvasTexture(label);
      lt.colorSpace = THREE.SRGBColorSpace;
      const lm = new THREE.MeshStandardMaterial({ map: lt, roughness: 0.8, name: "label_dynamite" });
      for (const [x, y, z, r] of [[-1.5, 0, -2.6, 0.2], [-1.45, 0.38, -2.55, -0.1], [-1.0, 0, -3.3, 0.6]] as Array<[number, number, number, number]>) {
        const c = new THREE.Group();
        c.position.set(x, y, z);
        c.rotation.y = r;
        root.add(c);
        mk(boxGeo(0.62, 0.38, 0.42), "wood_planks", 0, 0.19, 0, c);
        const l = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.21), lm);
        l.position.set(0, 0.2, 0.212);
        c.add(l);
      }
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.025, 6, 18).rotateX(Math.PI / 2), lib.get("cable"));
      coil.position.set(0.6, 0.04, -3.4);
      root.add(coil);
      empty("crew_0", -0.55, 0, faceZ - 1.3);
      empty("op", 1.4, 0, -2.45).rotation.y = Math.PI;
      empty("fx_work", 0, 1.55, faceZ - 0.25);
      empty("fx_ore", 0, 0.4, faceZ - 1.6);
      empty("snd", 0, 1.4, faceZ - 1.5);
      lightAt(-1.6, 2.2, faceZ - 2.2, 0);
      // fire: the plunger slams down, the charged holes glow for an instant
      let pushT = -1;
      fire = () => {
        pushT = 0;
      };
      osc.push((_t, _w) => {
        if (pushT < 0) return;
        pushT += 1 / 60;
        handle.position.y = 0.32 - 0.25 * Math.min(1, pushT * 6) + 0.25 * Math.max(0, Math.min(1, (pushT - 1.2) * 1.5));
        if (pushT > 2) {
          pushT = -1;
          handle.position.y = 0.32;
        }
      });
      break;
    }
    case "stamps": {
      // a five-stamp battery: heavy timber frame, cam shaft on top, five iron stamps dropping in 1-3-5-2-4
      const frameH = 3.75;
      const timber = "wood_timber";
      for (const x of [-1.6, 1.6]) for (const z of [-0.85, 0.85]) mk(boxGeo(0.32, frameH, 0.32), timber, x, frameH / 2, z);
      for (const z of [-0.85, 0.85]) mk(boxGeo(3.6, 0.3, 0.3), timber, 0, frameH - 0.15, z);
      for (const x of [-1.6, 1.6]) mk(boxGeo(0.3, 0.3, 2.0), timber, x, frameH - 0.15, 0);
      for (const z of [-0.85, 0.85]) mk(boxGeo(3.6, 0.24, 0.24), timber, 0, 1.25, z);
      mk(boxGeo(3.3, 0.18, 0.5), timber, 0, 2.6, 0.55); // the guide beam the stems slide through
      // mortar box on its timber block, the apron plate in front where the gold-bearing pulp runs
      mk(boxGeo(2.6, 0.5, 1.2), "wood_dark", 0, 0.25, 0.2);
      mk(boxGeo(2.4, 0.55, 0.8), "cast_iron", 0, 0.77, 0.2);
      mk(boxGeo(2.4, 0.04, 1.1), "copper", 0, 0.58, 1.05).rotation.x = 0.18;
      // cam shaft + flywheel + belt to a small engine
      const shaft = new THREE.Group();
      shaft.position.set(0, frameH - 0.62, 0.25);
      root.add(shaft);
      mk(cylGeo(0.07, 0.07, 3.4, 10).rotateZ(Math.PI / 2), "steel", 0, 0, 0, shaft);
      const camX = [-1.0, -0.5, 0, 0.5, 1.0];
      // firing order 1-3-5-2-4: stamp i lifts at phase order[i] / 5
      const order = [0, 3, 1, 4, 2];
      camX.forEach((x, i) => {
        const cam = mk(boxGeo(0.06, 0.32, 0.12), "cast_iron", x, 0.1, 0, shaft);
        cam.rotation.x = (order[i] / 5) * Math.PI * 2;
        cam.geometry.translate(0, 0.08, 0);
      });
      const wheel = new THREE.Group();
      wheel.position.set(1.95, 0, 0);
      shaft.add(wheel);
      mk(new THREE.TorusGeometry(0.55, 0.06, 8, 28).rotateY(Math.PI / 2), "cast_iron", 0, 0, 0, wheel);
      for (let i = 0; i < 6; i++) {
        const sp = mk(boxGeo(0.04, 1.1, 0.06), "cast_iron", 0, 0, 0, wheel);
        sp.rotation.x = (i / 6) * Math.PI;
      }
      spin.push({ o: shaft, axis: "x", speed: 2 * Math.PI * 1.55 });
      const engine = new THREE.Group();
      engine.position.set(2.15, 0, -1.6);
      root.add(engine);
      mk(boxGeo(0.9, 0.7, 0.7), "paint_green", 0, 0.35, 0, engine);
      mk(cylGeo(0.18, 0.18, 0.18, 12).rotateZ(Math.PI / 2), "cast_iron", -0.1, 0.62, 0.45, engine);
      mk(boxGeo(0.06, 2.9, 0.12), "leather", 1.95 - 2.15, 1.85, 1.75, engine).rotation.x = -0.32; // the belt
      // the five stamps: stem, tappet collar, heavy shoe
      const stamps: THREE.Group[] = [];
      camX.forEach((x) => {
        const st = new THREE.Group();
        st.position.set(x, 0, 0.45);
        root.add(st);
        mk(cylGeo(0.05, 0.05, 2.7, 8), "steel", 0, 2.4, 0, st);
        mk(cylGeo(0.11, 0.11, 0.16, 12), "cast_iron", 0, 3.3, 0, st);
        mk(cylGeo(0.16, 0.16, 0.42, 14), "cast_iron", 0, 1.22, 0, st);
        stamps.push(st);
      });
      let lastPhase = camX.map(() => 0);
      const thumps: number[] = [];
      osc.push((t, w) => {
        const turn = (t * 1.55) % 1;
        stamps.forEach((st, i) => {
          // the cam lifts the stamp over 40% of a turn, it drops in ~8%, then rests on the ore
          const ph = (turn - order[i] / 5 + 1) % 1;
          let lift = 0;
          if (ph < 0.4) lift = Math.sin((ph / 0.4) * Math.PI * 0.5);
          else if (ph < 0.48) lift = 1 - ((ph - 0.4) / 0.08) ** 2;
          st.position.y = 0.26 * lift * w;
          if (lastPhase[i] < 0.48 && ph >= 0.48 && w > 0.4) thumps.push(i);
          lastPhase[i] = ph;
        });
      });
      root.userData.thumps = thumps;
      empty("op", -2.25, 0, 1.2).rotation.y = Math.PI / 2;
      empty("fx_work", 0, 1.0, 0.75);
      empty("fx_ore", 0, 0.7, 1.4);
      empty("snd", 0, 1.6, 0.4);
      lightAt(1.6, 2.9, 1.05, 0);
      lastPhase = lastPhase.map(() => 0);
      break;
    }
    case "jackleg": {
      mk(boxGeo(1.4, 1.0, 2.0), yellow, 0, 0.75, -1.0);
      mk(cylGeo(0.3, 0.3, 0.2, 14).rotateZ(Math.PI / 2), "rubber", 0.8, 0.3, -1.4);
      mk(cylGeo(0.3, 0.3, 0.2, 14).rotateZ(Math.PI / 2), "rubber", -0.8, 0.3, -1.4);
      mk(cylGeo(0.06, 0.06, 2.6, 8).rotateX(Math.PI / 2), "hose_yellow", 0.4, 0.2, 0.6);
      const drill = new THREE.Group();
      drill.position.set(0.3, 1.25, 1.9);
      root.add(drill);
      mk(boxGeo(0.22, 0.22, 0.8), "steel_dark", 0, 0, 0, drill);
      const steel = mk(cylGeo(0.022, 0.022, 1.6, 6).rotateX(Math.PI / 2), "chrome", 0, 0, 1.1, drill);
      mk(cylGeo(0.05, 0.05, 1.7, 8), "steel", 0, -0.75, -0.2, drill).rotation.x = 0.5;
      osc.push((t, w) => {
        steel.position.z = 1.1 + Math.sin(t * 38) * 0.03 * w;
        drill.position.z = 1.9 + Math.sin(t * 0.4) * 0.25 * w;
      });
      empty("op", -0.6, 0, 1.8);
      empty("fx_work", 0.3, 1.25, 3.4);
      empty("fx_ore", 0.3, 0.5, 3.0);
      empty("snd", 0, 1, 0);
      lightAt(-0.4, 1.4, 0.05, 0);
      break;
    }
    default: {
      // a generic heavy machine: tracked/wheeled chassis, engine deck, cab, working head at +Z
      const wheeled = k.head === "bucket";
      if (wheeled) {
        for (const z of [-L * 0.32, L * 0.25]) for (const s of [-1, 1]) {
          const wh = mk(cylGeo(0.75, 0.75, 0.55, 18).rotateZ(Math.PI / 2), "rubber", s * (W / 2 - 0.25), 0.75, z);
          spin.push({ o: wh, axis: "x", speed: 0.0 });
        }
      } else if (k.head !== "plant" && k.head !== "rig" && k.head !== "shearer" && k.head !== "borer") tracks(L * 0.72, W);
      const deckY = wheeled ? 1.05 : 0.68;
      if (k.head !== "plant" && k.head !== "rig" && k.head !== "shearer" && k.head !== "borer" && k.head !== "disc") {
        mk(boxGeo(W * 0.86, H * 0.42, L * 0.62), yellow, 0, deckY + H * 0.21, -L * 0.12);
        mk(boxGeo(W * 0.7, H * 0.18, L * 0.3), "steel_dark", 0, deckY + H * 0.5, -L * 0.28);
        // cab with a lit panel
        const cab = new THREE.Group();
        cab.position.set(-W * 0.28, deckY + H * 0.42, L * 0.05);
        root.add(cab);
        mk(boxGeo(0.95, 1.1, 1.2), yellow, 0, 0.55, 0, cab);
        mk(boxGeo(0.85, 0.5, 0.02), "glass_dark", 0, 0.75, 0.61, cab);
        for (const s of [-1, 1]) mk(boxGeo(0.06, 1.1, 0.06), "steel_dark", s * 0.45, 0.55, 0.6, cab);
        empty("op", -W * 0.28, deckY + H * 0.42, L * 0.02);
        lightAt(W * 0.3, deckY + H * 0.5, L * 0.2, 0);
        lightAt(-W * 0.3, deckY + H * 0.75, L * 0.12, 1);
        mk(cylGeo(0.08, 0.08, 0.9, 8), "rust", W * 0.3, deckY + H * 0.75, -L * 0.4);
      }
      const front = L / 2;
      if (k.head === "drum") {
        const boom = new THREE.Group();
        boom.position.set(0, deckY + 0.3, front - 1.6);
        root.add(boom);
        mk(boxGeo(1.0, 0.4, 1.8), yellow, 0, 0, 0.6, boom);
        const drum = mk(cylGeo(0.6, 0.6, W * 0.95, 20).rotateZ(Math.PI / 2), "steel_dark", 0, 0.1, 1.55, boom);
        for (let i = 0; i < 24; i++) {
          const a = (i / 24) * Math.PI * 2;
          const pk = new THREE.Mesh(boxGeo(0.08, 0.16, 0.08), lib.get("steel"));
          pk.position.set(-W * 0.45 + (i % 8) * (W * 0.9 / 7), Math.cos(a) * 0.66, Math.sin(a) * 0.66);
          pk.rotation.x = a;
          drum.add(pk);
        }
        spin.push({ o: drum, axis: "x", speed: 7 });
        osc.push((t, w) => (boom.rotation.x = -0.12 + Math.sin(t * 0.35) * 0.12 * w));
        mk(boxGeo(0.9, 0.3, 2.6), "steel_dark", 0, deckY + 0.5, -front + 0.4).rotation.x = -0.25;
      } else if (k.head === "bucket") {
        const arm = new THREE.Group();
        arm.position.set(0, 1.4, front - 2.0);
        root.add(arm);
        for (const s of [-1, 1]) mk(boxGeo(0.2, 0.3, 2.2), yellow, s * 0.7, 0, 0.9, arm);
        const bucket = new THREE.Group();
        bucket.position.set(0, -0.2, 2.1);
        arm.add(bucket);
        mk(boxGeo(W * 0.95, 0.9, 0.12), "steel_dark", 0, 0.1, 0.4, bucket);
        mk(boxGeo(W * 0.95, 0.12, 0.95), "steel_dark", 0, -0.35, 0.0, bucket);
        osc.push((t, w) => {
          const c = (Math.sin(t * 0.7) * 0.5 + 0.5) * w;
          arm.rotation.x = -0.5 * c;
          bucket.rotation.x = 0.6 * c - 0.2;
        });
      } else if (k.head === "cone" || k.head === "drills" || k.head === "mast") {
        const nb = k.head === "drills" ? 2 : 1;
        for (let b = 0; b < nb; b++) {
          const boom = new THREE.Group();
          boom.position.set(nb === 2 ? (b ? 0.6 : -0.6) : 0, deckY + H * 0.5, front - 2.4);
          root.add(boom);
          if (k.head === "mast") {
            boom.position.set(0, deckY + 0.3, front - 1.2);
            mk(boxGeo(0.4, H * 1.0, 0.4), yellow, 0, H * 0.5, 0, boom);
            const rod = mk(cylGeo(0.05, 0.05, H * 0.9, 8), "chrome", 0, H * 0.45, 0.3, boom);
            spin.push({ o: rod, axis: "y", speed: 9 });
            osc.push((t, w) => (boom.rotation.x = -0.15 + Math.sin(t * 0.2) * 0.05 * w));
          } else {
            mk(boxGeo(0.45, 0.45, 2.6), yellow, 0, 0, 1.3, boom);
            if (k.head === "cone") {
              const head = mk(cylGeo(0.15, 0.62, 0.95, 16).rotateX(Math.PI / 2), "steel_dark", 0, 0, 2.9, boom);
              for (let i = 0; i < 18; i++) {
                const pk = new THREE.Mesh(boxGeo(0.06, 0.06, 0.16), lib.get("steel"));
                const a = (i / 18) * Math.PI * 2;
                const r = 0.25 + (i % 3) * 0.15;
                pk.position.set(Math.cos(a) * r, Math.sin(a) * r, -0.3 + (i % 3) * 0.3);
                head.add(pk);
              }
              spin.push({ o: head, axis: "z", speed: 6 });
              osc.push((t, w) => {
                boom.rotation.y = Math.sin(t * 0.45) * 0.35 * w;
                boom.rotation.x = -0.15 + Math.sin(t * 0.27) * 0.18 * w;
              });
            } else {
              const feed = mk(boxGeo(0.18, 0.18, 2.4), "steel_dark", 0, 0.32, 2.4, boom);
              const rod = mk(cylGeo(0.025, 0.025, 1.6, 6).rotateX(Math.PI / 2), "chrome", 0, 0.32, 3.4, boom);
              osc.push((t, w) => {
                boom.rotation.y = (b ? -0.15 : 0.15) + Math.sin(t * 0.3 + b) * 0.12 * w;
                rod.position.z = 3.4 + Math.sin(t * 2.2 + b * 1.4) * 0.3 * w;
                feed.position.x = Math.sin(t * 31) * 0.004 * w;
              });
            }
          }
        }
      } else if (k.head === "borer") {
        for (const x of [-1, 1]) for (const z of [-1, 1]) mk(boxGeo(0.25, H, 0.25), yellow, x * (W / 2 - 0.3), H / 2, z * 1.4);
        mk(boxGeo(W, 0.4, 3.2), yellow, 0, H - 0.2, 0);
        mk(boxGeo(1.6, 0.6, 1.6), "steel_dark", 0, 0.3, 0);
        const str = mk(cylGeo(0.2, 0.2, H - 0.9, 12), "steel", 0, (H - 0.9) / 2 + 0.6, 0);
        const ream = mk(cylGeo(1.0, 1.0, 0.45, 20), "steel_dark", 0, H - 0.65, 0);
        spin.push({ o: str, axis: "y", speed: 3 }, { o: ream, axis: "y", speed: 3 });
        empty("op", -W / 2 - 0.5, 0, 0);
        lightAt(W / 2 - 0.3, H - 0.6, 1.6, 0);
      } else if (k.head === "shearer") {
        for (let i = 0; i < 5; i++) {
          const x = -W / 2 + 0.55 + i * ((W - 1.1) / 4);
          mk(boxGeo(0.95, 0.35, 3.2), yellow, x, 0.18, -0.6);
          mk(boxGeo(0.95, 0.25, 3.6), yellow, x, H - 0.15, 0.2);
          for (const z of [-1.4, 0.4]) mk(cylGeo(0.09, 0.09, H - 0.5, 8), "chrome", x, H / 2, z);
        }
        mk(boxGeo(W, 0.25, 0.6), "steel_dark", 0, 0.3, 2.0);
        const shear = new THREE.Group();
        shear.position.set(0, 0.6, 2.0);
        root.add(shear);
        mk(boxGeo(1.6, 0.7, 0.8), yellow, 0, 0.3, 0, shear);
        for (const s of [-1, 1]) {
          const dr = mk(cylGeo(0.6, 0.6, 0.6, 18).rotateX(Math.PI / 2), "steel_dark", s * 1.1, 0.6, 0.5, shear);
          spin.push({ o: dr, axis: "z", speed: s * 6 });
        }
        osc.push((t, w) => (shear.position.x = Math.sin(t * 0.25) * (W / 2 - 1.2) * w));
        empty("op", -W / 2 + 0.3, 0, 1.2);
        lightAt(-W / 2 + 0.5, H - 0.5, 1.9, 0);
        lightAt(W / 2 - 0.5, H - 0.5, 1.9, 1);
      } else if (k.head === "disc") {
        const body = mk(cylGeo(W / 2 - 0.2, W / 2 - 0.2, L - 1.2, 28).rotateX(Math.PI / 2), yellow, 0, H / 2, -0.4);
        body.scale.set(1, 1, 1);
        mk(boxGeo(W * 0.8, 0.4, L - 1.5), "steel_dark", 0, 0.2, -0.5);
        const disc = mk(cylGeo(W / 2, W / 2, 0.5, 32).rotateX(Math.PI / 2), "steel_dark", 0, H / 2, L / 2 - 0.5);
        for (let i = 0; i < 26; i++) {
          const a = (i / 26) * Math.PI * 2 * 3;
          const r = 0.4 + (i / 26) * (W / 2 - 0.6);
          const c = new THREE.Mesh(cylGeo(0.14, 0.14, 0.1, 12).rotateX(Math.PI / 2), lib.get("steel"));
          c.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.3);
          disc.add(c);
        }
        spin.push({ o: disc, axis: "z", speed: 1.4 });
        empty("op", 1.4, 1.2, -2.5);
        lightAt(W / 2 - 0.3, H - 0.6, L / 2 - 1.2, 0);
        lightAt(-W / 2 + 0.3, H - 0.6, L / 2 - 1.2, 1);
      } else if (k.head === "plant" || k.head === "rig") {
        mk(boxGeo(W * 0.9, 0.3, L * 0.95), "steel_dark", 0, 0.15, 0);
        const hop = mk(cylGeo(1.6, 0.6, 1.8, 4), yellow, -W * 0.25, 2.6, L * 0.25);
        hop.rotation.y = Math.PI / 4;
        for (const x of [-1, 1]) for (const z of [-1, 1]) mk(boxGeo(0.16, 1.8, 0.16), yellow, -W * 0.25 + x * 0.9, 0.9, L * 0.25 + z * 0.9);
        const screen = new THREE.Group();
        screen.position.set(W * 0.15, 1.5, -L * 0.05);
        root.add(screen);
        mk(boxGeo(2.4, 0.2, 3.6), "galvanized", 0, 0, 0, screen).rotation.x = 0.12;
        osc.push((t, w) => (screen.position.y = 1.5 + Math.sin(t * 40) * 0.012 * w));
        mk(boxGeo(1.1, 0.25, L * 0.7), "steel_dark", W * 0.32, 0.9, 0).rotation.x = -0.08;
        if (k.head === "rig") {
          mk(boxGeo(0.7, H, 0.7), yellow, W * 0.3, H / 2, L * 0.3);
          const rod = mk(cylGeo(0.09, 0.09, H * 0.9, 8), "chrome", W * 0.3, H * 0.45, L * 0.3 + 0.5);
          spin.push({ o: rod, axis: "y", speed: 8 });
          const furnace = mk(boxGeo(2.0, 2.4, 2.0), "steel_dark", -W * 0.25, 1.2, -L * 0.3);
          void furnace;
          const glow = (lib.get("emit_amber") as THREE.MeshStandardMaterial).clone();
          glow.emissiveIntensity = 6;
          mk(new THREE.PlaneGeometry(1.0, 0.5), glow, -W * 0.25, 1.1, -L * 0.3 + 1.01);
          osc.push((t, w) => (glow.emissiveIntensity = (4 + Math.sin(t * 9) * 0.8 + Math.sin(t * 23) * 0.4) * (0.3 + 0.7 * w)));
          mk(cylGeo(0.28, 0.32, 2.6, 12), "rust", -W * 0.25, 3.6, -L * 0.3);
        }
        empty("op", W * 0.4, 0, L * 0.1);
        lightAt(-W * 0.35, 3.4, L * 0.1, 0);
        lightAt(W * 0.35, 3.4, -L * 0.2, 1);
      }
      empty("fx_work", 0, Math.min(H * 0.55, 2.2), front + 0.2);
      empty("fx_ore", W * 0.3, 1.0, -front * 0.6);
      empty("snd", 0, 1.2, 0);
    }
  }
  let t = Math.random() * 10;
  const procedural = (dt: number, w: number) => {
    t += dt;
    for (const s of spin) s.o.rotation[s.axis] += s.speed * dt * w;
    for (const f of osc) f(t, w);
  };
  root.userData.machine = MACHINES[id].name;
  return { root, mixer: null, work: null, idle: null, procedural, standIn: true, fire };
}
