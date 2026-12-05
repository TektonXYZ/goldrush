// GoldRush entry: engine → UI → server client, wallet, presence → the game controller.
import "./main.css";
import * as THREE from "three";
import { createEngine } from "./core/engine";
import { saveQuality } from "./core/quality";
import { AvatarManager } from "./game/avatars";
import { Game } from "./game/game";
import { GameApi } from "./net/api";
import { Presence } from "./net/p2p";
import { WalletConnector } from "./net/wallet";
import { createUI } from "./ui";
import { applySound } from "./ui/settings";
import { createChat } from "./ui/chat";
import { createMine } from "./worlds/mine/mine";
import { createSurface } from "./worlds/surface/surface";

declare global {
  interface Window {
    __game?: Game;
    __THREE?: typeof THREE;
  }
}

// Boot bar: the three.js loaders' finished files (models, textures, sky) fill it to 85%; building the valley
// after the downloads has no events, so the bar keeps creeping toward 99% meanwhile, and hits 100% once the valley
// is up. Loaders discover files in waves: the total is floored at roughly what the valley needs (BOOT_FILES) and
// the bar only ever moves forward.
const BOOT_FILES = 90;
const bootBar = document.querySelector<HTMLElement>("#boot .boot-bar i");
const bootText = document.querySelector("#boot .boot-text");
let bootPct = 0;
let bootFiles = 3;
function setBoot(pct: number) {
  bootPct = Math.max(bootPct, Math.min(100, pct));
  if (bootBar) bootBar.style.width = `${bootPct}%`;
  if (bootText) bootText.textContent = `Loading the valley… ${Math.floor(bootPct)}%`;
}
THREE.DefaultLoadingManager.onProgress = (_url, loaded, total) => {
  bootFiles = Math.max(bootFiles, 3 + (82 * loaded) / Math.max(total, BOOT_FILES));
};
const bootTick = window.setInterval(() => {
  const cap = Math.min(99, bootFiles + 14);
  setBoot(Math.max(bootFiles, bootPct + Math.max(0, cap - bootPct) * 0.05));
}, 200);
setBoot(3);

async function main() {
  const canvas = document.getElementById("view") as HTMLCanvasElement;
  const engine = await createEngine(canvas);
  const api = new GameApi();
  const wallet = new WalletConnector(api);
  const presence = new Presence();
  // eslint-disable-next-line prefer-const
  let game: Game;
  const ui = createUI(document.getElementById("ui")!, {
    settings: { quality: engine.quality.level },
    sound: (n) => engine.ctx.audio.play(n),
    onSettings: (s) => {
      applySound(engine.ctx.audio, s);
      engine.player.sensitivity = 0.0022 * s.sensitivity;
      engine.player.invertY = s.invertY;
      if (s.quality !== engine.quality.level) {
        saveQuality(s.quality);
        ui.toast("info", "Graphics quality changes after a reload");
      }
    },
    onSignOut: () => {
      api.clearSession();
      location.reload();
    },
    computer: {
      getPlayer: () => game.player,
      getConfig: () => game.config,
      serverNow: () => api.now(),
      api: {
        buy: (req) => game.buy(req),
        sellMachine: (depth, face) => game.sellMachine(depth, face),
        buyGas: (req) => game.buyGas(req),
        topUpGas: (tokens, purpose) => game.topUpGas(tokens, purpose),
        gasChecked: () => game.gasChecked(),
        exchange: (action, micro) => game.exchange(action, micro),
        deposit: (sig) => game.deposit(sig),
        setPolicy: (p) => game.setPolicy(p),
        leaderboard: () => api.leaderboard(),
        race: () => game.refreshRace(),
        raceBet: (horse, micro) => game.raceBet(horse, micro),
      },
      onClose: () => game.onComputerClosed(),
    },
  });
  const s = ui.settings.get();
  applySound(engine.ctx.audio, s);
  engine.player.sensitivity = 0.0022 * s.sensitivity;
  engine.player.invertY = s.invertY;

  const chat = createChat(ui.root, { api });
  game = new Game({
    engine,
    ui,
    net: api,
    wallet,
    presence,
    chat,
    createSurface,
    createMine,
    createAvatars: (scene) => new AvatarManager(scene, engine.ctx.assets),
  });
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    window.__game = game; // dev + e2e hooks (localhost only)
    window.__THREE = THREE;
  }
  const boot = game.boot();
  // the valley is up as soon as boot() has built the surface (it then waits on the title screen)
  const hide = () => document.getElementById("boot")?.classList.add("gone");
  const poll = setInterval(() => {
    if (game.world) {
      clearInterval(poll);
      clearInterval(bootTick);
      setBoot(100);
      setTimeout(hide, 450);
    }
  }, 100);
  await boot;
}

main().catch((e) => {
  console.error(e);
  clearInterval(bootTick);
  const t = document.querySelector("#boot .boot-text");
  if (t) t.textContent = `Couldn't start: ${(e as Error).message}`;
});
