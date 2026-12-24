// Pass 1. As shipped, a decision of the general carries the prompt cache's
// marker when its model has a price for cached tokens
// (`services/inference/README.md`, "Prompt cache"), and the owner's probe of a
// model is sent as such a decision. So the probe is how the owner sees, before
// a match, whether the marker is taken. Here the provider refuses a request by
// what it carries: only one with the marker, every one, or none.
//
// - a-probe-shows-whether-the-marker-is-taken: the probe of Opus 5.6, which
//   has that price, is `failed` with the provider's words when the marker is
//   refused; the probe of Sonnet 5.5, which has none, carries no marker and is
//   `ok` then.
// - a-probe-is-one-request: the provider gets one request for it, whatever it
//   answers.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, calledAs, inferenceHost, type Reply } from "../support/inference.ts";

const OPUS = "anthropic/claude-opus-5.6";
const SONNET = "anthropic/claude-sonnet-5.5";
const MODELS = [OPUS, SONNET] as const;
const MARKER = '"cache_control"';
const REFUSED = ["the marker", "everything", "nothing"] as const;

interface Act {
  readonly op: "probe";
  readonly model: (typeof MODELS)[number];
  readonly refused: (typeof REFUSED)[number];
}

/** Anthropic's answer to a field it does not take. */
const WORDS = "system.0.cache_control: Extra inputs are not permitted";
const refusal = {
  status: 400,
  json: { type: "error", error: { type: "invalid_request_error", message: WORDS } },
};
const taken = { status: 200, wellFormed: true as const };

const isRefused = (act: Act): boolean =>
  act.refused === "everything" || (act.refused === "the marker" && act.model === OPUS);

const inference = inferenceHost();

export default test<Act, { act: Act | null }, { inference: typeof inference }>({
  id: "inference-prompt-cache-probe",
  maxSteps: 8,
  hosts: { inference },
  state: () => ({ act: null }),
  choices(): Choice<Act>[] {
    return [
      generated<Act>(
        "probe",
        g.object({
          op: "probe" as const,
          model: g.element(MODELS),
          refused: g.element(REFUSED),
        }) as never,
      ),
    ];
  },
  act(w, action) {
    w.state.act = action;
    // A probe carries no text of a trial, so its answers are for the model. The
    // first entry a request matches answers it; one it did not use goes when
    // the probe has been answered.
    const model = calledAs(action.model);
    w.hosts.inference.send({
      as: "operator",
      method: "POST",
      path: "/models/probe",
      upstream:
        action.refused === "nothing"
          ? [{ model, answer: taken }]
          : action.refused === "everything"
            ? [{ model, times: 2, answer: refusal }]
            : [
                { model, lacks: MARKER, answer: taken },
                { model, times: 2, answer: refusal },
              ],
      body: { operation: "decide", model: action.model },
    } satisfies Call);
  },
  reply(w, _sent, raw) {
    const act = w.state.act as Act;
    const reply = raw as Reply;
    const probe = reply.body as { status: string; message?: string };
    const refused = isRefused(act);
    expect(
      { status: probe.status, words: (probe.message ?? "").includes(WORDS) },
      "a-probe-shows-whether-the-marker-is-taken",
    ).toEqual({ status: refused ? "failed" : "ok", words: refused });
    expect(reply.upstream.length, "a-probe-is-one-request").toEqual(1);
  },
});
