# @stavka/inference

The private inference service (`PRODUCT.md` section 4), deployed as the Worker
`stavka-inference-v2`. It implements `InferenceApi` from
`@stavka/inference-api` and nothing else: two model operations, probes, the
tier mapping and usage.

Commander and the app call it over their `INFERENCE` service binding with a
client derived from the contract:

```ts
const client = yield * HttpApiClient.make(InferenceApi, { baseUrl: "https://inference.internal" });
const result = yield * client.inference.classify({ payload });
```

with `FetchHttpClient.Fetch` set to the binding's `fetch`. The host in the URL
is never resolved; `tests/http.test.ts` does the same against the handler.

## Shape

| Module                      | Role                                                                            |
| --------------------------- | ------------------------------------------------------------------------------- |
| `src/index.ts`              | Worker entry. Forwards every request to the one `InferenceStore` instance       |
| `src/durable-object.ts`     | `InferenceStore`: builds the layers from `env` and serves the `HttpApi` handler |
| `src/http.ts`               | `HttpApiBuilder` group for `InferenceApi`, on `HttpRouter.toWebHandler`         |
| `src/inference-service.ts`  | The execution rules: idempotency, tier resolution, cap, deadline, repair, usage |
| `src/model-backend.ts`      | `ModelBackend`: `classify` and `decide`, and the backend outcomes               |
| `src/workers-ai-backend.ts` | Layer over `env.AI.run` for Jev and Anthropic models                            |
| `src/replay-backend.ts`     | Layer that answers only from `ReplayCase` recordings                            |
| `src/scripted-backend.ts`   | Fake for unit tests                                                             |
| `src/*-repository.ts`       | All SQL: tier mapping, idempotency records, daily usage                         |
| `src/config.ts`             | Effect Config, with the proposed tiers and the price table                      |
| `src/service.ts`            | Library entry (`@stavka/inference/service`) for in-process use under Node       |

The service runs inside one SQLite-backed Durable Object so that the spend
check, the idempotency lookup and the stored result see the same data. Model
calls are I/O, so requests overlap inside it.

## Configuration

| Variable                      | Default             | Meaning                                                                              |
| ----------------------------- | ------------------- | ------------------------------------------------------------------------------------ |
| `AI_GATEWAY_ID`               | `default`           | AI Gateway every call is routed through                                              |
| `ANTHROPIC_KEY_IN_GATEWAY`    | `false`             | The operator's statement that the key is stored; reported as `anthropic_key_present` |
| `ANTHROPIC_STRUCTURED_OUTPUT` | `prompt`            | `output_config` also sends Anthropic's `output_config.format`                        |
| `DECIDE_MAX_OUTPUT_TOKENS`    | `4096`              | `max_tokens` of a decision                                                           |
| `IDEMPOTENCY_RETENTION_HOURS` | `24`                | How long a stored result answers a repeat                                            |
| `PROPOSED_TIERS`              | see `src/config.ts` | JSON `TierSettings` shown before the owner saves a mapping                           |
| `MODEL_PRICES`                | see `src/config.ts` | JSON `{ "<model>": { "input": usd, "output": usd } }` per million tokens             |

There is no secret. The Anthropic key lives in AI Gateway's key store
(Secrets Store, named `<gateway id>_anthropic_default`), is used by the
gateway, and never reaches this Worker, so it cannot be returned or logged.
The secret alone is not enough: the gateway also needs a provider entry for
it. Adding the key on the gateway's Provider Keys page creates both; a secret
made with `wrangler secrets-store` needs
`cf ai-gateway gateways providers create <gateway id> --provider-slug anthropic --alias default --default-config`
afterwards, and `cf ai-gateway gateways providers test <entry id> --gateway-id <gateway id>`
checks it.

Decide calls are started from the Durable Object's alarm, not from the request
that asked for them (`src/detached-calls.ts`). A call made inside a request
carries the country of whoever started the chain, and Anthropic's edge refused
every call whose chain started in Ukraine with 403 `Request not allowed`
(surfaced as `AiGatewayError: 2054`) while the key was valid. Started from the
alarm, the call carries the data centre's own location. Classify calls are
made directly.

## Models

| Tier               | Proposed model                | Price per million tokens (in / out) |
| ------------------ | ----------------------------- | ----------------------------------- |
| `stavka/sergeant`  | `typesafe/jev-1.13.0`         | $0.042 / $0                         |
| `stavka/commander` | `anthropic/claude-sonnet-5.5` | $2 / $10                            |
| `stavka/heavy`     | `anthropic/claude-opus-5.5`   | $4 / $20                            |

These are proposals. `GET /v1/tiers` shows them with `last_probe: null` and
`updated_at_ms: null`; until the owner saves a mapping with `PUT /v1/tiers`
every `classify` and `decide` answers `failed`.

- **Jev.** Cloudflare's catalog has `typesafe/jev` (1.13) and
  `typesafe/jev-1.14.0`; there is no `typesafe/jev-1.13.0` id. This service
  names the model `typesafe/jev-<version>`, calls `typesafe/jev` for 1.13.0 and
  the suffixed id otherwise, and fails the call unless the response reports
  `jev-<version>`. If Cloudflare moves `typesafe/jev` to another version, calls
  fail instead of following it.
- **Claude.** Cloudflare's ids (`anthropic/claude-sonnet-5.5`) carry no
  snapshot date and no pinning mechanism is documented. The id is saved and
  called exactly as written; ids ending in `latest` are refused.

## Decisions

- **Statuses.** Backend outcomes map one to one: rate limit or exhausted
  balance → `limited`; rejected or missing key → `unauthenticated`; deadline →
  `timeout`; unreadable or schema-invalid output → `invalid`; anything else →
  `failed`. An unmapped tier is `failed` without a call.
- **Deadline.** `deadline_ms` covers the whole request, including a repair.
  When it passes, the fiber is interrupted, which aborts the `AbortSignal`
  given to `env.AI.run`, and the result is `timeout`.
- **Repair.** A decision whose output is not valid JSON for `output_schema`
  (JSON Schema 2020-12, checked with `@cfworker/json-schema`) is retried once
  with the rejected reply and the validation errors, then `invalid`. Both
  attempts count as one call in usage and their tokens are summed. An
  `output_schema` that cannot be compiled is HTTP 400.
- **Idempotency.** Results are stored per operation and `request_id` for 24
  hours, whatever their status, and a repeat returns the stored result without
  a call. A concurrent repeat waits for the first. A `request_id` reused for a
  different request (by `requestHash`) is HTTP 400.
- **Spend cap.** Spend is tokens times the configured price, kept in
  nano-dollars per tier and UTC day. A call is refused with `limited`,
  `reason: "spend_cap"` and `reset_at_ms` at the next UTC midnight once the
  day's spend has reached the cap; a cap of 0 closes the tier. The check is
  before the call, so the day can end above the cap by the calls in flight.
- **Prices are required.** A model without a price cannot be saved to a tier.
- **Probes.** One minimal call with no repair: a `noul` question for classify,
  a `{"ok": true}` object for decide. Probes are not counted in usage, because
  a usage row needs a tier and `POST /v1/probe` has none.
- **No fall-through.** One backend layer is provided; a failure is returned.
- **Score answers.** Jev's `score` is a probability-weighted level and can be
  fractional. The contract's `score` is a level index, so it is rounded.
- **Empty 400s.** `HttpApi` answers an undecodable payload or query with an
  empty 400; the handler fills in the contract's `BAD_REQUEST` body.

## What only a live probe can settle

Nothing here has called a model. The request and response shapes follow
Cloudflare's documentation of 2026-12-10; these points are assumptions:

- `env.AI.run` returns the documented response object directly for
  third-party models, and reports `model: "jev-1.13.0"` for `typesafe/jev`.
- The `signal` option stops the upstream call. It is in
  `@cloudflare/workers-types` but not in the documentation.
- Errors are recognised by the gateway code in the thrown message
  (`AiGatewayError: 2018: …`), which is all the documentation gives. How a
  provider's own 429 or 401 reads through the binding is guessed from text.
- `output_config.format` is not documented for Anthropic models on this path;
  the default therefore asks for JSON in the system prompt.
- Whether Jev needs anything beyond Unified Billing, and its rate limits.
- Whether the gateway uses the stored Anthropic key or falls back to Unified
  Billing. Turn on the gateway's "Require provider credentials" setting so a
  missing key is `unauthenticated` instead of a silent fallback.

## Operator steps before the first probe

1. Create or pick the AI Gateway named by `AI_GATEWAY_ID`, with authentication
   on, and store the Anthropic key in its key store under the `default` alias.
2. Set `ANTHROPIC_KEY_IN_GATEWAY` to `true`.
3. Deploy, then save the tier mapping from the Models page.

## Checks

`pnpm verify` runs the unit tests and bundles the Worker with
`wrangler deploy --dry-run`. `pnpm eval -- --replay` runs `eval:replay`, which
sends the cases in `fixtures/replay` through the service over the replay
backend and requires each recorded result back.
