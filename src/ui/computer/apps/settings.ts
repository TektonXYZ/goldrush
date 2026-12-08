// MineOS Settings: the shared settings form (graphics, volume, sensitivity, invert Y) + sign out.
import { append, h } from "../../dom";
import { settingsPanel } from "../../settings";
import type { AppCtx, AppDef } from "../ctx";

export const settingsApp: AppDef = {
  id: "settings",
  title: "Settings",
  short: "Settings",
  icon: "gear",
  tone: "#b5bcc5",
  build(ctx: AppCtx) {
    let view: { el: HTMLElement; destroy(): void } | null = null;
    return {
      subtitle: () => "Display, sound and controls",
      render(body) {
        view?.destroy();
        view = settingsPanel(ctx.deps.settings, {
          sound: ctx.deps.sound,
          onSignOut: ctx.deps.onSignOut
            ? async () => {
                const ok = await ctx.dialogs.confirm({ title: "Sign out?", body: "Your machines keep mining while the generator has gas.", ok: "Sign out", danger: true, icon: "power" });
                if (ok) ctx.deps.onSignOut?.();
              }
            : undefined,
        });
        append(body, h("div", { class: "mos-settings" }, view.el));
      },
      destroy() {
        view?.destroy();
      },
    };
  },
};
