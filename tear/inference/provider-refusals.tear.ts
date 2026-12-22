// Pass 1. What the owner sees when a provider refuses (`services/inference/README.md`
// "Refusals by place", "Observed provider state"; `packages/inference-api/README.md`
// "Decisions"): the Commander classifies on Jev or decides on Claude, and the
// provider answers or refuses in one of the ways the documents name.
//
// - outcome-named: the result and the Models page's provider line say what
//   the provider did: a rejected key, a limit, a refused region or location,
//   or a failure.
// - no-credential: no text of a result or of the Models page holds a key the
//   provider quoted.
// - last-answer-kept: the page says when a provider last answered, also after
//   it refused.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

/** A key in the shape Anthropic gives them; made up. */
const KEY = "sk-ant-api03-tearTearTearTearTearTear0123456789";

const gateway = (code: number, said: string) => ({
  json: { errors: [{ code, message: `AiGatewayError: ${code}: ${said}` }] },
});

/** How a provider answers, and what the documents call it: `[status, failure, provider line]`. */
const ANSWERS = {
  answers: { said: { status: 200, wellFormed: true }, named: ["ok", null, "ok"] },
  "key rejected": {
    said: { status: 401, ...gateway(2009, `invalid x-api-key: ${KEY}`) },
    named: ["unauthenticated", null, "unauthenticated"],
  },
  "no credits": {
    said: { status: 402, ...gateway(2021, "Insufficient credits") },
    named: ["limited", null, "limited"],
  },
  "region refused": {
    said: { status: 451, ...gateway(7003, "The model is not available in your region") },
    named: ["failed", "region_refused", "region_refused"],
  },
  "location refused": {
    said: { status: 403, ...gateway(2054, `Forbidden for Bearer ${KEY}`) },
    named: ["failed", "location_refused", "region_refused"],
  },
  broken: {
    said: { status: 500, ...gateway(2001, "The provider failed") },
    named: ["failed", null, "failed"],
  },
} as const;
type Kind = keyof typeof ANSWERS;
const KINDS = Object.keys(ANSWERS) as ReadonlyArray<Kind>;

type Provider = "typesafe" | "anthropic";
type Act =
  | { readonly op: "call"; readonly provider: Provider; readonly kind: Kind }
  /** The owner opens the Models page. */
  | { readonly op: "look" };

interface State {
  sent: number;
  act: Act | null;
  /** Per provider asked in this trial, the last answer and whether it ever answered. */
  asked: Partial<Record<Provider, { last: Kind; answered: boolean }>>;
}

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-provider-refusals",
  maxSteps: 8,
  hosts: { inference },
  state: () => ({ sent: 0, act: null, asked: {} }),
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "call",
      g.object({
        op: "call" as const,
        provider: g.element(["typesafe", "anthropic"] as const),
        kind: g.element(KINDS),
      }) as never,
      2,
    ),
    generated<Act>("look", g.object({ op: "look" as const }) as never),
  ],
  act(w, action) {
    w.state.act = action;
    if (action.op === "look") {
      w.hosts.inference.send({ as: "operator", method: "GET", path: "/models/tiers" });
      return;
    }
    w.state.sent += 1;
    const id = `{trial}-refusal-${w.state.sent}`;
    const jev = action.provider === "typesafe";
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: jev ? "/v1/classify" : "/v1/decide",
      marker: id,
      upstream: [{ contains: id, answer: ANSWERS[action.kind].said }],
      body: jev
        ? {
            request_id: id,
            tier: "stavka/sergeant",
            state: { marker: id },
            questions: { clear: { type: "noul", text: "Is the objective clear?" } },
            deadline_ms: 5000,
          }
        : {
            request_id: id,
            tier: "stavka/heavy",
            instructions: "Answer with an object whose `ok` is true.",
            input: { marker: id },
            output_schema: {
              type: "object",
              properties: { ok: { type: "boolean" } },
              required: ["ok"],
            },
            deadline_ms: 5000,
          },
    } satisfies Call);
  },
  reply(w, _sent, raw) {
    const act = w.state.act as Act;
    const reply = raw as Reply;
    expect(JSON.stringify(reply.body).includes(KEY), "no-credential").toEqual(false);
    if (act.op === "call") {
      const { status, failure } = reply.body as { status: string; failure?: string };
      expect([status, failure ?? null], "outcome-named").toEqual(
        ANSWERS[act.kind].named.slice(0, 2),
      );
      const before = w.state.asked[act.provider]?.answered ?? false;
      w.state.asked[act.provider] = { last: act.kind, answered: before || act.kind === "answers" };
      return;
    }
    expect(reply.status, "page-answers").toEqual(200);
  },
  check(w) {
    const { providers, answered } = w.snapshots.inference;
    const asked = Object.entries(w.state.asked);
    expect(providers, "outcome-named").toEqual(
      Object.fromEntries(asked.map(([provider, { last }]) => [provider, ANSWERS[last].named[2]])),
    );
    for (const [provider, seen] of asked) {
      if (seen.answered) expect(answered.includes(provider), "last-answer-kept").toEqual(true);
    }
  },
});
