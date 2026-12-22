// Pass 1. The rule commander is "always available" before a grant
// (`PRODUCT.md` section 5.3): a squad that stands idle with no order gets
// one, and the order leaves with the next tick (section 5.2). That holds in
// every epoch, however the one before it ended, after a reconnect, and after
// an order that failed; and wherever the squad stands, also beside a base that
// cannot be taken. Once the owner ended the mission nothing more leaves.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  type Detail,
  disconnect,
  type Group,
  group,
  OBJECTIVES,
  type Vector3,
} from "../support/wire.ts";
import { newestOrder, ordered, VICTORY } from "./field.ts";
import { acknowledged, type Game, newGame, receiptsOf, restart, tick } from "./game.ts";
import { end } from "./mission.ts";

type Act =
  /** The next tick. `fresh`: two squads the Commander never saw; `fail`: the newest order failed. */
  | { readonly op: "tick"; readonly what: "fresh" | "nothing" | "fail" }
  /** The mission ends, by the game or by the owner; only the next epoch starts afresh. */
  | { readonly op: "over"; readonly by: "game" | "score" | "owner" }
  /** `connect` with the next epoch, or again in the same one after a lost connection. */
  | { readonly op: "connect"; readonly next: boolean };

interface State {
  game: Game;
  squads: Group[];
  born: number;
  over: boolean;
  /** The game still ticks: only the owner's end leaves it running. */
  playing: boolean;
  /** Per squad of the last report, the number an order of it must pass to be a new one. */
  waiting: Record<string, number>;
  /** Commands shown waiting to be sent when the last step had settled. */
  queued: { id: string; group: string | null }[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

/** Beside the farm, which says it cannot be taken now. */
const [, , FARM] = OBJECTIVES;
const BY_THE_FARM: Vector3 = [FARM.position[0] - 10, FARM.position[1], FARM.position[2]];

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-keeps-deciding",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    squads: [],
    born: 0,
    over: false,
    playing: true,
    waiting: {},
    queued: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.over) {
      return [
        choice<Act>({ op: "connect", next: true }, 2),
        ...(state.playing ? [choice<Act>({ op: "tick", what: "nothing" })] : []),
      ];
    }
    const out: Choice<Act>[] = [choice<Act>({ op: "tick", what: "fresh" }, 4)];
    if (state.game.acked === null) return out;
    out.push(
      choice<Act>({ op: "tick", what: "nothing" }, 3),
      choice<Act>({ op: "tick", what: "fail" }, 2),
      ...(["game", "score", "owner"] as const).map((by) => choice<Act>({ op: "over", by })),
      choice<Act>({ op: "connect", next: true }),
      choice<Act>({ op: "connect", next: false }),
    );
    return out;
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    const detail = w.snapshots.stavka.detail as Detail | null;
    state.queued = (detail === null ? [] : ordered(detail))
      .filter((row) => row.order.state === "queued")
      .map((row) => ({ id: row.command_id, group: row.order.group_id }));
    if (action.op === "over") {
      state.over = true;
      state.playing = action.by === "owner";
      if (action.by === "owner") return send(end(game.epoch));
      const body = disconnect(game.epoch, "mission_ended");
      return send({
        as: "game",
        call: "disconnect",
        body: action.by === "score" ? { ...body, outcome: VICTORY } : body,
      });
    }
    if (action.op === "connect") {
      state.over = false;
      state.playing = true;
      state.waiting = {};
      if (action.next) return send(restart(game));
      game.acked = null;
      return send({ as: "game", call: "connect", body: connect(game.epoch) });
    }
    if (action.what === "fresh" || game.acked === null) {
      state.squads = [
        group(`g-${state.born}`),
        { ...group(`g-${state.born + 1}`), position: BY_THE_FARM },
      ];
      state.born += 2;
      return send(tick(game, { groups: state.squads }));
    }
    const running =
      detail === null || action.what === "nothing"
        ? undefined
        : ordered(detail)
            .filter((row) => row.order.group_id !== null && row.order.state === "sent")
            .find((row) => state.squads.some((squad) => squad.id === row.order.group_id));
    return send(
      tick(game, {
        receipts:
          running === undefined
            ? []
            : [{ command_id: running.command_id, status: "failed", reason: "order_timeout" }],
      }),
    );
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(state.game, call, answer);
    assert(
      answer.status === 200,
      "the-game-is-answered",
      `${call.as} in epoch ${state.game.epoch} was answered ${JSON.stringify(answer)}`,
    );
    if (answered === null) return;
    const got = answered.commands.map((command) => command.command_id);
    if (state.over) {
      assert(got.length === 0, "nothing-leaves-after-the-end", `${got.join(", ")} left after it`);
      return;
    }
    const alive = new Set(state.squads.map((squad) => squad.id));
    for (const { id, group: groupId } of state.queued) {
      assert(
        got.includes(id) || (groupId !== null && !alive.has(groupId)),
        "orders-leave-with-the-next-tick",
        `${id} waited to be sent and was not in the reply to the next tick`,
      );
    }
    for (const squad of state.squads) state.waiting[squad.id] ??= 0;
    for (const receipt of receiptsOf(call)) {
      const number = Number(/(\d+)$/.exec(receipt.command_id)?.[1]);
      const detail = w.snapshots.stavka.detail as Detail | null;
      const row = detail && ordered(detail).find((one) => one.command_id === receipt.command_id);
      const squad = row?.order.group_id;
      if (squad != null) state.waiting[squad] = number;
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.over || state.game.acked === null) return;
    for (const squad of state.squads) {
      assert(
        newestOrder(detail, squad.id) > (state.waiting[squad.id] ?? 0),
        "an-idle-squad-gets-an-order",
        `${squad.id} is idle in epoch ${state.game.epoch} and has no order after number ${state.waiting[squad.id] ?? 0}`,
      );
    }
  },
});
