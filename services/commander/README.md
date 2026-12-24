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
- `pnpm test:tear` (root): the Tear models in `tear/commander`, against the
  built Workers.
- `pnpm --filter @stavka/commander eval:replay`: replays every case in
  `eval/fixtures/replay`, then every engine capture case in
  `eval/fixtures/captures/cases.json`. Run by `pnpm eval -- --replay`.
- `pnpm --filter @stavka/tasks bundle-workers`: bundles the three Workers,
  this one into `dist/index.js`, with esbuild.
- `pnpm --filter @stavka/commander eval:fixtures`: rebuilds the fixtures from
  `eval/scenarios.ts`. The cases are scripted (`"source": "scripted"`): their
  inference answers were written by hand, not captured from a provider. The
  same command rewrites `eval/fixtures/captures/cases.json`.

## Engine captures

`eval/captures.ts` posts the request bodies in `host/captures/<game version>/`
through the real HTTP handlers in `rule` mode: the bytes are read in place,
decoded with the protocol's body codecs as the app's game ingress does, and
sent in the order and at the times `index.json` gives, with the session alarm
fired when the engine set it. Every reply must be a 200 the addon decodes;
`request_full_snapshot`, command ids, resends, targets and the Commander's
world are checked against the engine's own bodies on every tick.
`eval:replay` runs it against `cases.json`, which records what the Commander
did (never the bodies).

The captures were answered by `host/reforger/capture.py`, not by this service.
Their receipts name that script's commands, so the Commander matches none of
them, and no order the Commander sends in a replay is ever answered. All 13
are kept as unmatched receipts, which the replay checks.

## Receipts for commands the session did not send

A receipt whose `command_id` is not a command this session sent in the current
epoch (unknown id, a command of an earlier epoch, an order the planner
rejected before sending, or one still queued and not yet in a reply) changes
nothing in the engine: a queued command is still sent. It is kept in the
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

Defaults are in `src/config.ts`. Nine are Worker variables: `GENERAL_INTERVAL_SECONDS`,
`GENERAL_MAX_SILENCE_SECONDS`, `GENERAL_UNDER_FIRE_SECONDS`, `HQ_QUIET_SECONDS`,
`RULE_INTERVAL_SECONDS`, `SERGEANT_HEARTBEAT_SECONDS`, `SERGEANT_ROUND_SECONDS`,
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

The replay case
`eval/fixtures/replay/player-takes-a-squad.json` covers it.

## What a model is told about the timer

A decision the session's timer started is stored with the trigger `alarm`,
after the Durable Object alarm, and the session detail of
`@stavka/commander-api` gives it so. It is the regular look, not an alert, so
the general's situation and the debrief's digest and fallback text say
`scheduled` (`shownTrigger` in `src/session/model.ts`). Stored rows are
unchanged.

## What the general and the debrief are told about an order

The addon ends an order that a newer one replaces as `failed`, `superseded`.
Models read that as a lost fight, so neither document says it:

- The general's situation (`buildSituation` in `src/brain/general.ts`) gives a
  group's `order` only while it is under way, with its intent, its age and the
  distance left; afterwards `order` is `null` and `last_order` names it. A
  replaced order in `recent_decisions`, which are this mission's only, reads
  `replaced by a newer order`.
  `could_not_reach` lists the objectives in the group's cooldown
  (`src/brain/setbacks.ts`), `standing_still_s` says for how long a group has
  not moved although its order sends it elsewhere (`src/brain/standstill.ts`,
  `GroupMemory.stood`), and `reinforcements_left` is what the planner
  would accept now, spawns on the way counted; with the cap reached one, when a
  spent squad can go for it and the game has not refused to remove one in the
  last five minutes (`src/brain/replacement.ts`).
- A squad session's debrief (`buildDebriefInput` in `src/brain/debrief.ts`)
  gives an order's outcome as `completed`, `replaced`, `open` (accepted, and
  nothing more reported), `unanswered` or `failed`, and puts decisions and mode
  changes on the mission's clock. `replaced_by` says whose order took its
  place, only when the log settles it: an order the game may have refused can
  have replaced nothing. Sergeants' orders are counted apart, and so are those
  of decisions beyond the number read (`older_order_outcomes`): the database
  counts them, because a mission of a week has more orders than fit in the
  object's 128 MB. The native seat's log gives an order's status as stored.
- Both debriefs, with or without a model, also get a `timeline` of what the game
  reported (`Tactical.timeline`, `src/brain/timeline.ts`): who held which base at
  the first report, each base known to change hands or new on the map, squads
  that joined or are no longer reported with the squads and men then alive, and
  on the native seat each task's start, every new step and its end with the
  squads, men, supplies and build last reported. It keeps the newest
  `TIMELINE_LIMIT` (100) facts and counts the rest. A task's end says how the
  game ended it when the addon reports that (`hq.ended_tasks`), and never
  guesses otherwise; it says who holds the task's base in that tick, and an
  earlier holder only as "last known".
- The native seat's general is shown the last `ENDED_TASKS_LIMIT` (8) of those
  ends (`Tactical.ended_tasks`). An addon that does not report them leaves
  both documents as they were.
- When the addon says them (`report_hq_facts`), the general is also shown
  every control point with its reach, the win rule with the faction's count,
  the seat's squads and supplies, and on a seize option and a live seize task
  how far that base relays the radio and which control points out of reach its
  capture opens. Nothing is worked out for an addon that does not say them.
- The seat's instructions are one text for every call (`HQ_INSTRUCTIONS`),
  whatever the document holds: a prompt-cache hit needs the same bytes, and a
  fact can be in one snapshot and missing in the next. The text says how to
  read each optional key and that a missing one says nothing.

## What is kept of each match

When the next mission epoch starts, `startEpoch` keeps the match before it as
one row of the table `matches` (`KeptMatch` in `src/session/model.ts`): result,
notes, timeline, and what a debrief is written from, so that one can still be
asked for. Its debrief is in the same row, stored by its own epoch, so an answer
that comes late cannot land on another match. A match without a debrief stays
without one until the owner asks for it (`rewriteDebrief`).

Measured on the built Worker, record and debrief together: 12 KB for a short
match of 8 squads, 48 KB for one of 128. SQLite allows a row 2 MB, so a text laid
out from the log is cut at 400,000 characters. A week-long match with a squad
general comes near that cut (370 KB). `pruneLog` drops a match with its log,
after 60 days, and keeps at most `MATCHES_KEPT` (1000), some 50 MB of the 10 GB
an object has. An event is known as a repeat only by its row in that log
(`recordEvent`): once the row is dropped, the same event id is news again.

A session stored before this table had two documents instead: `debrief`, the
last one of whichever match, and `earlier_matches`. The first start of the
object moves both into the table.

## What the players are told

On the native seat the intent of the last applied decision goes back in the
tick's answer (`commander_status.intent`, "What the seat wants" in the
protocol's README). `playersLine` in `src/brain/hq.ts` makes it one plain line,
`Meta.hq_intent` keeps it with the grant it was decided under, and
`toldPlayers` in `src/session/engine.ts` says when it is sent. Accents and
typographic marks are written plainly. A plan with a letter or a digit that has
no plain form, such as one in another script, gives no line, and the players
read none until the next plan: what would be left of it is scraps. The owner
reads every intent as the model wrote it.

When the game itself ends the match, the answer to that tick carries what the
seat's model wanted, for the players of both sides
(`commander_status.players_debrief`, "What the players read after the match" in
the protocol's README). The session keeps what they need in its working memory
(`Tactical.seat_story` in `src/session/model.ts`): the first plan once, when it
is applied, the last plan, and the most bases any applied tick showed since,
with the game's clock. So the lines do not depend on how many decisions the log
still lists, and a base taken and lost between two decisions is counted.
`startEpoch` empties the working memory, so the next match starts with none of it.
`playersDebrief` in `src/brain/players-debrief.ts` builds the lines from that
without a model, leaves out a plan that gives no plain line, and `toldAfterEnd` in `src/session/engine.ts` says when they
are sent. The owner's debrief is another text and stays the owner's.

## When the general is called

Every `GENERAL_INTERVAL_SECONDS` (45) the general looks; it is called only if
the look finds something new (`PRODUCT.md` section 5.3).

- `src/brain/general-digest.ts` lists what counts: `situationFacts` is the
  short document, `situationDigest` its canonical JSON. The engine keeps the
  SHA-256 of the one the last applied decision was given (`Meta.general_seen`),
  with that decision's own orders in it: they are no news.
- `Meta.general_recalls` is part of the digest. The engine adds one for a
  grant, a mode set by the operator, the retry after `degraded`, a connect,
  ticks returning after a timeout, a failed receipt (not `superseded`: a newer
  order replaced that one), an order closed or dropped at dispatch, and a
  general's decision with a rejected order. A new mission epoch clears the
  stored digest.
- A decision that failed, was discarded or never came back leaves no digest:
  the next look is a call. A call the object was awaiting when it was evicted
  never comes back: the object that starts next closes its decision as failed.
  An open call keeps the object in memory for up to 15 minutes
  (`durable_object_io_tasks_prevent_eviction` in `wrangler.jsonc`, charged as
  the object's duration), so a silent game and a late alarm do not cost the
  call; a deployment or a reset of the object still does.
- An early trigger (`event:…`, `sergeant:…`) is never compared.
- In a native-seat epoch (`hq_mode`) nothing else acts for the faction, so
  whatever adds to `general_recalls` also asks for an early look (`hq:look`),
  and so do a new revision (`hq:revision:…`) and a live task that is gone
  (`hq:task_ended:…`). They wait `generalMinSpacingMs` (10 s) from the last
  call, and the grant's pace still applies.
- The game changes the seat's options in steps, a second or two apart, and
  refuses a choice made from an older step. So the seat is asked only once the
  revision has stood still for `HQ_QUIET_SECONDS` (2.25), or has kept changing
  for 8 s (`hqSettledAt`). In an `hq_construction` epoch the first tick after a
  grant counts as a change: the game lists the sites to build on after it.
- The game also takes an option off its list while something is in its way
  (the engineer truck is not free, a squad is still being raised) and lists it
  again seconds later. The seat remembers the last eight situations (options,
  tasks and `general_recalls`, as in `general_seen`) its general answered with
  no choice (`general_answered`). One that comes back within
  `GENERAL_MAX_SILENCE_SECONDS` is a look without a call, for `hq:revision:…`
  and for the interval. A task that ends empties the list, and so does a change
  of the two facts below; a trial after `degraded` does not read it.
- The native seat's look compares its options, its live tasks without their
  activity and the recalls, and two yes/no facts when the addon says them
  (`hqWatched`): whether a new task would get a squad (one is free, or the
  supplies beyond `kept` pay for one) and whether the win timer runs. The
  numbers themselves are not compared.
- `GENERAL_MAX_SILENCE_SECONDS` (300) after the last decision the general is
  called at its next look whatever the digest says. At or below the interval,
  every look on the interval is a call, which is the behaviour before the
  digest existed. On the native seat the same time is also how long an answer
  with no choice stands (above): there a look for `hq:revision:…` can still
  pass without a call.
- A look without a call spends no request and writes no decision row. It
  rewrites one line of the session's notes (`SessionDetail.notes`, the war
  room's log), stamped with the time of the last look and starting
  `general: nothing new since its last decision`; the line counts the looks
  and says when the first was. Each run of such looks has one line.

## Under fire

While any squad has a known enemy within `contactRangeMeters` (600 m), the
calls are paced so a grant lasts its time (`PRODUCT.md` section 5.3):

- A soft wake (triage, a sergeant's escalation, an urgent event routed
  directly) and a scheduled look are answered `GENERAL_UNDER_FIRE_SECONDS`
  (90) after the general's last call. A hard wake, `group_destroyed` or a held
  objective lost (`lost:<id>`), waits only `generalMinSpacingMs` (10 s) from
  the last call and replaces a pending soft one (`Meta.general_early_hard`).
- One classify round per `SERGEANT_ROUND_SECONDS` (60), stamped in
  `Meta.sergeant_round_at_ms`; events wait for it in `Tactical.untriaged`.
- The grant's pace: by a share of its time, the requests used may not exceed
  six plus that share of the budget (`pacedAllowance`). A soft call needs one
  request inside it, a sergeant round one besides the general's; a hard call
  ignores it. A grant for later missions is paced over its whole time, not
  per mission. When a look that has something new to ask about finds the
  general's next call more than an interval away (`outOfPace`), the rules get
  the cycle (`rulesMeanwhile`, trigger `paced`).
- `nextAlarmAt` sets the alarm to the first of these times, not to every tick.

The scripted session `under-fire` (`eval/scenarios.ts`) is the measure: ten
minutes, an urgent event in every 5 s tick, a model that always escalates. It
records 8 general calls and 10 sergeant rounds; before the pacing the same
script spent its 60 requests in 3 min 25 s.

An accepted attack or sweep whose squad has stood within 300 m of its
objective for `ATTACK_STALL_MS` (five minutes, `src/brain/orders.ts`) with no
capture running is closed at dispatch as failed, `attack_stalled`
(`Tactical.held_up` holds when each was first held up). Its assignment ends,
the objective's known defenders (`Tactical.defended`, `src/brain/strength.ts`)
are raised to the strength of the squads held there, the notes say so, and the
general's next look is a call.

## An objective a squad cannot get to

A failed receipt of a move, attack, sweep or defend that names an objective
is remembered in the group's memory, `GroupMemory.setbacks`
(`src/brain/setbacks.ts`), whichever decider gave the order:

- `destination_not_reached` keeps the rule commander from sending that group
  to that objective for `UNREACHABLE_COOLDOWN_MS` (15 min), to attack it or to
  hold it; so do `TIMEOUTS_BEFORE_COOLDOWN` (2) `order_timeout`s in a row on
  its orders there (the addon times out only a move, attack or sweep). The
  notes say when the wait begins. A completed order there forgets it, and it
  no longer counts once the group is `UNREACHABLE_NEARER_METERS` (200 m) nearer
  to the objective than where it stood when the wait began (`Setback.from`).
- During the wait the rules give the group the next-best target, or with none
  the nearest held objective it can reach, and the intent says
  `<group> could not get to <objective> lately.` A squad gathering for an
  assault gathers at the held objective nearest the target that it can reach.
  A group that can reach none of them gets no order and stays where it is, and
  a reinforcement does not wait for it. A
  garrison above the doctrine's share does not hand back a defender that has
  nothing it can attack.
- A squad that is stuck on its way (`isStuck`, `src/brain/standstill.ts`) is
  remembered the same way before each decision of the rules (`stuckSetbacks`,
  `src/brain/rules.ts`): it has not moved for two minutes, is more than 300 m
  from where its order sends it, and no enemy, casualty or capture explains it.
  The replay case `eval/fixtures/replay/rule-squad-stuck.json` covers it.
- The memory goes with the tactical document through `session-repository.ts`;
  a session stored before the key existed has none.

The Tear model `tear/commander/unreachable.tear.ts` answers every attack with
`destination_not_reached` or `order_timeout`, and every hold with
`destination_not_reached` (issue 73), and checks that the same squad is not
sent to the same place again.
