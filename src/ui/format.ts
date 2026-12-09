// Number + time formatting for every screen. Cash is integer CENTS, coins are integer MICRO-coins
// (shared/catalog.ts). Never format floats of either anywhere else.
import { GAME, MICRO } from "../../shared/catalog";

const usd2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** 123450 → "$1,234.50" (negative → "−$1,234.50") */
export function fmtCash(cents: number): string {
  const neg = cents < 0;
  const s = "$" + usd2.format(Math.abs(cents) / 100);
  return neg ? "−" + s : s;
}

/** catalog prices: whole dollars drop the ".00" (35000 → "$350"), otherwise like fmtCash */
export function fmtPrice(cents: number): string {
  if (cents % 100 === 0) return (cents < 0 ? "−$" : "$") + usd0.format(Math.abs(cents) / 100);
  return fmtCash(cents);
}

/** signed delta for floating "+$12.00" / "−$350.00" */
export function fmtCashDelta(cents: number): string {
  return (cents >= 0 ? "+" : "−") + "$" + usd2.format(Math.abs(cents) / 100);
}

/** decimals to show for a coin amount: 2, more (up to 6) when the amount is below 1 */
function coinDecimals(abs: number): number {
  if (abs === 0 || abs >= 1) return 2;
  return Math.min(6, Math.max(2, Math.ceil(-Math.log10(abs)) + 2));
}

/** 12_345_678 micro → "12.35" (no ticker). Below 1: more decimals, trailing zeros past 2 trimmed. */
export function fmtCoinNum(micro: number): string {
  const v = micro / MICRO;
  const abs = Math.abs(v);
  const d = coinDecimals(abs);
  let s = abs.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  if (d > 2) s = s.replace(/(\.\d\d\d*?)0+$/, "$1");
  return (v < 0 ? "−" : "") + s;
}

/** 12_345_678 micro → "12.35 $GLD" */
export function fmtCoins(micro: number): string {
  return `${fmtCoinNum(micro)} $${GAME.ticker}`;
}

export function fmtCoinDelta(micro: number): string {
  return (micro >= 0 ? "+" : "−") + fmtCoinNum(Math.abs(micro)) + ` $${GAME.ticker}`;
}

/** compact coin count for tight spots: 1234.5 coins → "1,234", 12.3456 → "12.35" */
export function fmtCoinShort(micro: number): string {
  const v = micro / MICRO;
  if (Math.abs(v) >= 10_000) return Math.round(v).toLocaleString("en-US");
  return fmtCoinNum(micro);
}

/** micro-gallons → "42.5" (whole gallons from 10 up) */
export function fmtGal(microGal: number): string {
  const g = microGal / MICRO;
  return g.toLocaleString("en-US", { maximumFractionDigits: g >= 10 ? 0 : 1 });
}

/** durations: "7h 42m" · "42m 05s" under an hour · "38s" under a minute · "0s" */
export function fmtDur(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

/** short duration without seconds once past a minute: "7h 42m", "42m", "38s" */
export function fmtDurShort(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/** cycle countdown "4:59" */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** wall clock "14:07" for a timestamp */
export function fmtTimeOfDay(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** "just now", "3m ago", "2h ago", "Oct 4" */
export function fmtAgo(ts: number, now: number): string {
  const d = Math.max(0, now - ts);
  if (d < 45_000) return "just now";
  if (d < 3600_000) return `${Math.round(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.round(d / 3600_000)}h ago`;
  return fmtDate(ts);
}

/** "8xQ3…k9Pz" */
export function shortAddr(a: string, head = 4, tail = 4): string {
  if (!a) return "";
  return a.length <= head + tail + 1 ? a : `${a.slice(0, head)}…${a.slice(-tail)}`;
}

export function initials(name: string): string {
  const parts = name.replace(/[_\-.]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/** micro → cents at the exchange rate, rounded down (what selling pays) */
export function microToCents(micro: number, coinSellCents: number): number {
  return Math.floor((micro * coinSellCents) / MICRO);
}

/** parse a user-typed coin amount ("12.5", "1,000") to micro; null when not a positive number */
export function parseCoins(text: string): number | null {
  const t = text.replace(/[,\s$]/g, "").replace(new RegExp(`${GAME.ticker}$`, "i"), "");
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const v = Number(t);
  if (!Number.isFinite(v) || v <= 0) return null;
  const micro = Math.floor(v * MICRO + 1e-6);
  return micro > 0 ? micro : null;
}

/** micro → the plain editable string for an amount input ("12.5", "0.000125") */
export function coinsInput(micro: number): string {
  return (micro / MICRO).toFixed(6).replace(/\.?0+$/, "");
}
