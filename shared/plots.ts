// Where the land claims are. Eureka Gulch is a round valley: the town sits on the flat floor and the
// claims are cut into two terraces that ring the valley like an amphitheatre, every mine portal facing town.
// The west sector is left open for the railway pass. The terrain generator, the land office map and the
// server (plot ids) all read this one file.
//
// three.js coordinates: metres, Y up. Angle θ: x = r·cos θ, z = r·sin θ (θ = π is due west, −X).
// Object yaw convention: rotation.y = yaw puts the model's local +Z (its FRONT) along (sin yaw, cos yaw).

export const VALLEY = {
  /** the valley floor (town) is flat-ish inside this radius, y ≈ 0 */
  floorR: 112,
  /** terrace A: pads at y = 10 between r = 140 and 167; the rock wall behind rises to y = 26 */
  A: { r: 155, y: 10, inner: 140, outer: 167, wallTop: 26, count: 22 },
  /** terrace B: pads at y = 26 between r = 186 and 212; the wall behind rises to y = 46, then mountains */
  B: { r: 200, y: 26, inner: 186, outer: 212, wallTop: 46, count: 28 },
  /** players can't walk past this */
  boundaryR: 232,
  /** the railway pass: no terraces within ±22° of due west */
  railAngle: Math.PI,
  railHalfAngle: (22 * Math.PI) / 180,
} as const;

/** pad size: tangential width × radial depth (metres) */
export const PLOT_W = 22;
export const PLOT_D = 18;

export interface Plot {
  /** 1-based, stable forever (ring A = 1..22, ring B = 23..50) */
  id: number;
  ring: "A" | "B";
  angle: number;
  /** centre of the flat pad */
  x: number;
  y: number;
  z: number;
  /** yaw that makes a model's front face the town centre (object yaw convention above) */
  yaw: number;
  /** where the mine portal sits: the back edge of the pad, cut into the terrace wall */
  portal: { x: number; y: number; z: number };
  /** where the company sign stands: the front edge of the pad, by the terrace road */
  sign: { x: number; y: number; z: number };
}

function ring(ring: "A" | "B", firstId: number): Plot[] {
  const R = VALLEY[ring];
  const span = Math.PI * 2 - VALLEY.railHalfAngle * 2;
  const out: Plot[] = [];
  for (let i = 0; i < R.count; i++) {
    const angle = VALLEY.railAngle + VALLEY.railHalfAngle + ((i + 0.5) / R.count) * span;
    const c = Math.cos(angle), s = Math.sin(angle);
    const x = R.r * c, z = R.r * s;
    const back = R.r + PLOT_D / 2; // radial distance of the portal
    const front = R.r - PLOT_D / 2 + 1.2;
    out.push({
      id: firstId + i,
      ring,
      angle,
      x,
      y: R.y,
      z,
      yaw: Math.atan2(-x, -z),
      portal: { x: back * c, y: R.y, z: back * s },
      sign: { x: front * c, y: R.y, z: front * s },
    });
  }
  return out;
}

export const PLOTS: Plot[] = [...ring("A", 1), ...ring("B", 1 + VALLEY.A.count)];
export const PLOT_COUNT = PLOTS.length;

export function plotById(id: number): Plot | undefined {
  return PLOTS[id - 1]?.id === id ? PLOTS[id - 1] : PLOTS.find((p) => p.id === id);
}
