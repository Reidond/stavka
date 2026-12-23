// Pass 1. The map the addon uploads is the map of the world it runs. A server
// can load another map next, and its operator can have the addon's
// `upload_terrain` off: then the Commander has no map, and does not know
// where the ground ends, also after it stopped and started again.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { full } from "./field.ts";
import { acknowledged, type Game, newGame, restart } from "./game.ts";
import { arenaMap } from "./map.ts";

/** How far the bases and squads of `wire.ts` are moved: Everon is 12.8 km wide, Arland 4 km. */
const WORLDS = { arland: 0, everon: 8000 } as const;
type World = keyof typeof WORLDS;

type Act =
  | { readonly op: "load"; readonly world: World }
  /** The addon uploads Arland's map; it cannot say anything of Everon here. */
  | { readonly op: "map" }
  | { readonly op: "tick" }
  | { readonly op: "evict" };

interface State {
  game: Game;
  world: World;
  mapped: boolean;
  /** A tick of this epoch was answered. */
  seen: boolean;
}

const there = ([x, y, z]: Vector3, world: World): Vector3 => [
  x + WORLDS[world],
  y,
  z + WORLDS[world],
];

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-map-epochs",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), world: "arland", mapped: false, seen: false }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.seen) {
      const evict = state.world === "everon" ? [choice<Act>({ op: "evict" })] : [];
      return [choice<Act>({ op: "tick" }), ...evict];
    }
    return [
      choice<Act>({ op: "tick" }),
      ...(state.world === "arland" && !state.mapped ? [choice<Act>({ op: "map" }, 3)] : []),
      choice<Act>({ op: "load", world: "arland" }),
      choice<Act>({ op: "load", world: "everon" }, 2),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "evict") return send({ as: "evict" });
    if (action.op === "map") {
      state.mapped = true;
      return send({ as: "game", call: "map", body: arenaMap(state.game.epoch) });
    }
    if (action.op === "load") {
      state.world = action.world;
      state.mapped = false;
      state.seen = false;
      return send(restart(state.game));
    }
    const squad = group("g-alpha");
    const call = full(state.game, {
      groups: [{ ...squad, position: there(squad.position, state.world) }],
    }) as Extract<Call, { as: "game" }>;
    const snapshot = call.body["snapshot"] as Readonly<Record<string, unknown>>;
    const objectives = OBJECTIVES.map((base) => ({
      ...base,
      position: there(base.position, state.world),
    }));
    send({ ...call, body: { ...call.body, snapshot: { ...snapshot, objectives } } });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    if (call.as === "evict") return;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    if (acknowledged(state.game, call, answer) !== null) state.seen = true;
  },
  check(w) {
    const { game, mapped, seen, world } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || !seen) return;
    const decisions = detail.decisions.filter((entry) => entry.id.startsWith(`d${game.epoch}-`));
    const orders = decisions.flatMap((entry) => entry.orders);
    const refused = orders.filter((order) => order.reason === "position_outside_map");
    assert(
      refused.length === 0 && orders.some((order) => order.command_id !== null),
      "the-squad-is-ordered-on-any-map",
      `on ${world}, ${mapped ? "with" : "without"} a map, the orders of epoch ${game.epoch} are ${JSON.stringify(orders)}`,
    );
  },
});
