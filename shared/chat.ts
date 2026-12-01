// Town chat rules, shared by the server (authoritative: server/chat.ts) and the browser (instant feedback:
// src/ui/chat.ts). Short by design: the server keeps only the latest CHAT_KEEP lines and the panel shows the last
// CHAT_SHOW with no scroll-back. One line per CHAT_COOLDOWN_MS per player.
//
// The word filter blocks "rug"/"scam" talk, curse words and slurs, and sees through the usual dodges: case,
// letters split up by spaces/dots/dashes ("r u g", "s.c.a.m"), stretched letters ("scaaam"), leetspeak ("5c4m",
// "sh!t", "a$$"), accents and look-alike letters ("scäm", Cyrillic "а"), zero-width characters. It does NOT match
// inside ordinary words: "drug", "rugby", "scampi", "assay", "class", "Scunthorpe" are fine (tests/chat.test.ts).

export const CHAT_MAX_LEN = 140;
export const CHAT_COOLDOWN_MS = 5_000;
/** lines the server keeps */
export const CHAT_KEEP = 30;
/** lines GET /api/chat returns */
export const CHAT_SEND = 8;
/** lines the panel shows */
export const CHAT_SHOW = 6;
export const CHAT_BLOCKED_MSG = "Keep it friendly — that word isn't allowed.";

export interface ChatMessage {
  /** increasing per message */
  id: number;
  at: number;
  /** "" for system lines */
  username: string;
  text: string;
  kind: "player" | "system";
}

// ------------------------------------------------------------------ cleaning

/**
 * What a chat line is stored as: control characters become spaces, zero-width / bidi / other invisible format
 * characters are removed, stacks of combining marks ("zalgo") are cut to two, whitespace collapses, ends trimmed.
 * Length is NOT cut here (the server rejects lines over CHAT_MAX_LEN, the input stops at it).
 */
export function cleanChat(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0\u{e0100}-\u{e01ef}]/gu, "")
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// ------------------------------------------------------------------ the filter

/** look-alike letters from other scripts → latin */
const CONFUSABLE: Record<string, string> = {
  а: "a", в: "b", с: "c", е: "e", ё: "e", һ: "h", і: "i", ї: "i", ј: "j", к: "k", м: "m", н: "h", о: "o", р: "p", ѕ: "s",
  т: "t", у: "y", х: "x", ԁ: "d", ɡ: "g", ս: "u", α: "a", β: "b", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t",
  υ: "u", χ: "x", "ı": "i", ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", "€": "e", "£": "l", "¡": "i",
};

/** characters that can stand in for a letter (leetspeak); everything else that isn't [a-z0-9] separates words */
const LEET: Record<string, string> = {
  a: "a4@", b: "b8", c: "c(", e: "e3", g: "g69", i: "i1!|", l: "l1|", o: "o0", s: "s5$", t: "t7+", u: "uv", z: "z2",
};
const TOKEN_CHARS = "a-z0-9@$!|+(";
const SPLIT = new RegExp(`[^${TOKEN_CHARS}]+`);
const EDGE = /^[@$!|+(]+|[@$!|+(]+$/g;

const esc = (c: string) => c.replace(/[$|+(!]/g, "\\$&");
/** "ass" → a+ then 2+ s (each from its leet class): stretched letters still match, a doubled letter stays doubled */
function letters(word: string): string {
  let out = "";
  for (let i = 0; i < word.length; ) {
    let j = i;
    while (word[j] === word[i]) j++;
    const cls = `[${[...(LEET[word[i]] ?? word[i])].map(esc).join("")}]`;
    out += j - i > 1 ? `${cls}{${j - i},}` : `${cls}+`;
    i = j;
  }
  return out;
}

/** whole words only (and these exact forms): rug talk, scam talk, curse words that hide inside normal words */
const WORDS = [
  "rug", "rugs", "rugged", "rugging", "ruggy", "rugger", "ruggers",
  "scam", "scams", "scammed", "scamming", "scammy", "scamcoin",
  "ass", "asses", "arse", "arses", "dick", "dicks", "cock", "cocks", "prick", "pricks", "piss", "pissed", "pissing",
  "bastard", "bastards", "bollocks", "pussy", "pussies", "tits", "twat", "twats", "fag", "fags", "fck", "stfu",
  "wank", "wanks", "wanker", "wankers", "wanking", "retard", "retards", "retarded", "spic", "spics", "kike", "kikes",
  "chink", "chinks", "coon", "coons", "tranny", "trannies", "wetback", "wetbacks", "dyke", "dykes", "jizz", "cum",
];
/** at the start of a word ("Scunthorpe" keeps its c-word in the middle, so it's fine) */
const PREFIXES = ["cunt", "slut", "whore", "skank", "dickhead"];
/** anywhere inside a word */
const ANYWHERE = [
  "fuck", "fuk", "phuck", "shit", "bitch", "nigger", "nigga", "faggot", "asshole", "dumbass", "jackass", "cocksucker",
  "rugpul", "scamer", "motherf",
];
/** also caught with every separator removed ("f u c k", "rug-pull", "sc.am.mer"): long, unmistakable ones only */
const SQUASHED = ["fuck", "nigger", "faggot", "rugpull", "cocksucker"];
/** ordinary words that contain a blocked stem */
const ALLOW = [/^s+n+i+g{2,}e+r/, /^n+i+g{2,}a+r+d/, /^s+h+i+t+a+k+e/, /^s+h+i{2,}t+e+s?$/, /^fuku/];

const reWords = new RegExp(`^(?:${WORDS.map(letters).join("|")})$`);
const rePrefix = new RegExp(`^(?:${PREFIXES.map(letters).join("|")})`);
const reAnywhere = new RegExp(`(?:${ANYWHERE.map(letters).join("|")})`);
const reSquashed = new RegExp(`(?:${SQUASHED.map(letters).join("|")})`);

/** lowercase, accents off, look-alikes → latin, apostrophes dropped */
function normalize(text: string): string {
  return cleanChat(text)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/./gsu, (c) => CONFUSABLE[c] ?? c)
    .replace(/['’‘`´]/g, "");
}

const hasLetter = (s: string) => /[a-z]/.test(s);
const allowed = (s: string) => ALLOW.some((r) => r.test(s.replace(EDGE, "")));

/** a candidate word: as typed, and with symbols at its ends trimmed ("scam!" → "scam", "a$$" stays) */
function bad(word: string): boolean {
  if (!hasLetter(word) || allowed(word)) return false;
  for (const w of new Set([word, word.replace(EDGE, "")])) {
    if (!w || !hasLetter(w)) continue;
    if (reWords.test(w) || rePrefix.test(w) || reAnywhere.test(w)) return true;
  }
  return false;
}

/** The blocked word's form in `text` (for tests/logs), or null when the line is fine. */
export function chatViolation(text: string): string | null {
  const tokens = normalize(text).split(SPLIT).filter(Boolean);
  for (const t of tokens) if (bad(t)) return t;
  // letters spelled out one at a time: "r u g", "s.c.a.m", "f-u-c-k" (any stretch of 2+ single characters)
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].length !== 1) continue;
    let j = i;
    while (j < tokens.length && tokens[j].length === 1) j++;
    for (let a = i; a < j; a++) for (let b = a + 2; b <= j; b++) {
      const w = tokens.slice(a, b).join("");
      if (bad(w)) return w;
    }
    i = j;
  }
  // a word broken in two short pieces: "sc am", "r ug", "sh it"
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i].length > 3 || tokens[i + 1].length > 3) continue;
    const w = tokens[i] + tokens[i + 1];
    if (bad(w)) return w;
  }
  // everything run together, for the long unmistakable ones
  const squashed = tokens.filter((t) => !allowed(t)).join("");
  const m = reSquashed.exec(squashed);
  return m ? m[0] : null;
}

export const chatBlocked = (text: string): boolean => chatViolation(text) !== null;

/** Why a line can't be sent (client-side mirror of the server's checks), or null. */
export function chatProblem(text: string): string | null {
  const t = cleanChat(text);
  if (!t) return "Type something first";
  if (t.length > CHAT_MAX_LEN) return `Keep it under ${CHAT_MAX_LEN} characters`;
  if (chatBlocked(t)) return CHAT_BLOCKED_MSG;
  return null;
}
