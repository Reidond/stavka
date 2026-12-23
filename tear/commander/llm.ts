// The model side of a Commander model: what arrives at the fake service `llm`
// (where Cloudflare would be behind the inference Worker's `AI` binding), the
// answers a test gives, and the three actions every grant model shares: the
// game ticks, the owner grants, the test answers a model call.
import { choice, type Choice, reply } from "@anomaly/tear/mbt";

import type { Call } from "../support/host.ts";
import { type Detail, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";

/** `general`: a decision of the general. `repair`: the one retry of a rejected answer. `heavy`: a debrief. */
export type Kind = "general" | "repair" | "heavy" | "other";

export type How = "valid" | "invalid" | "refused";

export interface OpenCall {
  readonly id: string;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: unknown;
}

/** Every model call seen so far, by its arrival number. */
export type Calls = Record<string, Kind>;

// The general looks every quarter second and every look is a call, also of a
// native seat whose options have just changed; the rule commander keeps its
// default 45 s and stays out of the way.
export const GENERAL_ALWAYS_CALLS = {
  GENERAL_INTERVAL_SECONDS: "0.1",
  GENERAL_MAX_SILENCE_SECONDS: "0.1",
  HQ_QUIET_SECONDS: "0",
} as const;

/** A provider's 200 for a Claude model that answered `text`. */
export const anthropic = (text: string) => ({
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  usage: { input_tokens: 10, output_tokens: 10 },
});

/** The provider's answer whose text is `value` as JSON. */
export const answered = (value: unknown) => reply.json(200, anthropic(JSON.stringify(value)));

/** The document a model call was given: the one user message of its first attempt. */
export const documentOf = (call: OpenCall): unknown => {
  const messages =
    (call.body as { inputs?: { messages?: { content?: unknown }[] } } | null)?.inputs?.messages ??
    [];
  const content = messages[0]?.content;
  return typeof content === "string" ? JSON.parse(content) : null;
};

/** A decision that orders one squad the game reported and one it never did. */
const DECISION = JSON.stringify({
  intent: "Take the airport.",
  orders: [
    {
      action: "attack",
      group_id: "g-alpha",
      objective_id: "base-AirportNorth",
      intent: "Take the airport with g-alpha.",
    },
    {
      action: "defend",
      group_id: "g-ghost",
      objective_id: "base-HQWest",
      intent: "Hold the headquarters with a squad that does not exist.",
    },
  ],
  standing_orders: [],
});
const DEBRIEF = JSON.stringify({ markdown: "# Debrief\n\nThe airport was attacked." });

const modelOf = (call: OpenCall): string => String(call.headers["cf-consn-model-id"] ?? "");

export const kindOf = (call: OpenCall): Kind => {
  const messages =
    (call.body as { inputs?: { messages?: { role?: string }[] } } | null)?.inputs?.messages ?? [];
  // A repair replays the rejected answer as an assistant message.
  if (messages.some((message) => message.role === "assistant")) return "repair";
  if (modelOf(call).includes("opus")) return "heavy";
  if (modelOf(call).includes("sonnet")) return "general";
  return "other";
};

const see = (calls: Calls, open: ReadonlyArray<OpenCall>): void => {
  for (const call of open) calls[String(sequence(call.id))] ??= kindOf(call);
};

/** The provider's answer to `call`: a usable one, one that is not JSON, or a rejected key. */
const answerTo = (call: OpenCall, how: How) =>
  how === "valid"
    ? reply.json(200, anthropic(modelOf(call).includes("opus") ? DEBRIEF : DECISION))
    : how === "invalid"
      ? reply.json(200, anthropic("Certainly! Here is my plan: attack."))
      : reply.json(401, { success: false, errors: [{ code: 2009, message: "Unauthorized" }] });

export type Answer = ReturnType<typeof answerTo>;

/** The actions every grant model has. */
export type Base =
  | { readonly op: "tick" }
  /** `short`: the grant expires 300 ms after it is given, before the next step. */
  | { readonly op: "grant"; readonly budget: number; readonly short: boolean }
  /** Unanswered, a model call is a slow provider. */
  | { readonly op: "answer"; readonly call: string; readonly how: How };

/** What the game and the owner did, and which model calls were seen. */
export interface Granted {
  game: Game;
  calls: Calls;
  /** The sum of the budgets of every grant given, and the step of the last one. */
  budgets: number;
  grantStep: number;
  /** The step of the round being built, and whether it answers model calls. */
  round: { step: number; answers: boolean };
}

export const newGranted = (): Granted => ({
  game: newGame(),
  calls: {},
  budgets: 0,
  grantStep: -1,
  round: { step: -1, answers: false },
});

interface World {
  readonly state: Granted;
  readonly step: number;
  readonly calls: ReadonlyArray<OpenCall>;
}

export const baseChoices = (
  w: World,
  options: {
    readonly hows: ReadonlyArray<How>;
    readonly short?: boolean;
    /** The budgets a grant may have; 1 and 2 unless given. */
    readonly budgets?: ReadonlyArray<number>;
  },
): Choice<Base>[] => {
  const out: Choice<Base>[] = [
    choice<Base>({ op: "tick" }, 3),
    ...(options.budgets ?? [1, 2]).map((budget) =>
      choice<Base>({ op: "grant", budget, short: options.short ?? false }, 2),
    ),
  ];
  for (const call of w.calls) {
    for (const how of options.hows) {
      out.push(choice<Base>({ op: "answer", call: call.id, how }, how === "valid" ? 3 : 1));
    }
  }
  return out;
};

/**
 * Tear cannot put a request to the app and an answer to a model call in one
 * round: the first action of a round decides which kind the round is, and an
 * action of the other kind does nothing. Returns whether this action may run.
 */
export const begin = (w: World, action: { readonly op: string }): boolean => {
  const { state } = w;
  see(state.calls, w.calls);
  const answers = action.op === "answer";
  if (state.round.step !== w.step) state.round = { step: w.step, answers };
  return state.round.answers === answers;
};

/** Runs one of the shared actions. */
export const drive = (
  w: World,
  action: Base,
  send: (call: Call) => void,
  answer: (callId: string, part: Answer) => void,
): void => {
  const { state } = w;
  switch (action.op) {
    case "tick":
      return send(tick(state.game, {}));
    case "grant":
      state.budgets += action.budget;
      state.grantStep = w.step;
      return send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: {
          mission_epoch: state.game.epoch,
          request_budget: action.budget,
          expires_in_ms: action.short ? 300 : 600_000,
        },
      });
    case "answer": {
      const open = w.calls.find((call) => call.id === action.call);
      if (open !== undefined) answer(action.call, answerTo(open, action.how));
    }
  }
};

/** Records what a reply tells the game: the tick it acknowledges and the calls open by now. */
export const heard = (
  w: World,
  call: Call,
  answer: { readonly status: number; readonly body: unknown },
) => {
  see(w.state.calls, w.calls);
  return acknowledged(w.state.game, call, answer);
};

/** Every call seen, the open ones included, as a list. */
export const numbered = (w: World) => {
  const all: Calls = { ...w.state.calls };
  see(all, w.calls);
  return Object.entries(all).map(([number, kind]) => ({ number: Number(number), kind }));
};

/** The highest arrival number seen. */
export const top = (calls: Readonly<Calls>): number =>
  Math.max(0, ...Object.keys(calls).map(Number));

export const isGrant = (call: Call): boolean =>
  call.as === "operator" && call.method === "PUT" && call.path.endsWith("/grant");

/** The grant the owner's view shows. */
export const grantShown = (detail: unknown): NonNullable<Detail["summary"]["grant"]> | null =>
  (detail as Detail | null)?.summary.grant ?? null;
