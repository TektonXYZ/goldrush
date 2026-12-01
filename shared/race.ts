// Horse races at the Saloon: one every 15 minutes, five horses, bet unclaimed gold on one of them, a win pays 2×.
// The winner is a uniform random draw the server makes from a secret (server/races.ts) and only reveals when the
// race starts. This file only turns (seed, winner, mode) into the 40-second film everyone watches in sync: the
// result is fixed first, the running just tells it as a photo finish or a late comeback.

export const RACE_EVERY_MS = 15 * 60_000;
export const RACE_RUN_MS = 40_000;
/** how long the finish standings stay up after the line */
export const RACE_RESULT_MS = 3 * 60_000;
export const RACE_PAYOUT = 2;
export const RACE_MIN_BET_MICRO = 100_000; // 0.1 gold

export const HORSES = [
  { name: "Dusty Dan", color: "#c8432f" },
  { name: "Gold Fever", color: "#f2b705" },
  { name: "Black Bart", color: "#2a2a2e" },
  { name: "Prairie Ghost", color: "#e9e2cf" },
  { name: "Lucky Strike", color: "#2f7fd6" },
] as const;
export const HORSE_COUNT = HORSES.length;

/** race `id` starts at id × 15 min; bets go on the next one to start */
export const raceStart = (id: number) => id * RACE_EVERY_MS;
export const nextRaceId = (now: number) => Math.floor(now / RACE_EVERY_MS) + 1;
export const raceFinished = (id: number, now: number) => now >= raceStart(id) + RACE_RUN_MS;

export type RaceMode = "photo" | "comeback";

export interface RaceReveal {
  id: number;
  startAt: number;
  winner: number;
  seed: number;
  mode: RaceMode;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RaceFilm {
  /** each horse's progress along the track (0 start … 1 finish line) at `ms` after the start */
  at(ms: number): number[];
  /** finishing order, winner first */
  order: number[];
}

/**
 * The race as everyone sees it. Every horse gets a finishing time (the winner's is earliest, the rest trail by a
 * whisker) plus a wobble that's zero at the start and fades out at the line, so leads change hands but the
 * finish order is exactly the drawn one. "comeback": the winner sits last through the middle and storms home.
 */
export function raceFilm(r: Pick<RaceReveal, "seed" | "winner" | "mode">): RaceFilm {
  const rand = rng(r.seed);
  const others = [...Array(HORSE_COUNT).keys()].filter((i) => i !== r.winner);
  for (let i = others.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [others[i], others[j]] = [others[j], others[i]];
  }
  const order = [r.winner, ...others];
  const finish: number[] = Array(HORSE_COUNT).fill(0);
  // finishing times as a share of the 40 s: the winner at 90%, the rest a whisker apart, the last by 98%
  const gaps = order.slice(1).map(() => (r.mode === "photo" ? 0.0015 + rand() * 0.004 : 0.003 + rand() * 0.014));
  const squeeze = Math.min(1, 0.08 / gaps.reduce((a, b) => a + b, 0));
  let f = 0.9;
  order.forEach((h, i) => {
    if (i > 0) f += gaps[i - 1] * squeeze;
    finish[h] = f;
  });
  const waves = [...Array(HORSE_COUNT)].map(() => [1, 2, 3].map((k) => ({ k, a: (rand() * 2 - 1) * (r.mode === "photo" ? 0.03 : 0.022) })));
  // comeback: someone else leads most of the way
  const leader = others[Math.floor(rand() * others.length)];
  return {
    order,
    at(ms) {
      const u = Math.max(0, ms) / RACE_RUN_MS;
      return finish.map((fi, h) => {
        const x = Math.min(1, u / fi);
        const fade = Math.min(1, (1 - x) * 5);
        let w = 0;
        for (const { k, a } of waves[h]) w += a * Math.sin(k * Math.PI * x);
        if (r.mode === "comeback") {
          if (h === r.winner) w -= 0.13 * Math.sin(Math.PI * x * x);
          else if (h === leader) w += 0.07 * Math.sin(Math.PI * Math.pow(x, 1.4));
        }
        return Math.max(0, Math.min(1, x + w * fade));
      });
    },
  };
}

/** GET /api/race */
export interface RaceBoard {
  everyMs: number;
  runMs: number;
  /** the race bets go on now */
  next: { id: number; startAt: number };
  /** the race running now, or just run (finish standings still up); null between races */
  live: RaceReveal | null;
  /** the last five finished races, newest first */
  recent: Array<{ id: number; winner: number }>;
}
