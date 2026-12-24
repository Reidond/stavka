// What the provider answers when a test scripts it beforehand
// (`as: "wait"` with `provider`, `support/host.ts`): for the sergeants, whose
// call is cancelled after 2 s, less than a step of a test can take.
import type { ScriptEntry } from "../support/stack.ts";

const claude = (decision: unknown) => ({
  status: 200,
  json: {
    content: [{ type: "text", text: JSON.stringify(decision) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 10 },
  },
});

/**
 * A sergeant that answers this late is still inside its 2 s, and its call is
 * open while the next step of a trial is sent. On a machine too slow for that
 * the answer comes between two steps, or the call is given up.
 */
export const LATE_MS = 1_200;

/** What a sergeant is offered beside the actions it may and can take now. */
export const KEEP_ORDER = "keep_order";

/**
 * Every sergeant that is offered `label` answers it, and any other keeps its order;
 * `news`: how sure it is that the general should know.
 */
export const sergeants = (
  label: string,
  confidence = 0.9,
  delayMs = 0,
  news = 0.1,
): ScriptEntry => {
  const answers: Record<string, unknown> = { "triage.early": { type: "noul", noul: news } };
  for (let index = 0; index < 6; index += 1) {
    answers[`g${index}.action`] = {
      type: "choice",
      choice: label,
      confidence,
      probabilities: {},
    };
    answers[`g${index}.threat`] = { type: "noul", noul: 0.2 };
    answers[`g${index}.urgency`] = { type: "score", score: 0, confidence: 0.9, probabilities: {} };
  }
  return {
    model: "typesafe/jev",
    times: 0,
    answer: {
      status: 200,
      json: { model: "jev-1.13.0", answers, usage: { input_tokens: 1, output_tokens: 0 } },
      otherwise: KEEP_ORDER,
      delayMs,
    },
  };
};

/** A decision that changes nothing. */
export const CARRY_ON = { intent: "Carry on.", orders: [], standing_orders: [] };

/** The general decides `first` once and then changes nothing; every sergeant answers `label`. */
export const script = (
  first: unknown,
  label: string,
  delayMs = 0,
  confidence = 0.9,
): ReadonlyArray<ScriptEntry> => [
  { model: "anthropic/claude-sonnet-5.5", times: 1, answer: claude(first) },
  { model: "anthropic/claude-sonnet-5.5", times: 0, answer: claude(CARRY_ON) },
  sergeants(label, confidence, delayMs),
];
