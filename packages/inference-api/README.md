# @stavka/inference-api

The contract of the private inference service (`PRODUCT.md` section 4.4).
Schemas and an `HttpApi` definition only; the service in `services/inference`
implements it with `HttpApiBuilder`, and the Commander and the app call it with
`HttpApiClient` over the service binding.

```ts
import { InferenceApi, ClassifyRequest, DecideResult, requestHash } from "@stavka/inference-api";
```

| Endpoint            | Id         | Payload           | Success          |
| ------------------- | ---------- | ----------------- | ---------------- |
| `POST /v1/classify` | `classify` | `ClassifyRequest` | `ClassifyResult` |
| `POST /v1/decide`   | `decide`   | `DecideRequest`   | `DecideResult`   |
| `POST /v1/probe`    | `probe`    | `ProbeRequest`    | `ProbeResult`    |
| `GET /v1/tiers`     | `getTiers` | —                 | `TierMapping`    |
| `PUT /v1/tiers`     | `putTiers` | `TierSave`        | `TierMapping`    |
| `GET /v1/usage`     | `usage`    | query `from`,`to` | `UsageReport`    |

All endpoints are in one group, `inference`.

## Decisions

- **The six statuses are a field, not HTTP statuses.** `classify`, `decide` and
  `probe` answer HTTP 200 with `status: "ok" | "invalid" | "limited" |
  "unauthenticated" | "timeout" | "failed"`. A model outcome is an expected
  result the caller branches on. HTTP 400 (`BAD_REQUEST`) means the request
  broke the contract, 500 (`INTERNAL`) a defect in the service.
- **Results are discriminated on `status`.** `ok` carries the answer plus
  `model` (the exact model used), `latency_ms` and `usage`. `limited` carries
  `reason` (`rate_limit`, `usage`, `spend_cap`) and `reset_at_ms` (or `null`).
  A `spend_cap` without a time means that the calls being made now can reach the
  cap; the room comes back when they end.
  The other four carry a `message`; a `failed` result may also carry
  `failure` (`region_refused`, `location_refused`, `not_started`) when the
  service knows the cause. The field is optional and absent otherwise, so the
  status alone still decides what a caller does.
- **Tiers are typed per operation.** `ClassifyRequest.tier` is only
  `stavka/sergeant`; `DecideRequest.tier` is `stavka/commander` or
  `stavka/heavy`. No request has a model field.
- **Classify questions** are a record of name → question: `noul` (answer is
  `probability` of yes), `choice` (`criteria` is a record label → description;
  answer has `label`, `confidence`, `probabilities` per label) and `score`
  (`criteria` is an ordered array, lowest first; answer has `score` as the
  level index, `confidence`, `probabilities` per level). This mirrors the
  model page description of Jev; the mapping to Jev's real request body is the
  service's job and is confirmed in spike S11.
- **`state` is a JSON object, `input` any JSON, `output_schema` a JSON Schema
  object.** The service validates `output` against it; this package does not.
- **`PUT /v1/tiers` replaces the whole mapping** and takes all three tier keys
  (`null` leaves one unmapped). Only a tier whose model differs from the saved
  one is probed; it answers 409 `PROBE_REJECTED` with the failing probes and
  saves nothing if one of those fails. A tier that keeps its model keeps its
  last probe, so a changed cap or an unmapped tier is saved without a model
  call. The daily spend cap is part of each tier's setting. A save that
  another save overtook while it was probing answers 400 and saves nothing.
- **A save names the mapping it was made from.** Because a save replaces every
  tier, one made from an older mapping would put that mapping's models and
  caps back, a cap of 0 included. `expected_updated_at_ms` is the
  `updated_at_ms` the sender read (`null`: it read no mapping). When another
  mapping has been saved since, the save answers 409 `MAPPING_CHANGED` and
  saves nothing. The key is optional: a save without it replaces whatever is
  saved. The Models page and `stavka models save` always send it.
- **`TierMapping.credentials.providers`** is what the last call or probe sent
  to each provider showed: `ok`, `unauthenticated`, `limited`,
  `region_refused` or `failed`, with its time, model, message and the last
  time the provider answered. `anthropic_key_present` is the deployment's own
  statement and is the fallback while `providers` has no `anthropic` entry.
  `providers` and `TierMapping.detached_calls` (calls the service's timer did
  not start, or whose repair it did not send, before their time ran out) are
  optional keys: a reader must accept a mapping without them.
- **`UsageReport.probes`** is what probes used, per day and model. A probe
  belongs to no tier, so it is in no row of `rows`. `UsageReport.lost` is the
  part of both that calls make up which timed out, lost their connection or
  were open when the service restarted, at the most they can have cost. Both
  keys are optional: a reader must accept a report without them.
- **Times are epoch milliseconds** in fields ending `_at_ms`; usage days are
  UTC `YYYY-MM-DD`.
- **Idempotency** by `request_id` is required of the implementation; the
  contract only carries the field.
- **Replay.** `requestHash` is the canonical hash of a model request (SHA-256
  of key-sorted JSON without `request_id` and `deadline_ms`), and `ReplayCase`
  is the file format this service's `pnpm eval -- --replay` reads. With
  `--fixtures <dir>` that command also checks the cases of another directory,
  relative to where it is run: every request needs its recording, and a
  directory that is missing or has no case fails. Replay itself belongs to the
  Commander; the format lives here because it is made of these schemas.
- Request payloads are decoded with Effect's default excess-key policy
  (unknown keys are stripped) by `HttpApi`. The schemas are closed when decoded
  with `onExcessProperty: "error"`, which the tests use.

## Revision

`src/revision.ts` is the deployment's version stamp. It is here, and not in a package of its own,
because all three services and `@stavka/tasks` already depend on this package.

- `pnpm run deploy:production` writes four text variables into each service's Build Output
  (`.cloudflare/`, ignored by git) before `cf deploy --prebuilt`, so they are in no tracked file: `STAVKA_COMMIT` (full SHA), `STAVKA_COMMIT_SHORT`, `STAVKA_COMMIT_DIRTY`
  (`true`/`false`) and `STAVKA_DEPLOYED_AT` (ISO 8601 UTC, the same for the three services of one
  run). The names are `REVISION_VARIABLES`.
- `revisionConfig` reads them with Effect Config; `readRevision` never fails. A service deployed any
  other way reports `{ commit: "unknown", commit_short: "unknown", dirty: null, deployed_at: null }`.
- `RevisionApi` is `GET /v1/revision` → `Revision`. It is a second `HttpApi` served next to
  `CommanderApi` and `InferenceApi` (`revisionRoutes`), so neither contract changed. The app calls
  it over both service bindings and answers `GET /api/operator/revision`.
