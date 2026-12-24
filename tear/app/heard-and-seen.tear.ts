// Pass 1. What the owner is told without looking, or without telling colours
// apart (`apps/stavka/README.md`, "Live view"): that the alarm came, and that
// the grant is about to end, 10 minutes before it does. The built client over
// the built Workers (`../support/owner-tab.ts`), whose game host nobody runs:
// the alarm says so while a session has a grant.
//
// - the-alarm-is-heard: on any page but the list of sessions the alarm is in a
//   status region that was there before it.
// - the-end-is-told-in-words: the war room says that the grant is about to end
//   exactly while it is, and in such a region when it was open as that began.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Snap } from "../support/owner-tab.ts";

const MINUTE_MS = 60_000;
/** Of a grant for 60 minutes this leaves 8. */
const LATER = 52;

type Act =
  | { readonly op: "start" }
  /** The owner grants AI from elsewhere, for so many minutes. */
  | { readonly op: "grant"; readonly minutes: 5 | 60 }
  /** `LATER` minutes pass. */
  | { readonly op: "later" }
  | { readonly op: "go"; readonly to: "Models" | "room" };

interface State {
  /** The minutes that have passed for the page, whose clock is not the test's. */
  ahead: number;
  /** The minutes the grant has left. */
  left: number | null;
  /** The war room was open, with a grant, when that one was not yet about to end. */
  watched: boolean;
}

const page = ownerTabHost("{session}", 3);

const inRoom = (snap: Snap): boolean => snap.look.path.startsWith("/sessions/");
const isEnding = (left: number | null): boolean => left !== null && left > 0 && left <= 10;

const ALARM = /Alarm\d+/;
const ENDING = "The grant is about to end.";

export default test<Act, State, { page: typeof page }>({
  id: "app-heard-and-seen",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ ahead: 0, left: null, watched: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    if (!inRoom(snap)) return [choice<Act>({ op: "go", to: "room" })];
    return [
      choice<Act>({ op: "grant", minutes: 60 }, w.state.left === null ? 4 : 1),
      choice<Act>({ op: "grant", minutes: 5 }),
      ...(w.state.left === null ? [] : [choice<Act>({ op: "later" }, 4)]),
      choice<Act>({ op: "go", to: "Models" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { page: tab } = w.hosts;
    const { left } = state;
    switch (action.op) {
      case "start":
        return void tab.send({ as: "mission", seat: "squads" });
      case "grant":
        state.watched = left !== null && (state.watched || !isEnding(left));
        state.left = action.minutes;
        tab.send({ as: "grant", lastsMs: (state.ahead + action.minutes) * MINUTE_MS });
        // The header reads the alarm every 30 s, and again as this has passed.
        tab.send({ as: "later", ms: 31_000 });
        return void tab.send({ as: "shows", text: "Alarm" });
      case "later":
        state.watched ||= !isEnding(left);
        state.left = Math.max(0, (left ?? 0) - LATER);
        state.ahead += LATER;
        return void tab.send({ as: "later", ms: LATER * MINUTE_MS });
      case "go":
        state.watched = false;
        if (action.to === "Models") return void tab.send({ as: "press", name: "Models" });
        tab.send({ as: "press", name: "Sessions" });
        tab.send({ as: "press", name: "Open war room" });
        return void tab.send({ as: "shows", text: "on the roster" });
    }
  },
  check(w) {
    const snap = w.snapshots.page;
    if (snap.epoch === 0) return;
    const { text, heard } = snap.look;
    const alarm = ALARM.exec(text)?.[0];
    assert(
      alarm === undefined || heard.includes(alarm),
      "the-alarm-is-heard",
      `the page shows "${alarm}", and its status regions said: ${JSON.stringify(heard)}`,
    );
    if (!inRoom(snap)) return;
    const { left, watched } = w.state;
    expect(
      { shown: text.includes(ENDING), heard: heard.includes(ENDING) },
      "the-end-is-told-in-words",
    ).toEqual({ shown: isEnding(left), heard: isEnding(left) && watched });
  },
});
