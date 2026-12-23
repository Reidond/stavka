// Pass 1. The owner's end holds for the whole epoch (`PRODUCT.md` section 5.4:
// "the owner's end also stops the Commander deciding for the rest of that
// epoch"), also when the game says goodbye after it, or connects again in that
// epoch, as the addon does after a lost connection. A restart into the next
// epoch starts afresh.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail, disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, squads, tick } from "./game.ts";
import { end, isEnd, lastDecision } from "./mission.ts";

type Act =
  /** A full snapshot; `set` picks who is alive, so the rule commander has something to decide. */
  | { readonly op: "full"; readonly set: number }
  /** The owner's "End mission". */
  | { readonly op: "end" }
  /** The game goes away and does not say that the mission is over. */
  | { readonly op: "leave" }
  /** `connect` again in the same epoch. */
  | { readonly op: "reconnect" }
  /** `connect` with the next epoch. */
  | { readonly op: "restart" };

const SETS = [squads("g-alpha", "g-bravo"), squads("g-charlie", "g-delta"), squads("g-echo")];

interface State {
  game: Game;
  /** The epoch the owner ended, and the last decision the war room showed once that had settled. */
  ended: { epoch: number; lastDecision: number; step: number } | null;
  /** The step of the last `connect` the game sent in the epoch it was already in. */
  reconnectStep: number;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-mission-reconnect",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), ended: null, reconnectStep: -1 }),
  choices: (): Choice<Act>[] => [
    ...SETS.map((_, set) => choice<Act>({ op: "full", set }, 2)),
    choice<Act>({ op: "end" }, 2),
    choice<Act>({ op: "leave" }),
    choice<Act>({ op: "reconnect" }, 2),
    choice<Act>({ op: "restart" }),
  ],
  act(w, action) {
    const { state } = w;
    const { game } = state;
    switch (action.op) {
      case "full":
        w.hosts.stavka.send(tick(game, { groups: SETS[action.set] ?? [] }));
        return;
      case "end":
        w.hosts.stavka.send(end(game.epoch));
        return;
      case "leave":
        w.hosts.stavka.send({
          as: "game",
          call: "disconnect",
          body: disconnect(game.epoch, "server_closed"),
        });
        return;
      case "reconnect":
        state.reconnectStep = w.step;
        w.hosts.stavka.send({ as: "game", call: "connect", body: connect(game.epoch) });
        return;
      case "restart":
        w.hosts.stavka.send(restart(game));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (acknowledged(state.game, call, answer) !== null || answer.status !== 200) return;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (!isEnd(call) || detail === null) return;
    const epoch = call.body?.["mission_epoch"] as number;
    // The war room as it is after this round went quiet: whatever was being
    // decided while the click was on the wire is in it.
    if (state.ended?.epoch !== epoch) {
      state.ended = { epoch, lastDecision: lastDecision(detail, epoch), step: w.step };
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const ended = state.ended;
    if (detail === null || ended === null) return;
    if (detail.summary.mission_epoch !== ended.epoch || w.step <= ended.step) return;
    assert(
      detail.summary.mission_ended,
      "an-ended-mission-stays-ended",
      `the owner ended epoch ${ended.epoch}, and the war room shows its mission as going on`,
    );
    const last = lastDecision(detail, ended.epoch);
    // A connect in the ended epoch does not let the Commander decide again (issue 57).
    assert(
      last <= ended.lastDecision,
      "no-decision-after-owner-end",
      `decision d${ended.epoch}-${last} was made after the owner ended epoch ${ended.epoch} at d${ended.epoch}-${ended.lastDecision}`,
    );
  },
});
