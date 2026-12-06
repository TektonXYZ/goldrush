// Town chat panel, bottom-left on the surface and in the mine (rules + filter: shared/chat.ts; server: server/chat.ts).
//
//   const chat = createChat(ui.root, { api });
//   chat.start({ canPost: () => signedIn, allowed: () => playing && !menus });   // shows it, starts polling
//   chat.frame(allowed) → true while the player is typing (game.ts turns gameplay input off)
//
// - Shows only the last CHAT_SHOW lines: no scrollbar, no scroll-back, the oldest lines fade out.
// - Enter (or T) opens the input, Enter sends, Esc cancels. The browser keeps pointer lock while typing.
// - One line per 5 s: after a send the input closes and the bar counts down; the server enforces it too.
// - Polls GET /api/chat every 3 s while the tab is visible (paused when hidden), and right after a send.
// - Guests / "just looking around" read along: the bar says "Sign in to chat".
import { CHAT_COOLDOWN_MS, CHAT_MAX_LEN, CHAT_SHOW, chatProblem, type ChatMessage } from "../../shared/chat";
import { h } from "./dom";
import "./chat.css";

const POLL_MS = 3_000;

interface ChatRes {
  messages: ChatMessage[];
  lastId: number;
  cooldown: number;
}

export interface ChatApi {
  chat(since?: number): Promise<ChatRes>;
  chatSay(text: string, since?: number): Promise<ChatRes & { message: ChatMessage }>;
}

export interface ChatPanel {
  readonly el: HTMLElement;
  /** show the panel and start polling (call once, when play starts) */
  start(opts: { canPost: () => boolean; allowed: () => boolean }): void;
  /** per frame: closes the input when chat isn't allowed right now; true = the player is typing */
  frame(allowed: boolean): boolean;
  typing(): boolean;
  /** cancel typing (Esc / pointer lock lost) */
  close(): void;
  /** fetch now (e.g. right after this player opened a duel) */
  poll(): void;
}

const hms = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function createChat(host: HTMLElement, deps: { api: ChatApi }): ChatPanel {
  const log = h("div", { class: "ml-chat__log", "aria-live": "polite", role: "log" });
  const key = h("kbd", { class: "ml-key" }, "Enter");
  const hintText = h("span", { class: "ml-chat__hint-t" }, "Chat");
  const hint = h("div", { class: "ml-chat__hint" }, key, hintText);
  const input = h("input", {
    class: "ml-chat__input",
    type: "text",
    maxLength: CHAT_MAX_LEN,
    autocomplete: "off",
    placeholder: "Say something to the town…",
    "aria-label": "Chat message",
  });
  input.spellcheck = false;
  const count = h("span", { class: "ml-chat__count ml-num" }, "");
  const field = h("div", { class: "ml-chat__field" }, input, count);
  const note = h("div", { class: "ml-chat__note", role: "status" }, "");
  const bar = h("div", { class: "ml-chat__bar" }, hint, field);
  const el = h("div", { class: "ml-chat is-hidden" }, log, note, bar);
  const layer = h("div", { class: "ml-layer ml-layer--chat", style: { zIndex: "12" } }, el);
  host.appendChild(layer);

  let started = false;
  let open = false;
  let canPost: () => boolean = () => false;
  let allowed: () => boolean = () => false;
  let lastId = 0;
  let lines: ChatMessage[] = [];
  let cooldownUntil = 0;
  let sending = false;
  let pollTimer: number | undefined;
  let polling = false;
  let noteTimer: number | undefined;

  /** sync the DOM with `lines`: new lines are appended (and animate in), the oldest drop off the top */
  function render() {
    const want = lines.slice(-CHAT_SHOW);
    const keep = new Set(want.map((m) => String(m.id)));
    for (const el of [...log.children] as HTMLElement[]) if (!keep.has(el.dataset.id ?? "")) el.remove();
    const have = new Set([...log.children].map((el) => (el as HTMLElement).dataset.id));
    for (const m of want) {
      if (have.has(String(m.id))) continue;
      const line = h("div", { class: `ml-chat__line ml-chat__line--${m.kind}`, title: hms(m.at), data: { id: m.id } });
      if (m.kind === "player") line.append(h("b", { class: "ml-chat__name" }, m.username), " ");
      line.append(h("span", { class: "ml-chat__text" }, m.text)); // textContent: never parsed as HTML
      log.appendChild(line);
    }
  }

  function take(r: ChatRes) {
    if (r.lastId < lastId) lines = []; // the server's log was reset
    const fresh = r.messages.filter((m) => m.id > (lines.at(-1)?.id ?? 0));
    if (fresh.length || r.lastId < lastId) {
      lines = [...lines, ...fresh].slice(-CHAT_SHOW);
      render();
    }
    lastId = r.lastId;
    if (r.cooldown > 0) cooldownUntil = Math.max(cooldownUntil, Date.now() + r.cooldown * 1000);
  }

  function say(text: string, kind: "error" | "info" = "error", ms = 3200) {
    note.textContent = text;
    note.dataset.kind = kind;
    note.classList.toggle("is-on", !!text);
    window.clearTimeout(noteTimer);
    if (text) noteTimer = window.setTimeout(() => note.classList.remove("is-on"), ms);
  }

  async function poll() {
    if (!started || polling) return;
    polling = true;
    try {
      take(await deps.api.chat(lastId || undefined));
    } catch {
      /* offline for a moment: the next poll catches up */
    } finally {
      polling = false;
    }
  }

  function schedule() {
    window.clearTimeout(pollTimer);
    if (document.hidden) return;
    pollTimer = window.setTimeout(async () => {
      await poll();
      schedule();
    }, POLL_MS);
  }

  const left = () => Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));

  /** the bar under the lines: key hint, or the cooldown, or "Sign in to chat" */
  function tick() {
    const wait = left();
    if (!canPost()) {
      el.classList.add("is-guest");
      key.hidden = true;
      hintText.textContent = "Sign in to chat";
    } else {
      el.classList.remove("is-guest");
      key.hidden = false;
      hintText.textContent = wait ? `Chat again in ${wait}s` : "Chat";
    }
    el.classList.toggle("is-cooling", wait > 0);
    count.textContent = wait ? `${wait}s` : `${CHAT_MAX_LEN - input.value.length}`;
    field.classList.toggle("is-low", !wait && CHAT_MAX_LEN - input.value.length <= 20);
  }

  function setOpen(on: boolean) {
    if (open === on) return;
    open = on;
    el.classList.toggle("is-open", on);
    if (on) {
      input.value = "";
      say("");
      tick();
      input.focus({ preventScroll: true });
    } else {
      input.blur();
      say("");
    }
  }

  async function send() {
    const text = input.value;
    if (sending) return;
    const wait = left();
    if (wait) return say(`Slow down: you can chat again in ${wait}s`);
    const problem = chatProblem(text);
    if (problem) {
      if (!text.trim()) return setOpen(false); // Enter on an empty line just closes it
      field.classList.remove("is-shake");
      void field.offsetWidth;
      field.classList.add("is-shake");
      return say(problem);
    }
    sending = true;
    try {
      const r = await deps.api.chatSay(text, lastId || undefined);
      cooldownUntil = Date.now() + Math.max(r.cooldown * 1000, CHAT_COOLDOWN_MS);
      take(r);
      setOpen(false);
    } catch (e) {
      const err = e as { code?: string; message?: string; detail?: { retryIn?: unknown } };
      if (err.code === "cooldown" && typeof err.detail?.retryIn === "number") cooldownUntil = Date.now() + err.detail.retryIn * 1000;
      say(err.message || "Couldn't send that, try again");
    } finally {
      sending = false;
      tick();
    }
  }

  input.addEventListener("keydown", (e) => {
    e.stopPropagation(); // nothing in the game reacts to keys typed here
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) void send();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  });
  input.addEventListener("input", () => {
    const p = input.value.trim() ? chatProblem(input.value) : null;
    field.classList.toggle("is-bad", !!p);
    if (p) say(p, "error", 2400);
    else if (note.dataset.kind === "error") say("");
    tick();
  });
  // clicking elsewhere (the canvas grabs the mouse) ends typing
  input.addEventListener("blur", () => window.setTimeout(() => open && document.activeElement !== input && setOpen(false), 0));

  window.addEventListener("keydown", (e) => {
    if (!started || open || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== "Enter" && e.code !== "KeyT") return;
    if ((e.target as HTMLElement)?.closest?.("input, textarea, select, button, [contenteditable]")) return;
    if (!allowed()) return;
    e.preventDefault();
    if (!canPost()) {
      el.classList.remove("is-nudge");
      void el.offsetWidth;
      el.classList.add("is-nudge");
      return say("Sign in with a wallet (or play as a guest) to chat", "info");
    }
    setOpen(true);
  });

  document.addEventListener("visibilitychange", () => {
    if (!started) return;
    if (document.hidden) window.clearTimeout(pollTimer);
    else {
      void poll();
      schedule();
    }
  });

  return {
    el,
    start(opts) {
      canPost = opts.canPost;
      allowed = opts.allowed;
      if (started) return;
      started = true;
      el.classList.remove("is-hidden");
      tick();
      window.setInterval(tick, 250);
      void poll();
      schedule();
    },
    frame(ok) {
      if (open && !ok) setOpen(false);
      el.classList.toggle("is-muted", !ok && !open);
      return open;
    },
    typing: () => open,
    close: () => setOpen(false),
    poll: () => void poll(),
  };
}
