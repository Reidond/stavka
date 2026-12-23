// Pass 2. What the war room says of orders the game has not answered, when
// the mission ends or the game goes quiet. A mission ends in one of three
// ways: the owner's click, the game's `mission_ended` disconnect, or an
// outcome on a tick (`PRODUCT.md` section 5.4, "The debrief"). After each of
// them nothing more goes to the game, so no order is shown as one that "goes
// out with the next tick reply", nor as one whose answer is still awaited; an
// answer that comes after all is shown. A connection that is only lost ends
// nothing: what waited goes out when the game is back.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect, fullTick, type Group, group } from "../support/wire.ts";
import { ordered, VICTORY } from "./field.ts";
import { acknowledged, type Game, newGame, receiptsOf, restart, tick } from "./game.ts";
import { end } from "./mission.ts";

type By = "owner" | "disconnect" | "tick";
type Act =
  /** A tick with two squads the Commander never saw: the rules order them at once. */
  | { readonly op: "tick" }
  /** A tick with the squads it knows: their orders leave with the reply. */
  | { readonly op: "same" }
  /** The game answers every order it was sent. */
  | { readonly op: "answer" }
  | { readonly op: "lose" }
  | { readonly op: "end"; readonly by: By }
  | { readonly op: "restart" };

interface State {
  game: Game;
  born: number;
  squads: Group[];
  over: By | null;
  /** Orders the game was sent and has not answered. */
  sent: string[];
  /** Orders shown as waiting for the next reply when the tick of this step left. */
  waiting: string[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const inState = (detail: Detail, ...states: ReadonlyArray<string>): string[] =>
  ordered(detail)
    .filter((row) => states.includes(row.order.state))
    .map((row) => row.command_id);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-unsent-at-the-end",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, squads: [], over: null, sent: [], waiting: [] }),
  choices(w): Choice<Act>[] {
    const { over, sent, game } = w.state;
    // A game that said goodbye does not tick again; one the owner ended does.
    if (over !== null) {
      const answers = over === "disconnect" || sent.length === 0;
      return [
        choice<Act>({ op: "restart" }),
        ...(answers ? [] : [choice<Act>({ op: "answer" }, 2)]),
      ];
    }
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    return [
      choice<Act>({ op: "tick" }),
      choice<Act>({ op: "same" }, 2),
      choice<Act>({ op: "lose" }),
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
    const detail = w.snapshots.stavka.detail as Detail | null;
    state.waiting = action.op === "same" && detail !== null ? inState(detail, "queued") : [];
    const fresh = () => {
      state.born += 2;
      state.squads = [group(`g-${state.born - 2}`), group(`g-${state.born - 1}`, 1)];
      return state.squads;
    };
    switch (action.op) {
      case "restart":
        Object.assign(state, { over: null, sent: [] });
        return send(restart(game));
      case "tick":
        // The squads of before are gone, and with them the orders they had.
        state.sent = [];
        return send(tick(game, { groups: fresh() }));
      case "same":
        return send(tick(game, { groups: state.squads }));
      case "answer":
        return send(
          tick(game, {
            groups: state.squads,
            receipts: state.sent.map((id) => ({ command_id: id, status: "accepted" })),
          }),
        );
      case "lose":
        return send({ as: "game", call: "disconnect", body: disconnect(game.epoch, "lost") });
      case "end":
    }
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
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    const got = acknowledged(state.game, call, answer)?.commands.map((one) => one.command_id);
    if (got === undefined) return;
    assert(
      state.over === null || got.length === 0,
      "nothing-goes-out-after-the-end",
      `the mission is over (${String(state.over)}) and the reply carries ${got.join(", ")}`,
    );
    const kept = state.waiting.filter((id) => !got.includes(id));
    assert(
      kept.length === 0,
      "a-waiting-order-goes-out-with-the-next-reply",
      `${kept.join(", ")} waited for the next reply, which carries ${got.join(", ") || "nothing"}`,
    );
    const detail = w.snapshots.stavka.detail as Detail | null;
    for (const { command_id: id } of receiptsOf(call)) {
      const shown = detail?.receipts.find((row) => row.command_id === id)?.status;
      assert(
        shown === "accepted",
        "an-answer-after-the-end-is-shown",
        `the game accepted ${id} after the mission ended; the war room shows ${String(shown)}`,
      );
      state.sent = state.sent.filter((one) => one !== id);
    }
    state.sent.push(...got.filter((id) => !state.sent.includes(id)));
  },
  check(w) {
    const { over } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || over === null) return;
    const waiting = inState(detail, "queued");
    if (waiting.length > 0) {
      if (over === "disconnect")
        knownBug("unsent-after-disconnect", {
          issue: "https://github.com/Reidond/stavka/issues/135",
        });
      assert(
        false,
        "no-order-waits-after-the-end",
        `the mission is over (${over}) and ${waiting.join(", ")} still wait to be sent`,
      );
    }
    const awaited = inState(detail, "sent", "resent");
    if (awaited.length === 0) return;
    knownBug("unanswered-after-the-end", { issue: "https://github.com/Reidond/stavka/issues/179" });
    assert(
      false,
      "no-answer-is-awaited-after-the-end",
      `the mission is over (${over}) and the war room still awaits an answer to ${awaited.join(", ")}`,
    );
  },
});
