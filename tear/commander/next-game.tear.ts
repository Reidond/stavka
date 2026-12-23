// Pass 1. Nothing of the last game leaks into the next (`PRODUCT.md` section
// 5.1: `mission_epoch` "fences out a previous game process"). The game restarts
// with the same squad ids, as the engine gives them again, and maybe another
// doctrine. Before its first tick the war room shows nothing of the old game;
// with that tick every squad has an order, whatever became of its namesake,
// and the doctrine decides how many of them stay home.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail, group, type Receipt } from "../support/wire.ts";
import { full, ordered } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { end } from "./mission.ts";
import { defends, standing } from "./standing.ts";

const SQUADS = ["g-1", "g-2", "g-3", "g-4", "g-5"] as const;
/** Squads of five that stay home: a share the doctrine sets. */
const HOME = { aggressive: [1, 1], balanced: [2, 2], defensive: [3, 4] } as const;
type Doctrine = keyof typeof HOME;

type Act =
  | { readonly op: "tick" }
  /** A tick in which every order fails: a player has the squad, or it found no way there. */
  | { readonly op: "fail"; readonly reason: "group_not_controllable" | "destination_not_reached" }
  | { readonly op: "end" }
  | { readonly op: "restart"; readonly doctrine: Doctrine };

interface State {
  game: Game;
  doctrine: Doctrine;
  /** This step is the first tick of its epoch. */
  first: boolean;
}

interface War extends Detail {
  readonly summary: Detail["summary"] & { readonly doctrine: string };
  readonly groups: ReadonlyArray<unknown>;
  readonly objectives: ReadonlyArray<unknown>;
}

// The rules keep their default 45 s: only the first tick of a game has them decide.
const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-next-game",
  maxSteps: 7,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), doctrine: "balanced", first: false }),
  choices(w): Choice<Act>[] {
    const restarts = (Object.keys(HOME) as Doctrine[]).map((doctrine) =>
      choice<Act>({ op: "restart", doctrine }),
    );
    if (w.state.game.acked === null) return [choice<Act>({ op: "tick" }, 12), ...restarts];
    return [
      choice<Act>({ op: "fail", reason: "group_not_controllable" }, 2),
      choice<Act>({ op: "fail", reason: "destination_not_reached" }, 2),
      choice<Act>({ op: "end" }, 2),
      ...restarts,
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    state.first = action.op === "tick" && game.acked === null;
    if (action.op === "end") {
      w.hosts.stavka.send(end(game.epoch));
      return;
    }
    if (action.op === "restart") {
      state.doctrine = action.doctrine;
      state.game = { epoch: game.epoch + 1, next: 0, acked: null };
      const body = { ...connect(state.game.epoch), doctrine: action.doctrine };
      w.hosts.stavka.send({ as: "game", call: "connect", body });
      return;
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    const receipts =
      action.op === "fail" && detail !== null
        ? ordered(detail)
            .filter((row) => ["sent", "accepted"].includes(row.order.state))
            .map(
              (row): Receipt => ({
                command_id: row.command_id,
                status: "failed",
                reason: action.reason,
              }),
            )
        : [];
    const groups = SQUADS.map((id, index) => ({ ...group(id, index), status: "moving" as const }));
    w.hosts.stavka.send(full(game, { groups, receipts, resources: { manpower: 0 } }));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as War | null;
    const debrief = w.snapshots.stavka.debrief as { readonly status: string } | null;
    if (detail === null) return;
    const left = ordered(detail).filter(
      (row) =>
        !row.command_id.startsWith(`c${state.game.epoch}-`) &&
        ["queued", "sent", "accepted"].includes(row.order.state),
    );
    assert(
      left.length === 0,
      "the-orders-of-the-old-game-are-closed",
      `${left.map((row) => `${row.command_id} is ${row.order.state}`).join(", ")} in epoch ${state.game.epoch}`,
    );
    if (state.game.acked === null) {
      assert(
        detail.groups.length === 0 &&
          detail.objectives.length === 0 &&
          standing(detail).length === 0 &&
          debrief?.status === "unavailable" &&
          !detail.summary.mission_ended,
        "a-new-game-starts-empty",
        `before its first tick epoch ${state.game.epoch} shows ${detail.groups.length} squads, ${detail.objectives.length} bases, ${standing(detail).length} squads with an order and a debrief that is ${String(debrief?.status)}`,
      );
      return;
    }
    if (!state.first) return;
    const orders = standing(detail);
    const home = orders.filter(defends).length;
    const [least, most] = HOME[state.doctrine];
    assert(
      orders.length === SQUADS.length && home >= least && home <= most,
      "the-first-tick-orders-every-squad-by-the-doctrine",
      `the first tick of a ${state.doctrine} game left ${orders.length} of ${SQUADS.length} squads with an order, ${home} of them to hold the headquarters`,
    );
  },
});
