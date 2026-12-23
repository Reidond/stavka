// Pass 1. The general is told what is known and no more. "The Commander knows
// only what its own groups perceive" (`PRODUCT.md` section 5.5), and the game
// has two values that stand for "not known" (`mods/Stavka/README.md`): a base
// out of the faction's radio range reads `neutral` with `capturable` false,
// whoever holds it, and the number of enemy players is always 0. A base in
// range that reads `neutral` has no owner, and that is known. The game here
// moves the farm in and out of range and lets players join; the test reads the
// document of every call the general makes.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { fullTick, OBJECTIVES, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS } from "./game.ts";
import { documentOf, GENERAL_ALWAYS_CALLS, kindOf } from "./llm.ts";
import { decision, grant } from "./provider.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/177";
const FARM = OBJECTIVES[2].id;

/** What the game says of the farm: its status, and whether it can be taken now. */
const VIEWS = {
  "out of range": { status: "neutral", capturable: false },
  "nobody's": { status: "neutral", capturable: true },
  "the enemy's": { status: "enemy", capturable: true },
} as const;
type View = keyof typeof VIEWS;

type Act =
  | { readonly op: "tick"; readonly farm: View; readonly players: number }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string };

interface Report {
  readonly farm: View;
  readonly players: number;
}

interface State {
  game: Game;
  /** What the game last reported, and the highest number of a model call open before that. */
  told: (Report & { readonly after: number }) | null;
}

/** What this test reads of the general's document. */
interface Document {
  readonly mission: Readonly<Record<string, unknown>>;
  readonly objectives: ReadonlyArray<{ readonly id: string; readonly status: string }>;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-unknowns",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), told: null }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = (Object.keys(VIEWS) as View[]).flatMap((farm) =>
      [0, 2].map((players) =>
        choice<Act>({ op: "tick", farm, players }, farm === "out of range" ? 2 : 1),
      ),
    );
    if (w.state.told !== null) out.push(choice<Act>({ op: "grant" }, 3));
    for (const call of w.calls) {
      if (kindOf(call) === "general") out.push(choice<Act>({ op: "answer", call: call.id }, 6));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    switch (action.op) {
      case "tick": {
        const tickId = state.game.next;
        state.game.next += 1;
        const body = fullTick({ epoch: state.game.epoch, tickId, groups: SQUADS });
        const objectives = OBJECTIVES.map((objective) =>
          objective.id === FARM ? { ...objective, ...VIEWS[action.farm] } : objective,
        );
        const mission = {
          ...body.snapshot.mission,
          player_count: { friendly: action.players, enemy: 0 },
        };
        state.told = {
          farm: action.farm,
          players: action.players,
          after: Math.max(0, ...w.calls.map((call) => sequence(call.id))),
        };
        w.hosts.stavka.send({
          as: "game",
          call: "tick",
          body: { ...body, snapshot: { ...body.snapshot, mission, objectives } },
        });
        return;
      }
      case "grant":
        w.hosts.stavka.send(grant(state.game.epoch, 20));
        return;
      case "answer":
        w.services["llm"]?.reply(action.call, decision([]));
    }
  },
  reply(w, sent, reply) {
    acknowledged(
      w.state.game,
      sent.action as Call,
      reply as { readonly status: number; readonly body: unknown },
    );
  },
  check(w) {
    const { told } = w.state;
    if (told === null) return;
    for (const call of w.calls) {
      // A call made before the last report may have been written from the one before it.
      if (kindOf(call) !== "general" || sequence(call.id) <= told.after) continue;
      const { mission, objectives } = documentOf(call) as Document;
      const farm = objectives.find((objective) => objective.id === FARM)?.status;
      if (told.farm === "out of range") {
        if (farm === "neutral") knownBug("unknown-owner-told-as-neutral", { issue: ISSUE });
        assert(
          farm === "unknown",
          "an-unknown-owner-is-told-as-unknown",
          `${call.id} says the farm is ${farm}, and the game cannot say who holds it`,
        );
      } else {
        assert(
          farm === VIEWS[told.farm].status,
          "a-known-owner-is-told",
          `${call.id} says the farm is ${farm}, and it is ${told.farm}`,
        );
      }
      const said = JSON.stringify(mission);
      if (/"enemy":\d/.test(said)) knownBug("enemy-players-told-as-none", { issue: ISSUE });
      assert(
        mission["friendly_players"] === told.players && !said.includes("enemy"),
        "the-players-known-are-told",
        `${call.id} says ${said} with ${told.players} player(s) on the side, and nobody counts the enemy's`,
      );
    }
  },
});
