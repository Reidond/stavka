// Pass 1. A game server that loads the addon from the Workshop would not run
// an installed build (`packages/host-api/README.md`, `ADDON_FROM_WORKSHOP`).
// Wherever the owner asks for an install, they are told so: the Host page
// offers none, and the operator API and `stavka host install` refuse. The tab,
// the CLI and the API lead through the built app to the built host agent.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { BUILDS } from "../host-agent/support/agent.ts";
import { type Answered, type Call, ownerPages, type Pressed } from "../support/owner-pages.ts";

const build = BUILDS[2];
const body = { build, wait_seconds: 0 };
const WAYS = {
  page: { as: "press", name: "Install", begins: true },
  start: { as: "operator", path: "/host/server/addon/start", body },
  wait: { as: "operator", path: "/host/server/addon", body },
  install: { as: "stavka", args: ["host", "install", build, "--yes"] },
  "install-wait": { as: "stavka", args: ["host", "install-wait", build, "--yes"] },
} as const satisfies Readonly<Record<string, Call>>;

interface Act {
  readonly op: "install";
  readonly by: keyof typeof WAYS;
}

const page = ownerPages({ host: { addon: "workshop" } });

export default test<Act, Record<string, never>, { page: typeof page }>({
  id: "app-install-workshop",
  maxSteps: 3,
  hosts: { page },
  state: () => ({}),
  choices: (): Choice<Act>[] =>
    (Object.keys(WAYS) as ReadonlyArray<Act["by"]>).map((by) => choice<Act>({ op: "install", by })),
  act(w, action) {
    w.hosts.page.send({ as: "open", page: "host" });
    w.hosts.page.send(WAYS[action.by]);
  },
  reply(_w, sent, raw) {
    const call = sent.action as Call;
    if (call.as === "press") {
      expect((raw as Pressed).pressed, "no-install-is-offered").toEqual(false);
    }
    if (call.as !== "operator" && call.as !== "stavka") return;
    const { status, said } = raw as Answered;
    expect(status, "an-install-there-is-refused").toEqual(call.as === "operator" ? 409 : 5);
    assert(
      said.includes("ADDON_FROM_WORKSHOP") && said.includes("loads the addon from the Workshop"),
      "a-refusal-says-why",
      said,
    );
  },
  check(w) {
    const { look, install } = w.snapshots.page;
    if (look.path !== "/host") return;
    assert(
      look.text.includes("This server loads the addon from the Workshop"),
      "the-page-says-why",
      look.text,
    );
    expect(install, "a-refused-install-changes-nothing").toEqual(null);
  },
});
