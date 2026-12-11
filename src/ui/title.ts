// Title screen over the live flyover: the GoldRush logotype, "Connect wallet & play" (wallet picker),
// "Play as guest" (a Solana wallet made in this browser: its keys are shown once by showGuestKey), restoring a
// guest from a saved key, "just look around", settings + how to play, and the miner's register (username).
// The game drives it: choose() resolves with what the player picked; setBusy/setError reflect the sign-in;
// askUsername(error?) shows the register and resolves with a USERNAME_RE-valid name.
import { GAME, USERNAME_RE } from "../../shared/catalog";
import { walletTile } from "./art";
import { shortAddr } from "./format";
import { append, btn, clear, h, pushLayer, setBtnState, trapFocus, type SoundFn } from "./dom";
import { icon } from "./icons";
import { howToPlay } from "./pause";
import { settingsPanel, type SettingsStore } from "./settings";
import "./title.css";

export type TitleChoice =
  | { kind: "wallet"; id: string }
  | { kind: "guest" }
  | { kind: "guestNew" }
  | { kind: "guestRestore"; secret: string }
  | { kind: "spectate" }
  | { kind: "resume" };
export interface WalletOption {
  id: string;
  name: string;
}

export interface TitleDeps {
  settings: SettingsStore;
  sound?: SoundFn;
  credits?: string;
  version?: string;
}

export interface TitleScreen {
  el: HTMLElement;
  show(): void;
  hide(): Promise<void>;
  isVisible(): boolean;
  /** show the menu and wait for the player's pick */
  choose(opts: { wallets: WalletOption[]; resume: string | null; guest: { address: string } | null }): Promise<TitleChoice>;
  /** a new guest wallet's keys, shown exactly once; resolves when the player confirms they saved the secret */
  showGuestKey(keys: { address: string; secret: string }): Promise<void>;
  /** refresh the detected wallets while the menu is up (extensions can inject after the page loads) */
  setWallets(list: WalletOption[]): void;
  /** a status line with a spinner (e.g. "Approve the sign-in in your wallet…"); null clears it */
  setBusy(text: string | null): void;
  setError(text: string | null): void;
  /** the miner's register; `error` is the server's answer to the previous attempt ("That name is taken") */
  askUsername(error?: string): Promise<string>;
}

const INSTALL = [
  { id: "phantom", name: "Phantom", url: "https://phantom.app/" },
  { id: "solflare", name: "Solflare", url: "https://solflare.com/" },
  { id: "backpack", name: "Backpack", url: "https://backpack.app/" },
];

export function createTitle(layer: HTMLElement, deps: TitleDeps): TitleScreen {
  const sound = deps.sound;

  // ---------------------------------------------------------------- brand column
  const logo = h(
    "h1",
    { class: "ml-logo", "aria-label": GAME.name },
    h("span", { class: "ml-logo__word" }, GAME.name),
    h("span", { class: "ml-logo__glint", "aria-hidden": "true" }, GAME.name),
  );
  const brand = h(
    "div",
    { class: "ml-title__brand" },
    h("div", { class: "ml-title__over" }, h("span", { class: "ml-title__rule" }), `${GAME.place} · Mining since 1849`),
    logo,
    // one sentence per line ("Stake a claim." / "Every level down pays double."): wrapping by width left
    // "DOUBLE." alone on the second line
    h(
      "div",
      { class: "ml-title__tagrow" },
      h("p", { class: "ml-title__tagline" }, ...GAME.tagline.split(/(?<=\.)\s+/).map((t) => h("span", null, t))),
      h("span", { class: "ml-chip ml-chip--gold ml-chip--lg" }, `$${GAME.ticker}`),
    ),
  );

  // ---------------------------------------------------------------- menu
  const status = h("div", { class: "ml-title__status", hidden: true }, h("span", { class: "ml-spin" }), h("span", { class: "ml-title__statustext" }));
  const errorBox = h("div", { class: "ml-error", hidden: true, role: "alert" }, icon("warning"), h("span"));
  const menu = h("div", { class: "ml-title__menu" });
  const panel = h("div", { class: "ml-title__panel" }, menu, status, errorBox);

  const settingsBtn = btn("Settings", { variant: "ghost", size: "sm", icon: icon("gear") });
  const helpBtn = btn("How to play", { variant: "ghost", size: "sm", icon: icon("keyboard") });
  const footer = h(
    "div",
    { class: "ml-title__foot" },
    h("div", { class: "ml-title__credits" }, deps.credits ?? `© 2026 ${GAME.name} Mining Co. · Photoscanned textures: Poly Haven (CC0) · ${deps.version ?? "v0.1"}`),
    h("div", { class: "ml-title__hint" }, icon("mouse"), "Best with a mouse and headphones"),
  );

  const el = h(
    "div",
    { class: "ml-title", hidden: true },
    h("div", { class: "ml-title__scrim" }),
    h("div", { class: "ml-title__col" }, brand, panel, h("div", { class: "ml-title__tools" }, settingsBtn, helpBtn)),
    footer,
  );
  layer.appendChild(el);

  // ---------------------------------------------------------------- state
  let visible = false;
  let picker: { resolve: (c: TitleChoice) => void } | null = null;
  let wallets: WalletOption[] = [];
  let resume: string | null = null;
  let guestSaved: { address: string } | null = null;
  /** "menu" = the main buttons, "restore" = paste a saved guest key, "replace" = confirm a new guest wallet */
  let sub: "menu" | "restore" | "replace" = "menu";
  let walletsOpen = false;
  let busy = false;
  let reg: {
    resolve: (name: string) => void;
    input: HTMLInputElement;
    submit: HTMLButtonElement;
    help: HTMLElement;
    count: HTMLElement;
  } | null = null;
  let modalClose: (() => void) | null = null;

  function pick(c: TitleChoice) {
    if (busy || !picker) return;
    const p = picker;
    picker = null;
    setError(null);
    p.resolve(c);
  }

  function setError(text: string | null) {
    errorBox.hidden = !text;
    (errorBox.lastElementChild as HTMLElement).textContent = text ?? "";
    if (text) {
      errorBox.style.animation = "none";
      void errorBox.offsetWidth;
      errorBox.style.animation = "";
    }
  }

  function walletRows(): HTMLElement {
    if (!wallets.length) {
      return h(
        "div",
        { class: "ml-wallets ml-wallets--none" },
        h("div", { class: "ml-wallets__head" }, icon("info"), h("span", null, "No Solana wallet found in this browser")),
        h("p", { class: "ml-wallets__text" }, "Install one and reload this page, or play as a guest: we'll make you a wallet."),
        h(
          "div",
          { class: "ml-wallets__install" },
          INSTALL.map((w) => h("a", { class: "ml-wallet ml-wallet--link", href: w.url, target: "_blank", rel: "noopener noreferrer" }, walletTile(w.id, w.name, "ml-wallet__tile"), h("span", { class: "ml-wallet__name" }, w.name), icon("external", "ml-wallet__go"))),
        ),
      );
    }
    return h(
      "div",
      { class: "ml-wallets", role: "list" },
      h("div", { class: "ml-label ml-wallets__lbl" }, "Choose your wallet"),
      wallets.map((w) => {
        const b = h(
          "button",
          { class: "ml-wallet", type: "button", role: "listitem", data: { wallet: w.id } },
          walletTile(w.id, w.name, "ml-wallet__tile"),
          h("span", { class: "ml-wallet__name" }, w.name),
          h("span", { class: "ml-chip ml-chip--ok" }, "Detected"),
          icon("chevR", "ml-wallet__go"),
        );
        b.addEventListener("click", () => pick({ kind: "wallet", id: w.id }));
        return b;
      }),
    );
  }

  function renderMenu() {
    reg = null;
    clear(menu);
    const detected = wallets.length ? `${wallets.map((w) => w.name).join(", ")} detected` : "No wallet detected";
    const connect = btn(resume ? "Use another wallet" : "Connect wallet & play", {
      variant: resume ? "steel" : "primary",
      size: resume ? "lg" : "xl",
      block: true,
      icon: icon("wallet"),
      onClick: () => {
        if (busy) return;
        if (wallets.length === 1 && !resume) return pick({ kind: "wallet", id: wallets[0].id });
        walletsOpen = !walletsOpen;
        renderMenu();
        (menu.querySelector(".ml-wallet") as HTMLElement | null)?.focus();
      },
    });
    connect.setAttribute("aria-expanded", String(walletsOpen));
    if (sub === "restore") return renderRestore();
    if (sub === "replace") return renderReplace();
    const g = guestSaved;
    const guest = g
      ? btn(["Continue as guest ", h("b", { class: "ml-title__resname ml-num" }, shortAddr(g.address))], { variant: "steel", size: "lg", block: true, icon: icon("hardhat"), onClick: () => pick({ kind: "guest" }) })
      : btn("Play as guest", { variant: "steel", size: "lg", block: true, icon: icon("hardhat"), onClick: () => pick({ kind: "guest" }) });
    const link = (label: string, onClick: () => void) => {
      const a = h("button", { class: "ml-title__link", type: "button" }, label);
      a.addEventListener("click", () => {
        if (!busy) onClick();
      });
      return a;
    };
    append(
      menu,
      resume
        ? h(
            "div",
            { class: "ml-title__resume" },
            btn(["Continue as ", h("b", { class: "ml-title__resname" }, resume)], { variant: "primary", size: "xl", block: true, icon: icon("play"), onClick: () => pick({ kind: "resume" }) }),
            h("div", { class: "ml-title__sub" }, "Signed in on this device"),
          )
        : null,
      connect,
      !resume ? h("div", { class: "ml-title__sub" }, h("span", { class: `ml-dotlamp${wallets.length ? " is-on" : ""}` }), detected) : null,
      walletsOpen ? walletRows() : null,
      h("div", { class: "ml-title__or" }, h("span", null, "or")),
      guest,
      h("div", { class: "ml-title__sub" }, g ? "Your guest wallet is saved in this browser." : "No wallet? We'll make you a Solana wallet. Same game, same payouts."),
      h(
        "div",
        { class: "ml-title__links" },
        link("Use a saved guest key", () => {
          sub = "restore";
          renderMenu();
        }),
        g
          ? link("New guest wallet", () => {
              sub = "replace";
              renderMenu();
            })
          : null,
        link("Just look around", () => pick({ kind: "spectate" })),
      ),
    );
    applyBusy();
  }

  function backLink(): HTMLElement {
    return btn("Back", { variant: "ghost", size: "sm", icon: icon("chevL"), onClick: () => { sub = "menu"; setError(null); renderMenu(); } });
  }

  /** paste a guest wallet's saved secret key */
  function renderRestore() {
    const input = h("textarea", { class: "ml-input ml-gkey__paste", rows: 3, placeholder: "Paste the secret key you saved", spellcheck: false, autocomplete: "off", "aria-label": "Secret key" }) as HTMLTextAreaElement;
    const submit = btn("Restore my guest wallet", { variant: "primary", size: "lg", block: true, icon: icon("key"), type: "submit" });
    const form = h(
      "form",
      { class: "ml-reg", novalidate: true },
      h("div", { class: "ml-overline" }, "Guest wallet"),
      h("h2", { class: "ml-reg__title" }, "Use a saved key"),
      h("p", { class: "ml-reg__text" }, "Paste the secret key you saved when you started as a guest. It stays in this browser, it's never sent anywhere."),
      input,
      submit,
      backLink(),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) {
        input.focus();
        sound?.("error");
        return;
      }
      sub = "menu";
      pick({ kind: "guestRestore", secret: v });
    });
    menu.appendChild(form);
    requestAnimationFrame(() => input.focus());
    applyBusy();
  }

  /** confirm replacing the guest wallet saved here */
  function renderReplace() {
    const g = guestSaved;
    append(
      menu,
      h(
        "div",
        { class: "ml-reg" },
        h("div", { class: "ml-overline" }, "Guest wallet"),
        h("h2", { class: "ml-reg__title" }, "Start a new guest?"),
        h("p", { class: "ml-reg__text" }, `This browser's guest wallet${g ? ` (${shortAddr(g.address)})` : ""} will be replaced. Unless you saved its secret key, that account and its mine are gone for good.`),
        btn("Make a new guest wallet", { variant: "danger", size: "lg", block: true, icon: icon("refresh"), onClick: () => { sub = "menu"; pick({ kind: "guestNew" }); } }),
        backLink(),
      ),
    );
    applyBusy();
  }

  /** the new guest wallet's keys, shown once */
  function renderGuestKey(keys: { address: string; secret: string }): Promise<void> {
    clear(menu);
    walletsOpen = false;
    const secretBox = h("code", { class: "ml-gkey__secret ml-num" }, keys.secret);
    const copied = h("span", { class: "ml-gkey__copied", hidden: true }, icon("check"), "Copied");
    const copy = btn("Copy secret key", {
      variant: "steel", size: "sm", icon: icon("copy"),
      onClick: () => {
        void navigator.clipboard?.writeText(keys.secret).then(() => {
          copied.hidden = false;
          setTimeout(() => (copied.hidden = true), 1800);
        }, () => selectSecret());
        selectSecret();
      },
    });
    const download = btn("Download as .txt", {
      variant: "ghost", size: "sm", icon: icon("download"),
      onClick: () => {
        const text = `${GAME.name} guest wallet\n\nAddress (public): ${keys.address}\nSecret key (keep private): ${keys.secret}\n\nAnyone with the secret key controls this wallet. Import it into Phantom (Add account → Import private key) or paste it into ${GAME.name} → "Use a saved guest key".\n`;
        const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
        const a = h("a", { href: url, download: `${GAME.name.toLowerCase()}-guest-wallet-${keys.address.slice(0, 6)}.txt` }) as HTMLAnchorElement;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
    });
    function selectSecret() {
      const r = document.createRange();
      r.selectNodeContents(secretBox);
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    }
    const check = h("input", { type: "checkbox", class: "ml-gkey__check" }) as HTMLInputElement;
    const go = btn("I saved it, let's play", { variant: "primary", size: "lg", block: true, icon: icon("play") });
    go.setAttribute("data-gated", "");
    check.addEventListener("change", () => {
      go.toggleAttribute("data-gated", !check.checked);
      applyBusy();
      sound?.("ui_click");
    });
    append(
      menu,
      h(
        "div",
        { class: "ml-reg ml-gkey" },
        h("div", { class: "ml-overline" }, "Your guest wallet"),
        h("h2", { class: "ml-reg__title" }, "Save your secret key"),
        h("p", { class: "ml-reg__text" }, "We made you a real Solana wallet. Your mine, your cash and every coin you claim belong to it. This is the only time we'll show the secret key."),
        h("div", { class: "ml-gkey__row" }, h("span", { class: "ml-label" }, "Address"), h("code", { class: "ml-gkey__addr ml-num" }, keys.address)),
        h("div", { class: "ml-gkey__row" }, h("span", { class: "ml-label" }, "Secret key"), secretBox),
        h("div", { class: "ml-gkey__acts" }, copy, download, copied),
        h(
          "ul",
          { class: "ml-gkey__warn" },
          h("li", null, "Anyone with this key controls the wallet. Never share it."),
          h("li", null, "It's kept in this browser so you stay signed in. Clearing site data deletes it here."),
          h("li", null, "Import it into Phantom any time, or paste it into \u201cUse a saved guest key\u201d on another device."),
        ),
        h("label", { class: "ml-gkey__ok" }, check, h("span", null, "I saved my secret key somewhere safe")),
        go,
      ),
    );
    applyBusy();
    return new Promise<void>((resolve) => {
      go.addEventListener("click", () => {
        if (go.disabled) return;
        getSelection()?.removeAllRanges();
        clear(menu);
        resolve();
      });
    });
  }

  function renderRegister(error?: string): Promise<string> {
    clear(menu);
    walletsOpen = false;
    const prev = reg?.input.value ?? "";
    const input = h("input", { class: "ml-input", type: "text", placeholder: "Dusty_Pete", maxLength: 16, autocomplete: "off", spellcheck: false, "aria-label": "Username" });
    input.value = prev;
    const count = h("span", { class: "ml-field__suf ml-num" }, `${prev.length}/16`);
    const help = h("div", { class: "ml-help" }, "3-16 letters, numbers or _");
    const submit = btn("Sign the register", { variant: "primary", size: "lg", block: true, icon: icon("check"), type: "submit" });
    const form = h(
      "form",
      { class: "ml-reg", novalidate: true },
      h("div", { class: "ml-overline" }, "Miner's register"),
      h("h2", { class: "ml-reg__title" }, "Sign the register"),
      h("p", { class: "ml-reg__text" }, "Your wallet is new to the Gulch. Pick the name other miners see on your company sign and the leaderboard. It can't be changed later."),
      h("label", { class: "ml-field ml-field--pre ml-field--suf" }, h("span", { class: "ml-field__pre" }, icon("hardhat")), input, count),
      help,
      submit,
    );
    menu.appendChild(form);
    const validate = (): boolean => {
      const v = input.value.trim();
      count.textContent = `${v.length}/16`;
      const ok = USERNAME_RE.test(v);
      const bad = v.length > 0 && /[^A-Za-z0-9_]/.test(v);
      input.classList.toggle("is-invalid", bad);
      input.classList.toggle("is-valid", ok);
      help.classList.toggle("is-error", bad);
      help.classList.toggle("is-ok", ok);
      help.textContent = bad ? "Only letters, numbers and _ (no spaces)" : ok ? "Looks good" : "3-16 letters, numbers or _";
      return ok;
    };
    if (error) {
      help.textContent = error;
      help.classList.add("is-error");
      input.classList.add("is-invalid");
    } else if (prev) validate();
    input.addEventListener("input", () => {
      validate();
      sound?.("ui_type");
    });
    return new Promise<string>((resolve) => {
      reg = { resolve, input, submit, help, count };
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        if (busy || !reg) return;
        if (!validate()) {
          input.classList.add("is-invalid");
          help.classList.add("is-error");
          help.textContent = input.value.trim().length < 3 ? "At least 3 characters" : "3-16 letters, numbers or _";
          input.focus();
          sound?.("error");
          return;
        }
        const r = reg;
        r.resolve(input.value.trim());
      });
      requestAnimationFrame(() => input.focus());
      applyBusy();
    });
  }

  function applyBusy() {
    // data-gated buttons stay disabled until their own condition clears (the guest key's "I saved it")
    for (const b of menu.querySelectorAll<HTMLButtonElement>("button")) b.disabled = (busy && !b.classList.contains("is-pending")) || b.hasAttribute("data-gated");
    if (reg) {
      reg.input.disabled = busy;
      reg.submit.disabled = false;
      setBtnState(reg.submit, busy ? "pending" : "idle");
    }
  }

  function openModal(title: string, body: HTMLElement, onClose?: () => void) {
    modalClose?.();
    const box = h(
      "div",
      { class: "ml-dialog ml-frame ml-title__modal", role: "dialog", "aria-modal": "true", "aria-label": title },
      h("div", { class: "ml-dialog__head" }, h("h2", { class: "ml-dialog__title" }, title), h("span", { style: "flex:1" }), btn(null, { variant: "ghost", size: "sm", icon: icon("close"), title: "Close", onClick: () => close() })),
      body,
    );
    const modal = h("div", { class: "ml-modal" }, box);
    modal.addEventListener("pointerdown", (e) => {
      if (e.target === modal) close();
    });
    el.appendChild(modal);
    const pop = pushLayer(() => close(), modal);
    const rel = trapFocus(box);
    sound?.("ui_open");
    function close() {
      pop();
      rel();
      modal.classList.add("is-leaving");
      setTimeout(() => modal.remove(), 200);
      modalClose = null;
      onClose?.();
      sound?.("ui_close");
    }
    modalClose = close;
  }

  settingsBtn.addEventListener("click", () => {
    const view = settingsPanel(deps.settings, { sound, compact: true });
    openModal("Settings", view.el, () => view.destroy());
  });
  helpBtn.addEventListener("click", () => openModal("How to play", howToPlay()));

  renderMenu();

  return {
    el,
    show() {
      if (visible) return;
      visible = true;
      el.hidden = false;
      el.classList.remove("is-leaving");
      void el.offsetWidth;
      el.classList.add("is-on");
    },
    hide() {
      if (!visible) return Promise.resolve();
      visible = false;
      modalClose?.();
      el.classList.remove("is-on");
      el.classList.add("is-leaving");
      return new Promise<void>((r) =>
        setTimeout(() => {
          if (!visible) el.hidden = true;
          el.classList.remove("is-leaving");
          r();
        }, 450),
      );
    },
    isVisible: () => visible,
    setWallets(list) {
      const same = list.length === wallets.length && list.every((w, i) => w.id === wallets[i]?.id);
      wallets = list;
      if (!same && picker && !reg) renderMenu();
    },
    showGuestKey: (keys) => renderGuestKey(keys),
    choose(opts) {
      wallets = opts.wallets;
      resume = opts.resume;
      guestSaved = opts.guest;
      sub = "menu";
      walletsOpen = walletsOpen && wallets.length > 1;
      renderMenu();
      return new Promise<TitleChoice>((resolve) => {
        picker = { resolve };
      });
    },
    setBusy(text) {
      busy = !!text;
      status.hidden = !text;
      (status.lastElementChild as HTMLElement).textContent = text ?? "";
      if (text) setError(null);
      applyBusy();
    },
    setError,
    askUsername(error) {
      setError(null);
      if (reg && error) {
        // same form, show the server's answer
        reg.help.textContent = error;
        reg.help.classList.remove("is-ok");
        reg.help.classList.add("is-error");
        reg.input.classList.remove("is-valid");
        reg.input.classList.add("is-invalid");
        const r = reg;
        return new Promise<string>((resolve) => {
          r.resolve = resolve;
          requestAnimationFrame(() => {
            r.input.focus();
            r.input.select();
          });
          sound?.("error");
        });
      }
      return renderRegister(error);
    },
  };
}
