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
them, and no order the Commander sends in a replay is ever answered. All 13
are kept as unmatched receipts, which the replay checks.

## Receipts for commands the session did not send

A receipt whose `command_id` is not a command this session sent in the current
epoch (unknown id, a command of an earlier epoch, or an order the planner
rejected before sending) changes nothing in the engine. It is kept in the
`unmatched_receipts` table of the session's own SQLite database, through
`session-repository.ts`, and returned newest first on `SessionDetail`.

- The bound is `UNMATCHED_RECEIPT_LIMIT` from `@stavka/commander-api`: 128 per
  session and faction, twice the 64 commands one reply may carry. Older rows
  are deleted in the same tick that adds newer ones.
- One row per epoch, command id and status: the addon repeats a receipt until
  its tick is acknowledged, and a repeat is not stored again. The row keeps
  the tick and time of the first sighting.
- Rows outlive an epoch change; each carries its `mission_epoch`.

## Tuning

Defaults are in `src/config.ts`. Six are Worker variables: `GENERAL_INTERVAL_SECONDS`,
`GENERAL_MAX_SILENCE_SECONDS`, `RULE_INTERVAL_SECONDS`, `SERGEANT_HEARTBEAT_SECONDS`,
`SERGEANT_CONFIDENCE`, `TRIAGE_THRESHOLD`.

## A squad a player has

The addon reports a squad a player took with `controllable: false` on its row
(`packages/protocol/README.md`); every tick reply asks for it with
`config_updates.report_player_control`. `reconcilePlayerControl` in
`src/session/engine.ts` reads the rows after every world update:

- First tick with the key: the squad's memory gets `uncontrollable` and
  `player_held`, its assignment ends, the notes get `<group>: a player took
the squad; no orders to it until the player lets go`, and the general's next
  look is a call. From then the rules skip it, the planner rejects an order to
  it (`group_not_controllable`), and an order already sent is closed at
  dispatch (`group_lost`). The general's situation gives the group
  `"controllable": false` and `"player_controlled": true`.
- First tick without it: both flags clear, the notes get `<group>: the player
let the squad go; the Commander orders it again`, and the general is called.
- A squad lost for another reason (a `group_control_lost` event or a
  `control_lost` or `group_not_controllable` receipt with no such row) stays
  `uncontrollable`, as before.

`tests/player-control.test.ts` and the replay case
`tests/fixtures/replay/player-takes-a-squad.json` cover it.

## What a model is told about the timer

A decision the session's timer started is stored with the trigger `alarm`,
after the Durable Object alarm, and the session detail of
`@stavka/commander-api` gives it so. It is the regular look, not an alert, so
the general's situation and the debrief's digest and fallback text say
`scheduled` (`shownTrigger` in `src/session/model.ts`). Stored rows are
unchanged.

## When the general is called

Every `GENERAL_INTERVAL_SECONDS` (45) the general looks; it is called only if
the look finds something new (`PRODUCT.md` section 5.3).

- `src/brain/general-digest.ts` lists what counts: `situationFacts` is the
  short document, `situationDigest` its canonical JSON. The engine keeps the
  SHA-256 of the one the last applied decision was given (`Meta.general_seen`).
- `Meta.general_recalls` is part of the digest. The engine adds one for a
  grant, a mode set by the operator, the retry after `degraded`, a connect,
  ticks returning after a timeout, a failed receipt, an order closed or
  dropped at dispatch, and a general's decision with a rejected order. A new
  mission epoch clears the stored digest.
- A decision that failed, was discarded or never came back leaves no digest:
  the next look is a call.
- An early trigger (`event:…`, `sergeant:…`) is never compared.
- `GENERAL_MAX_SILENCE_SECONDS` (300) after the last decision the general is
  called whatever the digest says. At or below the interval, every look is a
  call, which is the behaviour before the digest existed.
- A look without a call spends no request and writes no decision row. It
  rewrites one line of the session's notes (`SessionDetail.notes`, the war
  room's log), stamped with the time of the last look and starting
  `general: nothing new since its last decision`; the line counts the looks
  and says when the first was. Each run of such looks has one line.
