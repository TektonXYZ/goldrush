// GoldRush Downs: a left-handed dirt oval (horses run counter-clockwise, inner rail on their left). Everything
// is measured along the inner rail ("s", metres from the top of the home straight) plus an offset out toward
// the outer rail. Local frame: Y up, the home straight runs +X along z = 0, the infield is −Z, the grandstand +Z.

export const TRACK = {
  /** length of each straight (m) */
  straight: 260,
  /** inner-rail radius of the two turns (m) */
  radius: 60,
  /** rail to rail (m) */
  width: 18,
  /** race distance (m): from the gate on the back straight, round the far turn, to the line */
  raceLen: 600,
  /** the finish line, metres down the home straight (in front of the grandstand) */
  finishS: 182,
};

export const LOOP = 2 * TRACK.straight + 2 * Math.PI * TRACK.radius;
export const mod = (a: number, n: number) => ((a % n) + n) % n;
/** where the starting gate stands */
export const START_S = mod(TRACK.finishS - TRACK.raceLen, LOOP);

export interface XZ {
  x: number;
  z: number;
}

/**
 * Point `off` metres out from the inner rail at arc length `s` (wraps). Writes the position and, optionally, the
 * unit tangent (running direction) and the outward normal (toward the outer rail).
 */
export function trackAt(s: number, off: number, pos: XZ, dir?: XZ, out?: XZ): XZ {
  const L = TRACK.straight, R = TRACK.radius;
  const half = L / 2;
  const turn = Math.PI * R;
  let u = mod(s, LOOP);
  let px: number, pz: number, tx: number, tz: number, nx: number, nz: number;
  if (u < L) {
    // home straight, running +X
    px = -half + u;
    pz = off;
    tx = 1; tz = 0; nx = 0; nz = 1;
  } else if ((u -= L) < turn) {
    // turn 1 (far end of the home straight), centre (half, −R)
    const th = u / R, r = R + off, sn = Math.sin(th), cs = Math.cos(th);
    px = half + r * sn;
    pz = -R + r * cs;
    tx = cs; tz = -sn; nx = sn; nz = cs;
  } else if ((u -= turn) < L) {
    // back straight, running −X
    px = half - u;
    pz = -2 * R - off;
    tx = -1; tz = 0; nx = 0; nz = -1;
  } else {
    // turn 2, centre (−half, −R)
    u -= L;
    const th = u / R, r = R + off, sn = Math.sin(th), cs = Math.cos(th);
    px = -half - r * sn;
    pz = -R - r * cs;
    tx = -cs; tz = sn; nx = -sn; nz = -cs;
  }
  pos.x = px;
  pos.z = pz;
  if (dir) {
    dir.x = tx;
    dir.z = tz;
  }
  if (out) {
    out.x = nx;
    out.z = nz;
  }
  return pos;
}

/** curvature at s (1/m, turning left), for leaning into the turns */
export function curvatureAt(s: number): number {
  const u = mod(s, LOOP), L = TRACK.straight, turn = Math.PI * TRACK.radius;
  return (u >= L && u < L + turn) || u >= 2 * L + turn ? 1 / TRACK.radius : 0;
}

/** race distance (0 at the gate … raceLen at the line) → arc length */
export const raceS = (d: number) => mod(START_S + d, LOOP);
