// Pass 1. A sergeant may hold where its squad stands and may fall back
// (`PRODUCT.md` section 5.2): the default standing order allows both, and the
// leash (400 m from the objective of the squad's order) bounds where a press
// or a flank may lead, not whether the squad may stop or withdraw. The squad
// here was ordered by the general to take the airport and meets the enemy
// 500 m short of it, farther from the airport than the leash, and farther
// still from the headquarters it would fall back to. Its sergeant answers
// "hold" or "fall back" with confidence; the provider's answers are scripted,
// because a sergeant's call is cancelled after 2 s.
import { choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { FACTION } from "../support/stack.ts";
import { fullTick, type Group, OBJECTIVES, type Receipt } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";

type Label = "hold" | "fall_back";

type Act =
  /** The provider's answers for the whole trial: the first action of every trial. */
  | { readonly op: "script"; readonly label: Label }
  | { readonly op: "tick"; readonly contact: boolean }
  | { readonly op: "grant" }
  | { readonly op: "wait" };

interface State {
  game: Game;
  scripted: boolean;
  granted: boolean;
  /** Commands the game received and has not accepted yet. */
  unaccepted: string[];
}

const AIRPORT = OBJECTIVES[1].position;

/** One squad on its way to the airport, 500 m east of it, in a fight. */
const SQUAD: Group = {
  id: "g-alpha",
  faction: FACTION,
  template: "infantry_squad",
  position: [AIRPORT[0] + 500, AIRPORT[1], AIRPORT[2]],
  strength: { current: 6, max: 6 },
  behavior: "native",
  status: "engaged",
};

/** Three enemies 100 m from the squad, away from the airport. */
const ENEMIES = [0, 1, 2].map((index) => ({
  id: `e${index}`,
  reported_by: SQUAD.id,
  type: "infantry",
  estimated_count: 1,
  last_known_position: [
    SQUAD.position[0] + 80 + index * 4,
    SQUAD.position[1],
    SQUAD.position[2] - 60,
  ],
  confidence: "confirmed",
  age_seconds: 2,
}));

const claude = (decision: unknown) => ({
  status: 200,
  json: {
    content: [{ type: "text", text: JSON.stringify(decision) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 10 },
  },
});

/** The general orders the attack once and then changes nothing; every sergeant answers `label`. */
const script = (label: Label) => {
  const answers: Record<string, unknown> = { "triage.early": { type: "noul", noul: 0.1 } };
  for (let index = 0; index < 6; index += 1) {
    answers[`g${index}.action`] = {
      type: "choice",
      choice: label,
      confidence: 0.9,
      probabilities: {},
    };
    answers[`g${index}.threat`] = { type: "noul", noul: 0.2 };
    answers[`g${index}.urgency`] = { type: "score", score: 0, confidence: 0.9, probabilities: {} };
  }
  return [
    {
      model: "anthropic/claude-sonnet-5.5",
      times: 1,
      answer: claude({
        intent: "Take the airport.",
        orders: [
          {
            action: "attack",
            group_id: SQUAD.id,
            objective_id: "base-AirportNorth",
            intent: "Take the airport.",
          },
        ],
        standing_orders: [],
      }),
    },
    {
      model: "anthropic/claude-sonnet-5.5",
      times: 0,
      answer: claude({ intent: "Carry on.", orders: [], standing_orders: [] }),
    },
    {
      model: "typesafe/jev",
      times: 0,
      answer: {
        status: 200,
        json: { model: "jev-1.13.0", answers, usage: { input_tokens: 1, output_tokens: 0 } },
      },
    },
  ];
};

// A sergeant round with every tick; the other intervals are the defaults.
const ISSUE = "https://github.com/Reidond/stavka/issues/129";

/** The leash refuses a hold and a fall back: issue #129. */
const holds = (condition: boolean, name: string, what: string): void => {
  if (!condition) knownBug(`${name}: ${what}`, { issue: ISSUE });
};

const stack = stavkaHost({ SERGEANT_ROUND_SECONDS: "0" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-leash",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), scripted: false, granted: false, unaccepted: [] }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.scripted) {
      return [
        choice<Act>({ op: "script", label: "hold" }),
        choice<Act>({ op: "script", label: "fall_back" }),
      ];
    }
    const out: Choice<Act>[] = [
      choice<Act>({ op: "tick", contact: true }, 4),
      choice<Act>({ op: "tick", contact: false }, 1),
      choice<Act>({ op: "wait" }, 1),
    ];
    if (state.game.acked !== null && !state.granted) out.push(choice<Act>({ op: "grant" }, 4));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "script":
        state.scripted = true;
        return send({ as: "wait", ms: 0, provider: script(action.label) });
      case "wait":
        return send({ as: "wait", ms: 400 });
      case "grant":
        state.granted = true;
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: { mission_epoch: state.game.epoch, request_budget: 40, expires_in_ms: 600_000 },
        });
      case "tick": {
        const tickId = state.game.next;
        state.game.next += 1;
        const receipts: Receipt[] = state.unaccepted.map((id) => ({
          command_id: id,
          status: "accepted",
        }));
        state.unaccepted = [];
        const body = fullTick({ epoch: state.game.epoch, tickId, groups: [SQUAD], receipts });
        const snapshot = { ...body.snapshot, known_enemies: action.contact ? ENEMIES : [] };
        return send({ as: "game", call: "tick", body: { ...body, snapshot } });
      }
    }
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const answered = acknowledged(state.game, call, answer as { status: number; body: unknown });
    for (const command of answered?.commands ?? []) state.unaccepted.push(command.command_id);
    const detail = w.snapshots.stavka.detail as {
      readonly decisions?: ReadonlyArray<{ readonly id: string; readonly actor: string }>;
    } | null;
    for (const decision of detail?.decisions ?? []) {
      if (decision.actor !== "sergeant") continue;
      const refusal = /outside_leash: (hold|fall_back)/.exec(JSON.stringify(decision));
      holds(
        refusal === null,
        "sergeant-may-hold-and-fall-back",
        `${decision.id}: the sergeant chose ${refusal?.[1]} and the leash refused it`,
      );
    }
  },
});
