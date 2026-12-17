// The town's own sounds, on top of the valley bed (wind + birds, audio.ts ambience "surface"): a rag on the
// Saloon's piano over the room's talk, the windmill by the creek, the creek itself (one source that slides along the
// water to the bank nearest you), the locomotive standing in steam at the platform, and now and then a horse or a
// wagon somewhere about town. Loops start on the first update (so they belong to the surface: audio.ts quiets them
// while you're down a mine) and every source fades out with distance on its own.
import * as THREE from "three";
import { TOWN } from "../../../shared/town";
import type { AudioEngine, LoopHandle } from "../../core/types";
import { CREEK } from "./layout";

export interface Soundscape {
  update(dt: number, listener: THREE.Vector3): void;
  dispose(): void;
}

export function createSoundscape(audio: AudioEngine, o: { ground: (x: number, z: number) => number; windmill: THREE.Vector3 | null; loco: THREE.Vector3 | null }): Soundscape {
  let loops: { saloon: LoopHandle; creek: LoopHandle; windmill: LoopHandle | null; loco: LoopHandle | null } | null = null;
  const creekPos = new THREE.Vector3();
  let creekT = 0;
  let eventT = 20 + Math.random() * 25;
  const tmp = new THREE.Vector3();

  /** nearest point on the creek's centre line to (x, z) */
  function nearestCreek(x: number, z: number, out: THREE.Vector3) {
    const pts = CREEK.pts;
    let best = Infinity, bx = pts[0].x, bz = pts[0].z;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1;
      const u = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2));
      const px = a.x + dx * u, pz = a.z + dz * u, d = (px - x) ** 2 + (pz - z) ** 2;
      if (d < best) {
        best = d;
        bx = px;
        bz = pz;
      }
    }
    return out.set(bx, o.ground(bx, bz) + 0.3, bz);
  }

  return {
    update(dt, listener) {
      if (!loops) {
        audio.prepare(["wagon", "race_whinny", "race_snort"]);
        const sal = new THREE.Vector3(TOWN.saloon.x, o.ground(TOWN.saloon.x, TOWN.saloon.z) + 2, TOWN.saloon.z);
        loops = {
          saloon: audio.loop("saloon", { pos: sal }),
          creek: audio.loop("creek", { pos: nearestCreek(listener.x, listener.z, creekPos) }),
          windmill: o.windmill ? audio.loop("windmill", { pos: o.windmill }) : null,
          loco: o.loco ? audio.loop("loco_idle", { pos: o.loco }) : null,
        };
      }
      // the creek source follows you along the bank (a few times a second is plenty)
      creekT -= dt;
      if (creekT <= 0) {
        creekT = 0.3;
        loops.creek.setPos(nearestCreek(listener.x, listener.z, creekPos));
      }
      // somewhere about town: a horse at a hitching rail, a wagon rolling by (only while you're in town)
      eventT -= dt;
      if (eventT <= 0) {
        eventT = 25 + Math.random() * 45;
        if (Math.hypot(listener.x, listener.z) < 160) {
          const a = Math.random() * Math.PI * 2, d = 30 + Math.random() * 40;
          tmp.set(listener.x + Math.cos(a) * d, 0, listener.z + Math.sin(a) * d);
          tmp.y = o.ground(tmp.x, tmp.z) + 1.4;
          if (Math.random() < 0.4) audio.play("wagon", { pos: tmp, volume: 0.8 });
          else audio.play(Math.random() < 0.55 ? "race_whinny" : "race_snort", { pos: tmp, volume: 0.6, bus: "amb" });
        }
      }
    },
    dispose() {
      if (!loops) return;
      for (const l of Object.values(loops)) l?.stop(0.5);
      loops = null;
    },
  };
}
