// CPU noise for the cave generator: seeded 3D simplex, fbm, and "facet" noise (Voronoi cells that each tilt
// along their own plane) which is what makes blasted rock read as rock instead of soft blobs.

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** integer hash → [0, 1) */
export function hash3(x: number, y: number, z: number, s = 0): number {
  let h = Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ Math.imul(z | 0, 0xcb1ab31f) ^ Math.imul(s | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const G3 = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1];
const F3 = 1 / 3;
const G3C = 1 / 6;

export class Simplex3 {
  private perm = new Uint8Array(512);
  private permMod12 = new Uint8Array(512);

  constructor(seed = 1) {
    const rnd = mulberry32(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = p[i];
      p[i] = p[j];
      p[j] = t;
    }
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
      this.permMod12[i] = this.perm[i] % 12;
    }
  }

  /** [-1, 1] */
  noise(xin: number, yin: number, zin: number): number {
    const perm = this.perm, pm = this.permMod12;
    const s = (xin + yin + zin) * F3;
    const i = Math.floor(xin + s), j = Math.floor(yin + s), k = Math.floor(zin + s);
    const t = (i + j + k) * G3C;
    const x0 = xin - (i - t), y0 = yin - (j - t), z0 = zin - (k - t);
    let i1, j1, k1, i2, j2, k2;
    if (x0 >= y0) {
      if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
      else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
      else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
    } else {
      if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
      else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
      else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
    }
    const x1 = x0 - i1 + G3C, y1 = y0 - j1 + G3C, z1 = z0 - k1 + G3C;
    const x2 = x0 - i2 + 2 * G3C, y2 = y0 - j2 + 2 * G3C, z2 = z0 - k2 + 2 * G3C;
    const x3 = x0 - 1 + 3 * G3C, y3 = y0 - 1 + 3 * G3C, z3 = z0 - 1 + 3 * G3C;
    const ii = i & 255, jj = j & 255, kk = k & 255;
    let n = 0;
    let t0 = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
    if (t0 > 0) {
      const g = pm[ii + perm[jj + perm[kk]]] * 3;
      t0 *= t0;
      n += t0 * t0 * (G3[g] * x0 + G3[g + 1] * y0 + G3[g + 2] * z0);
    }
    let t1 = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
    if (t1 > 0) {
      const g = pm[ii + i1 + perm[jj + j1 + perm[kk + k1]]] * 3;
      t1 *= t1;
      n += t1 * t1 * (G3[g] * x1 + G3[g + 1] * y1 + G3[g + 2] * z1);
    }
    let t2 = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
    if (t2 > 0) {
      const g = pm[ii + i2 + perm[jj + j2 + perm[kk + k2]]] * 3;
      t2 *= t2;
      n += t2 * t2 * (G3[g] * x2 + G3[g + 1] * y2 + G3[g + 2] * z2);
    }
    let t3 = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
    if (t3 > 0) {
      const g = pm[ii + 1 + perm[jj + 1 + perm[kk + 1]]] * 3;
      t3 *= t3;
      n += t3 * t3 * (G3[g] * x3 + G3[g + 1] * y3 + G3[g + 2] * z3);
    }
    return 32 * n;
  }

  fbm(x: number, y: number, z: number, oct = 4, lac = 2.03, gain = 0.5): number {
    let a = 1, f = 1, s = 0, n = 0;
    for (let o = 0; o < oct; o++) {
      s += a * this.noise(x * f + o * 17.1, y * f - o * 9.7, z * f + o * 5.3);
      n += a;
      a *= gain;
      f *= lac;
    }
    return s / n;
  }

  /** sharp creases (1 - |n|), [0, 1] */
  ridged(x: number, y: number, z: number, oct = 3): number {
    let a = 1, f = 1, s = 0, n = 0;
    for (let o = 0; o < oct; o++) {
      const v = 1 - Math.abs(this.noise(x * f + o * 31.7, y * f + o * 3.1, z * f - o * 11.9));
      s += a * v * v;
      n += a;
      a *= 0.5;
      f *= 2.1;
    }
    return s / n;
  }
}

/**
 * Faceted rock: space is cut into Voronoi cells and every cell is a tilted plane, so the surface breaks into
 * flat joint faces with sharp edges between them (blasted rock), plus how far the point sits from its cell
 * border (for darkening the cracks). Returns the displacement in "cell units" (≈ ±1).
 */
export function facet(x: number, y: number, z: number, seed: number, flatten = 1): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let best = 1e9;
  let bh = 0, bx = 0, by = 0, bz = 0;
  for (let dz = -1; dz <= 1; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx, cy = iy + dy, cz = iz + dz;
        const h1 = hash3(cx, cy, cz, seed);
        const px = cx + hash3(cx, cy, cz, seed + 1);
        const py = cy + hash3(cx, cy, cz, seed + 2) * flatten + (1 - flatten) * 0.5;
        const pz = cz + hash3(cx, cy, cz, seed + 3);
        const ddx = x - px, ddy = (y - py) / flatten, ddz = z - pz;
        const d = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d < best) {
          best = d;
          bh = h1;
          bx = px;
          by = py;
          bz = pz;
        }
      }
  // the winning cell's plane: random normal, random offset
  const a = bh * 6.2831853;
  const b = hash3(bx * 7 | 0, by * 13 | 0, bz * 5 | 0, seed + 9) * 2 - 1;
  const nx = Math.cos(a) * Math.sqrt(1 - b * b), ny = b, nz = Math.sin(a) * Math.sqrt(1 - b * b);
  const off = hash3(ix, iy, iz, seed + 4) * 0.6 - 0.3;
  return (x - bx) * nx + (y - by) * ny + (z - bz) * nz + off + (bh - 0.5) * 0.8;
}

/**
 * Chiselled rock: the max of locally-weighted tilted planes, one per jittered cell. Continuous (no shards),
 * nearly flat facets meeting in crisp creases, like rock that broke along joints. ≈ [-0.5, 0.5] cell units.
 */
export function chisel(x: number, y: number, z: number, seed: number, slope = 0.55, k = 1.1): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let best = -1e9;
  for (let dz = -1; dz <= 1; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx, cy = iy + dy, cz = iz + dz;
        const px = cx + hash3(cx, cy, cz, seed + 1), py = cy + hash3(cx, cy, cz, seed + 2), pz = cz + hash3(cx, cy, cz, seed + 3);
        const ux = x - px, uy = y - py, uz = z - pz;
        const a = hash3(cx, cy, cz, seed) * 6.2831853;
        const b = hash3(cx, cy, cz, seed + 5) * 2 - 1;
        const sb = Math.sqrt(1 - b * b);
        const v = slope * (ux * Math.cos(a) * sb + uy * b + uz * Math.sin(a) * sb) + (hash3(cx, cy, cz, seed + 4) - 0.5) * 0.35 - k * (ux * ux + uy * uy + uz * uz);
        if (v > best) best = v;
      }
  return best;
}

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
