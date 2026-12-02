// The town on the valley floor. Positions the game logic needs to know (spawn, the land office door for
// the tutorial waypoint, the gas price board) live here; the surface world builds the town around them.
// Coordinates + yaw convention: see shared/plots.ts. Main Street runs west→east along z = 0, from the
// railway depot (west) to the town square (origin).

export interface Spot {
  x: number;
  y: number;
  z: number;
  /** object yaw: the building's front (local +Z) faces (sin yaw, cos yaw) */
  yaw: number;
}

export const TOWN = {
  /** where the train drops you: on the depot platform (between the platform edge and the building), looking east */
  spawn: { x: -78, y: 0.67, z: 6.75, yaw: Math.PI / 2 } as Spot,
  /**
   * The depot's track runs along its local X with the rail centreline at local z = -5.15 (platform edge at
   * local z = -3.5), so with yaw 0 its origin sits 5.15 m south of the rails: railZ + 5.15.
   */
  depot: { x: -82, y: 0, z: 9.15, yaw: 0 } as Spot,
  /** the railway comes in from the west pass along z = 4 and ends at the depot's buffer stop (x ≈ -58) */
  railZ: 4,
  landOffice: { x: -44, y: 0, z: -16, yaw: 0 } as Spot,
  assayOffice: { x: -26, y: 0, z: -16, yaw: 0 } as Spot,
  generalStore: { x: -44, y: 0, z: 16, yaw: Math.PI } as Spot,
  saloon: { x: -26, y: 0, z: 16, yaw: Math.PI } as Spot,
  /** gas station with the big price board (gas share tied to the $LODE market cap) */
  gasStation: { x: 30, y: 0, z: -26, yaw: -Math.PI / 4 } as Spot,
  /** leaderboard monument in the middle of the square */
  monument: { x: 0, y: 0, z: 0, yaw: Math.PI / 2 } as Spot,
  /** door/counter interaction points (the player stands here and presses E) */
  doors: {
    landOffice: { x: -44, y: 0, z: -10.5 },
    /** foot of the price-board pylon (gas_station-local (7.6, 0, 5.7) rotated by the station's yaw) */
    gasBoard: { x: 31.3, y: 0, z: -16.6 },
    monument: { x: 3, y: 0, z: 0 },
  },
} as const;
