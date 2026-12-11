// Pass 1. The war room's live view (`apps/stavka/README.md`, "Live view"):
// the tab reads the session every 3 s, a read that hangs is cancelled after
// 8 s, a failed read is tried again after 1, 2, 4, up to 8 s, a tab shown
// again reads at once, and the control strip's View cell says LIVE only
// while its last good read is at most two intervals and two seconds old.
//
// The tab is the built client in happy-dom (`../support/war-room.ts`); the
// network in front of the app can hold requests for good (a connection that
// died, as one does under a sleeping laptop or a background tab) or refuse
// them, and the owner can switch tabs.
//
// - honest-when-cut: a visible tab whose reads have been failing longer than
//   the stale threshold allows does not say LIVE.
// - live-again / shows-last-tick: once the API is reachable and the tab
//   visible, the tab is LIVE again with the session's last tick, in at most
//   the time the documented timeout, backoff and heartbeat add up to; soon
//   after it is shown again from the background.
// - player-held: a squad a player has taken reads player-held in the roster.
//
// Known: the shell shows no page until it has read who is signed in, and that
// read is not tried again when it fails. A tab opened while the API cannot be
// reached shows "The operator API could not be reached" until it is reloaded,
// whatever the network does next (`shell-identity-not-retried`).
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, type Link, type Snap, warRoomHost } from "../support/war-room.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "cut"; readonly link: Exclude<Link, "up"> }
  | { readonly op: "heal" }
  | { readonly op: "hide" }
  | { readonly op: "show" }
  | { readonly op: "watch" };

/** What the test did to the network and the tab; the app cannot say. */
interface State {
  link: Link;
  hidden: boolean;
}

/** Found by this model; fixing it changes the shell, not the live view. */
const SHELL_ISSUE = "https://github.com/Reidond/stavka/issues/65";

const page = warRoomHost({
  // Stale after 2 × 3 s + 2 s, and the strip renders once a second.
  honestMs: 10_000,
  // A tab shown again reads at once, or at its next read within 3 s.
  afterShowMs: 5_000,
  // A read older than 1.5 s when the tab is shown again is replaced.
  hiddenAtLeastMs: 2_000,
  // A read with no answer is cancelled after 8 s.
  readTimeoutMs: 8_000,
  // The next read after a failure waits at most 8 s, the heartbeat is 1 s, and the read itself.
  recoverMs: 10_000,
  // The next read is at most 3 s away, the heartbeat 1 s.
  tickShownMs: 5_000,
  settleMs: 1_500,
});

export default test<Act, State, { page: typeof page }>({
  id: "app-live-updates",
  maxSteps: 10,
  hosts: { page },
  state: () => ({ link: "up", hidden: false }),
  choices(w): Choice<Act>[] {
    const { link, hidden } = w.state;
    const snap = w.snapshots.page as Snap | undefined;
    const behind =
      snap !== undefined && (snap.shown.view !== "LIVE" || snap.shown.tick !== snap.serverTick);
    const tab = hidden ? [choice<Act>({ op: "show" }, 3)] : [];
    // A cut link: let time pass until the tab notices, then mostly heal it.
    if (link !== "up") {
      const noticed = snap !== undefined && snap.shown.view !== "LIVE";
      return [
        choice<Act>({ op: "watch" }, noticed ? 1 : 6),
        choice<Act>({ op: "heal" }, noticed ? 4 : 1),
        choice<Act>({ op: "tick" }),
        ...tab,
      ];
    }
    // Catching up: mostly let time pass, so that what is due falls due.
    if (behind) {
      return [
        choice<Act>({ op: "watch" }, 6),
        choice<Act>({ op: "tick" }),
        choice<Act>({ op: "cut", link: "hold" }),
        choice<Act>({ op: "cut", link: "refuse" }),
        ...tab,
      ];
    }
    // Steady: cut the link, send a tick, or switch tabs.
    return [
      choice<Act>({ op: "watch" }),
      choice<Act>({ op: "tick" }, 2),
      choice<Act>({ op: "cut", link: "hold" }, 2),
      choice<Act>({ op: "cut", link: "refuse" }),
      hidden ? choice<Act>({ op: "show" }, 2) : choice<Act>({ op: "hide" }),
    ];
  },
  act(w, action) {
    let call: Call;
    if (action.op === "cut") {
      w.state.link = action.link;
      call = { as: "link", link: action.link };
    } else if (action.op === "heal") {
      w.state.link = "up";
      call = { as: "link", link: "up" };
    } else if (action.op === "hide" || action.op === "show") {
      w.state.hidden = action.op === "hide";
      call = { as: "visibility", hidden: w.state.hidden };
    } else {
      call = { as: action.op };
    }
    w.hosts.page.send(call);
  },
  check(w) {
    const { shown, signedIn, serverTick, due } = w.snapshots.page;
    if (due.live && !signedIn) knownBug("shell-identity-not-retried", { issue: SHELL_ISSUE });
    if (due.notLive) {
      assert(
        shown.view !== "LIVE",
        "honest-when-cut",
        `the tab says LIVE with every read failing past the stale threshold: ${shown.text}`,
      );
    }
    if (due.live) {
      assert(
        shown.view === "LIVE",
        "live-again",
        `the API is reachable and the tab visible, and it says ${shown.view}: ${shown.text}`,
      );
      expect(shown.tick, "shows-last-tick").toEqual(serverTick);
    }
    if (shown.view === "LIVE") expect(shown.held, "player-held").toEqual(["g-bravo"]);
  },
});
