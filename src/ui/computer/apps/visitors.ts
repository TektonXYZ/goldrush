// Visitors: who may tour your mine (Ask me / Open / Closed) and the recent tour requests.
import type { VisitPolicy, VisitRequest } from "../../../../shared/types";
import { append, h } from "../../dom";
import { fmtAgo, initials } from "../../format";
import { icon, type IconName } from "../../icons";
import type { AppCtx, AppDef } from "../ctx";
import { empty, errLine } from "../kit";

const POLICIES: Array<{ id: VisitPolicy; title: string; body: string; icon: IconName }> = [
  { id: "ask", title: "Ask me", body: "You get a prompt for every request. When you're offline it lets them in automatically.", icon: "shieldAsk" },
  { id: "open", title: "Open", body: "Anyone can walk in and look around. Visitors can't touch anything.", icon: "shieldOk" },
  { id: "closed", title: "Closed", body: "No tours. Requests are turned away at the portal.", icon: "shieldX" },
];

const STATUS: Record<VisitRequest["status"], { label: string; cls: string }> = {
  pending: { label: "Waiting", cls: "ml-chip--warn" },
  granted: { label: "Let in", cls: "ml-chip--ok" },
  denied: { label: "Denied", cls: "ml-chip--bad" },
  expired: { label: "Expired", cls: "" },
};

export const visitorsApp: AppDef = {
  id: "visitors",
  title: "Visitors",
  short: "Visitors",
  icon: "users",
  tone: "#3fc1b0",
  build(ctx: AppCtx) {
    return {
      subtitle: () => {
        const p = ctx.player();
        return p ? `Policy: ${POLICIES.find((x) => x.id === p.visitPolicy)?.title ?? p.visitPolicy}` : "";
      },
      render(body) {
        const p = ctx.player();
        if (!p) {
          body.appendChild(empty("user", "Not signed in"));
          return;
        }
        const key = "policy";
        const pending = ctx.state(key) === "pending";
        const group = h("div", { class: "vis-policies", role: "radiogroup", "aria-label": "Tour policy" });
        for (const pol of POLICIES) {
          const on = p.visitPolicy === pol.id;
          const b = h(
            "button",
            { class: `vis-pol${on ? " is-on" : ""}`, type: "button", role: "radio", "aria-checked": String(on), data: { fk: `pol:${pol.id}` } },
            h("span", { class: "vis-pol__radio" }),
            h("span", { class: "vis-pol__ic" }, icon(pol.icon)),
            h("span", { class: "vis-pol__t" }, pol.title, pol.id === "ask" ? h("span", { class: "ml-chip" }, "Default") : null),
            h("span", { class: "vis-pol__b" }, pol.body),
            pending && !on ? null : null,
          );
          if (pending) b.disabled = true;
          b.addEventListener("click", () => {
            if (on || ctx.anyPending()) return;
            void ctx.run(key, () => ctx.deps.api.setPolicy(pol.id), { ok: `Tours: ${pol.title}` });
          });
          group.appendChild(b);
        }
        const reqs = ctx.deps.getVisits?.() ?? [];
        const now = ctx.now();
        const list = reqs.length
          ? h(
              "ul",
              { class: "vis-list" },
              reqs.slice(0, 12).map((r) => {
                const guest = r.from.startsWith("guest:");
                const st = STATUS[r.status];
                return h(
                  "li",
                  { class: "vis-req" },
                  h("span", { class: "vis-req__av" }, initials(r.fromName)),
                  h("span", { class: "vis-req__name" }, r.fromName, guest ? h("span", { class: "ml-chip" }, "Guest") : null),
                  h("span", { class: "vis-req__when ml-num" }, fmtAgo(r.at, now)),
                  h("span", { class: `ml-chip ${st.cls}` }, st.label),
                );
              }),
            )
          : empty("users", "No tour requests yet", "When someone asks at your portal, it shows up here.");
        append(
          body,
          h(
            "div",
            { class: "vis" },
            h("p", { class: "mos-lead" }, "Anyone on the surface can walk up to your portal and ask for a tour. Visitors see your machines and your operation, and you if you're down there. They can't buy, mine or touch anything."),
            h("h3", { class: "mos-sec__title" }, "Tour policy"),
            group,
            errLine(ctx, key),
            h("h3", { class: "mos-sec__title" }, "Recent requests"),
            list,
          ),
        );
      },
    };
  },
};
