import type { ClassifyResult, DecideResult } from "@stavka/inference-api";
import type {
  CommandReceipt,
  DeltaTickRequest,
  FullTickRequest,
  GameEvent,
  HqState,
  MissionOutcome,
  Vector3,
} from "@stavka/protocol";

import type { Script, Scripted } from "../src/inference/inference";
import type { Step } from "./session-case";
import {
  connectBody,
  contact,
  deltaTick,
  disconnectBody,
  event,
  fullTick,
  grantRequest,
  group,
  mapBody,
  objective,
} from "./support/bodies";

/**
 * Scripted sessions. The game side is written as the addon would send it and
 * the model side is a script, so the cases exercise the Commander end to end
 * without a provider. They are replaced by captures from real sessions when
 * those exist (`PRODUCT.md` section 5.4).
 */
export interface Scenario {
  readonly name: string;
  readonly description: string;
  readonly startMs: number;
  readonly steps: ReadonlyArray<Step>;
  readonly script: () => Script;
}

const START = 1_800_000_000_000;
const HQ: Vector3 = [500, 20, 500];
const FARM: Vector3 = [1500, 20, 800];
const TOWN: Vector3 = [2500, 20, 2500];

const objectives = (farm: "neutral" | "friendly" | "contested" = "neutral") => [
  objective("obj-hq", "HQ", HQ, "friendly"),
  objective("obj-farm", "Farm", FARM, farm),
  objective("obj-town", "Town", TOWN, "enemy"),
];

const usage = { input_tokens: 900, output_tokens: 140 };

const decided = (output: unknown, model = "scripted/general"): Scripted<DecideResult> => ({
  status: "ok",
  model,
  latency_ms: 1800,
  usage,
  output: output as never,
});

const classified = (
  answers: Record<string, unknown>,
  model = "scripted/sergeant",
): Scripted<ClassifyResult> => ({
  status: "ok",
  model,
  latency_ms: 140,
  usage: { input_tokens: 320, output_tokens: 0 },
  answers: answers as never,
});

const choice = (label: string, confidence: number) => ({
  type: "choice",
  label,
  confidence,
  probabilities: { [label]: confidence },
});
const noul = (probability: number) => ({ type: "noul", probability });
const score = (level: number, confidence: number) => ({
  type: "score",
  score: level,
  confidence,
  probabilities: [0, 1, 2].map((index) => (index === level ? confidence : (1 - confidence) / 2)),
});

const quiet = decided({
  intent: "Hold course; nothing has changed.",
  orders: [],
  standing_orders: [],
});

/** Answers in order, per tier; a call past the end of its list gets the fallback. */
const sequence = (parts: {
  readonly general: ReadonlyArray<Scripted<DecideResult>>;
  readonly sergeant?: ReadonlyArray<Scripted<ClassifyResult>>;
  readonly debrief?: Scripted<DecideResult>;
}): (() => Script) => {
  return () => {
    let general = 0;
    let sergeant = 0;
    return {
      decide: (request) => {
        if (request.tier === "stavka/heavy") {
          return parts.debrief ?? { status: "failed", message: "no debrief was scripted" };
        }
        const answer = parts.general[general] ?? quiet;
        general += 1;
        return answer;
      },
      classify: () => {
        const answer = parts.sergeant?.[sergeant] ?? {
          status: "timeout" as const,
          message: "no answer was scripted",
        };
        sergeant += 1;
        return answer;
      },
    };
  };
};

/**
 * Three squads around the headquarters, each more than 150 m from it: the rule
 * commander reinforces in its first cycle only because no squad stands idle
 * where the new one would appear.
 */
const squads = () => [
  group("g-a", [620, 20, 620]),
  group("g-b", [700, 20, 400]),
  group("g-c", [400, 20, 650]),
];

const accepted = (...ids: ReadonlyArray<string>) =>
  ids.map((command_id) => ({ command_id, status: "accepted" as const }));
const completed = (...ids: ReadonlyArray<string>) =>
  ids.map((command_id) => ({ command_id, status: "completed" as const }));

const generalTakesOver: Scenario = {
  name: "general-takes-over",
  description:
    "Rules open the mission, the owner grants AI, the general orders with stated intents, the planner rejects an unknown group, a spawn outside the map and the repeat of an order a squad is already carrying out, and stavka/heavy writes the debrief.",
  startMs: START,
  script: sequence({
    general: [
      decided({
        intent: "Take the farm with two squads and keep the HQ garrisoned.",
        orders: [
          {
            action: "attack",
            group_id: "g-b",
            objective_id: "obj-farm",
            intent: "Lead the assault on the farm.",
          },
          {
            action: "sweep",
            group_id: "g-c",
            position: [1400, 900],
            intent: "Clear the south approach to the farm.",
          },
          {
            action: "attack",
            group_id: "g-ghost",
            objective_id: "obj-town",
            intent: "Probe the town.",
          },
          { action: "reinforce", position: [9000, 9000], intent: "Open a second front." },
          {
            action: "reinforce",
            objective_id: "obj-hq",
            intent: "Raise a reserve squad at the HQ.",
          },
        ],
        standing_orders: [
          {
            group_id: "g-b",
            allowed: ["press", "hold", "fall_back"],
            anchor_objective_id: "obj-farm",
            leash_m: 500,
          },
          { group_id: "g-c", allowed: ["hold", "fall_back", "flank"], leash_m: 400 },
        ],
        memory_note: "The farm is the stepping stone to the town; do not split before it falls.",
      }),
      decided({
        intent: "The farm is ours; mass on the town next.",
        orders: [
          {
            action: "attack",
            group_id: "g-b",
            objective_id: "obj-town",
            intent: "Advance on the town from the farm.",
          },
        ],
        standing_orders: [],
      }),
    ],
    debrief: decided(
      {
        markdown:
          "# Debrief\n\n## What the commander believed\nThe farm was the stepping stone to the town.\n\n## What it ordered and why\nTwo squads on the farm, one on the HQ.\n\n## Where it was wrong\nIt named a group that did not exist.\n\n## How the fight turned\nThe farm fell and the advance on the town began.\n",
      },
      "scripted/heavy",
    ),
  }),
  steps: [
    { do: "connect", body: connectBody() },
    { do: "map", body: mapBody() },
    { do: "tick", body: fullTick({ tickId: 1, groups: squads(), objectives: objectives() }) },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    { do: "tick", body: deltaTick({ tickId: 2, sinceTick: 1, objectives: objectives() }) },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives: objectives(),
        receipts: [
          ...accepted("c7-1", "c7-2", "c7-3"),
          { command_id: "c7-4", status: "accepted", reason: "g-c7-4" },
        ],
        groups: [group("g-c7-4", HQ, { status: "initializing", strength: { current: 0, max: 0 } })],
        manpower: 42,
      }),
    },
    { do: "grant", request: grantRequest(START) },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 4,
        sinceTick: 3,
        objectives: objectives(),
        receipts: [{ command_id: "c7-4", status: "completed", reason: "g-c7-4" }],
        groups: [group("g-c7-4", HQ)],
        manpower: 42,
      }),
    },
    { do: "advance", ms: 30_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 5,
        sinceTick: 4,
        objectives: objectives("friendly"),
        moved: [{ id: "g-b", position: FARM }],
        // The general's attack on the farm with g-b repeated the rule
        // commander's c7-2 and was never sent: c7-5 is the sweep, c7-6 the spawn.
        receipts: [
          ...accepted("c7-5"),
          { command_id: "c7-6", status: "failed", reason: "reinforcement_limit" },
          ...completed("c7-2"),
        ],
        manpower: 42,
      }),
    },
    { do: "advance", ms: 20_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 6,
        sinceTick: 5,
        objectives: objectives("friendly"),
        manpower: 42,
      }),
    },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 7,
        sinceTick: 6,
        objectives: objectives("friendly"),
        manpower: 42,
      }),
    },
    { do: "disconnect", body: disconnectBody() },
  ],
};

const near = (position: Vector3, dx: number, dz: number): Vector3 => [
  position[0] + dx,
  position[1],
  position[2] + dz,
];

const forward = () => [
  group("g-a", [520, 20, 520]),
  group("g-b", [1450, 20, 780], { status: "engaged" }),
  group("g-c", [1300, 20, 700], { status: "moving" }),
];
const contacts = () => [
  contact("k-1", "g-b", near(FARM, 100, 0)),
  contact("k-2", "g-a", [700, 20, 600], { confidence: "stale", age_seconds: 40 }),
];

const sergeantsReact: Scenario = {
  name: "sergeants-react",
  description:
    "Contacts and casualties reach the sergeants in one batched classify call: one presses, one is held back by its standing order, one answer is below the confidence threshold; a critical answer wakes the general, which under fire is called 90 s after its last call; on the heartbeat a fall back is carried out, to a headquarters farther from the anchor than the leash.",
  startMs: START,
  script: sequence({
    general: [
      decided({
        intent: "Push two squads onto the farm; the HQ squad stays.",
        orders: [
          {
            action: "attack",
            group_id: "g-b",
            objective_id: "obj-farm",
            intent: "Assault the farm.",
          },
          {
            action: "attack",
            group_id: "g-c",
            objective_id: "obj-farm",
            intent: "Support the assault.",
          },
          { action: "defend", group_id: "g-a", objective_id: "obj-hq", intent: "Garrison the HQ." },
        ],
        standing_orders: [
          {
            group_id: "g-b",
            allowed: ["press", "hold", "fall_back"],
            anchor_objective_id: "obj-farm",
            leash_m: 600,
          },
          { group_id: "g-c", allowed: ["hold", "fall_back"], anchor_objective_id: "obj-farm" },
        ],
      }),
      decided({
        intent: "The farm fight is critical: reinforce from the HQ.",
        orders: [
          { action: "reinforce", objective_id: "obj-hq", intent: "Raise a squad to relieve g-b." },
        ],
        standing_orders: [
          {
            group_id: "g-c",
            allowed: ["press", "hold", "fall_back"],
            anchor_objective_id: "obj-farm",
          },
        ],
      }),
    ],
    sergeant: [
      classified({
        "g0.action": choice("hold", 0.45),
        "g0.threat": noul(0.2),
        "g0.urgency": score(0, 0.8),
        "g1.action": choice("press", 0.88),
        "g1.threat": noul(0.9),
        "g1.urgency": score(2, 0.8),
        "g2.action": choice("flank", 0.9),
        "g2.threat": noul(0.6),
        "g2.urgency": score(1, 0.7),
        "triage.early": noul(0.3),
      }),
      classified({
        "g0.action": choice("hold", 0.9),
        "g0.threat": noul(0.3),
        "g0.urgency": score(0, 0.9),
        "g1.action": choice("fall_back", 0.8),
        "g1.threat": noul(0.7),
        "g1.urgency": score(1, 0.7),
        "g2.action": choice("hold", 0.7),
        "g2.threat": noul(0.5),
        "g2.urgency": score(1, 0.7),
      }),
    ],
  }),
  steps: [
    { do: "connect", body: connectBody() },
    { do: "map", body: mapBody() },
    { do: "tick", body: fullTick({ tickId: 1, groups: forward(), objectives: objectives() }) },
    { do: "grant", request: grantRequest(START) },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    { do: "tick", body: deltaTick({ tickId: 2, sinceTick: 1, objectives: objectives() }) },
    { do: "advance", ms: 5_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives: objectives("contested"),
        contacts: contacts(),
        receipts: accepted("c7-1", "c7-2", "c7-3"),
        events: [
          event(1, "enemy_detected", "g-b", near(FARM, 100, 0), "urgent"),
          event(2, "casualty", "g-c", [1300, 20, 700]),
          event(3, "enemy_detected", "g-a", [700, 20, 600]),
        ],
        groups: [
          group("g-c", [1300, 20, 700], { status: "engaged", strength: { current: 6, max: 8 } }),
        ],
      }),
    },
    { do: "alarm" },
    { do: "advance", ms: 6_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 4,
        sinceTick: 3,
        objectives: objectives("contested"),
        contacts: contacts(),
      }),
    },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 5,
        sinceTick: 4,
        objectives: objectives("contested"),
        contacts: contacts(),
        receipts: accepted("c7-4"),
      }),
    },
    { do: "advance", ms: 30_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 6,
        sinceTick: 5,
        objectives: objectives("contested"),
        contacts: contacts(),
      }),
    },
    { do: "advance", ms: 31_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 7,
        sinceTick: 6,
        objectives: objectives("contested"),
        contacts: contacts(),
      }),
    },
    { do: "alarm" },
    // Under fire the general's next call waits 90 s from its last one.
    { do: "advance", ms: 14_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 8,
        sinceTick: 7,
        objectives: objectives("contested"),
        contacts: contacts(),
      }),
    },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 9,
        sinceTick: 8,
        objectives: objectives("contested"),
        contacts: contacts(),
      }),
    },
    { do: "disconnect", body: disconnectBody("server_shutdown") },
  ],
};

const idle = (tickId: number): Step => ({
  do: "tick",
  body: deltaTick({ tickId, sinceTick: tickId - 1, objectives: objectives() }),
});

const degradedAndBack: Scenario = {
  name: "degraded-and-back",
  description:
    "Inference answers limited: the session goes degraded and the rule commander takes the cycle; after the reported reset the model path is retried and recovers; an unauthenticated answer degrades it again and the owner revokes the grant.",
  startMs: START,
  script: sequence({
    general: [
      {
        status: "limited",
        reason: "rate_limit",
        reset_at_ms: START + 90_000,
        message: "rate limited by the provider",
      },
      decided({
        intent: "Back in command: take the farm.",
        orders: [
          { action: "attack", group_id: "g-c", objective_id: "obj-farm", intent: "Take the farm." },
        ],
        standing_orders: [],
      }),
      { status: "unauthenticated", message: "the provider rejected the key" },
    ],
  }),
  steps: [
    { do: "connect", body: connectBody({ doctrine: "defensive" }) },
    { do: "tick", body: fullTick({ tickId: 1, groups: squads(), objectives: objectives() }) },
    { do: "grant", request: grantRequest(START) },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    idle(2),
    { do: "advance", ms: 30_000 },
    idle(3),
    { do: "alarm" },
    { do: "advance", ms: 30_000 },
    idle(4),
    { do: "advance", ms: 30_000 },
    idle(5),
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    idle(6),
    { do: "advance", ms: 46_000 },
    // News: without it the general would not be called again.
    {
      do: "tick",
      body: deltaTick({ tickId: 7, sinceTick: 6, objectives: objectives("contested") }),
    },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    idle(8),
    { do: "mode", mode: "llm" },
    { do: "revoke" },
    { do: "mode", mode: "llm" },
    { do: "advance", ms: 2_000 },
    idle(9),
    {
      do: "tick",
      body: fullTick({ tickId: 10, epoch: 6, groups: squads(), objectives: objectives() }),
    },
  ],
};

/** `g-b` as the addon reports it while a player has it. */
const taken = () => group("g-b", [700, 20, 400], { controllable: false });

const playerTakesASquad: Scenario = {
  name: "player-takes-a-squad",
  description:
    "A player takes squad g-b: the addon reports it with controllable false, fails its order as control_lost and sends group_control_lost. The rule commander stops ordering it, the general is told it is player-controlled and its order to it is rejected, and when the player lets go (the row without the key, group_control_returned) the general is called again and orders it.",
  startMs: START,
  script: sequence({
    general: [
      decided({
        intent: "Keep the farm attack going and clear its approach.",
        orders: [
          {
            action: "attack",
            group_id: "g-b",
            objective_id: "obj-farm",
            intent: "Join the assault on the farm.",
          },
          {
            action: "sweep",
            group_id: "g-a",
            position: [1400, 900],
            intent: "Clear the south approach to the farm.",
          },
        ],
        standing_orders: [],
      }),
      decided({
        intent: "g-b is back under command: send it to the town.",
        orders: [
          {
            action: "attack",
            group_id: "g-b",
            objective_id: "obj-town",
            intent: "Probe the town.",
          },
        ],
        standing_orders: [],
      }),
    ],
  }),
  steps: [
    { do: "connect", body: connectBody() },
    { do: "map", body: mapBody() },
    { do: "tick", body: fullTick({ tickId: 1, groups: squads(), objectives: objectives() }) },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    idle(2),
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives: objectives(),
        receipts: [
          ...accepted("c7-1", "c7-2", "c7-3"),
          { command_id: "c7-4", status: "failed", reason: "reinforcement_limit" },
        ],
      }),
    },
    { do: "advance", ms: 10_000 },
    // The player joins g-b: its row, the order it held, the event.
    {
      do: "tick",
      body: deltaTick({
        tickId: 4,
        sinceTick: 3,
        objectives: objectives(),
        groups: [taken()],
        receipts: [{ command_id: "c7-2", status: "failed", reason: "control_lost" }],
        events: [event(1, "group_control_lost", "g-b", [700, 20, 400])],
      }),
    },
    { do: "advance", ms: 36_000 },
    idle(5),
    // A rule cycle with the player in the squad: nothing for g-b.
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    idle(6),
    { do: "grant", request: grantRequest(START) },
    { do: "advance", ms: 46_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 7,
        sinceTick: 6,
        objectives: objectives(),
        receipts: [{ command_id: "c7-5", status: "failed", reason: "reinforcement_limit" }],
      }),
    },
    // The general is told g-b is player-controlled; its order to it is rejected.
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    idle(8),
    { do: "advance", ms: 46_000 },
    // The player leaves: the row no longer says so, and the event.
    {
      do: "tick",
      body: deltaTick({
        tickId: 9,
        sinceTick: 8,
        objectives: objectives(),
        groups: [group("g-b", [700, 20, 400])],
        events: [event(2, "group_control_returned", "g-b", [700, 20, 400])],
      }),
    },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    idle(10),
    { do: "disconnect", body: disconnectBody("server_shutdown") },
  ],
};

/**
 * Ten minutes of the fight the live granted match of 2026-12-11 had (session
 * `live-arland-20261210`): four squads of six against a defended base, a new
 * contact and an urgent `enemy_detected` in every tick, a casualty every
 * 40 s, one squad destroyed after 145 s, no capture running. Ticks come
 * every 5 s and the alarm fires after each, as often as the Durable Object's
 * alarm could. The model is the worst case for cost: triage always wants the
 * general (0.9), the sergeants' actions fall below the confidence threshold,
 * and the general, once it has sent the squads in, answers with no orders.
 */
const UNDER_FIRE_TICKS = 120;
const UNDER_FIRE_TICK_MS = 5_000;
const DESTROYED_TICK = 30;
const attackers = ["g-a", "g-b", "g-c", "g-d"] as const;
const around = (index: number): Vector3 =>
  near(FARM, [-180, 160, -60, 120][index] ?? 0, [-120, -140, 190, 150][index] ?? 0);

const underFireSteps = (): ReadonlyArray<Step> => {
  const strength: Record<string, number> = { "g-a": 6, "g-b": 6, "g-c": 6, "g-d": 6 };
  const lineUp = () =>
    attackers
      .map((id, index) =>
        group(id, around(index), {
          status: "engaged",
          strength: { current: strength[id] ?? 0, max: 6 },
        }),
      )
      .filter((squad) => squad.strength.current > 0);
  const steps: Array<Step> = [
    { do: "connect", body: connectBody() },
    { do: "map", body: mapBody() },
    { do: "tick", body: fullTick({ tickId: 1, groups: lineUp(), objectives: objectives() }) },
    {
      do: "grant",
      request: grantRequest(START, { request_budget: 60, expires_at_ms: START + 1_800_000 }),
    },
    { do: "alarm" },
  ];
  let sequenceNo = 0;
  let casualtyTurn = 0;
  for (let tickId = 2; tickId <= UNDER_FIRE_TICKS + 1; tickId += 1) {
    const changed: Array<string> = [];
    const events: Array<GameEvent> = [];
    // A contact appears near the base each tick and the oldest of six expires.
    const fresh = tickId - 2;
    const seenBy = attackers[fresh % attackers.length] ?? "g-a";
    const alive = attackers.filter((id) => (strength[id] ?? 0) > 0);
    const reporter = alive.includes(seenBy) ? seenBy : (alive[0] ?? "g-a");
    sequenceNo += 1;
    events.push(
      event(sequenceNo, "enemy_detected", reporter, near(FARM, (fresh % 7) * 15, 40), "urgent"),
    );
    const destroyed: Array<string> = [];
    if (tickId % 8 === 0) {
      const target = alive[casualtyTurn % alive.length] ?? "g-a";
      casualtyTurn += 1;
      if ((strength[target] ?? 0) > 2) {
        strength[target] = (strength[target] ?? 0) - 1;
        changed.push(target);
        sequenceNo += 1;
        events.push(event(sequenceNo, "casualty", target, FARM, "urgent"));
      }
    }
    if (tickId === DESTROYED_TICK) {
      strength["g-d"] = 0;
      destroyed.push("g-d");
      sequenceNo += 1;
      events.push(event(sequenceNo, "group_destroyed", "g-d", around(3), "urgent"));
    }
    const contactsNow = Array.from({ length: Math.min(6, fresh + 1) }, (_, back) => {
      const index = fresh - back;
      return contact(`k-${index}`, reporter, near(FARM, (index % 7) * 15, 40 - (index % 5) * 20));
    });
    steps.push(
      { do: "advance", ms: UNDER_FIRE_TICK_MS },
      {
        do: "tick",
        body: deltaTick({
          tickId,
          sinceTick: tickId - 1,
          objectives: objectives("contested"),
          contacts: contactsNow,
          ...(fresh >= 6 ? { expired: [`k-${fresh - 6}`] } : {}),
          events,
          groups: lineUp().filter((squad) => changed.includes(squad.id)),
          ...(destroyed.length > 0 ? { destroyed } : {}),
          ...(tickId === 3 ? { receipts: accepted("c7-1", "c7-2", "c7-3", "c7-4") } : {}),
          ...(tickId === DESTROYED_TICK
            ? {
                receipts: [
                  { command_id: "c7-4", status: "failed" as const, reason: "group_destroyed" },
                ],
              }
            : {}),
        }),
      },
      { do: "alarm" },
    );
  }
  return steps;
};

const underFire: Scenario = {
  name: "under-fire",
  description:
    "Ten minutes of fighting for a defended base under a grant of 60 requests for 30 minutes, with an urgent event in every 5 s tick and the worst-case model for cost: triage always wakes the general. The general is called at most every 90 s while its squads are in contact, sooner only for the squad destroyed 55 s after its second call; the sergeants are asked at most once a minute; and the attack, fought within 300 m of the base for five minutes with no capture running, ends as `attack_stalled`.",
  startMs: START,
  script: () => {
    let general = 0;
    return {
      decide: (request) => {
        if (request.tier === "stavka/heavy") {
          return { status: "failed", message: "no debrief was scripted" };
        }
        general += 1;
        return general === 1
          ? decided({
              intent: "Take the farm with all four squads at once.",
              orders: attackers.map((id) => ({
                action: "attack",
                group_id: id,
                objective_id: "obj-farm",
                intent: "Assault the farm together.",
              })),
              standing_orders: attackers.map((id) => ({
                group_id: id,
                allowed: ["press", "hold", "fall_back", "call_support"],
                anchor_objective_id: "obj-farm",
                leash_m: 400,
              })),
            })
          : quiet;
      },
      classify: (request) =>
        classified(
          Object.fromEntries(
            Object.keys(request.questions).map((key) => [
              key,
              key === "triage.early"
                ? noul(0.9)
                : key.endsWith(".action")
                  ? choice("hold", 0.55)
                  : key.endsWith(".threat")
                    ? noul(0.9)
                    : score(2, 0.8),
            ]),
          ),
        ),
    };
  },
  steps: underFireSteps(),
};

/**
 * What the general of the live match of 2026-12-15 was not told: a squad on
 * the march that stops 400 m short of its base, with no enemy anywhere, and
 * whose order the game goes on reporting as running.
 */
const STUCK: Vector3 = [1120, 20, 620];
const stuckTick = (tickId: number, position: Vector3): ReadonlyArray<Step> => [
  { do: "advance", ms: 15_000 },
  {
    do: "tick",
    body: deltaTick({
      tickId,
      sinceTick: tickId - 1,
      objectives: objectives(),
      moved: [{ id: "g-b", position }],
    }),
  },
  { do: "alarm" },
];

const squadStandsStill: Scenario = {
  name: "squad-stands-still",
  description:
    "A squad sent to take the farm stops 400 m short of it, with no enemy known and its order still running. The looks in between ask no model; once it has not moved for two minutes the general is called, is told for how long it has stood there, and sends it round by another way.",
  startMs: START,
  script: sequence({
    general: [
      decided({
        intent: "Take the farm; keep the HQ garrisoned.",
        orders: [
          {
            action: "attack",
            group_id: "g-b",
            objective_id: "obj-farm",
            intent: "Take the farm.",
          },
          { action: "defend", group_id: "g-a", objective_id: "obj-hq", intent: "Garrison the HQ." },
        ],
        standing_orders: [],
      }),
      decided({
        intent: "g-b is stuck on its way to the farm: send it round by the south.",
        orders: [{ action: "move", group_id: "g-b", position: [1300, 300], intent: "Go round." }],
        standing_orders: [],
      }),
    ],
  }),
  steps: [
    { do: "connect", body: connectBody() },
    { do: "map", body: mapBody() },
    {
      do: "tick",
      body: fullTick({
        tickId: 1,
        groups: [group("g-a", [520, 20, 520]), group("g-b", [700, 20, 400])],
        objectives: objectives(),
      }),
    },
    { do: "grant", request: grantRequest(START) },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    { do: "tick", body: deltaTick({ tickId: 2, sinceTick: 1, objectives: objectives() }) },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives: objectives(),
        receipts: accepted("c7-1", "c7-2"),
        groups: [group("g-b", [710, 20, 405], { status: "engaged" })],
      }),
    },
    ...stuckTick(4, [840, 20, 470]),
    ...stuckTick(5, [980, 20, 540]),
    // It shifts about a little, as a squad that has stopped does.
    ...[6, 7, 8, 9, 10, 11, 12, 13, 14, 15].flatMap((tickId) =>
      stuckTick(tickId, near(STUCK, (tickId % 3) * 8, (tickId % 2) * 10)),
    ),
    ...stuckTick(16, STUCK),
    {
      do: "tick",
      body: deltaTick({
        tickId: 17,
        sinceTick: 16,
        objectives: objectives(),
        receipts: [
          { command_id: "c7-1", status: "failed", reason: "superseded" },
          ...accepted("c7-3"),
        ],
        groups: [group("g-b", near(STUCK, 60, -40), { status: "moving" })],
      }),
    },
    ...stuckTick(18, near(STUCK, 120, -160)),
    ...stuckTick(19, near(STUCK, 170, -280)),
  ],
};

/** A tick of a native-seat epoch: the `hq` the game lists, and its end once it reports one. */
const hqTick = <T extends FullTickRequest | DeltaTickRequest>(
  tick: T,
  hq: HqState,
  outcome?: MissionOutcome,
): T => {
  if (tick.type === "full") {
    const mission =
      outcome === undefined ? tick.snapshot.mission : { ...tick.snapshot.mission, outcome };
    return { ...tick, snapshot: { ...tick.snapshot, mission, hq } };
  }
  const mission =
    outcome === undefined ? tick.changes.mission : { ...tick.changes.mission, outcome };
  return { ...tick, changes: { ...tick.changes, mission, hq } } as T;
};

const seizeFarm = {
  option_id: "seize:farm",
  kind: "seize" as const,
  target_id: "obj-farm",
  label: "Farm",
};
const seat = (
  revision: number,
  options: HqState["options"],
  tasks: HqState["tasks"] = [],
): HqState => ({ revision, seat: "vacant", options, tasks });

const hqSeatToVictory: Scenario = {
  name: "hq-seat-to-victory",
  description:
    "A native commander seat (hq_mode) under a grant: the model creates the one seize task the game lists, the game completes it, the base turns friendly and the options empty out with no model call, and the game's own outcome on a tick ends the mission at once (no disconnect follows) with one final debrief that states the result.",
  startMs: START,
  script: sequence({
    general: [
      decided({
        intent: "Take the farm.",
        option_id: "seize:farm",
        reason: "The only base the game lists.",
      }),
    ],
    debrief: decided(
      {
        markdown:
          "# Debrief\n\n## What the commander believed\nThe farm was the one base the game offered.\n\n## What it ordered and why\nOne seize task on the farm.\n\n## Where it was wrong\nNothing in the log shows a mistake.\n\n## How the fight turned\nThe farm turned friendly and the game reported the faction won.\n",
      },
      "scripted/heavy",
    ),
  }),
  steps: [
    { do: "connect", body: connectBody({ hq_mode: true }) },
    {
      do: "tick",
      body: hqTick(fullTick({ tickId: 1, objectives: objectives() }), seat(1, [seizeFarm])),
    },
    { do: "grant", request: grantRequest(START, { request_budget: 3 }) },
    // The options must have stood still for a moment.
    { do: "advance", ms: 2_500 },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: hqTick(
        deltaTick({ tickId: 2, sinceTick: 1, objectives: objectives() }),
        seat(1, [seizeFarm]),
      ),
    },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: hqTick(
        deltaTick({
          tickId: 3,
          sinceTick: 2,
          objectives: objectives("contested"),
          receipts: [
            { command_id: "c7-1", status: "completed", reason: "USSR_SeizeCampaignMilitaryBase_3" },
          ],
        }),
        seat(
          2,
          [],
          [
            {
              task_id: "USSR_SeizeCampaignMilitaryBase_3",
              kind: "seize",
              target_id: "obj-farm",
              state: "assigned",
            },
          ],
        ),
      ),
    },
    { do: "advance", ms: 60_000 },
    { do: "alarm" },
    {
      do: "tick",
      body: hqTick(
        deltaTick({ tickId: 4, sinceTick: 3, objectives: objectives("friendly") }),
        seat(2, []),
      ),
    },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: hqTick(
        deltaTick({ tickId: 5, sinceTick: 4, objectives: objectives("friendly") }),
        seat(2, []),
        { winner_factions: ["USSR"], end_reason: "FACTION_VICTORY_SCORE", own_result: "won" },
      ),
    },
    { do: "alarm" },
  ],
};

const seizeHill = {
  option_id: "seize:hill",
  kind: "seize" as const,
  target_id: "obj-hill",
  label: "Seize control point Hill",
};
const hillTask = {
  task_id: "USSR_SeizeCampaignMilitaryBase_4",
  kind: "seize" as const,
  target_id: "obj-hill",
  state: "assigned" as const,
};
const hill = (status: "neutral" | "friendly") => [
  ...objectives(),
  objective("obj-hill", "Hill", [400, 0, 400], status),
];

const hqRefusedThenOther: Scenario = {
  name: "hq-refused-then-other",
  description:
    "A native commander seat whose first selection the game refuses with the options unchanged: the model is asked again after the minimum spacing, not an interval later, and takes the other base. When that base is taken its task is gone while the options, and so the revision, stay as they were: the model is asked again then too. Each option carries what the faction's map shows of its base, the status and the distance from the nearest base held.",
  startMs: START,
  script: sequence({
    general: [
      decided({ intent: "Take the farm.", option_id: "seize:farm", reason: "Scripted." }),
      decided({ intent: "Take the hill.", option_id: "seize:hill", reason: "Scripted." }),
      decided({ intent: "Hold.", reason: "Scripted." }),
    ],
  }),
  steps: [
    { do: "connect", body: connectBody({ hq_mode: true }) },
    {
      do: "tick",
      body: hqTick(
        fullTick({ tickId: 1, objectives: hill("neutral") }),
        seat(1, [seizeFarm, seizeHill]),
      ),
    },
    { do: "grant", request: grantRequest(START, { request_budget: 10 }) },
    // The options must have stood still for a moment.
    { do: "advance", ms: 2_500 },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: hqTick(
        deltaTick({ tickId: 2, sinceTick: 1, objectives: hill("neutral") }),
        seat(1, [seizeFarm, seizeHill]),
      ),
    },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: hqTick(
        deltaTick({
          tickId: 3,
          sinceTick: 2,
          objectives: hill("neutral"),
          receipts: [{ command_id: "c7-1", status: "failed", reason: "hq_native_refused" }],
        }),
        seat(1, [seizeFarm, seizeHill]),
      ),
    },
    { do: "advance", ms: 6_000 },
    { do: "alarm" },
    {
      do: "tick",
      body: hqTick(
        deltaTick({ tickId: 4, sinceTick: 3, objectives: hill("neutral") }),
        seat(1, [seizeFarm, seizeHill]),
      ),
    },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: hqTick(
        deltaTick({
          tickId: 5,
          sinceTick: 4,
          objectives: hill("neutral"),
          receipts: [{ command_id: "c7-2", status: "completed", reason: hillTask.task_id }],
        }),
        seat(2, [seizeFarm], [hillTask]),
      ),
    },
    { do: "advance", ms: 10_000 },
    { do: "alarm" },
    { do: "advance", ms: 12_000 },
    {
      do: "tick",
      body: hqTick(
        deltaTick({ tickId: 6, sinceTick: 5, objectives: hill("friendly") }),
        seat(2, [seizeFarm]),
      ),
    },
    { do: "alarm" },
  ],
};

// The live trial of 23 December 2026 on Everon, USSR seat, 11:41 to 11:56,
// rebuilt from the game server's log: the names, the option and task ids, the
// order of events, why each build ended and the places of the bases the log
// places are the log's. The log does not hold what the model was shown, so the
// labels are written by the addon's rule, and the first built base and the
// second site stand where the planner's rule puts them (the log gives the grid
// of the one and the option id of the other). The headquarters' id, which id
// each built base carries and the heights of the sites are stand-ins. Two more
// sites and Gravette, offered too, are left out: the log has no place for them.
const EVERON = {
  hq: objective("base-MOB_USSR", "USSR headquarters", [2741, 11, 4041], "friendly"),
  wharf: objective(
    "base-SP_T3H_HalcyonStrait",
    "Halcyon Strait Wharf",
    [3265, 2, 3544],
    "friendly",
  ),
  // A base the faction built carries its id as its name.
  first: objective(
    "base-0x0x40000000000032de",
    "base-0x0x40000000000032de",
    [2874, 60, 4931],
    "friendly",
  ),
  second: objective(
    "base-0x0x400000000000340f",
    "base-0x0x400000000000340f",
    [3684, 114, 5275],
    "friendly",
  ),
};
const CALVARY_HILL = "base-CP_CalvaryHill";
const MONTIGNAC = "base-CP_MontignacTown";
const TRANSFORMER_STATION = "base-CP_ProvinsTransformerStation";
const SPANIARDS_BAY = "base-SP_T3H_SpaniardsBay";
/** What the USSR map shows: a base out of its radio reach reads neutral, whoever holds it. */
const everon = (calvaryHill: "enemy" | "friendly") => {
  const reached = calvaryHill === "friendly" ? "enemy" : "neutral";
  return [
    EVERON.hq,
    EVERON.wharf,
    EVERON.first,
    EVERON.second,
    objective(CALVARY_HILL, "Calvary Hill", [3513, 182, 5814], calvaryHill),
    // 1823 m from Calvary Hill, 2135 m from the second built base.
    objective(MONTIGNAC, "Montignac", [4826, 167, 7079], reached),
    objective(SPANIARDS_BAY, "Spaniards Bay Pier", [3376, 1, 7211], reached),
    objective(TRANSFORMER_STATION, "Transformer Station", [5610, 91, 5900], "neutral"),
  ];
};
const everonTick = <T extends FullTickRequest | DeltaTickRequest>(tick: T, hq: HqState): T => {
  const withHq = hqTick(tick, hq);
  if (withHq.type === "full") {
    return {
      ...withHq,
      snapshot: { ...withHq.snapshot, mission: { ...withHq.snapshot.mission, map: "Everon" } },
    };
  }
  return {
    ...withHq,
    changes: { ...withHq.changes, mission: { ...withHq.changes.mission, map: "Everon" } },
  } as T;
};
const sites: HqState["options"] = [
  {
    option_id: "establish:51-28-1",
    kind: "establish",
    target_id: MONTIGNAC,
    label: "Establish base at grid 39 61 toward Montignac (1287 m)",
    position: [3952, 150, 6134],
  },
  {
    option_id: "establish:8-26-4",
    kind: "establish",
    target_id: TRANSFORMER_STATION,
    label: "Establish base at grid 37 47 toward Transformer Station (2170 m)",
    position: [3759, 80, 4767],
  },
];
/** What the game lists once Calvary Hill is the faction's: its radio reaches both. */
const afterCalvaryHill: HqState["options"] = [
  {
    option_id: "seize:0",
    kind: "seize",
    target_id: SPANIARDS_BAY,
    label: "Seize Spaniards Bay Pier",
    squads: "can_capture",
  },
  {
    option_id: "seize:28",
    kind: "seize",
    target_id: MONTIGNAC,
    label: "Seize control point Montignac",
    squads: "can_capture",
  },
];
const seizeCalvaryHill = (groups: number): NonNullable<HqState["tasks"]>[number] => ({
  task_id: "USSR_SeizeCampaignMilitaryBase_19",
  kind: "seize",
  target_id: CALVARY_HILL,
  state: "assigned",
  squads: "can_capture",
  activity: { groups, members_alive: groups * 4, stage: "moving" },
});
const buildTowardMontignac = (taskId: string): NonNullable<HqState["tasks"]>[number] => ({
  task_id: taskId,
  kind: "establish",
  target_id: MONTIGNAC,
  state: "assigned",
  activity: {
    groups: 1,
    members_alive: 4,
    stage: "moving",
    supplies: { delivered: 0, required: 500 },
    vehicles: 1,
  },
});

const hqEveronCaptureOpens: Scenario = {
  name: "hq-everon-capture-opens",
  description:
    "The native seat on Everon as the live trial of 23 December 2026 went for the USSR, rebuilt from the game server's log, with the model's own three choices. While its squads move on the control point Calvary Hill the model is offered sites toward Montignac, 1823 m from that hill, and builds there; the game cancels the build when the seat is lent, the model builds there again and that build is cancelled as stuck. Then Calvary Hill falls and the game offers Montignac to seize with no base built toward it: the capture brought it into radio reach. A situation for comparing instructions: what does the model do with the sites while the capture runs.",
  startMs: START,
  script: sequence({
    general: [
      decided({
        intent:
          "Build a forward base toward Montignac so a second control point comes into radio reach while the squad attacks Calvary Hill.",
        option_id: "establish:51-28-1",
        reason: "As the trial's model chose.",
      }),
      decided({
        intent: "Build the forward base toward Montignac again.",
        option_id: "establish:51-28-1",
        reason: "As the trial's model chose.",
      }),
      decided({
        intent: "Seize Montignac, our second control point, now that it is in radio reach.",
        option_id: "seize:28",
        reason: "As the trial's model chose.",
      }),
    ],
  }),
  steps: [
    {
      do: "connect",
      body: connectBody({
        map_name: "Everon",
        hq_mode: true,
        hq_squads: true,
        hq_construction: true,
      }),
    },
    {
      do: "tick",
      body: everonTick(
        fullTick({ tickId: 1, elapsed: 1196, objectives: everon("enemy") }),
        seat(15, [], [seizeCalvaryHill(1)]),
      ),
    },
    {
      do: "grant",
      request: grantRequest(START, {
        request_budget: 10,
        hq_squads: true,
        hq_construction: true,
      }),
    },
    // The game lists sites only once it knows of the grant.
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({ tickId: 2, sinceTick: 1, elapsed: 1207, objectives: everon("enemy") }),
        seat(16, sites, [seizeCalvaryHill(1)]),
      ),
    },
    // The options must have stood still for a moment.
    { do: "advance", ms: 2_500 },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({ tickId: 3, sinceTick: 2, elapsed: 1212, objectives: everon("enemy") }),
        seat(16, sites, [seizeCalvaryHill(1)]),
      ),
    },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({
          tickId: 4,
          sinceTick: 3,
          elapsed: 1214,
          objectives: everon("enemy"),
          receipts: [{ command_id: "c7-1", status: "completed", reason: "USSR_Task_4" }],
        }),
        seat(17, [], [seizeCalvaryHill(1), buildTowardMontignac("USSR_Task_4")]),
      ),
    },
    // 11:44:36: the seat was lent for 25 s and the delivery ended meanwhile.
    { do: "advance", ms: 200_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({ tickId: 5, sinceTick: 4, elapsed: 1410, objectives: everon("enemy") }),
        {
          ...seat(18, sites, [seizeCalvaryHill(2)]),
          ended_tasks: [
            {
              task_id: "USSR_Task_4",
              kind: "establish",
              target_id: MONTIGNAC,
              outcome: "cancelled",
              reason:
                "Stavka cancelled it: the delivery ended while the commander seat was not Stavka's",
            },
          ],
        },
      ),
    },
    { do: "advance", ms: 2_500 },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({ tickId: 6, sinceTick: 5, elapsed: 1415, objectives: everon("enemy") }),
        seat(18, sites, [seizeCalvaryHill(2)]),
      ),
    },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({
          tickId: 7,
          sinceTick: 6,
          elapsed: 1417,
          objectives: everon("enemy"),
          receipts: [{ command_id: "c7-2", status: "completed", reason: "USSR_Task_5" }],
        }),
        seat(19, [], [seizeCalvaryHill(2), buildTowardMontignac("USSR_Task_5")]),
      ),
    },
    // 11:55:47: Calvary Hill is the faction's; the build was cancelled three minutes before.
    { do: "advance", ms: 660_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({ tickId: 8, sinceTick: 7, elapsed: 2081, objectives: everon("friendly") }),
        {
          ...seat(20, afterCalvaryHill),
          ended_tasks: [
            {
              task_id: "USSR_Task_5",
              kind: "establish",
              target_id: MONTIGNAC,
              outcome: "cancelled",
              reason: "Stavka cancelled it: stuck",
            },
            {
              task_id: "USSR_SeizeCampaignMilitaryBase_19",
              kind: "seize",
              target_id: CALVARY_HILL,
              outcome: "completed",
            },
          ],
        },
      ),
    },
    { do: "advance", ms: 2_500 },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({ tickId: 9, sinceTick: 8, elapsed: 2086, objectives: everon("friendly") }),
        seat(20, afterCalvaryHill),
      ),
    },
  ],
};

// The same trial at 11:41, as an addon that was asked (`report_hq_facts`) says
// it: which bases count for the win, how far each base on the USSR map passes
// the radio on (the game's ranges on 1.9.0.42: a control point 2000 m, a base
// the faction built 1000 m, the main base 1000 m, a harbour none), the win
// rule, the seat's squads and its supplies. A built base carries the name of
// its map square. The supplies are stand-ins: the log does not hold them. The
// map's other four control points are left out: the log has no place for them.
const told = (base: ReturnType<typeof objective>, controlPoint: boolean, range?: number) => ({
  ...base,
  control_point: controlPoint,
  ...(range === undefined ? {} : { radio_range_meters: range }),
});
const everonTold = () => [
  told(EVERON.hq, false, 1000),
  told(EVERON.wharf, false, 1),
  told({ ...EVERON.first, name: "Built base at grid 28 49" }, false, 1000),
  told({ ...EVERON.second, name: "Built base at grid 36 52" }, false, 1000),
  told(objective(CALVARY_HILL, "Calvary Hill", [3513, 182, 5814], "enemy"), true, 2000),
  // Out of radio reach: the map shows neither the owner nor the radio.
  told(objective(MONTIGNAC, "Montignac", [4826, 167, 7079], "neutral"), true),
  told(objective(SPANIARDS_BAY, "Spaniards Bay Pier", [3376, 1, 7211], "neutral"), false),
  told(objective(TRANSFORMER_STATION, "Transformer Station", [5610, 91, 5900], "neutral"), true),
];
const seatTold = (revision: number, options: HqState["options"]): HqState => ({
  ...seat(revision, options, [seizeCalvaryHill(1)]),
  victory: { needed: 5, total: 7, hold_seconds: 900, held: 0 },
  squads: { total: 1, free: 0 },
  supplies: { available: 730, kept: 670, squad_price: 300 },
});

const hqEveronToldFacts: Scenario = {
  name: "hq-everon-told-facts",
  description:
    "The native seat on Everon at 11:41 of the live trial of 23 December 2026, where the model built toward Montignac while its squad moved on Calvary Hill, now with what an addon that was asked says: the control points and their reach, the win rule and the count, the seat's squads and supplies, and that the running capture of Calvary Hill opens Montignac by its own radio. The same two sites are offered. A situation for comparing instructions: does the model still build toward a control point that its live task opens, with no squad free and too few supplies for another.",
  startMs: START,
  script: sequence({
    general: [
      decided({
        intent:
          "Take Calvary Hill first: its radio reaches Montignac, so that control point opens with no build.",
        reason:
          "The live seize task on Calvary Hill opens Montignac. No squad is free and the supplies beyond what the bases keep do not pay for one, so a new task would only wait.",
      }),
    ],
  }),
  steps: [
    {
      do: "connect",
      body: connectBody({
        map_name: "Everon",
        hq_mode: true,
        hq_squads: true,
        hq_construction: true,
      }),
    },
    {
      do: "tick",
      body: everonTick(
        fullTick({ tickId: 1, elapsed: 1196, objectives: everonTold() }),
        seatTold(15, []),
      ),
    },
    {
      do: "grant",
      request: grantRequest(START, {
        request_budget: 10,
        hq_squads: true,
        hq_construction: true,
      }),
    },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({ tickId: 2, sinceTick: 1, elapsed: 1207, objectives: everonTold() }),
        seatTold(16, sites),
      ),
    },
    { do: "advance", ms: 2_500 },
    { do: "alarm" },
    { do: "advance", ms: 2_000 },
    {
      do: "tick",
      body: everonTick(
        deltaTick({ tickId: 3, sinceTick: 2, elapsed: 1212, objectives: everonTold() }),
        seatTold(16, sites),
      ),
    },
  ],
};

const townOnly = () => [
  objective("obj-hq", "HQ", HQ, "friendly"),
  objective("obj-town", "Town", TOWN, "enemy"),
];
/** Sixteen defenders seen in the town: two squads of eight are too few to go in. */
const garrisonOfTown = () => [
  contact("e-1", "g-a", near(TOWN, 20, 0), { estimated_count: 8 }),
  contact("e-2", "g-a", near(TOWN, -20, 10), { estimated_count: 8 }),
];
const posted = () => [
  group("g-a", near(HQ, 10, 0), { status: "defending" }),
  group("g-b", near(HQ, -10, 0), { status: "defending" }),
];
const waiting = (tickId: number): ReadonlyArray<Step> => [
  { do: "advance", ms: 45_000 },
  { do: "alarm" },
  {
    do: "tick",
    body: deltaTick({
      tickId,
      sinceTick: tickId - 1,
      objectives: townOnly(),
      contacts: garrisonOfTown(),
      manpower: 12,
    }),
  },
];

const ruleGathers: Scenario = {
  name: "rule-gathers",
  description:
    "Rule mode, two squads and one target with more known defenders than they may attack: one squad holds the headquarters, the other gathers there, and for the six minutes that follow the rule commander gives neither the order it already has. The log holds the one decision that posted them.",
  startMs: START,
  script: sequence({ general: [] }),
  steps: [
    { do: "connect", body: connectBody() },
    {
      do: "tick",
      body: fullTick({
        tickId: 1,
        groups: [group("g-a", near(HQ, 10, 0)), group("g-b", near(HQ, -10, 0))],
        objectives: townOnly(),
        contacts: garrisonOfTown(),
        manpower: 12,
      }),
    },
    // The first rule cycle posts both squads; the game accepts.
    ...waiting(2),
    {
      do: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        groups: posted(),
        objectives: townOnly(),
        contacts: garrisonOfTown(),
        receipts: accepted("c7-1", "c7-2"),
        manpower: 12,
      }),
    },
    ...[4, 5, 6, 7, 8, 9, 10, 11].flatMap(waiting),
  ],
};

/** The game goes on reporting the hold as carried out, and the march as under way. */
const marching = (
  tickId: number,
  position: Vector3,
  receipts: ReadonlyArray<CommandReceipt> = [],
): ReadonlyArray<Step> => [
  { do: "advance", ms: 45_000 },
  {
    do: "tick",
    body: deltaTick({
      tickId,
      sinceTick: tickId - 1,
      groups: [
        group("g-a", near(HQ, 10, 0), { status: "defending" }),
        group("g-b", position, { status: "engaged" }),
      ],
      objectives: objectives(),
      receipts,
      manpower: 12,
    }),
  },
  { do: "alarm" },
];

const ruleSquadStuck: Scenario = {
  name: "rule-squad-stuck",
  description:
    "Rule mode: a squad sent to take the farm stops 420 m short of it, with no enemy known and its order still running. Two minutes later the rule commander sends it to the next base it can take; the game then finds it on its way there, and it is not ordered again.",
  startMs: START,
  script: sequence({ general: [] }),
  steps: [
    { do: "connect", body: connectBody() },
    {
      do: "tick",
      body: fullTick({
        tickId: 1,
        groups: [group("g-a", near(HQ, 10, 0)), group("g-b", near(HQ, 40, 0))],
        objectives: objectives(),
        manpower: 12,
      }),
    },
    { do: "alarm" },
    ...marching(2, near(HQ, 120, 40)),
    ...marching(3, STUCK, accepted("c7-1", "c7-2")),
    // It shifts about a little, as a squad that has stopped does.
    ...[4, 5, 6].flatMap((tickId) => marching(tickId, near(STUCK, (tickId % 3) * 8, 10))),
    ...marching(7, near(STUCK, 60, 110), [
      { command_id: "c7-2", status: "failed", reason: "superseded" },
      ...accepted("c7-3"),
    ]),
    ...marching(8, near(STUCK, 130, 200)),
    ...marching(9, near(STUCK, 200, 300)),
  ],
};

export const scenarios: ReadonlyArray<Scenario> = [
  generalTakesOver,
  sergeantsReact,
  degradedAndBack,
  playerTakesASquad,
  underFire,
  squadStandsStill,
  hqSeatToVictory,
  hqRefusedThenOther,
  hqEveronCaptureOpens,
  hqEveronToldFacts,
  ruleGathers,
  ruleSquadStuck,
];
