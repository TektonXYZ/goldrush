// Dressing for every level: supports (timber sets / steel arches / rock bolts + mesh / heavy steel), rails,
// utilities (vent duct, cables, pipes) that follow the actual rock, lamp fixtures placed by their bulbs,
// emergency lights and beacons. Repeated pieces are instanced.
import * as THREE from "three";
import type { MineLevel, WorldContext } from "../../core/types";
import type { CaveField } from "./cave";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Kit, boxGeo, canvasTex, cylGeo, emissiveMats, localPosOf } from "./kit";
import { BULKHEAD, LEVEL_DEFS, LEVEL_Y, PORTAL, ROOM, ROOM_FRAME, SHAFT, SHAFT_EDGE_Z, SLAB_TOP, STATION, TUNNEL, type LevelDef } from "./layout";
import { BEACONS, EMERGS, LAMPS, mountAbove, type LampDef } from "./levels";
import type { LiveLamp, MineLights } from "./lights";

const UP = new THREE.Vector3(0, 1, 0);

export function placeM(pos: THREE.Vector3, yaw: number, scale = 1): THREE.Matrix4 {
  return new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(scale, scale, scale));
}

/** matrix that puts a node's +Z along `normal` (bolts, mesh panels on rock) */
function onSurface(p: THREE.Vector3, n: THREE.Vector3, spin = 0): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), spin));
  return new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1));
}

export interface LevelProps {
  /** colliders for the player (invisible boxes) */
  colliders: THREE.Object3D[];
  /** proxies for posts so the player doesn't clip through supports */
  lamps: Array<{ def: LampDef; live: LiveLamp; obj: THREE.Object3D }>;
}

/** stations within this distance (arc length) of a face mouth skip supports */
function nearFace(def: LevelDef, s: number, pad: number) {
  return def.faces.some((f) => Math.abs(f.railS - s) < f.width / 2 + pad);
}

export async function buildProps(ctx: WorldContext, kit: Kit, field: CaveField, lights: MineLights, groups: THREE.Group[], shaftGroup: THREE.Group, physics: { add(o: THREE.Object3D): void }): Promise<LevelProps> {
  const out: LevelProps = { colliders: [], lamps: [] };
  const postBox = new THREE.BoxGeometry(0.3, 2.6, 0.3).translate(0, 1.3, 0);
  const addPostProxy = (m: THREE.Matrix4, x: number) => {
    const o = new THREE.Mesh(postBox);
    o.applyMatrix4(new THREE.Matrix4().makeTranslation(x, 0, 0).premultiply(m));
    o.updateMatrixWorld();
    physics.add(o);
  };

  // ------------------------------------------------------------ level 0: portal tunnel + room shell
  {
    const g = groups[0];
    const sets: THREE.Matrix4[] = [];
    for (let z = PORTAL.mouthZ - 0.6; z > ROOM.cz + ROOM.hz + 0.6; z -= 1.5) {
      const m = placeM(new THREE.Vector3(0, 0, z), 0);
      sets.push(m);
      addPostProxy(m, -1.86);
      addPostProxy(m, 1.86);
    }
    g.add(await kit.instanced("timber_set", sets));
    const rails: THREE.Matrix4[] = [];
    for (let z = PORTAL.outerZ - 1; z > SHAFT_EDGE_Z + 1; z -= 2) rails.push(placeM(new THREE.Vector3(0, 0, z), 0));
    g.add(await kit.instanced("rail_2m", rails, { shadows: false }));
    // utilities down the tunnel (the kit models them in place on the drift walls around the centreline)
    const duct: THREE.Matrix4[] = [], cable: THREE.Matrix4[] = [], pipe: THREE.Matrix4[] = [];
    for (let z = PORTAL.mouthZ - 1; z > ROOM.cz + ROOM.hz + 1.5; z -= 2) {
      const m = placeM(new THREE.Vector3(0, 0, z), 0);
      duct.push(m);
      cable.push(m);
      pipe.push(m);
    }
    g.add(await kit.instanced("vent_duct_2m", duct), await kit.instanced("cable_2m", cable, { shadows: false }), await kit.instanced("pipe_2m", pipe));
    // the duct's room end: an exhaust fan drawing the control room's air out along it (it used to stop dead)
    const ductEnd = Math.min(...duct.map((m) => new THREE.Vector3().setFromMatrixPosition(m).z)) - 1;
    await hangFan(kit, g, physics, ctx.materials.get("steel_dark"), new THREE.Vector3(0, 0, ductEnd), new THREE.Vector3(0, 0, 1), TUNNEL.h + 0.3);
    await buildRoomShell(ctx, g, physics);
  }

  // ------------------------------------------------------------ drifts
  for (const def of LEVEL_DEFS) {
    if (def.level === 0) continue;
    const g = groups[def.level];
    const y = def.y;
    const path = def.path;
    const end = def.cavern ? 11.5 : path.length - 1.2;
    const sets: THREE.Matrix4[] = [];
    const bolts: THREE.Matrix4[] = [];
    const panels: THREE.Matrix4[] = [];
    const spacing = def.level === 1 ? 1.5 : def.level === 2 ? 1.4 : def.level === 3 ? 1.5 : 1.8;
    for (let s = 1.2; s < end; s += spacing) {
      if (nearFace(def, s, 0.4)) continue;
      const p = path.at(s), t = path.tangent(s);
      const yaw = Math.atan2(t.x, t.z);
      if (def.level === 3) {
        // a ring of rock bolts across the arch, mesh panels on the crown every other ring
        const side = new THREE.Vector3(t.z, 0, -t.x);
        for (let i = 0; i <= 6; i++) {
          const a = -1.25 + (i / 6) * 2.5;
          const dir = new THREE.Vector3().addScaledVector(side, Math.sin(a)).addScaledVector(UP, Math.cos(a)).normalize();
          const hit = field.surfaceAlong(p.x, y + 1.7, p.z, dir.x, dir.y, dir.z, 6);
          if (hit) bolts.push(onSurface(hit.p.addScaledVector(hit.n, 0.01), hit.n, s * 1.7 + i));
        }
        if (Math.round(s / spacing) % 2 === 0) {
          const hit = field.surfaceAlong(p.x, y + 1.7, p.z, 0, 1, 0, 6);
          if (hit) panels.push(onSurface(hit.p.addScaledVector(hit.n, 0.05), hit.n, yaw));
        }
      } else {
        const m = placeM(new THREE.Vector3(p.x, y, p.z), yaw, def.level === 4 ? 1.06 : 1);
        sets.push(m);
        addPostProxy(m, def.level === 1 ? -1.86 : -2.0);
        addPostProxy(m, def.level === 1 ? 1.86 : 2.0);
      }
    }
    if (sets.length) g.add(await kit.instanced(def.level === 1 ? "timber_set" : "steel_arch", sets));
    if (bolts.length) g.add(dull(await kit.instanced("bolt_plate", bolts, { shadows: false })));
    if (panels.length) g.add(await kit.instanced("mesh_panel", panels, { shadows: false }));
    // the cavern: bolts scattered over the walls near the entrance + big steel columns at the mouth
    if (def.cavern) {
      const cb: THREE.Matrix4[] = [];
      for (let i = 0; i < 70; i++) {
        const a = (i / 70) * Math.PI * 2;
        const dir = new THREE.Vector3(Math.cos(a), 0.15 + 0.7 * ((i * 7) % 10) / 10, Math.sin(a)).normalize();
        const c = def.cavern;
        const hit = field.surfaceAlong(c.cx, y + 3.5, c.cz, dir.x, dir.y, dir.z, 30);
        if (hit && hit.p.y < y + 8) cb.push(onSurface(hit.p.addScaledVector(hit.n, 0.01), hit.n, i));
      }
      g.add(dull(await kit.instanced("bolt_plate", cb, { shadows: false })));
    }

    // rails: shaft gate → station → down the drift
    const rails: THREE.Matrix4[] = [];
    for (let z = SHAFT_EDGE_Z + 1; z < path.at(0).z - 0.2; z += 2) rails.push(placeM(new THREE.Vector3(0, y, z), 0));
    const railEnd = path.length - 2.4;
    for (let s = 1; s < railEnd; s += 2) {
      const p = path.at(s), t = path.tangent(s);
      rails.push(placeM(new THREE.Vector3(p.x, y, p.z), Math.atan2(t.x, t.z)));
    }
    g.add(await kit.instanced("rail_2m", rails, { shadows: false }));
    const bumper = await kit.node("rail_bumper");
    {
      const p = path.at(railEnd + 0.6), t = path.tangent(railEnd);
      bumper.position.set(p.x, y, p.z);
      bumper.rotation.y = Math.atan2(t.x, t.z) + Math.PI;
      g.add(bumper);
    }

    // utilities: duct + pipe on the +side wall, cables on the −side (kit pieces sit around the centreline)
    const duct: THREE.Matrix4[] = [], cable: THREE.Matrix4[] = [], pipe: THREE.Matrix4[] = [];
    for (let s = 0.5; s < (def.cavern ? 12 : path.length - 3); s += 2) {
      const sc = s + 1;
      const p = path.at(sc), t = path.tangent(sc);
      const m = placeM(new THREE.Vector3(p.x, y, p.z), Math.atan2(t.x, t.z));
      duct.push(m);
      if (!nearFace(def, sc, 0.2)) {
        cable.push(m);
        pipe.push(m);
      }
    }
    g.add(await kit.instanced("vent_duct_2m", duct), await kit.instanced("cable_2m", cable, { shadows: false }), await kit.instanced("pipe_2m", pipe));
    // the fan at the station pushing air down the duct: hung in line with the duct's first piece (it used to
    // stand on the floor 1.7 m under the duct, not connected to anything)
    await hangFan(kit, g, physics, ctx.materials.get("steel_dark"), path.at(0.5).setY(y), path.tangent(0.5), STATION.height + 0.3);
  }

  // ------------------------------------------------------------ lamps
  // a hanging lamp whose top doesn't reach what it hangs from gets a chain up to it (cage lamps used to float
  // 0.4–0.8 m under the rock)
  const chains = new Map<THREE.Group, THREE.BufferGeometry[]>();
  const chainLink = (g: THREE.Group, x: number, y0: number, y1: number, z: number) => {
    const list = chains.get(g) ?? [];
    list.push(new THREE.BoxGeometry(0.014, y1 - y0, 0.014).translate(x, (y0 + y1) / 2, z));
    chains.set(g, list);
  };
  for (const def of LAMPS) {
    if (def.kind === "screen" || def.kind === "desk" || def.kind === "fill") continue;
    const node = def.kind === "lantern" ? "lantern" : def.kind === "flood" ? "light_stand" : "bulb_cage";
    const obj = await kit.node(node);
    const bulbLocal = localPosOf(obj, "bulb") ?? new THREE.Vector3(0, 0.1, 0);
    if (def.kind === "flood") {
      const lvlY = typeof def.level === "number" ? LEVEL_Y[def.level] : 0;
      obj.position.set(def.pos.x, lvlY, def.pos.z);
      obj.rotation.y = def.yaw ?? 0;
      obj.updateMatrixWorld(true);
      def.pos.copy(bulbLocal.clone().applyMatrix4(obj.matrixWorld));
      // you walk around the tripod, not through it
      const c = new THREE.Mesh(new THREE.BoxGeometry(0.76, 2.3, 0.66));
      c.position.set(0.02, 1.15, -0.15).applyMatrix4(obj.matrixWorld);
      c.rotation.y = obj.rotation.y;
      c.updateMatrixWorld();
      physics.add(c);
    } else if (def.kind === "shaft") {
      obj.rotation.z = -Math.PI / 2;
      obj.position.copy(def.pos);
      obj.updateMatrixWorld(true);
      const off = bulbLocal.clone().applyQuaternion(obj.quaternion);
      obj.position.sub(off).add(new THREE.Vector3(0, 0, 0));
    } else {
      obj.position.copy(def.pos).sub(bulbLocal);
      if (def.level !== "shaft") {
        const top = obj.position.y + 0.01;
        const mount = mountAbove(def.level, obj.position.x, top, obj.position.z);
        if (mount - top > 0.03) chainLink(groups[def.level], obj.position.x, top - 0.02, mount + 0.03, obj.position.z);
      }
    }
    const bulbs = emissiveMats(obj);
    const hue = def.color.clone();
    hue.multiplyScalar(1 / Math.max(hue.r, hue.g, hue.b, 1e-3));
    for (const b of bulbs) b.emissive.copy(hue);
    // a floodlight's live light rides a little way down its beam (a point light can't do cones)
    const livePos = def.kind === "flood" && def.dir ? def.pos.clone().addScaledVector(def.dir, 1.6) : def.pos.clone();
    const live = lights.addLamp({ pos: livePos, color: def.color.clone(), intensity: def.kind === "flood" ? def.intensity * 0.6 : def.intensity, range: def.range, level: def.level, on: 1, powered: true, flicker: 0, bulbs, bulbBase: def.kind === "flood" ? 7 : 6 });
    (def.level === "shaft" ? shaftGroup : groups[def.level]).add(obj);
    out.lamps.push({ def, live, obj });
  }
  // a couple of tired bulbs
  for (const i of [5, 17, 29, 41]) if (out.lamps[i]) out.lamps[i].live.flicker = 0.75;
  const chainMat = ctx.materials.get("steel_dark");
  for (const [g, list] of chains) {
    const m = new THREE.Mesh(mergeGeometries(list, false)!, chainMat);
    m.name = "lamp_chains";
    m.userData.noCollide = true;
    g.add(m);
  }

  // ------------------------------------------------------------ emergency fixtures (red, battery)
  const emergMat = (ctx.materials.get("emit_red") as THREE.MeshStandardMaterial).clone();
  emergMat.emissiveIntensity = 0.1;
  const housing = ctx.materials.get("plastic_black");
  for (const e of EMERGS) {
    const fx = new THREE.Group();
    const box = new THREE.Mesh(boxGeo(0.34, 0.14, 0.1), housing);
    const lens = new THREE.Mesh(boxGeo(0.28, 0.08, 0.02), emergMat);
    lens.position.z = 0.055;
    fx.add(box, lens);
    fx.position.copy(e.pos);
    fx.rotation.y = e.yaw;
    groups[e.level].add(fx);
    lights.addLamp({ pos: e.pos.clone().add(new THREE.Vector3(Math.sin(e.yaw) * 0.25, -0.1, Math.cos(e.yaw) * 0.25)), color: new THREE.Color(1, 0.08, 0.04), intensity: 8, range: 10, level: e.level, on: 1, powered: false, flicker: 0, bulbs: [], bulbBase: 0, emergency: true });
  }
  lights.lamps.forEach((l) => {
    if (l.emergency) l.bulbs.push(emergMat);
  });
  emergMat.userData.mineEmerg = true;

  // ------------------------------------------------------------ beacons (amber, rotating when the power is out)
  const dome = (ctx.materials.get("emit_amber") as THREE.MeshStandardMaterial).clone();
  dome.transparent = false;
  const beamMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.55, 0.08), transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: true });
  const domeGeo = new THREE.SphereGeometry(0.11, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  const bracketMat = ctx.materials.get("paint_yellow");
  for (const b of BEACONS) {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.13, 0.08, 16), housing);
    base.position.copy(b.pos).add(new THREE.Vector3(0, -0.04, 0));
    const d = new THREE.Mesh(domeGeo, dome);
    d.position.copy(b.pos);
    groups[b.level].add(base, d);
    if (b.mount === "wall" && b.normal) {
      // an L bracket out of the rock with a bolt plate
      const br = new THREE.Group();
      br.position.copy(b.pos).add(new THREE.Vector3(0, -0.08, 0));
      br.rotation.y = Math.atan2(b.normal.x, b.normal.z);
      const shelf = new THREE.Mesh(boxGeo(0.2, 0.025, 0.36), bracketMat);
      shelf.position.set(0, -0.0125, -0.06);
      const strut = new THREE.Mesh(boxGeo(0.03, 0.03, 0.3), bracketMat);
      strut.position.set(0, -0.11, -0.11);
      strut.rotation.x = -0.65;
      const plate = new THREE.Mesh(boxGeo(0.22, 0.3, 0.02), housing);
      plate.position.set(0, -0.12, -0.23);
      br.add(shelf, strut, plate);
      for (const m of br.children) (m as THREE.Mesh).castShadow = true;
      groups[b.level].add(br);
    } else if (b.mount === "pole") {
      // its own steel pole on a base plate (the middle of the cavern has nothing to sit on)
      const y0 = LEVEL_Y[b.level];
      const pole = new THREE.Mesh(cylGeo(0.05, 0.05, b.pos.y - 0.08 - y0, 12), bracketMat);
      pole.position.set(b.pos.x, (b.pos.y - 0.08 + y0) / 2, b.pos.z);
      const foot = new THREE.Mesh(boxGeo(0.5, 0.04, 0.5), housing);
      foot.position.set(b.pos.x, y0 + 0.02, b.pos.z);
      const cap = new THREE.Mesh(boxGeo(0.28, 0.02, 0.28), housing);
      cap.position.set(b.pos.x, b.pos.y - 0.09, b.pos.z);
      for (const m of [pole, foot, cap]) m.castShadow = m.receiveShadow = true;
      groups[b.level].add(pole, foot, cap);
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.2, 0.3));
      col.position.set(b.pos.x, y0 + 1.1, b.pos.z);
      col.updateMatrixWorld();
      physics.add(col);
    }
    lights.addBeacon(b.pos.clone().add(new THREE.Vector3(0, 0.06, 0)), b.level, { dome, beamMat, parent: groups[b.level] });
  }
  void ROOM;
  void SHAFT;
  return out;
}

/** the control room: steel portal frames, timber lagging on the walls, a timber bulkhead with a steel door frame
 *  at the entrance end, roof timbers, a concrete slab with painted markings */
async function buildRoomShell(ctx: WorldContext, g: THREE.Group, physics: { add(o: THREE.Object3D): void }) {
  const lib = ctx.materials;
  const steel = lib.get("steel_dark");
  const yellow = lib.get("paint_yellow");
  const timber = lib.get("wood_timber");
  const concrete = lib.get("concrete");
  const merge: Record<string, THREE.BufferGeometry[]> = { steel: [], yellow: [], timber: [] };
  const put = (key: keyof typeof merge, geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, rz = 0) => {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, rz)), new THREE.Vector3(1, 1, 1));
    merge[key].push(geo.clone().applyMatrix4(m));
  };
  // I-beam column (flanges + web) helper
  const ibeam = (len: number, w = 0.22, d = 0.24) => mergeAll([boxGeo(w, len, 0.02).translate(0, 0, d / 2 - 0.01), boxGeo(w, len, 0.02).translate(0, 0, -d / 2 + 0.01), boxGeo(0.018, len, d)]);
  const colX = ROOM_FRAME.colX;
  const beamY = ROOM_FRAME.beamY;
  const lagX = colX + 0.2;
  const B = BULKHEAD;
  for (const z of ROOM_FRAME.zs) {
    for (const s of [-1, 1]) {
      put("steel", ibeam(beamY).translate(0, beamY / 2, 0), s * colX, 0, z);
      put("steel", boxGeo(0.5, 0.03, 0.5), s * colX, 0.015, z);
      // knee braces
      const kb = boxGeo(0.12, 1.4, 0.12);
      put("steel", kb, s * (colX - 0.55), beamY - 0.5, z, 0, s * 0.8);
    }
    const beam = ibeam(colX * 2 + 0.3).rotateZ(Math.PI / 2);
    put("yellow", beam, 0, beamY + 0.12, z);
  }
  // the door frame in the bulkhead: two posts + a yellow lintel (the tunnel runs in between)
  for (const s of [-1, 1]) {
    put("steel", ibeam(beamY).rotateY(Math.PI / 2).translate(0, beamY / 2, 0), s * B.doorX, 0, B.z);
    put("steel", boxGeo(0.4, 0.03, 0.4), s * B.doorX, 0.015, B.z);
  }
  put("yellow", ibeam(B.doorX * 2 + 0.22).rotateZ(Math.PI / 2), 0, B.lintelY + 0.12, B.z);
  // longitudinal timbers over the beams (roof lagging)
  for (let x = -colX + 0.4; x <= colX - 0.4; x += 0.9) put("timber", boxGeo(0.16, 0.16, ROOM.hz * 2 - 1.6), x, beamY + 0.32, ROOM.cz - 0.4);
  const mats: Record<string, THREE.Material> = { steel, yellow, timber };
  for (const k of Object.keys(merge)) {
    const geo = mergeAll(merge[k]);
    const mesh = new THREE.Mesh(geo, mats[k]);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.name = `room:${k}`;
    g.add(mesh);
  }

  // ---- lagging: individual boards (grain along each board, a different stretch of the texture per board,
  // dirtier toward the floor and where the columns shade them), behind the column flanges
  const boards: THREE.BufferGeometry[] = [];
  const rnd = mulberry(1907);
  const PITCH = 0.31, H = 0.28;
  const zTop = Math.max(...ROOM_FRAME.zs), zBot = Math.min(...ROOM_FRAME.zs) - 3.2;
  for (const s of [-1, 1]) {
    for (let z1 = zTop; z1 > zBot + 0.01; z1 -= 3.2) {
      const z0 = z1 - 3.2;
      for (let y = 0.15; y < beamY - 0.05; y += PITCH) {
        const len = 3.1 + (rnd() - 0.5) * 0.04;
        const geo = boardGeo(len, H, 0.05 + rnd() * 0.012, rnd, (ly, dEnd) => grime(y + ly, dEnd));
        geo.rotateY(Math.PI / 2).translate(s * (lagX + (rnd() - 0.5) * 0.012), y + (rnd() - 0.5) * 0.012, (z0 + z1) / 2);
        boards.push(geo);
      }
    }
  }
  // the bulkhead: boards across the end frame from the door posts to the side walls, and over the lintel
  const zB = B.z + 0.2;
  for (const s of [-1, 1]) {
    const x0 = B.doorX - 0.05, x1 = lagX + 0.03;
    for (let y = 0.15; y < beamY - 0.05; y += PITCH) {
      const len = x1 - x0;
      const geo = boardGeo(len, H, 0.05 + rnd() * 0.012, rnd, (ly, dEnd) => grime(y + ly, dEnd));
      geo.translate(s * (x0 + x1) / 2, y + (rnd() - 0.5) * 0.012, zB + (rnd() - 0.5) * 0.012);
      boards.push(geo);
    }
  }
  for (let y = B.lintelY + 0.4; y < beamY - 0.05; y += PITCH) {
    const len = B.doorX * 2 + 0.1;
    const geo = boardGeo(len, H, 0.05, rnd, (ly, dEnd, lx) => grime(y + ly, Math.min(dEnd, Math.abs(Math.abs(lx) - B.doorX))));
    geo.translate(0, y, zB);
    boards.push(geo);
  }
  const lag = new THREE.Mesh(mergeGeometries(boards, false)!, new THREE.MeshStandardMaterial({ name: "wood_planks" }));
  lag.name = "room:planks";
  lag.castShadow = lag.receiveShadow = true;
  lib.apply(lag);
  g.add(lag);

  // ---- concrete slab, painted markings
  const slab = new THREE.Mesh(boxGeo(ROOM.hx * 2 - 1.2, 0.1, ROOM.hz * 2 - 2.4), concrete);
  slab.position.set(0, SLAB_TOP - 0.05, ROOM.cz - 0.4);
  slab.receiveShadow = true;
  g.add(slab);
  physics.add(slab);
  g.add(floorPaint(ctx));

  // ---- colliders
  for (const z of ROOM_FRAME.zs)
    for (const s of [-1, 1]) {
      const c = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4, 0.3));
      c.position.set(s * colX, 2, z);
      c.updateMatrixWorld();
      physics.add(c);
    }
  // the lagging is a wall: solid from the planks out to the rock (the cave is carved wider than the frames,
  // so without this you could squeeze between two columns into the gap behind the planks)
  const solid = (x0: number, z0: number, x1: number, z1: number) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, beamY + 0.4, z1 - z0));
    wall.position.set((x0 + x1) / 2, (beamY + 0.4) / 2, (z0 + z1) / 2);
    wall.updateMatrixWorld();
    physics.add(wall);
  };
  for (const s of [-1, 1]) {
    solid(s > 0 ? colX + 0.17 : -(colX + 0.17) - 1.6, zBot - 0.15, s > 0 ? colX + 0.17 + 1.6 : -(colX + 0.17), zTop + 0.25);
    // the bulkhead either side of the door, out to the rock (the corners beside the tunnel mouth are closed)
    const xi = B.doorX - 0.12, xo = colX + 1.8;
    solid(s > 0 ? xi : -xo, B.z + 0.12, s > 0 ? xo : -xi, ROOM.cz + ROOM.hz + 0.6);
  }
}

/** a deterministic 0..1 random stream */
function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** grime (vertex colour, 1 = clean): darker near the floor and where a board meets a column */
function grime(y: number, dEnd: number): number {
  const floor = 0.55 + 0.45 * Math.min(1, Math.max(0, y / 0.7));
  const end = 0.78 + 0.22 * Math.min(1, dEnd / 0.35);
  return floor * end;
}

// the `planks` texture: 9 boards per 2 m tile running along V; board k's centre (in UV metres, repeat 0.5)
const PLANK_C = [119, 233, 347, 461, 575, 689, 803, 917].map((px) => (2 * px) / 1024);
const PLANK_HALF = 0.084;

/**
 * One board along X (length `len`, height `h`, thickness `t`, centred on the origin): grain along its length
 * (texture V), one texture board across its height, a random stretch of the texture, a random tone.
 */
function boardGeo(len: number, h: number, t: number, rnd: () => number, dirt: (y: number, dEnd: number, x: number) => number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(len, h, t);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const nor = g.attributes.normal as THREE.BufferAttribute;
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const c = PLANK_C[Math.floor(rnd() * PLANK_C.length)];
  const vOff = rnd() * 2;
  const tone = 0.8 + rnd() * 0.2;
  const col = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const across = Math.abs(nor.getZ(i)) > 0.5 ? p.y / h : Math.abs(nor.getY(i)) > 0.5 ? p.z / Math.max(t, 1e-3) : p.y / h;
    const along = Math.abs(nor.getX(i)) > 0.5 ? p.z : p.x;
    uv.setXY(i, c + across * 2 * PLANK_HALF, along + vOff);
    const k = tone * dirt(p.y, len / 2 - Math.abs(p.x), p.x);
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g.toNonIndexed();
}

/** worn yellow paint on the slab: walkway lines either side of the track, hatching in front of the shaft gate */
function floorPaint(ctx: WorldContext): THREE.Group {
  const g = new THREE.Group();
  g.name = "room:paint";
  const tex = canvasTex(1024, 128, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = "#e0ae18";
    c.fillRect(0, 0, w, h);
    // scuffs: the slab shows through where boots and wheels wore the paint off
    const r = mulberry(77);
    c.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 900; i++) {
      c.globalAlpha = 0.25 + r() * 0.6;
      c.beginPath();
      c.ellipse(r() * w, r() * h, 2 + r() * 10, 1 + r() * 5, r() * 3, 0, Math.PI * 2);
      c.fill();
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.75, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false });
  const y = SLAB_TOP + 0.002;
  const line = (x: number, z0: number, z1: number, w = 0.1) => {
    const geo = new THREE.PlaneGeometry(w, z1 - z0).rotateX(-Math.PI / 2);
    const uvs = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uvs.count; i++) uvs.setXY(i, uvs.getY(i) * (z1 - z0) / 8 + x * 0.37, uvs.getX(i));
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, (z0 + z1) / 2);
    m.receiveShadow = true;
    m.userData.noCollide = true;
    g.add(m);
  };
  const zEnd = SHAFT_EDGE_Z + 1.1;
  for (const s of [-1, 1]) line(s * 1.15, zEnd, ROOM_FRAME.zs[0] - 0.1);
  // a hatched box in front of the cage gate
  const hatch = canvasTex(512, 256, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.save();
    c.beginPath();
    c.rect(0, 0, w, h);
    c.clip();
    c.fillStyle = "#e0ae18";
    for (let x = -h; x < w + h; x += 64) {
      c.beginPath();
      c.moveTo(x, h);
      c.lineTo(x + 32, h);
      c.lineTo(x + 32 + h, 0);
      c.lineTo(x + h, 0);
      c.closePath();
      c.fill();
    }
    c.restore();
    c.strokeStyle = "#e0ae18";
    c.lineWidth = 14;
    c.strokeRect(7, 7, w - 14, h - 14);
    const r = mulberry(5);
    c.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 500; i++) {
      c.globalAlpha = 0.2 + r() * 0.6;
      c.beginPath();
      c.ellipse(r() * w, r() * h, 2 + r() * 9, 1 + r() * 4, r() * 3, 0, Math.PI * 2);
      c.fill();
    }
  });
  const hm = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.0).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: hatch, transparent: true, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false }));
  hm.position.set(0, y, SHAFT_EDGE_Z + 0.6);
  hm.userData.noCollide = true;
  g.add(hm);
  void ctx;
  return g;
}

/**
 * An auxiliary fan hung from the roof on two rods with its outlet on the open end of a vent duct. `inlet` = the
 * duct's open end on the drift centreline (floor height), `t` = the direction the duct runs away from it, `roofY`
 * = how far up (above the floor) the rods go. The kit duct sits in the drift frame at x = +1.30, y = 2.36.
 */
async function hangFan(kit: Kit, g: THREE.Group, physics: { add(o: THREE.Object3D): void }, steel: THREE.Material, inlet: THREE.Vector3, t: THREE.Vector3, roofY: number) {
  const DUCT_X = 1.3, DUCT_Y = 2.36, HUB_Y = 0.62, NOSE = 0.65;
  const side = new THREE.Vector3(t.z, 0, -t.x);
  const fan = await kit.node("fan_unit");
  fan.position.set(inlet.x + side.x * DUCT_X - t.x * NOSE, inlet.y + DUCT_Y - HUB_Y, inlet.z + side.z * DUCT_X - t.z * NOSE);
  fan.rotation.y = Math.atan2(t.x, t.z);
  g.add(fan);
  fan.userData.spin = fan.getObjectByName("blades") ?? null;
  fan.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(fan);
  // hanger rods from the top of the housing up into the rock
  const rod = new THREE.BoxGeometry(0.025, 1, 0.025);
  for (const k of [-0.45, 0.25]) {
    const r = new THREE.Mesh(rod, steel);
    const len = inlet.y + roofY - bb.max.y + 0.02;
    r.scale.y = len;
    r.position.set(fan.position.x + t.x * k, bb.max.y - 0.02 + len / 2, fan.position.z + t.z * k);
    r.castShadow = true;
    g.add(r);
  }
  // you can't walk your head into it
  const c = new THREE.Mesh(new THREE.BoxGeometry(bb.max.x - bb.min.x, bb.max.y - bb.min.y + 0.1, bb.max.z - bb.min.z));
  bb.getCenter(c.position);
  c.position.y -= 0.05;
  c.updateMatrixWorld();
  physics.add(c);
}

/** metals that would only mirror the dark mine: make them dull and weathered */
function dull(g: THREE.Group): THREE.Group {
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = (m.material as THREE.MeshStandardMaterial).clone();
    mat.metalness = Math.min(mat.metalness, 0.35);
    mat.roughness = Math.max(mat.roughness, 0.55);
    mat.color.multiplyScalar(0.8);
    m.material = mat;
  });
  return g;
}

export function mergeAll(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // tiny merge (position/normal/uv, indexed or not)
  const out = new THREE.BufferGeometry();
  const pos: number[] = [], nor: number[] = [], uv: number[] = [];
  for (const g0 of geos) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      if (n) nor.push(n.getX(i), n.getY(i), n.getZ(i));
      if (u) uv.push(u.getX(i), u.getY(i));
      else uv.push(0, 0);
    }
  }
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}

export type { MineLevel };
