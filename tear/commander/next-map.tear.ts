// Pass 1. The planner knows the map of the game that is running
// (`packages/protocol/README.md`): the one its process sent last. The next
// mission may be on another map, and a late `map` call of the process before
// is refused and changes nothing. Two points lie each in the water of one map
// and on dry ground of the other; the general sends a squad to both, and only
// the one on dry ground goes, also when the Commander stopped and started
// again from its storage since the map came.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, errorCode, group } from "../support/wire.ts";
import { full } from "./field.ts";
import { acknowledged, type Game, newGame, restart } from "./game.ts";
import { arenaMap, POND, SEA } from "./map.ts";
import { decision, grant, tierOf } from "./provider.ts";

const WATER = { sea: SEA, pond: POND } as const;
type Water = keyof typeof WATER;

type Act =
  | { readonly op: "tick" }
  | { readonly op: "restart" }
  | { readonly op: "grant" }
  | { readonly op: "evict" }
  /** `late`: it comes from the process of the game before. */
  | { readonly op: "map"; readonly water: Water; readonly late: boolean }
  | { readonly op: "decide"; readonly call: string };

interface State {
  game: Game;
  /** The water of the map this game sent; `null` before it has. */
  water: Water | null;
  decided: boolean;
  evicted: boolean;
}

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-next-map",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), water: null, decided: false, evicted: false }),
  choices(w): Choice<Act>[] {
    const { game, water, decided } = w.state;
    const maps = (late: boolean, weight: number) =>
      (["sea", "pond"] as const).map((one) => choice<Act>({ op: "map", water: one, late }, weight));
    if (game.epoch === 1 && game.next === 0) return [choice<Act>({ op: "tick" })];
    if (decided) return game.epoch === 1 ? [choice<Act>({ op: "restart" })] : [];
    if (water === null) return maps(false, 1);
    const [call] = w.calls.filter((one) => tierOf(one) === "general");
    if (call !== undefined) return [choice<Act>({ op: "decide", call: call.id })];
    // Not while the general is asked: that call would be lost.
    const evict = w.state.evicted ? [] : [choice<Act>({ op: "evict" }, 2)];
    if (game.epoch === 1) {
      return [choice<Act>({ op: "restart" }, 4), choice<Act>({ op: "grant" }), ...evict];
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (game.acked === null) return [choice<Act>({ op: "tick" }, 4), ...maps(true, 2)];
    return detail?.summary.grant === null ? [choice<Act>({ op: "grant" }), ...evict] : [];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    if (action.op === "tick") {
      w.hosts.stavka.send(full(game, { groups: [group("g-sea"), group("g-pond", 1)] }));
    } else if (action.op === "restart") {
      state.water = null;
      state.decided = false;
      w.hosts.stavka.send(restart(game));
    } else if (action.op === "evict") {
      state.evicted = true;
      w.hosts.stavka.send({ as: "evict" });
    } else if (action.op === "grant") {
      w.hosts.stavka.send(grant(game.epoch, 20));
    } else if (action.op === "map") {
      if (!action.late) state.water = action.water;
      const body = arenaMap(game.epoch - (action.late ? 1 : 0), WATER[action.water]);
      w.hosts.stavka.send({ as: "game", call: "map", body });
    } else {
      state.decided = true;
      const orders = (["sea", "pond"] as const).map((one) => ({
        action: "move",
        group_id: `g-${one}`,
        position: WATER[one],
      }));
      w.services["llm"]?.reply(action.call, decision(orders));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    if (call.as !== "game" || call.call !== "map") return;
    const late = call.body["mission_epoch"] !== state.game.epoch;
    assert(
      late ? answer.status === 409 && errorCode(answer) === "STALE_EPOCH" : answer.status === 200,
      "only-this-game-sends-the-map",
      `a map of ${late ? "the game before" : "this game"} was answered ${answer.status} ${String(errorCode(answer))}`,
    );
  },
  check(w) {
    const { water, decided } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const last = detail?.decisions.find((one) => one.actor === "general");
    if (!decided || last === undefined) return;
    const refused = last.orders.filter((order) => order.outcome === "rejected");
    expect(
      refused.map((order) => [order.group_id, order.reason]),
      "no-order-into-the-water-of-this-map",
    ).toEqual([[`g-${water}`, "position_not_traversable"]]);
  },
});
