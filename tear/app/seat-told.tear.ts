// Pass 1. What the war room says of the game's commander seat and of the
// players (`mods/Stavka/README.md`, "When the seat goes back to the game" and
// "What it reads"), in the built client over the built Workers
// (`../support/owner-tab.ts`). A Commander whose model does not answer lends
// the seat to the game and takes it again under the same grant; after a revoke
// or a switch to rules the game has it until a new grant.
//
// - lent-is-not-lost: while the session is degraded under its grant, nothing
//   says that the grant ended, or that the rules play a native one.
// - rules-play-squads: of a degraded mission with squads of its own, the page
//   says that the rule commander has it.
// - a-grant-takes-it: while a running mission's native seat is without a model,
//   before the first grant and after one was taken back, the page says that a
//   grant takes the seat.
// - silent-is-not-in-control: when the game has sent no tick for longer than
//   the three failed requests after which the addon lends the seat, the page
//   does not say that Stavka can create tasks.
// - a-pause-is-not-silence: a game whose last reply said that no model may
//   command asks again 30 s later; until then the page does not say that it
//   sends no ticks, whatever the owner has granted meanwhile.
// - silence-is-told: once the game is later than that, or later than those
//   three requests under a model it was told of, the page says so.
// - untold-is-not-in-control: before the game has heard of the grant or of the
//   switch to AI, the page does not say that Stavka can create tasks.
// - ticks-are-not-silence: the game has just ticked, and the page does not say
//   that it sends no ticks, however wrong the clock of the owner's computer is.
// - unknown-is-not-zero: the game reports no count of the other side's
//   players, and the page does not say there are none.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  /** The owner grants AI, to a model that answers or one that refuses every call. */
  | { readonly op: "grant"; readonly model: "answers" | "refuses" }
  | { readonly op: "press"; readonly name: string }
  /** The owner looks up who plays. */
  | { readonly op: "players" }
  /** The game sends nothing for `SILENCE_MS`. */
  | { readonly op: "silence" }
  /** The game ticks. */
  | { readonly op: "tick" }
  /** The clock of the owner's computer goes wrong, and the game ticks. */
  | { readonly op: "clock" };

const page = ownerTabHost("{session}", 3, {}, true);

const SILENCE_MS = 20_000;
/** The pause of a bridge that waits for a grant, and by when a game that failed after it is told. */
const PAUSE_MS = 30_000;
const PAUSE_TOLD_MS = 2 * SILENCE_MS;
const ENDED = "since the grant ended";
/** The notice of a session that waits for its model, when the provider refused the key. */
const DEGRADED = "The provider rejects the key for the commander tier";
const OPEN = ["A grant reaches the seat at any time", "A new grant takes it back"];
const RULES = "The rule commander has the session.";
const CONTROL = "Stavka can create HQ tasks";
const SILENT = "The game sends no ticks";

interface State {
  seat: Seat;
  players: boolean;
  granted: boolean;
  /** For how long the game has sent nothing at least. */
  silentMs: number;
  /** The game has ticked just now. */
  ticked: boolean;
}

export default test<Act, State, { page: typeof page }>({
  id: "app-seat-told",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ seat: "native", players: false, granted: false, silentMs: 0, ticked: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return [
        choice<Act>({ op: "start", seat: "native" }),
        choice<Act>({ op: "start", seat: "squads" }),
      ];
    }
    const { dialog, controls } = snap.look;
    if (dialog !== null) {
      return ["Revoke AI", "Switch to rules", "Cancel"]
        .filter((name) => controls.includes(name))
        .map((name) => choice<Act>({ op: "press", name }, name === "Cancel" ? 1 : 3));
    }
    return [
      ...(snap.summary?.grant === null
        ? [
            // Only the first grant asks the general at once: the next ones wait for its pace.
            ...(w.state.granted ? [] : [choice<Act>({ op: "grant", model: "refuses" }, 5)]),
            choice<Act>({ op: "grant", model: "answers" }),
          ]
        : []),
      ...["Revoke AI", "Switch to rules", "Switch to AI"]
        .filter((name) => controls.includes(name))
        .map((name) => choice<Act>({ op: "press", name })),
      choice<Act>({ op: "start", seat: w.state.seat }),
      choice<Act>({ op: "players" }),
      ...(w.state.silentMs < PAUSE_TOLD_MS ? [choice<Act>({ op: "silence" }, 3)] : []),
      ...(snap.summary?.mode === "llm"
        ? [choice<Act>({ op: "tick" }, 2), choice<Act>({ op: "clock" })]
        : []),
    ];
  },
  act(w, action) {
    const { page: tab } = w.hosts;
    w.state.players = action.op === "players";
    w.state.ticked = action.op === "clock" || action.op === "tick";
    if (w.state.ticked || action.op === "start") w.state.silentMs = 0;
    if (action.op === "start") {
      w.state.seat = action.seat;
      tab.send({ as: "mission", seat: action.seat });
    } else if (action.op === "grant") {
      w.state.granted = true;
      tab.send({ as: "model", refuses: action.model === "refuses" });
      tab.send({ as: "grant" });
      if (action.model === "refuses") tab.send({ as: "shows", text: DEGRADED });
    } else if (action.op === "press") {
      tab.send({ as: "press", name: action.name });
    } else if (action.op === "silence") {
      w.state.silentMs += SILENCE_MS;
      tab.send({ as: "later", ms: SILENCE_MS });
    } else if (action.op === "clock" || action.op === "tick") {
      if (action.op === "clock") tab.send({ as: "clock", ms: 60_000 });
      tab.send({ as: "accept", commands: [] });
    } else {
      tab.send({ as: "shows", text: "last tick" });
    }
  },
  check(w) {
    const { look, epoch, summary, told, quietMs } = w.snapshots.page;
    if (epoch === 0 || look.dialog !== null) return;
    const { text } = look;
    if (text.includes(DEGRADED)) {
      const native = w.state.seat === "native";
      assert(native || text.includes(RULES), "rules-play-squads", "the page names nobody");
      const untrue = [ENDED, ...(native ? [RULES] : [])].filter((each) => text.includes(each));
      assert(
        untrue.length === 0,
        "lent-is-not-lost",
        `the seat is lent, and the page says: ${untrue}`,
      );
    }
    if (w.state.seat === "native" && summary?.mode === "rule") {
      assert(
        OPEN.some((each) => text.includes(each)),
        "a-grant-takes-it",
        `the game has the seat, and the page does not say that a grant takes it: ${text}`,
      );
    }
    const { silentMs } = w.state;
    assert(
      silentMs === 0 || !text.includes(CONTROL),
      "silent-is-not-in-control",
      `no tick came for ${silentMs / 1000} s, and the page says: ${CONTROL}`,
    );
    if (told === "rule") {
      assert(
        quietMs >= PAUSE_MS || !text.includes(SILENT),
        "a-pause-is-not-silence",
        `the game was told to wait for a grant ${quietMs / 1000} s ago, and the page says: ${SILENT}`,
      );
      assert(
        !text.includes(CONTROL),
        "untold-is-not-in-control",
        `the game was told that no model may command, and the page says: ${CONTROL}`,
      );
    }
    const isModels = summary?.mode === "llm" && !text.includes(DEGRADED);
    if (w.state.seat === "native" && isModels && summary.connected) {
      assert(
        silentMs < (told === "rule" ? PAUSE_TOLD_MS : SILENCE_MS) || text.includes(SILENT),
        "silence-is-told",
        `no tick came for ${quietMs / 1000} s, and the page does not say so: ${text}`,
      );
    }
    assert(
      !(w.state.ticked && text.includes(SILENT)),
      "ticks-are-not-silence",
      `the game has just ticked, and the page says: ${SILENT}`,
    );
    assert(
      !(w.state.players && text.includes("friendly, 0 enemy")),
      "unknown-is-not-zero",
      "the page counts 0 players of the other side",
    );
  },
});
