// Pass 1. A mission ends in one of three ways: the owner's click, the game's
// `mission_ended` disconnect, or an outcome on a tick (`PRODUCT.md` section
// 5.4, "The debrief"). After each of them nothing more goes to the game, so
// the war room shows no order as one that "goes out with the next tick reply".
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect, fullTick, group } from "../support/wire.ts";
import { ordered, VICTORY } from "./field.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { end } from "./mission.ts";

type By = "owner" | "disconnect" | "tick";
type Act =
  /** A tick with two squads the Commander never saw: the rules order them at once. */
  { readonly op: "tick" } | { readonly op: "end"; readonly by: By } | { readonly op: "restart" };

interface State {
  game: Game;
  born: number;
  over: By | null;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-unsent-at-the-end",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, over: null }),
  choices(w): Choice<Act>[] {
    if (w.state.over !== null) return [choice<Act>({ op: "restart" })];
    if (w.state.game.acked === null) return [choice<Act>({ op: "tick" })];
    return [
      choice<Act>({ op: "tick" }),
      ...(["owner", "tick"] as const).map((by) => choice<Act>({ op: "end", by }, 2)),
      choice<Act>({ op: "end", by: "disconnect" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    const fresh = () => {
      state.born += 2;
      return [group(`g-${state.born - 2}`), group(`g-${state.born - 1}`, 1)];
    };
    if (action.op === "restart") {
      state.over = null;
      return send(restart(game));
    }
    if (action.op === "tick") return send(tick(game, { groups: fresh() }));
    state.over = action.by;
    if (action.by === "owner") return send(end(game.epoch));
    if (action.by === "disconnect") {
      return send({
        as: "game",
        call: "disconnect",
        body: disconnect(game.epoch, "mission_ended"),
      });
    }
    const body = fullTick({ epoch: game.epoch, tickId: game.next, groups: fresh() });
    game.next += 1;
    const mission = { ...body.snapshot.mission, outcome: VICTORY };
    send({ as: "game", call: "tick", body: { ...body, snapshot: { ...body.snapshot, mission } } });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.over === null) return;
    const waiting = ordered(detail)
      .filter((row) => row.order.state === "queued")
      .map((row) => row.command_id);
    if (waiting.length === 0) return;
    if (state.over === "disconnect")
      knownBug("unsent-after-disconnect", {
        issue: "https://github.com/Reidond/stavka/issues/135",
      });
    assert(
      false,
      "no-order-waits-after-the-end",
      `the mission is over (${state.over}) and ${waiting.join(", ")} still wait to be sent`,
    );
  },
});
