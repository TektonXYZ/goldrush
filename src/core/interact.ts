// Which interactable is the player looking at? The closest one inside its radius whose point is near the
// crosshair (a cone that widens up close), not hidden behind a wall.
import * as THREE from "three";
import type { Interactable, PhysicsWorld } from "./types";

const to = new THREE.Vector3();

export function pickInteractable(list: Interactable[], eye: THREE.Vector3, dir: THREE.Vector3, physics?: PhysicsWorld): Interactable | null {
  let best: Interactable | null = null;
  let bestScore = -Infinity;
  for (const it of list) {
    to.subVectors(it.position, eye);
    const d = to.length();
    if (d > it.radius || d < 1e-3) continue;
    to.divideScalar(d);
    const cos = to.dot(dir);
    const tol = Math.cos(Math.min(0.62, Math.atan2(0.6, d) + 0.06));
    if (cos < tol) continue;
    const score = cos * 2 - d / it.radius;
    if (score <= bestScore) continue;
    if (it.prompt() === null) continue;
    if (physics && d > 0.8) {
      const hit = physics.raycast(eye, to, d - 0.45);
      if (hit) continue;
    }
    best = it;
    bestScore = score;
  }
  return best;
}
