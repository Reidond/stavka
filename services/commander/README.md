# @stavka/commander

The Commander service: Worker `stavka-commander-v2`. It implements `CommanderApi`
from `@stavka/commander-api` and is reached only over the app's `COMMANDER`
service binding. It has no route, no `workers.dev` host and no preview URLs.

## Shape

- `src/index.ts`: the Worker. `HttpApiBuilder` handlers for `CommanderApi`; each
  request is forwarded to a Durable Object.
- `src/durable/`: the two SQLite Durable Objects. `CommanderSession` (binding
  `SESSION`) holds one `session_id` and `faction`; `CommanderRegistry` (binding
  `REGISTRY`) is the index behind `listSessions`. These are the only modules
  that import `cloudflare:workers`.
- `src/session/engine.ts`: the session engine, an Effect service. Ticks are
  answered from state under a lock; model calls run outside it on the alarm.
- `src/session/*-repository.ts`: the only modules with SQL.
- `src/brain/`: planner (what an order must satisfy), rule commander, general,
  sergeants and triage, debrief.
- `src/inference/inference.ts`: the `Inference` service. `layerBinding` is the
  `HttpApiClient` over the `INFERENCE` binding; `layerReplay` answers from
  recordings and fails on a miss; `layerScripted` is for tests and for building
  fixtures.

## Checks

- `pnpm --filter @stavka/commander typecheck`
- `pnpm test` (root): unit tests, the in-process smoke test over the HTTP
  contract, the replay tests and the architecture test.
- `pnpm --filter @stavka/commander eval:replay`: replays every case in
  `tests/fixtures/replay`. Run by `pnpm eval -- --replay`.
- `pnpm --filter @stavka/commander build`: `wrangler deploy --dry-run`.
- `pnpm --filter @stavka/commander eval:fixtures`: rebuilds the fixtures from
  `eval/scenarios.ts`. The cases are scripted (`"source": "scripted"`): their
  inference answers were written by hand, not captured from a provider.

## Tuning

Defaults are in `src/config.ts`. Five are Worker variables: `GENERAL_INTERVAL_SECONDS`,
`RULE_INTERVAL_SECONDS`, `SERGEANT_HEARTBEAT_SECONDS`, `SERGEANT_CONFIDENCE`,
`TRIAGE_THRESHOLD`.
