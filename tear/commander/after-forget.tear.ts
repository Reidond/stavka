// Pass 1. The game can go on after the owner forgot its session
// (`packages/commander-api/README.md`, "`forgetSession`"): it comes back under
// the same names and mission epoch and a new session starts. The game still
// holds a receipt for every command it was given, the inference service an
// answer for every request it was asked, and a model call can still be under
// way. None of that reaches the new session.
//
// - a-command-id-is-new: no command of a session has the id of a command that
//   a forgotten session of the same names gave.
// - a-new-session-asks-anew: each decision of the general that the session
//   shows after a forget has a model call of its own, one that arrived after
//   the forget.
// - a-forgotten-answer-changes-nothing: an answer to a call that a forgotten
//   session made leaves the decisions of the session after it as they were.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, type Snap, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect, OBJECTIVES, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import {
  after,
  arrive,
  type Arrived,
  arrived,
  decision,
  grant,
  newest,
  tierOf,
} from "./provider.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  /** The game process stops answering. */
  | { readonly op: "leave" }
  | { readonly op: "forget" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  seen: Arrived;
  /** The newest call when the session was last forgotten; `null` before a forget. */
  forgottenAt: number | null;
  /** The ids of the commands that the forgotten sessions showed. */
  spent: string[];
  /** The answer of this step was to a forgotten session's call: the decisions shown before it. */
  late: string | null;
}

const [, AIRPORT] = OBJECTIVES;
const ATTACK = decision(
  SQUADS.map((squad) => ({ action: "attack", group_id: squad.id, objective_id: AIRPORT.id })),
);

/** The session as the owner reads it; before the first look of a trial there is none. */
const seen = (snap: Snap | undefined): Pick<Snap, "status" | "detail"> =>
  snap ?? { status: 404, detail: null };

/** The ids of the commands the session shows, sent or about to be. */
const commandsShown = (shown: Pick<Snap, "status" | "detail">): string[] =>
  ((shown.detail as Detail | null)?.decisions ?? [])
    .flatMap((entry) => entry.orders)
    .flatMap((order) => (order.command_id === null ? [] : [order.command_id]));

/** The decisions the owner is shown, and how each stands. */
const decisionsShown = (shown: Pick<Snap, "status" | "detail">): string =>
  JSON.stringify([
    shown.status,
    ((shown.detail as Detail | null)?.decisions ?? []).map((entry) => [
      entry.id,
      entry.actor,
      entry.status,
      entry.orders.length,
    ]),
  ]);

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-after-forget",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), seen: {}, forgottenAt: null, spent: [], late: null }),
  choices(w): Choice<Act>[] {
    const { forgottenAt } = w.state;
    const open = w.calls.filter((call) => tierOf(call) === "general");
    const answers = open.map((call) =>
      choice<Act>(
        { op: "answer", call: call.id },
        forgottenAt !== null && sequence(call.id) <= forgottenAt ? 4 : 1,
      ),
    );
    const shown = seen(w.snapshots.stavka);
    // No session: the game sends a tick, the first time or back after a forget.
    if (shown.status !== 200) return [...answers, choice<Act>({ op: "tick" }, 4)];
    const { connected, grant: granted } = (shown.detail as Detail).summary;
    if (!connected) {
      return [...answers, choice<Act>({ op: "forget" }, 6), choice<Act>({ op: "tick" })];
    }
    if (granted === null) {
      return [...answers, choice<Act>({ op: "grant" }, 8), choice<Act>({ op: "tick" })];
    }
    return [
      ...answers,
      choice<Act>({ op: "leave" }, open.length > 0 ? 4 : 1),
      choice<Act>({ op: "tick" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    const shown = seen(w.snapshots.stavka);
    arrive(state.seen, w.calls);
    state.late = null;
    if (action.op === "answer") {
      if (state.forgottenAt !== null && sequence(action.call) <= state.forgottenAt) {
        state.late = decisionsShown(shown);
      }
      w.services["llm"]?.reply(action.call, ATTACK);
      return;
    }
    if (action.op === "tick") return send(tick(game, { groups: SQUADS }));
    if (action.op === "grant") return send(grant(game.epoch, 20));
    if (action.op === "leave") {
      return send({ as: "game", call: "disconnect", body: disconnect(game.epoch, "shutdown") });
    }
    state.forgottenAt = newest(state.seen);
    state.spent = [...state.spent, ...commandsShown(shown)];
    // The same game comes back later: its mission epoch stays, its ticks start again.
    game.next = 0;
    game.acked = null;
    send({ as: "operator", method: "DELETE", path: "{session}" });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${answer.status}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const shown = seen(w.snapshots.stavka);
    if (state.late !== null) {
      expect(decisionsShown(shown), "a-forgotten-answer-changes-nothing").toEqual(state.late);
    }
    const again = commandsShown(shown).filter((id) => state.spent.includes(id));
    assert(
      again.length === 0,
      "a-command-id-is-new",
      `${again.join(", ")} was a command of the forgotten session too`,
    );
    const detail = shown.detail as Detail | null;
    if (state.forgottenAt === null || detail === null) return;
    const asked = detail.decisions.filter((entry) => entry.actor === "general").length;
    const fresh = after(arrived(w), state.forgottenAt).filter((tier) => tier === "general").length;
    assert(
      asked <= fresh,
      "a-new-session-asks-anew",
      `the session shows ${asked} decision(s) of the general, and ${fresh} model call(s) came since it was forgotten`,
    );
  },
});
