// Pass 1. A game that was only silent goes on after the owner forgot its
// session (`packages/commander-api/README.md`, "`forgetSession`"), and the
// addon uploads its map once in a game process (`mods/Stavka`,
// `StavkaRuntime`). The session that begins with the game's next tick is of
// the same game on the same map. A game that connects afterwards is another
// one: it sends its own map, or none when its operator has `upload_terrain`
// off. The general sends one squad into the water of the first game's map and
// one beside it.
//
// - no-order-into-the-water: only the squad on dry ground goes.
// - no-order-into-the-water-after-a-forget: the same for the game that goes on
//   after a forget.
// - a-new-game-has-its-own-map: a game that connected after a forget and sent
//   no map is held to none; both squads go.
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, type Snap, stavkaHost } from "../support/host.ts";
import { type Detail, group } from "../support/wire.ts";
import { full } from "./field.ts";
import { acknowledged, type Game, newGame, restart } from "./game.ts";
import { arenaMap, POND, SEA } from "./map.ts";
import { decision, grant, tierOf } from "./provider.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "map" }
  | { readonly op: "grant" }
  /** The game sends nothing for over a minute. */
  | { readonly op: "silence" }
  | { readonly op: "forget" }
  /** Another game connects under the same names, in the next mission epoch, and uploads no map. */
  | { readonly op: "restart" }
  | { readonly op: "decide"; readonly call: string };

interface State {
  game: Game;
  /** The game's process has uploaded its map; it does not upload it again. */
  mapped: boolean;
  /** The game that runs now connected after a forget and sent no map. */
  anew: boolean;
  /** The general has decided in the session that is there now. */
  decided: boolean;
  forgets: number;
}

const ISSUE = "https://github.com/Reidond/stavka/issues/394";
const SILENCE_SECONDS = 61;
const FORGETS = 2;

/** The session as the owner reads it; before the first look of a trial there is none. */
const seen = (snap: Snap | undefined): Pick<Snap, "status" | "detail"> =>
  snap ?? { status: 404, detail: null };

const stack = stavkaHost({}, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-map-after-forget",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), mapped: false, anew: false, decided: false, forgets: 0 }),
  choices(w): Choice<Act>[] {
    const { mapped, anew, decided, forgets } = w.state;
    const [call] = w.calls.filter((one) => tierOf(one) === "general");
    if (call !== undefined) return [choice<Act>({ op: "decide", call: call.id })];
    const shown = seen(w.snapshots.stavka);
    // No session: the game sends a tick, the first time or back after a forget,
    // or after a forget another game connects.
    if (shown.status !== 200) {
      return forgets === 0
        ? [choice<Act>({ op: "tick" })]
        : [choice<Act>({ op: "tick" }, 3), choice<Act>({ op: "restart" })];
    }
    if (!mapped) return [choice<Act>({ op: "map" })];
    const { connected, grant: granted } = (shown.detail as Detail).summary;
    if (!connected) return [choice<Act>({ op: "forget" })];
    const silence = forgets < FORGETS && !anew;
    if (decided) return silence ? [choice<Act>({ op: "silence" })] : [];
    // Not while the general is asked: over a jump of the clock that call would be lost.
    if (granted !== null) return [choice<Act>({ op: "tick" })];
    return [
      choice<Act>({ op: "grant" }, 4),
      choice<Act>({ op: "tick" }),
      ...(silence ? [choice<Act>({ op: "silence" }, 2)] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "tick") {
      return send(full(game, { groups: [group("g-sea"), group("g-pond", 1)] }));
    }
    if (action.op === "map") {
      state.mapped = true;
      return send({ as: "game", call: "map", body: arenaMap(game.epoch, SEA) });
    }
    if (action.op === "grant") return send(grant(game.epoch, 20));
    if (action.op === "silence") return send({ as: "clock", seconds: SILENCE_SECONDS });
    if (action.op === "forget") {
      state.forgets += 1;
      state.decided = false;
      return send({ as: "operator", method: "DELETE", path: "{session}" });
    }
    if (action.op === "restart") {
      state.anew = true;
      return send(restart(game));
    }
    state.decided = true;
    w.services["llm"]?.reply(
      action.call,
      decision([
        { action: "move", group_id: "g-sea", position: SEA },
        { action: "move", group_id: "g-pond", position: POND },
      ]),
    );
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as !== "game" && call.as !== "operator") return;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, call, answer);
  },
  check(w) {
    const { anew, decided, forgets } = w.state;
    const detail = seen(w.snapshots.stavka).detail as Detail | null;
    const last = detail?.decisions.find((one) => one.actor === "general");
    if (!decided || last === undefined) return;
    const refused = last.orders
      .filter((order) => order.outcome === "rejected")
      .map((order) => [order.group_id, order.reason]);
    if (anew) return expect(refused, "a-new-game-has-its-own-map").toEqual([]);
    if (forgets > 0 && refused.length === 0) {
      knownBug("a-forget-drops-the-map-of-a-game-that-goes-on", { issue: ISSUE });
    }
    expect(
      refused,
      forgets === 0 ? "no-order-into-the-water" : "no-order-into-the-water-after-a-forget",
    ).toEqual([["g-sea", "position_not_traversable"]]);
  },
});
