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

/** The general decides `first` once and then changes nothing; every sergeant answers `label`. */
export const script = (first: unknown, label: string): ReadonlyArray<ScriptEntry> => {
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
    { model: "anthropic/claude-sonnet-5.5", times: 1, answer: claude(first) },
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
