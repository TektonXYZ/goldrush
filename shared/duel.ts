// Quick-draw duels. Tab: stake unclaimed gold on yourself; another player walks up and accepts with the same stake.
// Both appear back to back at the statue, take ten paces, turn, and wait for DRAW! The server keeps the draw
// moment secret until it happens and times every shot itself (server/duels.ts): fire early and you lose, otherwise
// the faster reaction wins 95% of the pot (5% house cut). Nobody fires in time = both stakes back.

export const DUEL_MIN_MICRO = 100_000; // 0.1 gold
export const DUEL_CUT_BPS = 500; // the house keeps 5% of the pot
export const DUEL_OFFER_MS = 10 * 60_000; // an open challenge expires
export const DUEL_LEAD_MS = 3_000; // teleport + "back to back"
export const DUEL_PACES = 10;
export const DUEL_PACE_MS = 650;
export const DUEL_PACE_M = 0.85;
export const DUEL_TURN_MS = 1_800; // turn around, find your man
export const DUEL_DRAW_MIN_MS = 1_200; // then DRAW! comes 1.2–5 s later, at random
export const DUEL_DRAW_MAX_MS = 5_000;
export const DUEL_FIRE_WINDOW_MS = 8_000; // after DRAW! nobody fires → stakes back

export const duelPayout = (stakeMicro: number) => Math.floor((2 * stakeMicro * (10_000 - DUEL_CUT_BPS)) / 10_000);
/** when the paces start, and when they end (the turn) */
export const pacesStart = (startAt: number) => startAt + DUEL_LEAD_MS;
export const pacesEnd = (startAt: number) => pacesStart(startAt) + DUEL_PACES * DUEL_PACE_MS;

export interface DuelSide {
  wallet: string;
  username: string;
}

/** what clients see (the draw time only once it has passed) */
export interface DuelView {
  id: string;
  status: "open" | "live" | "done" | "cancelled" | "expired";
  stakeMicro: number;
  payoutMicro: number;
  challenger: DuelSide;
  opponent: DuelSide | null;
  createdAt: number;
  /** live: when everyone is teleported (paces start DUEL_LEAD_MS later) */
  startAt: number | null;
  /** the angle of the line they walk along (radians); the challenger walks +, the opponent − */
  angle: number;
  drawAt: number | null;
  /** (unused, kept null) */
  drawToken: null;
  result: { winner: string | null; reason: "faster" | "early" | "alone" | "timeout" | "both_early"; reactions: Record<string, number | null> } | null;
  serverNow: number;
}

/** an open challenge, for the tag over someone's head */
export interface DuelOffer {
  id: string;
  wallet: string;
  username: string;
  stakeMicro: number;
}

/** where a duellist stands at `now`: back to back at `center`, walking out along `angle` (challenger +, opponent −) */
export function duelSpot(center: { x: number; z: number }, angle: number, side: 1 | -1, startAt: number, now: number) {
  const t = Math.max(0, Math.min(1, (now - pacesStart(startAt)) / (DUEL_PACES * DUEL_PACE_MS)));
  const d = 0.6 + t * DUEL_PACES * DUEL_PACE_M;
  const dx = Math.sin(angle) * side;
  const dz = Math.cos(angle) * side;
  return { x: center.x + dx * d, z: center.z + dz * d, walking: t > 0 && t < 1, pace: Math.min(DUEL_PACES, Math.floor(t * DUEL_PACES + 1e-9)), facing: Math.atan2(dx, dz) };
}
