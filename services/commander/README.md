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
  `tests/fixtures/replay`, then every engine capture case in
  `tests/fixtures/captures/cases.json`. Run by `pnpm eval -- --replay`.
- `pnpm --filter @stavka/commander build`: `wrangler deploy --dry-run`.
- `pnpm --filter @stavka/commander eval:fixtures`: rebuilds the fixtures from
  `eval/scenarios.ts`. The cases are scripted (`"source": "scripted"`): their
  inference answers were written by hand, not captured from a provider. The
  same command rewrites `tests/fixtures/captures/cases.json`.

## Engine captures

`eval/captures.ts` posts the request bodies in `host/captures/<game version>/`
through the real HTTP handlers in `rule` mode: the bytes are read in place,
decoded with the protocol's body codecs as the app's game ingress does, and
sent in the order and at the times `index.json` gives, with the session alarm
fired when the engine set it. Every reply must be a 200 the addon decodes;
`request_full_snapshot`, command ids, resends, targets and the Commander's
world are checked against the engine's own bodies on every tick.
`tests/captures.test.ts` runs it, and `cases.json` records what the Commander
did (never the bodies) for `eval:replay`.

The captures were answered by `host/reforger/capture.py`, not by this service.
Their receipts name that script's commands, so the Commander matches none of
them, and no order the Commander sends in a replay is ever answered.

## Tuning

Defaults are in `src/config.ts`. Five are Worker variables: `GENERAL_INTERVAL_SECONDS`,
`RULE_INTERVAL_SECONDS`, `SERGEANT_HEARTBEAT_SECONDS`, `SERGEANT_CONFIDENCE`,
`TRIAGE_THRESHOLD`.
