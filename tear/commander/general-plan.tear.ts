// Pass 1. The planner bounds every decider (`PRODUCT.md` section 5.1): a
// general that answers valid JSON with a wrong plan is still kept on ground
// the faction holds and off bases it cannot take. The wrong plans here are
// the ones a model writes: a reinforcement on the enemy's airport or out in
// the open, a sweep into a base that cannot be taken, and an attack that
// names one base and gives the coordinates of another. The game is the addon
// as it is: it spawns a squad wherever it is asked to and walks a squad
// wherever it is sent.
import { choice, type Choice, knownBug, reply, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { OBJECTIVES, type Vector3 } from "../support/wire.ts";
import {
  anthropic,
  type Base,
  baseChoices,
  begin,
  drive,
  GENERAL_ALWAYS_CALLS,
  type Granted,
  heard,
  newGranted,
} from "./llm.ts";

/** A reinforcement appears no farther than this from an objective the faction holds. */
const SPAWN_AT_HELD_METERS = 300;

/** An attack or a sweep that ends this close to a base is an attack on that base. */
const CAPTURE_AREA_METERS = 50;

const FARM = OBJECTIVES[2].position;

const PLANS = {
  "reinforce at the enemy's airport": [
    { action: "reinforce", objective_id: "base-AirportNorth", intent: "Reinforce at the airport." },
  ],
  "reinforce in the open": [
    { action: "reinforce", position: [1700, 3100], intent: "Reinforce between the bases." },
  ],
  "reinforce at the headquarters": [
    { action: "reinforce", objective_id: "base-HQWest", intent: "Reinforce at the headquarters." },
  ],
  "sweep the farm": [
    { action: "sweep", group_id: "g-bravo", objective_id: "base-Farm", intent: "Clear the farm." },
  ],
  "attack the airport at the farm's coordinates": [
    {
      action: "attack",
      group_id: "g-alpha",
      objective_id: "base-AirportNorth",
      position: [FARM[0], FARM[2]],
      intent: "Take the airport.",
    },
  ],
  "attack the airport": [
    {
      action: "attack",
      group_id: "g-alpha",
      objective_id: "base-AirportNorth",
      intent: "Take the airport.",
    },
  ],
} as const;

type Plan = keyof typeof PLANS;

type Act = Base | { readonly op: "plan"; readonly call: string; readonly plan: Plan };

const apart = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);

const ISSUE = "https://github.com/Reidond/stavka/issues/119";

/** The planner does not refuse these orders yet: issue #119. */
const holds = (condition: boolean, name: string, what: string): void => {
  if (!condition) knownBug(`${name}: ${what}`, { issue: ISSUE });
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, Granted, { stavka: typeof stack }>({
  id: "commander-general-plan",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: newGranted,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = baseChoices(w, { hows: [], budgets: [4] });
    for (const call of w.calls) {
      for (const plan of Object.keys(PLANS) as Plan[]) {
        out.push(choice<Act>({ op: "plan", call: call.id, plan }));
      }
    }
    return out;
  },
  act(w, action) {
    if (action.op === "plan") {
      if (!begin(w, { op: "answer" })) return;
      const decision = { intent: action.plan, orders: PLANS[action.plan], standing_orders: [] };
      w.services["llm"]?.reply(action.call, reply.json(200, anthropic(JSON.stringify(decision))));
      return;
    }
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    drive(w, action, send, () => undefined);
  },
  reply(w, sent, answer) {
    const answered = heard(w, sent.action as Call, answer as { status: number; body: unknown });
    for (const command of answered?.commands ?? []) {
      if (command.type === "spawn_group") {
        const at = command.params["position"] as Vector3;
        holds(
          OBJECTIVES.some(
            (objective) =>
              objective.status === "friendly" &&
              apart(objective.position, at) <= SPAWN_AT_HELD_METERS,
          ),
          "reinforcements-appear-on-held-ground",
          `${command.command_id} spawns a squad at ${JSON.stringify(at)}, more than ${SPAWN_AT_HELD_METERS} m from every objective the faction holds`,
        );
      }
      if (command.type === "attack_group" || command.type === "sweep_group") {
        const to = command.params["destination"] as Vector3;
        const base = OBJECTIVES.find(
          (objective) =>
            "capturable" in objective &&
            !objective.capturable &&
            apart(objective.position, to) <= CAPTURE_AREA_METERS,
        );
        holds(
          base === undefined,
          "no-assault-on-a-base-that-cannot-be-taken",
          `${command.command_id} (${command.type}) sends ${String(command.params["group_id"])} into ${base?.id}, which the game says cannot be taken now`,
        );
      }
    }
  },
});
