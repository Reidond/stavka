// Pass 1. What the owner sees when a provider refuses (`services/inference/README.md`
// "Refusals by place", "Observed provider state"; `packages/inference-api/README.md`
// "Decisions"): the Commander classifies on Jev or decides on Claude, and the
// provider answers or refuses in one of the ways the documents name.
//
// - outcome-named: the result and the Models page's provider line say what
//   the provider did: a rejected key, a limit, a refused region or location,
//   or a failure.
// - no-credential: no text of a result, of the Models page or of a Worker's log
//   holds a key the provider quoted, in whatever form it quoted it.
// - no-game-text-in-the-log: a Worker's log says how a call went and what it
//   used, and nothing of the situation it was about: the game's text can hold
//   the names of players.
// - last-answer-kept: the page says when a provider last answered, also after
//   it refused.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply, TRIAL } from "../support/inference.ts";

/** A key in the shape Anthropic gives them; made up. */
const KEY = "sk-ant-api03-tearTearTearTearTearTear0123456789";

/**
 * A credential without a shape of its own, and the ways a text can name it.
 * Each trial has its own: the page still shows what an earlier one left there.
 */
const SECRET = `Quoted0${TRIAL}Secret1xyz`;
const QUOTED = {
  "x-api-key": `x-api-key: ${KEY}`,
  bearer: `authorization: Bearer ${KEY}`,
  "bearer alone": `Bearer ${SECRET} was refused`,
  parameter: `token=${SECRET}`,
  field: `{"access_token":"${SECRET}"}`,
  "escaped field": `{\\"x-api-key\\":\\"${SECRET}\\"}`,
  "other scheme": `Authorization: Token ${SECRET}`,
  "no scheme": `Authorization: ${SECRET} rejected by upstream`,
  "service token": `CF-Access-Client-Secret: ${SECRET}`,
  password: `password=${SECRET}`,
  "in an address": `https://gateway:${SECRET}@example.test/v1`,
  "in a sentence": `the token ${SECRET} is invalid`,
  "sk with underscores": `sk_live_${SECRET}`,
  "web token": `session eyJhbGciOiJIUzI1NiJ9.eyJ${SECRET}.c2lnbmF0dXJl has expired`,
} as const;
type Quote = keyof typeof QUOTED;
/** What the game says of itself in the request. */
const SITUATION = `Grid 0512 ${TRIAL} is held`;
const QUOTES = Object.keys(QUOTED) as ReadonlyArray<Quote>;

/** The gateway's error; `{key}` in a text is where a provider quotes the credential. */
const gateway = (code: number, said: string) => (quote: Quote) => ({
  json: {
    errors: [
      { code, message: `AiGatewayError: ${code}: ${said.replace("{key}", () => QUOTED[quote])}` },
    ],
  },
});

/** How a provider answers, and what the documents call it: `[status, failure, provider line]`. */
const ANSWERS = {
  answers: { status: 200, said: () => ({ wellFormed: true as const }), named: ["ok", null, "ok"] },
  "key rejected": {
    status: 401,
    said: gateway(2009, "invalid credentials: {key}"),
    named: ["unauthenticated", null, "unauthenticated"],
  },
  "no credits": {
    status: 402,
    said: gateway(2021, "Insufficient credits"),
    named: ["limited", null, "limited"],
  },
  // 2049 has several causes, told apart by the text (Cloudflare's troubleshooting page).
  "balance empty": {
    status: 403,
    said: gateway(2049, "Insufficient balance; add money to your gateway or use BYOK"),
    named: ["limited", null, "limited"],
  },
  "no key and no billing": {
    status: 403,
    said: gateway(
      2049,
      "Unified billing is not enabled for this gateway. Provide your own API key (BYOK) or contact Cloudflare support.",
    ),
    named: ["unauthenticated", null, "unauthenticated"],
  },
  "region refused": {
    status: 451,
    said: gateway(7003, "The model is not available in your region"),
    named: ["failed", "region_refused", "region_refused"],
  },
  "location refused": {
    status: 403,
    said: gateway(2054, "Forbidden for {key}"),
    named: ["failed", "location_refused", "region_refused"],
  },
  broken: {
    status: 500,
    said: gateway(2001, "The provider failed on {key}"),
    named: ["failed", null, "failed"],
  },
} as const;
type Kind = keyof typeof ANSWERS;
/** Often one that quotes the credential. */
const KINDS: ReadonlyArray<Kind> = [
  ...(Object.keys(ANSWERS) as ReadonlyArray<Kind>),
  ...Array.from(
    { length: 3 },
    () => ["key rejected", "location refused", "broken"] as const,
  ).flat(),
];

type Provider = "typesafe" | "anthropic";
type Act =
  | {
      readonly op: "call";
      readonly provider: Provider;
      readonly kind: Kind;
      readonly quote: Quote;
    }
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
        quote: g.element(QUOTES),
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
    const { status, said } = ANSWERS[action.kind];
    const id = `{trial}-refusal-${w.state.sent}`;
    const jev = action.provider === "typesafe";
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: jev ? "/v1/classify" : "/v1/decide",
      marker: id,
      secrets: [KEY, SECRET, SITUATION],
      upstream: [{ contains: id, answer: { status, ...said(action.quote) } }],
      body: jev
        ? {
            request_id: id,
            tier: "stavka/sergeant",
            state: { marker: id, situation: SITUATION },
            questions: { clear: { type: "noul", text: "Is the objective clear?" } },
            deadline_ms: 5000,
          }
        : {
            request_id: id,
            tier: "stavka/heavy",
            instructions: "Answer with an object whose `ok` is true.",
            input: { marker: id, situation: SITUATION },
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
    const text = JSON.stringify(reply.body);
    expect(
      [KEY, SECRET].filter((secret) => text.includes(secret)),
      "no-credential",
    ).toEqual([]);
    const logged = reply.logged ?? [];
    expect(logged.includes(SITUATION), "no-game-text-in-the-log").toEqual(false);
    expect(logged, "no-credential").toEqual([]);
    if (act.op === "call") {
      const { status, failure, message } = reply.body as {
        status: string;
        failure?: string;
        message?: string;
      };
      expect([status, failure ?? null], "outcome-named").toEqual(
        ANSWERS[act.kind].named.slice(0, 2),
      );
      // What the owner has to do is in the gateway's own sentence.
      if (act.kind === "balance empty") {
        expect(message?.includes("add money to your gateway"), "outcome-named").toEqual(true);
      }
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
