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
is never resolved.

## Shape

| Module                      | Role                                                                            |
| --------------------------- | ------------------------------------------------------------------------------- |
| `src/index.ts`              | Worker entry. Forwards every request to the one `InferenceStore` instance       |
| `src/durable-object.ts`     | `InferenceStore`: builds the layers from `env` and serves the `HttpApi` handler |
| `src/http.ts`               | `HttpApiBuilder` group for `InferenceApi`, on `HttpRouter.toWebHandler`         |
| `src/inference-service.ts`  | The execution rules: idempotency, tier resolution, cap, deadline, repair, usage |
| `src/model-backend.ts`      | `ModelBackend`: `classify` and `decide`, and the backend outcomes               |
| `src/workers-ai-backend.ts` | Layer over `env.AI.run` for Jev and Anthropic models                            |
| `src/anthropic-classify.ts` | Classify on an Anthropic model: the prompt, the token bound, reading the reply  |
| `src/replay-backend.ts`     | Layer that answers only from `ReplayCase` recordings                            |
| `src/detached-calls.ts`     | Starts every model call from the alarm, with a bounded wait                     |
| `src/*-repository.ts`       | All SQL: tier mapping, idempotency records, daily usage, provider observations  |
| `src/config.ts`             | Effect Config, with the proposed tiers and the price table                      |
| `src/service.ts`            | Library entry (`@stavka/inference/service`) for in-process use under Node       |

The service runs inside one SQLite-backed Durable Object so that the spend
check, the idempotency lookup and the stored result see the same data. Model
calls are I/O, so requests overlap inside it.

## Configuration

| Variable                      | Default             | Meaning                                                                                         |
| ----------------------------- | ------------------- | ----------------------------------------------------------------------------------------------- |
| `AI_GATEWAY_ID`               | `default`           | AI Gateway every call is routed through                                                         |
| `ANTHROPIC_KEY_IN_GATEWAY`    | `false`             | The operator's statement that the key is stored; shown only until a call has been made          |
| `ANTHROPIC_STRUCTURED_OUTPUT` | `prompt`            | `output_config` also sends Anthropic's `output_config.format`                                   |
| `DECIDE_MAX_OUTPUT_TOKENS`    | `8192`              | `max_tokens` of a decision, the model's thinking included                                       |
| `DECIDE_EFFORT`               | `medium`            | `output_config.effort` of a decision: `low`, `medium`, `high`, `xhigh` or `max`                 |
| `PROMPT_CACHE`                | `1h`                | `5m` or `1h`: the general's instructions are marked for Anthropic's prompt cache; `off`: not    |
| `CLASSIFY_THINKING`           | `disabled`          | Classify on Haiku: `disabled` sends `thinking: disabled`, `model` lets it think                 |
| `IDEMPOTENCY_RETENTION_HOURS` | `24`                | How long a stored result answers a repeat                                                       |
| `PROPOSED_TIERS`              | see `src/config.ts` | JSON `TierSettings` shown before the owner saves a mapping                                      |
| `MODEL_PRICES`                | see `src/config.ts` | JSON `{ "<model>": { "input": usd, "output": usd } }` per million tokens; cache prices optional |

There is no secret. The Anthropic key lives in AI Gateway's key store
(Secrets Store, named `<gateway id>_anthropic_default`), is used by the
gateway, and never reaches this Worker, so it cannot be returned or logged.
The secret alone is not enough: the gateway also needs a provider entry for
it. Adding the key on the gateway's Provider Keys page creates both; a secret
made with `cf secrets-store` needs
`cf ai-gateway gateways providers create <gateway id> --provider-slug anthropic --alias default --default-config`
afterwards, and `cf ai-gateway gateways providers test <entry id> --gateway-id <gateway id>`
checks it.

Every model call, Jev or Anthropic, classify, decide or probe, is started from
the Durable Object's alarm, not from the request that asked for it
(`src/detached-calls.ts`). A call made inside a request carries the country of
whoever started the chain, and Anthropic's edge refused every call whose chain
started in Ukraine with 403 `Request not allowed` (surfaced as
`AiGatewayError: 2054`) while the key was valid. Started from the alarm, the
call carries the data centre's own location. The backend has no other way to
call the binding (`AiBinding` has `runDetached` only), so a probe from the
Models page and the probes of a save take the same path.

Jev calls were made directly from the request until 2026-12-11, and TypeSafe
refused them with HTTP 451 for the operator in Ukraine. Started from the
alarm, the same call is served (measured 2026-12-11, below): the refusal was
of the caller's location, as Anthropic's was.

A call can only wait for that alarm, so the wait is bounded. While calls
wait, the alarm is set again after 250 ms, then after pauses that double up to
2 seconds; any alarm starts every waiting call; and a call still waiting after
half its deadline (at least 0.5 and at most 5 seconds) fails as `failed` with
`failure: "not_started"` and the message `the call was not started within <n>
ms: the service's timer was set <k> times and did not run, so nothing was sent
to the provider`. It is never started from the request instead, because that
call would carry the caller's location. A deadline can pass first, when it is
half a second or less or when the call is a repair: the result is then
`timeout`, and its message ends `before it was sent` or `before its repair was
sent`. Both are counted in storage and reported as
`detached_calls.not_started` by `GET /v1/tiers`.

## Models

| Tier               | Model                                   | Price per million tokens (in / out) |
| ------------------ | --------------------------------------- | ----------------------------------- |
| `stavka/sergeant`  | `typesafe/jev-1.13.0` (saved, live)     | $0.042 / $0                         |
| `stavka/sergeant`  | `anthropic/claude-haiku-5.5` (proposed) | $0.10 / $0.50                       |
| `stavka/commander` | `anthropic/claude-opus-5.6`             | $4 / $20                            |
| `stavka/heavy`     | `anthropic/claude-opus-5.6`             | $4 / $20                            |

Opus 5.6 against the models it replaces, measured 2026-12-22 with this
service's own request bodies for recorded situations, three calls each,
through Cloudflare's REST API from a workstation (wall time, about 0.3 s of it
the CLI's start; the path from the Durable Object is not measured here):

| Request                        | Opus 5.6, effort `medium`   | Before                                 |
| ------------------------------ | --------------------------- | -------------------------------------- |
| Native seat's choice           | 2.5 to 3.0 s, 81–90 out     | Sonnet 5.5: 3.0 to 3.1 s, 80–90 out    |
| Squad general's decision       | 9.1 to 10.7 s, 821–1046 out | Sonnet 5.5: 9.1 to 10.5 s, 899–993 out |
| Debrief                        | 14 to 15 s, 1563–1637 out   | Sonnet 5.5: 11 to 12 s, 1281–1460 out  |
| Classify, 2 situations (`low`) | 4.7 to 5.5 s, 396–411 out   | Haiku 5.5: 3.2 to 3.8 s, 398–414 out   |

Every reply was complete and valid. Opus 5.6 is not proposed for the sergeant
tier: it misses the sergeants' 2 second deadline by more than Haiku does and a
classify call costs about $0.016 instead of $0.0004. On this path Haiku missed
the deadline as well, so its latency on the deployment has to be measured
(S11). The native seat (`hq_mode`) asks no sergeant.

Anthropic requires 30-day data retention for Opus 5.6.

The sergeant tier has two choices, and the saved model alone decides which
backend path a classify call takes:

- `typesafe/jev-1.13.0` is the model the product was designed around: a
  purpose-built classifier, cheaper, with no output charge. TypeSafe does not
  serve every region. On 2026-12-10 the deployment got HTTP 451,
  `AiGatewayError: 7003: … Typesafe is not available in your region`, for the
  operator in Ukraine. That call was started from the operator's request
  and carried the operator's country. Measured again on 2026-12-11 with the
  call started from the alarm: TypeSafe answered the Models page probe with
  HTTP 200 in 143 and 154 ms (AI Gateway's log, time at the provider), and
  the provider line read "TypeSafe: answering". So the refusal was of the
  caller's location, and Jev is served from the detached path. Those probes
  were still reported `invalid`, because the response arrived inside a run
  object (see "Jev's response" below). With that read, the probe of
  `typesafe/jev-1.13.0` from the live service read "ok" in 235 ms on
  2026-12-22, and Jev is the sergeant model saved on the deployment, with
  Opus 5.6 for the other two tiers. Nothing here measures its accuracy.
- `anthropic/claude-haiku-5.5` is what a service without a saved mapping
  still proposes: its probe passed on the deployment before Jev's did. It
  stays supported; enter it on the Models page to use it.
  The Haiku price is Anthropic's list price for prompts up to 100K tokens.

Haiku and the two Opus 5.6 rows are what a service without a saved mapping
proposes. `GET /v1/tiers` shows them with `last_probe: null` and
`updated_at_ms: null`; until the owner saves a mapping with `PUT /v1/tiers`
every `classify` and `decide` answers `failed`.

- **Jev.** Cloudflare's catalog has `typesafe/jev` (1.13) and
  `typesafe/jev-1.14.0`; there is no `typesafe/jev-1.13.0` id. This service
  names the model `typesafe/jev-<version>`, calls `typesafe/jev` for 1.13.0 and
  the suffixed id otherwise, and fails the call unless the response reports
  `jev-<version>`. If Cloudflare moves `typesafe/jev` to another version, calls
  fail instead of following it.
- **Jev's response.** Cloudflare's model page and its raw output schema
  (`developers.cloudflare.com/ai/models/typesafe/jev/`, read 2026-12-11)
  give the response as `{model, answers, usage}`. Through the binding the
  gateway logged it inside a run object,
  `{"state":"Completed","result":{"model":"jev-1.13.0","answers":{…},"usage":{…}}}`
  (measured 2026-12-11; Cloudflare's AI Gateway REST guide shows the same
  object, with `id`, `error`, `provider`, `model` and `usage`, as a run's
  outcome and does not list the states). The service accepts both: an
  object with `answers` is the response itself; otherwise an object with a
  text `state` is a run, whose `result` is the response when the state is
  `Completed` (compared without case). A run in any other state is `failed`
  with the message
  `typesafe/jev did not complete (state <state>): <error text>`, where the
  text is the run's `error`, or `region_refused` when that text is a region
  refusal. Anything else is `invalid`, "answered in an unexpected shape".
- **Jev's answers.** `jev-1.13.0` has three question types and one answer
  shape for each; the output schema allows nothing else, so there is no
  refusal or "unknown" answer, and a `choice` always names one of the labels
  it was given (Cloudflare's advice is to add a fallback label such as
  `other` where that matters). `noul` `{noul}` becomes `{probability}`.
  `choice` `{choice, confidence, probabilities{label: p}}` becomes
  `{label, confidence, probabilities}` with one probability per label asked
  (a label Jev left out is 0, a key that was not asked is dropped). `score`
  `{score, confidence, legend, probabilities{"0": p, …}}` becomes
  `{score, confidence, probabilities[]}`; `legend` repeats the criteria and
  is not used. Numbers are clamped to 0..1. An answer that is missing, of
  another type than its question, or a `choice` of a label that was not
  asked makes the whole result `invalid`, with the usage kept and the
  question named. `typesafe/jev-1.14.0` adds a beta `box` question; this
  service does not send it.
- **Classify on Claude.** One Messages turn with no tools: a fixed system
  prompt, then one user message holding the state and the questions as JSON.
  The reply is one JSON object with an answer per question; `max_tokens` is
  the size of the widest well-formed reply plus a small margin
  (`classifyMaxTokens`), about 200 for three questions. The reply is checked
  with Effect Schema: probabilities are clamped to 0..1 as Jev's are; a
  missing answer, a label that was not offered, a level outside the criteria
  or a missing or extra probability is `invalid`, with the tokens charged.
  Thinking is switched off on Haiku (`CLASSIFY_THINKING=disabled`). Opus and
  Sonnet reject that setting since 5.5, so they are never sent it: they get
  effort `low` and 1024 more tokens for thinking, and are not expected to meet
  the latency target.
  `ANTHROPIC_STRUCTURED_OUTPUT=output_config` also sends the reply's JSON
  Schema as `output_config.format`.
- **These probabilities are not Jev's.** Jev is a classifier and its
  probabilities are its output distribution. A Claude model writes numbers:
  they are its stated estimate, they need not sum to 1, they are not
  calibrated, and `confidence` is whatever the model wrote, not a quantity
  derived from `probabilities`. A threshold tuned on one backend does not
  carry over to the other.
- **How a Claude reply ends.** Only `end_turn` and `stop_sequence` are a
  complete reply. Any other `stop_reason` (`max_tokens`, `refusal`,
  `model_context_window_exceeded`, `schema_enforcement_failed`, one added
  later) is `invalid`, "stopped with <reason>", even when the text parses.
- **What Opus 5.6 refuses is not sent.** It answers 400 to `thinking:
  disabled`, to a forced `tool_choice`, to `temperature`, `top_p` and `top_k`,
  and to a last message from the assistant. A decision sends no `thinking`, no
  tools and no sampling settings, and always names its effort. The model's
  thinking blocks are not read, and not sent back with a repair: Anthropic
  accepts a turn without any of them.
- **Claude.** Cloudflare's ids (`anthropic/claude-opus-5.6`) carry no
  snapshot date and no pinning mechanism is documented. The id is saved and
  called exactly as written; ids ending in `latest` are refused.

## Decisions

- **Statuses.** Backend outcomes map one to one: rate limit or exhausted balance
  → `limited`; rejected or missing key → `unauthenticated`; deadline →
  `timeout`; unreadable or schema-invalid output → `invalid`; anything else →
  `failed`. An unmapped tier is `failed` without a call. An exhausted balance is
  Cloudflare's (gateway codes 2021 and 2052, and 2049 when its text says
  "Insufficient balance"; its other texts are about a missing key) or the
  provider's own: Anthropic answers HTTP 402 with the error type
  `billing_error`, which is recognised by that type in the thrown text, also
  behind another gateway code, and is `limited` with `reason: "usage"`. Its
  `rate_limit_error` (429) and `authentication_error` (401) are recognised the
  same way, as `limited` with `reason: "rate_limit"` and as `unauthenticated`.
- **Prompt cache.** On, for an hour. With `PROMPT_CACHE` set to `5m` or `1h`, a
  decision on `stavka/commander` sends its system prompt (the instructions,
  the reply rule and the schema) as one text block with
  `cache_control: {"type": "ephemeral", "ttl": …}`, the shape Cloudflare's
  input schema of `anthropic/claude-opus-5.6` gives. That text is the same in
  every call of its kind; the situation is the user message and is never
  marked. Anthropic caches a prefix of 512 tokens or more for Opus 5.6 and
  ignores the marker on a shorter one, such as the probe's. A cached copy is
  kept for the named time after its last use, so `1h` suits a seat that is
  asked in bursts minutes apart. `stavka/heavy` is not marked: a debrief's
  instructions are sent once a match, and a write costs more than plain
  input. Only a model with a `cache_read` price is marked.
  A reply's `cache_read_input_tokens` and `cache_creation_input_tokens` are
  counted in `usage.input_tokens` and in the usage rows as input tokens. The
  spend prices them apart: `cache_read`, and `cache_write_5m` or
  `cache_write_1h` by the lifetime set here, per million tokens in
  `MODEL_PRICES`; a price that is not listed is the input price. For Opus 5.6
  that is $0.20 read, $5 and $8 written, against $4 input.
  Measured 2026-12-24 over Cloudflare's REST route (`cf ai run`), three calls
  with a seat's system prompt: the first wrote 1,448 tokens for an hour, the
  second, about another situation, and the third, more than six minutes
  later, each read 1,448 from the cache and paid 424 as plain input.
  If the binding, the gateway or the provider refused the marker, every
  marked decision would be `failed` with what was said, uncharged, and it is
  not sent again without the marker. The Commander then plays that cycle of
  a squad session by the rules and after three such results in a row leaves
  the session to them (`degraded`), asking the general again after two
  minutes and then at doubling intervals up to fifteen; a native seat
  creates nothing meanwhile. The owner sees the failed decisions and
  `degraded` on the session's pages and the provider as failed on the Models
  page. The probe of a model with a `cache_read` price carries the same
  marker, so it shows a refusal before a match does: `failed`, with the
  text. `PROMPT_CACHE` set to `off` and a deployment of this service end the
  marking, and so does making the version before it live again.
- **Refusals by place.** Two failures get a plain message and an optional
  `failure` field on the result and the probe; the status stays `failed`, so
  callers do not change. `region_refused`: the provider does not serve the
  region (HTTP 451; through the gateway it arrived as the generic code 7003
  with the provider's sentence, so it is recognised by the text "not available
  in your region" or by 451, before any code is read, so it is never
  reported as a missing key, as insufficient credits (2021, 2052: `limited`)
  or as a timeout; a 7003 without that text stays a plain `failed`). On the
  Models page the probe reads "refused by region" and the provider line
  "TypeSafe: refused by region". `location_refused`: gateway error 2054, the
  provider's 403 to a call made with the stored key, which Anthropic answers by
  caller location. Each message starts with what the owner can do and ends
  with what the provider said.
- **Saving the mapping.** `PUT /v1/tiers` probes only the tiers whose model
  differs from the saved one; a tier that keeps its model keeps the probe that
  allowed it. A changed cap or an unmapped tier is therefore saved without a
  model call, also while a provider is failing. One failed probe still saves
  nothing, including the caps sent with it: change caps in their own save. The
  409 `PROBE_REJECTED` names each failing model and why. A save that names an
  older mapping than the saved one (`expected_updated_at_ms`) is a 409
  `MAPPING_CHANGED` and saves nothing. A save replaces the whole
  mapping, so one whose probes were still out when another save finished is
  refused with HTTP 400 and saves nothing: it was built from the mapping
  before that save and would put back its models and caps, a cap of 0
  included.
- **Observed provider state.** After every call or probe that was sent, the
  service stores, per provider (the author part of the model id), the outcome
  (`ok`, `unauthenticated`, `limited`, `region_refused`, `failed`), the time,
  the model, the message and the last time the provider answered.
  `GET /v1/tiers` returns them as `credentials.providers`. An unusable reply
  (`invalid`) counts as `ok`: the provider took the call with the stored key.
  A deadline that passed counts as `failed`. A call that was not sent (an
  unmapped tier, the spend cap, an id the backend does not call, a call the
  alarm did not start before its wait or its deadline ended) is not an
  observation, and one whose repair was not sent counts as `ok`: the provider
  answered it.
- **Deadline.** `deadline_ms` covers the whole request, including a repair
  and, for a concurrent repeat, the wait for the call it shares
  (Idempotency, below). It counts from the request's arrival, and the request
  is answered by then. The call ends at the latest deadline of the requests
  that wait for it: when that passes, the call's fiber is interrupted, which
  aborts the `AbortSignal` given to `env.AI.run`, and the result is `timeout`.
- **Repair.** A decision whose output is not valid JSON for `output_schema`
  (JSON Schema 2020-12, checked with `@cfworker/json-schema`) is retried once
  with the rejected reply and the validation errors, cut to 2,000 characters,
  then `invalid`. Both attempts count as one call in usage and their tokens are
  summed. Three replies are not asked again, and the decision is `invalid` after
  one call: one that stopped with `refusal`, because the same model usually
  refuses the same request again; one that stopped with
  `model_context_window_exceeded`, because the repair's request is longer still;
  and a response that is not a Messages reply, because nothing in it can be
  corrected. A response that cannot be used is charged with the tokens it
  reports. An `output_schema` that cannot be compiled is HTTP 400.
- **Idempotency.** Results are stored per operation and `request_id` for 24
  hours, whatever their status, and a repeat returns the stored result without
  a call. Requests with the same `request_id` that arrive while its call is
  running share that call. It runs until the latest of their deadlines (a
  repeat whose deadline ends less than 250 ms after the call's does not move
  it, so requests sent together with one deadline share one end whichever
  arrives first). It does not end earlier when a caller drops its connection:
  the provider may bill it all the same, so its result is stored for a repeat
  and counted. Each request is answered by its own
  deadline, with the call's result, or with `timeout` and the message
  `no answer within <deadline_ms> ms; the call goes on for another request
  with this request_id and a later deadline; …` when another request still
  waits; nothing is stored for that answer. The call's result is stored when
  the call ends. Which request arrived first does not matter. A `request_id`
  reused for a different request (by `requestHash`) is HTTP 400.
- **Spend cap.** Spend is tokens times the configured price, kept in
  nano-dollars per tier and UTC day. A call is refused with `limited`,
  `reason: "spend_cap"` and `reset_at_ms` at the next UTC midnight once the
  day's spend has reached the cap; a cap of 0 closes the tier. What a call
  costs is known only when it ends, so until then the most it can cost counts
  against the calls that come after it: one input token per byte of the body,
  `max_tokens` of output, and for a decision its repair as well, with the first
  reply and the longest errors it can quote ($0.4 to $0.5 on Opus 5.6). A call
  that could pass the cap only together with those is refused with
  `reset_at_ms: null`, because the cap has not been reached and the room comes
  back when they end. A call with no other beside it starts whenever the cap is
  not reached, so a cap smaller than that most still works, and the day ends
  above the cap by less than one call.
- **Calls open at a restart.** When the object stops with a call open, as in a
  deployment, the provider may bill it and nobody learns what it cost. That
  most is therefore a row of `open_call` from before the call starts until its
  cost is recorded. A row still there when the object starts is added to the
  usage of its day as one call without tokens that cost the most it can, and
  is kept, marked `lost`. Silence alone does not stop the object: an open call
  keeps it in memory for up to 15 minutes, also when its caller has gone
  (`durable_object_io_tasks_prevent_eviction` in `wrangler.jsonc`), and that
  time is charged as the object's duration.
- **Calls that time out.** A cancelled call reports no tokens, and neither
  Anthropic nor AI Gateway documents whether it is billed. The binding names
  only the log of its latest call (`aiGatewayLogId`), which with calls side by
  side may be another one's, and a log has its cost from the response. So an
  attempt that the deadline or the gateway's own timeout ended counts as the
  most it can cost: its input bytes and `max_tokens`, about $0.17 to $0.25 for a
  decision on Opus 5.6 and under $0.002 for a classify on Jev or Haiku. An
  attempt that was answered before it counts as what it cost, and one that was
  not sent, because the deadline passed while it waited for the alarm, as
  nothing. The call's row of `open_call` is kept, marked `lost`.
  Six probes of Opus that time out on one day therefore reach the probes' cap.
- **Calls whose connection is lost** before the whole answer has come count the
  same way: the provider has the request. The binding throws an answered HTTP
  error as `InferenceUpstreamError`, or with the gateway's code, and that costs
  nothing. What else it throws, such as `Error: Network connection lost.`,
  counts as a lost connection, so an error of an unknown kind can close a cap
  too early and never lets it be passed. Three codes say that no answer came
  and count as lost as well: AI Gateway's 2005 ("Failed to get response from
  provider") and Workers AI's 3008 ("Request was aborted") are `failed`, and
  Workers AI's 3007 ("Request timeout") is `timeout`.
- **What was not learned is told.** `GET /v1/usage` reports how many of its
  calls are `lost` and what they count for, and the Models page and
  `stavka models` say it in words.
- **Prices are required.** A model without a price cannot be saved to a tier or
  probed.
- **Classify has no retry and no repair.** One call per request, on either
  backend. The specification's target is 2 seconds and the caller sets
  `deadline_ms`; on an Anthropic model the wait for the alarm that starts the
  call is inside that deadline. When it passes, the call is aborted and the
  Commander gets `status: "timeout"` with the message `no answer within
  <deadline_ms> ms; the call was cancelled` and no answers, and keeps the group
  on its rules for that cycle. The result is stored like any other, so a repeat
  of the same `request_id` returns the same `timeout`; ask again with a new
  `request_id`.
- **Probes.** One minimal call with no repair: a `noul` question for classify
  (about 100 `max_tokens` on an Anthropic model),
  a `{"ok": true}` object for decide. A probe is of a model and not of a tier,
  so probes are counted apart, per day and model, and reported as `probes` by
  `GET /v1/usage`. All probes of a day, those of a save included, share a cap of
  their own of $1 (`PROBE_DAILY_SPEND_CAP_USD` in `@stavka/inference-api`)
  under the rule above: a probe over it is `limited`. They are not held to a
  tier's cap, so a closed tier can still be probed and saved.
- **No fall-through.** One backend layer is provided; a failure is returned.
- **Score answers.** Jev's `score` is a probability-weighted level and can be
  fractional. The contract's `score` is a level index, so it is rounded.
- **Empty 400s.** `HttpApi` answers an undecodable payload or query with an
  empty 400; the handler fills in the contract's `BAD_REQUEST` body.

## Storage

One SQLite database in the Durable Object. Every table is created with
`CREATE TABLE IF NOT EXISTS` when the object starts, and nothing is dropped or
rewritten: `tier_mapping`, `tier_mapping_meta`, `usage_daily` and the
idempotency table are as they were; `provider_observation`, `service_counter`,
`probe_usage_daily` and `open_call` were added empty next to them. An object
that already holds a mapping and usage keeps both.

## What is known about a call left waiting

Observed once on 2026-12-10: the first probe after a deploy ended at its 10
second deadline with no gateway log entry, and the retry answered in 1 second.
Read from the code:

- A call queued while the alarm handler runs, or right after it emptied the
  queue, sets the alarm itself and is started by the next one. Not a cause.
- Cloudflare documents that `setAlarm` with a time at or before now overrides
  the alarm already set, runs "in the immediate future", and does not cancel a
  handler that is running. Not a cause as documented; not testable here.
- One defect was real: if a call's start threw instead of returning a
  rejected promise, the handler threw, that caller and every later call of
  the same batch waited until their deadlines, and the runtime retried an
  alarm that had nothing left to start. Now each call fails alone and the
  handler never throws. Nothing shows that the binding throws that way, so
  this is not known to be what happened.
- Cloudflare also documents that an alarm "can be delayed by up to a minute
  due to maintenance or failures while failover takes place". A deploy is
  such a moment, and a late alarm matches what was seen. It cannot be
  reproduced in a test; the bounded wait above is the answer to it, and
  `detached_calls.not_started` on the Models page counts how often it happens.

## What only a live probe can settle

The request and response shapes follow Cloudflare's documentation of
2026-12-10 and, for Jev, of 2026-12-11. Measured on the deployment:
Anthropic decide probes answer when started detached (2026-12-10);
`typesafe/jev` called directly from the request answered HTTP 451 for the
operator's region (2026-12-10) and, started detached, answers with HTTP 200
in about 150 ms at the provider (2026-12-11); the classify probe of
`typesafe/jev-1.13.0` reads "ok", in 235 ms (2026-12-22). These points are
still assumptions:

- Whether the binding returns Jev's run object, as the gateway logged it, or
  only its `result`. Both are read, and the probe that read "ok" does not
  say which arrived.
- What a run that did not complete looks like: its states other than
  `Completed` and the form of its `error` are not documented. A text, an
  object with `message`, or any other JSON is quoted in the failure.
- Jev's accuracy on recorded squad situations (S11).
- Of classify on `anthropic/claude-haiku-5.5` only the probe is known to pass
  on the deployment. Open: that the binding passes
  `thinking: {"type": "disabled"}` through, that Haiku returns the bare JSON
  object the prompt asks for a real question as well, that `classifyMaxTokens`
  is enough for its reply, and the latency against the 2 second target.

- `env.AI.run` returns the documented response object directly for
  Anthropic models. `typesafe/jev` reports `model: "jev-1.13.0"` (measured
  2026-12-11).
- The `signal` option stops the upstream call. It is in
  `@cloudflare/workers-types` but not in the documentation.
- Errors are recognised by the gateway code in the thrown message
  (`AiGatewayError: 2018: …`), which is all the documentation gives. How a
  provider's own 429 or 401 reads through the binding is guessed from text:
  Anthropic's documented error type, or the number.
- `output_config.format` is not documented for Anthropic models on this path;
  the default therefore asks for JSON in the system prompt.
- That the binding passes `system` as text blocks with `cache_control`
  through, and that a second call made through it reports
  `cache_read_input_tokens`. The REST route does both (measured 2026-12-24,
  "Prompt cache" above). Cloudflare's schemas of `anthropic/claude-opus-5.6`
  list both (read 2026-12-23) and its AI Gateway page says the markers are
  sent as written, without naming the binding. The binding is shown by the
  first live match: the second decision of a seat reports
  `cache_read_input_tokens` above zero in AI Gateway's log. A probe does
  not show it: its prompt is below the minimum.
- Whether Jev needs anything beyond Unified Billing, and its rate limits.
- Whether the gateway uses the stored Anthropic key or falls back to Unified
  Billing. Turn on the gateway's "Require provider credentials" setting so a
  missing key is `unauthenticated` instead of a silent fallback.
- How an empty Anthropic balance reads when thrown by the binding. It is
  recognised by `billing_error` in the text; if the gateway words it without
  the provider's body, it stays a plain `failed`. Check once against a real
  empty balance.
- How a region refusal reads when thrown by the binding. The one seen was
  `AiGatewayError: 7003: … Typesafe is not available in your region`; a
  refusal worded differently and without `451` in its text stays a plain
  `failed`.
- How a lost connection reads when thrown by the deployed binding. workerd's
  source and the built service give `Error: Network connection lost.`.
- That setting the alarm again while one is pending does not delay it. The
  pauses double so that a slow alarm has room to run between two attempts.
- Whether the alarm is ever late in practice, and by how much:
  `detached_calls.not_started` and the `failure` field of the `inference call`
  log line are there to show it.

## Operator steps before the first probe

1. Create or pick the AI Gateway named by `AI_GATEWAY_ID`, with authentication
   on, and store the Anthropic key in its key store under the `default` alias.
2. Set `ANTHROPIC_KEY_IN_GATEWAY` to `true`. The Models page shows it as a
   statement until the first call or probe, and what that showed afterwards.
3. Deploy, then save the tier mapping from the Models page.

## Checks

`pnpm verify` bundles the Worker with esbuild (`pnpm --filter @stavka/tasks
bundle-workers`) and runs the Tear models in `tear/inference` against it. `pnpm eval -- --replay` runs `eval:replay`, which
sends the cases in `fixtures/replay` through the service over the replay
backend and requires each recorded result back.
