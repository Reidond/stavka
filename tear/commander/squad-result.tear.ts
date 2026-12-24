// Pass 1. How a squad game ends, played as the shipped addon plays it
// (`mods/Stavka/README.md`, "Mission end"; `packages/protocol/README.md`, "How
// the game ended"). The addon tells how the game ended only a Commander that
// asked for it (`config_updates.report_outcome`): on a tick after the end, and
// on the `mission_ended` disconnect. Giving its squads back, it ends every order
// they still have as `control_lost`, the same word as when a player takes a
// squad, and that tick is the one that carries them.
//
// - the-owner-sees-who-won: once the game is over the session has the game's own
//   result. It does not today: the Commander asks only a native seat (#428).
// - no-order-fails-by-the-end: an order a squad had taken is not shown as
//   failed, nor the debrief as if somebody had taken the squad.
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Detail,
  disconnect,
  fullTick,
  type Receipt,
  type TickReply,
} from "../support/wire.ts";
import { ordered } from "./field.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/428";

const WINNERS = { won: ["OPFOR"], lost: ["BLUFOR"], none: [] } as const;
type Result = keyof typeof WINNERS;

type Act =
  /** The squads take the orders of the reply before. */
  | { readonly op: "tick" }
  /** The game ends: the tick that says so, to a Commander that asked. */
  | { readonly op: "end"; readonly result: Result }
  /** The addon's last word. */
  | { readonly op: "goodbye" }
  | { readonly op: "restart" };

/** What this test reads of a tick reply besides its orders. */
interface Asks {
  readonly config_updates: { readonly report_outcome?: boolean };
}

interface State {
  game: Game;
  /** This game's Commander asked how it ends. */
  asked: boolean;
  result: Result | null;
  over: boolean;
  /** Orders the addon has and has not said anything of. */
  received: string[];
  /** Orders it said a squad took. */
  taken: string[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const outcomeOf = (result: Result) => ({
  winner_factions: WINNERS[result],
  end_reason: "FACTION_VICTORY_SCORE",
  own_result: result,
});

const accepted = (command_id: string): Receipt => ({ command_id, status: "accepted" });
const givenBack = (command_id: string): Receipt => ({
  command_id,
  status: "failed",
  reason: "control_lost",
});

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-squad-result",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    asked: false,
    result: null,
    over: false,
    received: [],
    taken: [],
  }),
  choices(w): Choice<Act>[] {
    const { game, over, result } = w.state;
    if (over) return [choice<Act>({ op: "restart" })];
    if (result !== null) return [choice<Act>({ op: "goodbye" })];
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    return [
      choice<Act>({ op: "tick" }, 3),
      ...(["won", "lost", "none"] as const).map((one) => choice<Act>({ op: "end", result: one })),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    const goodbye = (result: Result): void => {
      state.over = true;
      send({
        as: "game",
        call: "disconnect",
        body: {
          ...disconnect(game.epoch, "mission_ended"),
          ...(state.asked ? { outcome: outcomeOf(result) } : {}),
        },
      });
    };
    switch (action.op) {
      case "tick": {
        const receipts = state.received.map(accepted);
        state.taken.push(...state.received);
        state.received = [];
        return send(tick(game, { groups: SQUADS, receipts }));
      }
      case "end": {
        state.result = action.result;
        if (!state.asked) return goodbye(action.result);
        const { snapshot, ...body } = fullTick({
          epoch: game.epoch,
          tickId: game.next,
          groups: SQUADS,
          receipts: [...state.received, ...state.taken].map(givenBack),
        });
        game.next += 1;
        const mission = { ...snapshot.mission, outcome: outcomeOf(action.result) };
        return send({
          as: "game",
          call: "tick",
          body: { ...body, snapshot: { ...snapshot, mission } },
        });
      }
      case "goodbye":
        return goodbye(state.result ?? "none");
      case "restart":
        Object.assign(state, { asked: false, result: null, over: false, received: [], taken: [] });
        return send(restart(game));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    expect(answer.status, "accepted").toEqual(200);
    const told = acknowledged(state.game, sent.action as Call, answer);
    if (told === null || state.result !== null) return;
    const { config_updates: asks } = told as TickReply & Asks;
    if (asks.report_outcome === true) state.asked = true;
    state.received.push(...told.commands.map((command) => command.command_id));
  },
  check(w) {
    const { asked, result, taken } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || result === null) return;
    const { outcome } = detail.summary;
    if (outcome === undefined && !asked) knownBug("a-squad-game-is-not-asked", { issue: ISSUE });
    expect(outcome?.own_result, "the-owner-sees-who-won").toEqual(result);
    const failed = ordered(detail)
      .filter((row) => taken.includes(row.command_id) && row.order.state === "failed")
      .map((row) => `${row.command_id} (${String(row.reason)})`);
    assert(failed.length === 0, "no-order-fails-by-the-end", `failed: ${failed.join(", ")}`);
    const debrief = w.snapshots.stavka.debrief as { markdown?: unknown } | null;
    const said = String(debrief?.markdown ?? "")
      .split("\n")
      .filter((line) => /control_lost|failed/.test(line));
    assert(said.length === 0, "no-order-fails-by-the-end", `the debrief says: ${said.join(" | ")}`);
  },
});
