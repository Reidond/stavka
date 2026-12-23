// Pass 1. Moving between the operator's pages (`apps/stavka/README.md`,
// "Pages"): the browser tab says which page it shows, the keyboard is never
// left nowhere by a link that goes away with its page, and a page that could
// not read a number does not show a zero for it.
//
// The tab is the built client in happy-dom (`../support/owner-tab.ts`). The
// edge can refuse the reads of model usage, which are zero in a fresh stack.
//
// - title-names-the-page: each page has its own title.
// - focus-is-somewhere: after a link is followed the focus is on it, or on
//   the page's content when the link is gone.
// - unread-is-not-zero: the Models page, opened while usage cannot be read,
//   claims no spend and no empty history.
// - controls-are-named: assistive technology can name and reach every control.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start" }
  | { readonly op: "follow"; readonly link: string }
  | { readonly op: "refuse-usage" }
  | { readonly op: "heal" }
  | { readonly op: "wait" };

interface State {
  refused: boolean;
  /** The Models page has been open only while usage was refused. */
  neverRead: boolean;
  followed: boolean;
}

/** How each page's title begins. */
const TITLES: ReadonlyArray<readonly [path: RegExp, title: RegExp]> = [
  [/^\/$/, /^Sessions\b/],
  [/^\/models$/, /^Models\b/],
  [/^\/host$/, /^Host\b/],
  [/^\/sessions\//, /tear-\d+/],
];

const page = ownerTabHost("/", 3);

export default test<Act, State, { page: typeof page }>({
  id: "app-page-moves",
  maxSteps: 10,
  hosts: { page },
  state: () => ({ refused: false, neverRead: false, followed: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    return [
      ...["Sessions", "Models", "Host", "Open war room"]
        .filter((link) => snap.look.controls.includes(link))
        .map((link) => choice<Act>({ op: "follow", link }, link === "Open war room" ? 3 : 1)),
      choice<Act>({ op: w.state.refused ? "heal" : "refuse-usage" }),
      choice<Act>({ op: "wait" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.page.send(call);
    };
    state.followed = action.op === "follow";
    switch (action.op) {
      case "start":
        send({ as: "mission", seat: "squads" });
        // The Sessions page reads its list every 5 s.
        return send({ as: "wait", ms: 6_000 });
      case "follow":
        // Following the link of the page that is open opens nothing anew.
        if (action.link === "Models" && (w.snapshots.page as Snap).look.path !== "/models") {
          state.neverRead = state.refused;
        }
        return send({ as: "press", name: action.link });
      case "refuse-usage":
        state.refused = true;
        return send({ as: "fault", requests: "usage", link: "refuse" });
      case "heal":
        state.refused = false;
        state.neverRead = false;
        return send({ as: "fault", requests: "usage", link: "up" });
      case "wait":
        return send({ as: "wait", ms: 1_000 });
    }
  },
  check(w) {
    const { look } = w.snapshots.page;
    const title = TITLES.find(([path]) => path.test(look.path))?.[1];
    assert(
      title?.test(look.title) === true,
      "title-names-the-page",
      `${look.path} has the title "${look.title}"`,
    );
    if (w.state.followed) {
      assert(look.focus !== null, "focus-is-somewhere", `on ${look.path} the focus is nowhere`);
    }
    if (look.path === "/models" && w.state.neverRead) {
      const zero = /No usage|\$0\.00 of \$|Total \$0\.00/.exec(look.text);
      assert(
        zero === null,
        "unread-is-not-zero",
        `usage was never read, and the page says "${zero?.[0]}"`,
      );
    }
    expect(look.nameless, "controls-are-named").toEqual([]);
  },
});
