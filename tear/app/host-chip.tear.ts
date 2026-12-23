// Pass 1. The owner stops and starts the game server on the Host page and goes
// on to another page (`apps/stavka/README.md`). The chip in the header reads
// the host on its own, and more seldom than the page. The tab is the built
// client over the built Workers and the built host agent
// (`../support/owner-pages.ts`).
//
// - one-host: beside the Host page the chip does not say another state than the
//   page, and on the next page it says the one that the Host page showed last.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, ownerPages, type Snap } from "../support/owner-pages.ts";

type Act =
  | { readonly op: "open" }
  | { readonly op: "stop" }
  | { readonly op: "start" }
  /** By the link in the header, with no page between. */
  | { readonly op: "go"; readonly to: "Host" | "Models" };

const page = ownerPages({ speed: 3 });

/** The state in the Host page's own heading, and in the chip. */
const ON_THE_PAGE = /server (running|stopped)/;
const ON_THE_CHIP = /Host(running|stopped)/;

const onThePage = (look: Snap["look"]): string | null => ON_THE_PAGE.exec(look.text)?.[1] ?? null;

interface State {
  /** What the Host page said when it was left. */
  shown: string | null;
}

export default test<Act, State, { page: typeof page }>({
  id: "app-host-chip",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ shown: null }),
  choices(w): Choice<Act>[] {
    const look = (w.snapshots.page as Snap | undefined)?.look;
    const says = look === undefined ? null : onThePage(look);
    if (look === undefined || (look.path !== "/host" && w.state.shown === null)) {
      return [choice<Act>({ op: "open" })];
    }
    if (look.path !== "/host") {
      return [choice<Act>({ op: "go", to: "Host" })];
    }
    return [
      choice<Act>({ op: says === "running" ? "stop" : "start" }, 2),
      choice<Act>({ op: "go", to: "Models" }),
    ];
  },
  act(w, action) {
    if (action.op === "go" && action.to !== "Host") {
      w.state.shown = onThePage((w.snapshots.page as Snap).look);
    }
    const calls: ReadonlyArray<Call> =
      action.op === "open"
        ? [{ as: "open", page: "host" }]
        : action.op === "stop"
          ? [
              { as: "press", name: "Stop" },
              { as: "press", name: "Stop server" },
            ]
          : [{ as: "press", name: action.op === "start" ? "Start" : action.to }];
    for (const call of calls) w.hosts.page.send(call);
  },
  check(w) {
    const { look } = w.snapshots.page;
    const shown = look.path === "/host" ? onThePage(look) : w.state.shown;
    if (shown === null) return;
    const chip = ON_THE_CHIP.exec(look.text)?.[1] ?? null;
    assert(
      chip === shown || (chip === null && look.path === "/host"),
      "one-host",
      `on ${look.path} the chip says ${chip}, and the Host page said ${shown}`,
    );
  },
});
