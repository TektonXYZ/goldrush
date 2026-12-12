// The control room (level 0): desk + computer, generator + fuel tank, tool rack, ore bin, lockers, wall map,
// phone, first aid, crates and barrels, signs. Furniture sits in the bays between the steel portal frames.
import * as THREE from "three";
import { GAME } from "../../../shared/catalog";
import type { MineView } from "../../../shared/types";
import type { WorldContext } from "../../core/types";
import { drawLevelSign, drawMineMap, paint } from "./boards";
import * as D from "./dressing";
import { Kit, emissiveMats } from "./kit";
import { BULKHEAD, DESK, ROOM_FRAME, SHAFT_EDGE_Z, SLAB_TOP } from "./layout";

const PX = Math.PI / 2;
const NX = -Math.PI / 2;
/** the lagging line on either side wall (furniture backs up to it) */
const W = ROOM_FRAME.wallX;

export interface ControlRoom {
  screen: THREE.Mesh | null;
  eye: THREE.Vector3;
  target: THREE.Vector3;
  needle: THREE.Object3D | null;
  oreFill: THREE.Object3D | null;
  generator: THREE.Object3D;
  genBase: THREE.Vector3;
  exhaust: THREE.Vector3;
  genSnd: THREE.Vector3;
  statusLight: THREE.MeshStandardMaterial | null;
  mapMat: THREE.Material | null;
  anchors: {
    computer: THREE.Vector3;
    toolRack: THREE.Vector3;
    oreBin: THREE.Vector3;
    generator: THREE.Vector3;
    fuelTank: THREE.Vector3;
    callPanel: THREE.Vector3;
  };
  deskLampBulbs: THREE.MeshStandardMaterial[];
  /** the shift office's strip light: its tubes and where its live light goes */
  officeTube: THREE.MeshStandardMaterial;
  officeLampPos: THREE.Vector3;
  /** world positions of the desk lamp bulb and the screen's glow (live lights) */
  deskLampPos: THREE.Vector3;
  screenGlowPos: THREE.Vector3;
  colliders: THREE.Object3D[];
  setMap(view: MineView): void;
}

function idleScreen(view: MineView): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 400;
  const g = c.getContext("2d")!;
  const grd = g.createLinearGradient(0, 0, 0, 400);
  grd.addColorStop(0, "#0c2a33");
  grd.addColorStop(1, "#061419");
  g.fillStyle = grd;
  g.fillRect(0, 0, 640, 400);
  g.strokeStyle = "rgba(242,183,5,0.25)";
  for (let x = 0; x < 640; x += 40) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, 400);
    g.stroke();
  }
  g.fillStyle = "#F2B705";
  g.font = "64px 'Saira Stencil One', Impact, sans-serif";
  g.textAlign = "center";
  g.fillText("MineOS", 320, 190);
  g.fillStyle = "#cfe6ea";
  g.font = "600 26px 'Barlow Condensed', sans-serif";
  g.fillText((view.owner.company || GAME.name).toUpperCase(), 320, 236);
  g.fillStyle = "#6fa3ad";
  g.font = "600 20px 'JetBrains Mono', monospace";
  g.fillText("sit down to log in", 320, 300);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** put a dressing piece (origin on the floor / wall, front +Z) at x, y, z facing `yaw` */
function place(g: THREE.Group, o: THREE.Object3D, x: number, y: number, z: number, yaw: number) {
  o.position.set(x, y, z);
  o.rotation.y = yaw;
  g.add(o);
  o.updateMatrixWorld(true);
  return o;
}

/** height of the first surface of `node` under (p.x, p.z), or `fallback` (+ the node's height) if none */
function surfaceY(node: THREE.Object3D, p: THREE.Vector3, fallback: number): number {
  node.updateMatrixWorld(true);
  const base = node.getWorldPosition(new THREE.Vector3()).y;
  const rc = new THREE.Raycaster(new THREE.Vector3(p.x, base + 3, p.z), new THREE.Vector3(0, -1, 0), 0, 4);
  const hit = rc.intersectObject(node, true)[0];
  // (local to the node's parent, like the positions we place things at)
  return (hit ? hit.point.y - base : fallback) + node.position.y;
}

function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0));
  m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  m.updateMatrixWorld();
  return m;
}

export async function buildControlRoom(ctx: WorldContext, kit: Kit, g: THREE.Group, view: MineView): Promise<ControlRoom> {
  // the furniture stands on the concrete slab (its top is 5 cm above the rock floor: everything placed at y = 0
  // used to sit 5 cm deep in the concrete), so it lives in a group lifted to the slab top
  const room = new THREE.Group();
  room.name = "control";
  room.position.y = SLAB_TOP;
  g.add(room);
  room.updateMatrixWorld(true);
  const put = async (name: string, x: number, y: number, z: number, yaw: number) => {
    const o = await kit.node(name);
    o.position.set(x, y, z);
    o.rotation.y = yaw;
    room.add(o);
    o.updateMatrixWorld(true);
    return o;
  };
  const colliders: THREE.Object3D[] = [];

  // ---- desk + computer (left wall, bay z 1.8..5.0)
  const deskZ = DESK.z;
  const dx = DESK.x;
  const desk = await put("desk", dx, 0, deskZ, PX);
  // the writing surface (the node's bounding box also holds the hard hat lying on it, 24 cm higher: the screen,
  // keyboard and lamp used to hover over the desk)
  const deskTop = surfaceY(desk, new THREE.Vector3(dx - 0.2, 0, deskZ), 0.76);
  await put("office_chair", dx + 1.0, 0, deskZ - 0.05, NX + 0.25);
  const monitor = await put("monitor", dx - 0.3, deskTop, deskZ, PX);
  await put("keyboard", dx + 0.17, deskTop, deskZ, PX);
  await put("pc_tower", dx - 0.04, 0, deskZ + 1.08, PX);
  const deskLamp = await put("desk_lamp", dx - 0.36, deskTop, deskZ - 0.6, PX + 0.4);
  colliders.push(box(dx - 0.5, 0, deskZ - 0.85, dx + 0.45, 0.8, deskZ + 0.85));
  colliders.push(box(dx - 0.45, 0, deskZ + 0.85, dx + 0.36, 0.5, deskZ + 1.5));
  // the shift office: the two bays from the desk to the mine plan, glass partitions, a rubber floor, a strip light;
  // a filing cabinet, binders over the desk, a clock, the bin
  const OFFICE = { z0: ROOM_FRAME.zs[4], z1: ROOM_FRAME.zs[2], front: -(ROOM_FRAME.colX - 2.75) };
  // (the strip light hangs from the roof timber nearest the chair, over the front of the desk)
  const office = D.officeBay(ctx, -(ROOM_FRAME.colX - 0.11), OFFICE.front, OFFICE.z0, OFFICE.z1, view.owner.company || GAME.name, { x: -(ROOM_FRAME.colX - 0.4) + 0.9, z: deskZ });
  room.add(office.group);
  for (const b of office.walls) colliders.push(box(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z));
  place(room, D.floorMat(ctx, OFFICE.front + W - 0.04, OFFICE.z1 - OFFICE.z0 - 0.08), (OFFICE.front - W) / 2 + 0.02, 0, (OFFICE.z0 + OFFICE.z1) / 2, 0);
  place(room, D.filingCabinet(ctx), -(W - 0.33), 0, 0.62, PX);
  colliders.push(box(-W, 0, 0.36, -(W - 0.66), 1.4, 0.88));
  place(room, D.binderShelf(ctx, 1.5), -W, 1.8, deskZ, PX);
  place(room, D.wallClock(ctx), -W, 2.5, deskZ, PX);
  place(room, D.wasteBin(ctx), -(W - 1.05), 0, deskZ + 1.3, 0.4);
  colliders.push(box(-(W - 0.85), 0, deskZ + 1.1, -(W - 1.25), 0.45, deskZ + 1.5));
  let screen = (monitor.getObjectByName("screen") as THREE.Mesh | undefined) ?? null;
  if (screen && !(screen as THREE.Mesh).isMesh) {
    let found: THREE.Mesh | null = null;
    screen.traverse((o) => {
      if (!found && (o as THREE.Mesh).isMesh) found = o as THREE.Mesh;
    });
    screen = found;
  }
  // seated view: square to the screen, a comfortable 70 cm back, eyes a touch above centre
  const target = new THREE.Vector3(), normal = new THREE.Vector3(1, 0, 0);
  if (screen) {
    screen.updateWorldMatrix(true, false);
    new THREE.Box3().setFromObject(screen).getCenter(target);
    normal.set(0, 0, 1).transformDirection(screen.matrixWorld);
    normal.y = 0;
    if (normal.lengthSq() < 1e-4 || normal.x < 0) normal.set(1, 0, 0);
    normal.normalize();
  } else target.set(dx - 0.3, deskTop + 0.42, deskZ);
  const eye = target.clone().addScaledVector(normal, 0.56).add(new THREE.Vector3(0, 0.03, 0));
  // an idle MineOS screen until the UI draws on it (the game's computer UI replaces this texture)
  if (screen) {
    const mat = Array.isArray(screen.material) ? screen.material[0] : screen.material;
    paint(mat, idleScreen(view), 1.1);
  }

  // ---- wall map (bay z 5.0..8.2)
  const map = await put("map_board", -W, 1.75, 5.0, PX);
  const face = map.getObjectByName("board_face") as THREE.Mesh | undefined;
  let mapMat: THREE.Material | null = null;
  face?.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !mapMat) mapMat = m.material as THREE.Material;
  });
  const setMap = (v: MineView) => {
    if (!mapMat) return;
    const old = (mapMat as THREE.MeshStandardMaterial).map;
    paint(mapMat, drawMineMap(v), 0);
    if (old && old !== (mapMat as THREE.MeshStandardMaterial).map && (old as THREE.CanvasTexture).isCanvasTexture) old.dispose();
  };
  setMap(view);

  // under the mine plan: the geologist's table of core trays and sample bags
  place(room, D.sampleTable(ctx), -(W - 0.32), 0, 5.0, PX);
  colliders.push(box(-W, 0, 4.22, -(W - 0.64), 0.9, 5.78));

  // ---- the change room: lockers, a bench, coat hooks (left wall, bay z 6.6..9.8)
  await put("lockers", -(W - 0.3), 0, 8.2, PX);
  colliders.push(box(-W, 0, 7.55, -(W - 0.6), 2.1, 8.85));
  place(room, D.bench(ctx), -(W - 1.25), 0, 8.2, PX);
  colliders.push(box(-(W - 1.05), 0, 7.5, -(W - 1.45), 0.5, 8.9));
  place(room, D.coatHooks(ctx), -W, 1.75, 9.25, PX);
  // ---- phone, first aid, helmets by the way to the cage; the stretcher racked on the wall by the exit
  await put("phone_box", -W, 1.55, -0.85, PX);
  await put("first_aid", -W, 1.35, -2.2, PX);
  await put("helmet_rack", -W, 1.98, -1.75, PX);
  await put("stretcher", -(W - 0.33), 0.92, 11.55, 0);
  for (const z of [10.95, 12.15]) place(room, D.stretcherBracket(ctx), -W, 0.92, z, PX);
  colliders.push(box(-W, 0.7, 10.4, -(W - 0.65), 1.15, 12.7));
  place(room, D.extinguisher(ctx), -W, 0.85, 10.05, PX);
  place(room, D.safetyBoard(ctx, 214), -W, 2.25, -4.6, PX);

  // ---- right wall: tool rack (by the entrance), workbench, generator + tank (in front of the columns)
  const rack = await put("tool_rack", W, 1.45, 11.4, NX);
  void rack;
  colliders.push(box(W - 0.35, 0.4, 10.6, W, 2.1, 12.2));
  await put("wheelbarrow", W - 1.0, 0, 12.5, -Math.PI / 2 + 0.06);
  colliders.push(box(W - 2.0, 0, 12.05, W - 0.05, 0.65, 12.85));
  place(room, D.workbench(ctx), W - 0.44, 0, 8.2, NX);
  colliders.push(box(W - 0.8, 0, 7.05, W, 1.0, 9.35));
  place(room, D.extinguisher(ctx), W, 0.85, 7.3, NX);
  const gen = await put("generator", W - 1.2, 0, 4.8, NX);
  colliders.push(box(W - 2.05, 0, 2.4, W - 0.35, 2.3, 7.4));
  const tank = await put("fuel_tank", W - 1.1, 0, 0.6, NX);
  colliders.push(box(W - 1.8, 0, -0.9, W - 0.4, 1.8, 2.3));
  const oreBin = await put("ore_bin", 5.1, 0, -6.3, NX);
  // (the box stops at the rim, so the aim point over the opening isn't hidden inside it)
  colliders.push(box(4.4, 0, -7.15, 5.8, 1.12, -5.45));
  // the main switchboard between the tank and the barrels: the genset feeds it, cables rise to a tray
  // (the tray runs along the inner faces of the columns, under the knee braces)
  const trayY = 3.9, trayX = ROOM_FRAME.colX - 0.12;
  place(room, D.switchboard(ctx, trayY, (W - 0.2) - (trayX - 0.17)), W - 0.2, 0, -2.15, NX);
  colliders.push(box(W - 0.42, 0, -2.75, W, 2.05, -1.55));
  place(room, D.cableTray(ctx, 9.8), trayX, trayY, 2.55, NX);
  
  // ---- supplies by the shaft (pallets of bags and crates, timber for the drifts, a cable drum), barrels,
  // the explosives box, water
  await put("pallet", W - 0.7, 0, -5.55, Math.PI / 2);
  place(room, D.bagStack(ctx), W - 0.7, 0.14, -5.55, Math.PI / 2 + 0.05);
  colliders.push(box(W - 1.15, 0, -6.2, W - 0.1, 0.55, -4.9));
  await put("pallet", 2.6, 0, 11.6, 0.05);
  await put("crate", 2.6, 0.14, 11.6, 0.12);
  await put("crate", 3.85, 0, 11.75, -0.25);
  colliders.push(box(1.95, 0, 11.05, 4.4, 0.9, 12.3));
  place(room, D.timberStack(ctx), -(W - 0.8), 0, -3.9, Math.PI / 2);
  colliders.push(box(-W, 0, -5.3, -(W - 1.15), 0.62, -2.5));
  place(room, D.cableDrum(ctx), -5.9, 0, 12.45, Math.PI / 2 + 0.15);
  colliders.push(box(-6.45, 0, 11.9, -5.35, 1.0, 12.95));
  for (const [x, z, r] of [[-(W - 0.45), -5.75, 0.2], [-(W - 1.05), -6.15, 1.1], [W - 0.5, -3.6, 0.4], [W - 0.6, -4.3, 1.7]] as Array<[number, number, number]>) {
    await put("barrel", x, 0, z, r);
    colliders.push(box(x - 0.3, 0, z - 0.3, x + 0.3, 0.9, z + 0.3));
  }
  await put("water_tank", -(W - 0.45), 0, -7.0, PX);
  colliders.push(box(-W, 0, -7.5, -(W - 0.9), 1.6, -6.5));
  await put("explosives_crate", -4.6, 0, -7.4, 0.25);
  await put("detonator", -4.55, 0.38, -7.4, 0.6);

  // ---- signs
  // EXIT over the door in the entrance bulkhead
  await put("sign_exit", 0, BULKHEAD.lintelY + 0.55, BULKHEAD.z + 0.17, Math.PI);
  // (both hung right under the collar header)
  await put("sign_danger", 1.25, 3.1 - SLAB_TOP, SHAFT_EDGE_Z + 0.24, 0);
  const lvl = await put("sign_level", -1.15, 3.08 - SLAB_TOP, SHAFT_EDGE_Z + 0.24, 0);
  const lf = lvl.getObjectByName("face") as THREE.Mesh | undefined;
  lf?.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) paint(m.material as THREE.Material, drawLevelSign(0), 0.06);
  });

  // generator pieces the world animates
  const ex = gen.getObjectByName("exhaust");
  const sn = gen.getObjectByName("snd");
  const exhaust = ex ? ex.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(5.5, 2.6, 2.4);
  const genSnd = sn ? sn.getWorldPosition(new THREE.Vector3()) : gen.position.clone().setY(1);
  const sl = gen.getObjectByName("status_light");
  let statusLight: THREE.MeshStandardMaterial | null = null;
  if (sl) {
    const mats = emissiveMats(sl, /^emit_/);
    statusLight = mats[0] ?? null;
  }
  // the exhaust: a hood over the stack (the smoke still puffs out under it), piped up and out through the wall
  g.add(D.exhaustHood(ctx, exhaust, W + 0.02, 4.85));
  // the genset's feeder up into the cable tray
  {
    const back = gen.localToWorld(new THREE.Vector3(-1.5, 2.45, -0.6));
    g.add(D.cableRun(ctx, [back, back.clone().add(new THREE.Vector3(0.1, 0.5, 0)), new THREE.Vector3(trayX - 0.17, 3.7, back.z + 0.05), new THREE.Vector3(trayX - 0.17, 3.93, back.z + 0.2)], 0.035));
  }
  const needle = tank.getObjectByName("gauge_needle") ?? null;
  const oreFill = oreBin.getObjectByName("fill") ?? null;
  const dial = needle ? needle.getWorldPosition(new THREE.Vector3()) : tank.position.clone().add(new THREE.Vector3(-0.6, 1.05, 0));
  return {
    screen,
    eye,
    target,
    needle,
    oreFill,
    generator: gen,
    genBase: gen.position.clone(),
    exhaust,
    genSnd,
    statusLight,
    mapMat,
    anchors: {
      computer: target.clone().addScaledVector(normal, 0.08),
      toolRack: new THREE.Vector3(W - 0.4, 1.3, 11.4),
      // over the bin's opening (above its collision box, so walls of the box can't hide the prompt)
      oreBin: new THREE.Vector3(5.1, 1.3, -6.3),
      generator: new THREE.Vector3(W - 2.1, 1.2, 4.4),
      fuelTank: dial.clone().add(new THREE.Vector3(-0.05, 0, 0)),
      callPanel: new THREE.Vector3(2.25, 1.35, SHAFT_EDGE_Z + 0.2),
    },
    deskLampBulbs: emissiveMats(deskLamp),
    officeTube: office.tube,
    officeLampPos: office.tubePos,
    deskLampPos: (deskLamp.getObjectByName("bulb")?.getWorldPosition(new THREE.Vector3()) ?? deskLamp.position.clone().add(new THREE.Vector3(0.2, 0.4, 0))).add(new THREE.Vector3(0, -0.06, 0)),
    screenGlowPos: target.clone().addScaledVector(normal, 0.35),
    colliders,
    setMap,
  };
}
