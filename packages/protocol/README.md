# @stavka/protocol

Protocol v1 between the Arma Reforger addon (`mods/Stavka`) and the Commander,
as Effect Schemas. The reference is the addon source; `PRODUCT.md` section 7
has the overview, and the Commander replay (`pnpm eval -- --replay`) decodes real
engine bodies from `host/captures`.

Bodies are decoded closed: a key the schema does not name is refused (HTTP 400,
which stops the addon's bridge), not stripped. A new key is therefore additive
only together with a way to ask for it.

## The session a game names

Added 2026-12-23, protocol version unchanged, no new key.

- `mission_epoch` is at most a day ahead of the Commander's clock in seconds
  (`MAX_EPOCH_AHEAD_SECONDS`): a connect or a tick with a greater one is
  refused (400). The host image stamps every game process with its clock in
  seconds, kept above the last epoch it gave out, and a reloaded world adds one
  (`host/README.md`, "The mission epoch"), so an honest epoch is the time or
  a few seconds more; a server that is not stamped counts from 1. A session
  never goes back to a lower epoch, so one far ahead would shut every later
  game process out of it. The day is for a game host whose clock is wrong: it
  covers a clock set to local time (at most 14 hours ahead) and the epochs the
  image keeps above one it gave out while the clock was ahead. A host further
  ahead than a day is refused until its clock is right.
- A session starts only under a `session_id` and a `faction` that a path of
  the operator API can name: each at most 100 characters
  (`MAX_ADDRESS_LENGTH`), not `.` or `..`, and with no half of a surrogate
  pair. A connect that would start a session under any other is refused (400):
  the owner could not open it, grant it AI command or end it. Every other text
  keeps the 128 characters of `StavkaWire.IsText`. A session that exists keeps
  its id and faction, whatever they are.

## Whether an objective can be taken now

Added 2026-12-10, protocol version unchanged.

| Where                                                                 | Key                                  | Meaning                                                                                                                                                           |
| --------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tick reply, `config_updates`                                          | `report_capturable: true` (optional) | The Commander reads `capturable`. The addon then sends it from its next tick, for the rest of the game process. An addon that does not know the update ignores it |
| Objective, in `snapshot.objectives` and `changes.objectives_upserted` | `capturable` (optional boolean)      | Whether the commander's faction can take this base now                                                                                                            |

`capturable` is sent only by an addon that was asked, and only on a campaign
base the faction does not hold:

- `true`: with the faction's squads in the base's capture area the engine
  would run its capture timer. The base has a seizing component (a headquarters
  has none), the faction may capture bases, and the base is in radio range of
  the faction's network.
- `false`: it would not. Squads sent there make the base `contested` and
  nothing else, for as long as they stand in it.
- absent: unknown. A base the faction holds, a planning objective made with
  `set_objective`, an addon that was not asked or does not know the key.
  Absent is never read as `false`.

The addon takes the value from the engine's own tests in
`SCR_CampaignSeizingComponent.EvaluatePrevailingFaction`
(`scripts/Game/GameMode/Components/SCR_CampaignSeizingComponent.c`, game
1.9.0.47): `SCR_Faction.CanCaptureBases()` and
`SCR_CampaignMilitaryBaseComponent.IsHQRadioTrafficPossible(faction)`.

Every pairing of old and new works: an old Commander never asks, so a new addon
sends the bodies it always sent; an old addon ignores the request, so a new
Commander sees no `capturable` and treats every objective as it did before.

## A squad a player has

Added 2026-12-11, protocol version unchanged.

| Where                                                              | Key                                      | Meaning                                                                                                                                                                 |
| ------------------------------------------------------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tick reply, `config_updates`                                       | `report_player_control: true` (optional) | The Commander reads `controllable` and `group_control_returned`. The addon then sends them, for the rest of the game process. An addon that does not know it ignores it |
| Group, in `snapshot.friendly_groups` and `changes.groups_upserted` | `controllable` (optional boolean)        | `false` while a player has the squad; absent otherwise                                                                                                                  |
| Event `type`                                                       | `group_control_returned`                 | The player let the squad go; it takes orders again                                                                                                                      |

"Has" is decided by the addon (`StavkaGroups.PlayerHold`, `mods/Stavka/README.md`):
a player in the group, or a player controlling one of its characters. While it
lasts the squad's order has failed with `control_lost` and every order to it
fails with `group_not_controllable`. A player who recruits a soldier does not
have the squad: the squad keeps its order, and `strength.current` leaves that
soldier out, with no `casualty` event, until the soldier comes back. An addon
from before 2026-12-23 said `controllable: false` for that too.

- An addon that was asked sends the row with `controllable: false` in the tick
  the takeover is seen, with a `group_control_lost` event, and resends the row
  without the key, with `group_control_returned`, when it ends.
- An addon that was not asked sends neither the key nor the new event: the
  squad's id goes to `groups_destroyed` while a player has it and the row
  comes back in `groups_upserted` afterwards. That is what an older Commander
  already saw, except that the squad now returns.
- `group_control_lost` without `controllable: false` on the row still means
  what it did: the group is gone or changed faction, and does not return.

Every pairing of old and new works, as for `capturable`. The app's game
ingress decodes the same schemas, so it must carry this version before a
Commander that asks is deployed behind it.

## The native commander seat

Added 2026-12-15, protocol version unchanged.

An addon can play the faction's own commander seat in the game's Conflict
mode instead of running squads: the model picks one of the native HQ tasks the
game itself lists as legal, and nothing else.

| Where                                  | Key                                   | Meaning                                                                                       |
| -------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| `connect`                              | `hq_mode: true` (optional)            | This game process plays the seat. Set by the epoch's first connect; a later one must match    |
| `snapshot` and `changes` of every tick | `hq` (required in such an epoch only) | The seat, the options the game allows now and Stavka's tasks still live, complete             |
| Command                                | `select_hq_task`                      | `option_id`, `revision`: make or adopt that task. The only command such an epoch is ever sent |

`hq` is `{ revision, seat, options, tasks? }`:

- `seat`: `vacant` while the game's AI commander slot holds the seat
  (`SCR_Faction.GetCommanderId()` is 0), `player` while a human does. Nothing is
  selected for a `player` seat.
- `options` (at most 32):
  `{ option_id, kind, target_id?, label, position?, squads? }`. `kind` is
  `seize` or, only in an `hq_construction` epoch, `establish` ("Establish and
  logistics"). A `seize` option's `option_id` is `seize:<callsign>` and its
  `target_id` the base's objective id: it passes every check the game makes
  before its own AI commander creates a seize task, and Stavka has no live
  seize task on its base. A player commander may have left one there: selecting
  the option takes that task over instead of creating a second. `squads` comes
  only in an `hq_squads` epoch ("Squads on the seat's tasks").
- `tasks` (optional, at most 32):
  `{ task_id, kind, target_id?, state, squads?, activity? }` of the tasks
  Stavka created or took over that are still live. `state` is `created` or
  `assigned`; `squads` and `activity` come only in an `hq_squads` epoch.
- `revision` grows whenever the seat or the options change.

Fail closed, both ways:

- An older Commander refuses a connect with `hq_mode` (HTTP 400): the addon's
  bridge stops and the game keeps its stock AI commander.
- The Commander refuses (400) a tick of an `hq_mode` epoch without `hq`, a tick
  with `hq` in any other epoch (one a tick started without a connect included),
  and a connect that changes `hq_mode` within an epoch. A missed delta or a
  reconnect therefore cannot turn squad commands back on.
- In such an epoch the Commander runs no rule commander, no sergeant and no
  squad general, and replies with
  `config_updates: { report_outcome: true, report_ended_tasks: true, report_hq_facts: true, report_no_option: true }`.
  It sends
  `select_hq_task` only under a live grant in `llm` mode, one at a time, for an
  option the model was shown, at the revision it was shown, and only while the
  latest `hq` is still at that revision with the seat `vacant` and the option
  listed; otherwise the order is logged as rejected (`hq_revision_stale`,
  `hq_option_unavailable`, `hq_option_unknown`, `hq_seat_held_by_player`,
  `hq_grant_ended`, `hq_selection_pending`) and nothing is sent. A model answer
  that does not decode selects nothing, and no fallback acts in the seat. A revoke, a
  replacement grant or a mode switch voids a decision in flight and any
  selection not yet sent. The budget's last request is not wasted: its
  selection still goes out while the grant has not expired, though the
  session turns to `rule` for anything after it.
- The addon checks the game's eligibility again and answers `completed` with
  the native task id as `reason`, or `failed` with `hq_revision_stale`,
  `hq_option_unavailable`, `hq_seat_held_by_player` or `hq_native_refused`;
  any squad command there fails `hq_mode_legacy_disabled`. An addon without
  the mode answers `select_hq_task` as an unsupported command.

The model is shown the seat, the options, its live tasks and its recent
decisions of the same epoch with the game's answers. With each option it is
shown what the same tick's `objectives` say of the place, which is what the
faction's own map shows: `target_status`, the status of the base to seize, and
`distance_meters`, the straight line from the nearest base the map shows as the
faction's to that base or, for an `establish` option, to its site. From the
same tick it is also shown `bases_under_threat`, the bases the faction holds
that read `contested` or whose `capture_progress` is below 1, and
`players_online`, the `friendly` count of the mission's `player_count`; without
a mission the key is left out, never sent as 0. No enemy positions or counts.

The label of a `seize` option says `Seize control point <name>` when the base
is one of the control points that win the game, as the faction's map marks
them, and `Seize <name>` for any other. A note may follow with the base's own
radio range, as the game has it: `; relays radio <n> m around it`, so taking the
base brings the bases within that distance into reach, or `; relays no radio`
(harbours, piers and the airport). It is part of the option, so the
revision covers it. A label without the mark or the note, from an older addon,
only leaves the model to choose by distance.

The label of an `establish` option names the site and the base it leads to:
`Establish base at grid <grid> toward <name> (<distance> m)`. Three facts may
follow, so that the model can choose between goals: `; brings it into radio
reach`, when the new base's own radio reaches that control point, so that this
one build opens it; `; only players can take it`,
when AI squads cannot capture that base; and `; <n> builds toward it failed`,
the builds of this match that were meant to reach it and failed.

Besides its interval (45 s) and a new revision, the model is asked again after
the minimum spacing (10 s) when its selection failed or was closed, when a
grant or the mode changed, and when a live task is gone: a base taken changes
no option, so the revision does not say so.

- `status` `contested`: an enemy of the base's owner stands within the base's
  own radius, the engine's enemy presence. That radius is wider than the 50 m
  capture area (the addon logs it per base: `contested within … m`), so the
  commander's squads approaching a base of another owner make it `contested`
  well before they reach the capture area. It does not say a capture is
  running.
- `capture_progress`: the engine's capture timer. 0 while no capture runs,
  above 0 and below 1 (at most 0.99) while the faction's capture runs, 1 on a
  base the faction holds; on a held base it falls below 1 while an enemy's
  capture runs. A capture runs only while the attackers inside the 50 m area
  outnumber the defenders there; whenever they do not, it is interrupted and
  reads 0 again, and the engine credits the time already run when it resumes.
  A base takes about 30 to 100 s of running capture.

## What the seat wants

Added 2026-12-23, protocol version unchanged. `commander_status.intent`
(optional) in a tick's answer is what the model in the seat wants the faction to
do now, in its own words, for the faction's own players.

- It comes only in an `hq_mode` epoch, in mode `llm`, to a tick whose `hq.seat`
  is `vacant`, and only when it was decided under the grant in force. In every
  other answer the key is missing, and the addon shows nothing.
- It is the intent of the model's last decision in this epoch, and stands until
  the next one.
  A decision whose option was refused does not count.
- `PlayersLine`: 1–160 characters out of ASCII letters, digits, spaces and
  `.,;:!?'"()/+-`, with no space at either end. So nothing in it is markup, a
  format parameter or a string-table key to the game's text widgets. The
  Commander writes accents, curly quotes and dashes as ASCII, puts a space for
  anything else, and cuts a longer line at a word with `...`. The addon checks it
  again and shows none of a line that breaks the rule; the answer still counts.
- An older addon ignores the key; an older Commander never sends it.

It is for one side only. The answer goes to the session's own game process, and
the addon passes the line on to the players of that side and to nobody else.

## What the players read after the match

Added 2026-12-23, protocol version unchanged. `commander_status.players_debrief`
(optional) in a tick's answer is what the model in the seat wanted in the match
that is over, for the players of every side, on the game's own end screen.

- It comes only in an `hq_mode` epoch, and only in the answer to a tick the
  Commander applied that carries the game's own `mission.outcome` ("How the game
  ended"). No answer to any other tick has it, also after the owner ended the
  mission while the game goes on. So nothing of a plan leaves while a match runs.
- It is one to three `PlayersLine`s, built without a model from what the session
  kept of the epoch: `Opening plan:` with the intent of the first decision the
  model made in the seat, however long the match was; the game's result for the
  side (`It won.`, `It lost.` or `No winner.`) with the number of bases the
  faction's own map showed as held; and `Last plan:` with the intent of the last
  decision, when that is another. A decision whose option was refused does not
  count. A line that would be longer is cut at a word with `...`.
- The bases are counted in every tick the Commander applies from the first
  decision on, not only when the model decides. The second line names a high
  point (`Its high point came after 23 min with 6 bases. It ended with 4.`) when
  any such tick showed more than the tick that ended the game, with the game's
  clock of the first tick that showed that many. Otherwise it says the side
  grew to the end, or held the same number at its first decision and at the
  end. Bases held before the model's first decision are not counted.
- An epoch in which no decision of the model was applied has no key.
- The lines are of one mission epoch. The next one begins with nothing of the
  one before: not its plans, also not from an answer of the model that comes
  after the restart, and not its bases.
- The same tick sent again is answered with the same lines. A later tick with
  the outcome is answered from the same plans and the map that tick shows.
- An older addon ignores the key; an older Commander never sends it. The app's
  game ingress decodes the same schemas, so it passes the key on once it carries
  this version.

The addon may show it to every player, and only once its own game has ended.

## Two commanders in one game

Added 2026-12-16, protocol version unchanged, no new key.

One game process may play both sides: it connects twice with the same
`session_id`, `mission_epoch` and `mission_id` and the same credentials, once
per `faction` (e.g. `BLUFOR` and `OPFOR`), and sends each side's own ticks
and disconnect. The Commander keeps every side apart by `session_id` and
`faction`: commands (`c<epoch>-<seq>` are numbered per side and repeat
across sides), receipts, events, grants, decisions, debriefs and model
request ids. The addon keeps its own registries per side and never matches a
receipt or event of one side against the other's.

## How a native task ended

Added 2026-12-23, protocol version unchanged.

A task that is over leaves `hq.tasks`, which does not say how it ended.

| Where                             | Key                                   | Meaning                                                                                                                             |
| --------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Tick reply, `config_updates`      | `report_ended_tasks: true` (optional) | The Commander reads `hq.ended_tasks`; it asks in a native-seat (`hq_mode`) epoch. An addon that does not know the update ignores it |
| `hq`, in `snapshot` and `changes` | `ended_tasks` (optional, at most 32)  | The tasks of `hq.tasks` that ended, oldest first; absent when there are none                                                        |

An entry is `{ task_id, kind, target_id?, outcome, reason? }`:

- `outcome` is the final state the game set on the task: `completed`,
  `cancelled` or `failed`. `deleted` says that the game holds the task no longer
  and set no final state.
- `reason` is what the game showed at that moment, as a short text
  (`mods/Stavka/README.md` lists them), or `Stavka cancelled it: …` for a task
  the addon itself cancelled. It is absent when neither says anything: the addon
  never guesses.

The addon sends an entry on every tick until one that carried it is
acknowledged, and keeps the newest 16. The Commander takes the entries of every
tick it answers with 200, also of a delta it could not apply. An entry it
already has is a repeat and counts once, unless a tick showed the task live again
under the same id since and it is gone only now. It keeps the newest 32, as many
as a tick can carry.

Every pairing of old and new works: an old Commander never asks, so a new addon
sends the `hq` it always sent; an old addon ignores the request, and the
Commander then says of a task's end what it said before, with no reason. The
app's game ingress decodes the same schemas, so it must carry this version
before a Commander that asks is deployed behind it.

## What the seat is told

Added 2026-12-23, protocol version unchanged.

The seat's model chose without the game's win rule, without the radio ranges
that decide which base a capture opens, and without what a squad costs. The
addon says them when asked.

| Where                                   | Key                                | Meaning                                                                                                                                                    |
| --------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tick reply, `config_updates`            | `report_hq_facts: true` (optional) | The Commander reads the keys below; it asks in a native-seat (`hq_mode`) epoch. An addon that does not know the update ignores it                          |
| An objective that is a base of the game | `control_point` (optional)         | Whether the game counts the base for the win                                                                                                               |
| The same                                | `radio_range_meters` (optional)    | How far the base's own radio passes the faction's signal on. The game's 1 is a base that passes none on. Absent for a base the faction's map does not show |
| `hq`, in `snapshot` and `changes`       | `victory` (optional)               | `{ needed, total, hold_seconds, held, seconds_left? }`, below                                                                                              |
| The same, in an `hq_squads` epoch only  | `squads` (optional)                | `{ total, free }`: the seat's AI squads that live, and those of them that wait for a task                                                                  |
| The same, in an `hq_squads` epoch only  | `supplies` (optional)              | `{ available, kept, squad_price }`, below                                                                                                                  |

- `victory`: a side wins by holding `needed` of the `total` control points for
  `hold_seconds`. `held` is the game's own count for the faction now: a control
  point it holds and its radio still reaches. `seconds_left` is there only while
  the game's victory timer runs for the faction, and stands still while one of
  its points is being taken.
- `supplies`: `available` is the stock of the bases that raise squads (the
  headquarters and the held bases with a barracks), `kept` is what they keep of
  it for the faction's players and, at the headquarters, for a build, and
  `squad_price` is what one squad costs. One base pays a squad, so with several
  bases the sums are an upper bound.

None of them moves `hq.revision`. The Commander refuses (400) `squads` or
`supplies` in an epoch whose connect did not set `hq_squads`.

The Commander shows them to the seat's model only when they are there:
`control_points` (every control point with what the map shows of it and its
`reach`), `victory`, `squads` and `supplies`, and on a seize option and a live
seize task `relays_meters` and `opens`, the control points out of reach that
lie within that base's radio range (the game passes the signal on from every
base that hears it). `reach` is `held`, `offered` (a seize option or a live
seize task names it), `in_reach` (within `radio_range_meters` of a base the
faction holds, measured on the ground as the game does, with no task on offer
now: only players can take it and none is online, or the game's task limit) or
`out_of_reach`. Any held base counts, also one the headquarters' signal no
longer gets to. The instructions are the same text whether a fact is there or
not. A look calls the model again when a squad became free or payable, or the
win timer started or stopped, and not for the numbers alone. The session page
and `stavka session show` say where the win stands.

The game calls every base that was built in the match "Base". The addon names
it by its map square, as the option that made it was ("Built base at grid 39
61"), for every Commander: a name is any text.

Every pairing of old and new works: an old Commander never asks, so a new addon
sends what it always sent; an old addon ignores the request, and the model is
shown what it was shown before. The app's game ingress decodes the same schemas,
so it must carry this version before the addon that answers is installed.

## Why there is no option

Added 2026-12-24, protocol version unchanged.

A seat with nothing to choose sent `options: []` and no word why, so a side that
had lost its engineer truck stood still to the end of the match and nobody was
told. The addon says why when asked.

| Where                             | Key                                 | Meaning                                                                                                                               |
| --------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Tick reply, `config_updates`      | `report_no_option: true` (optional) | The Commander reads `hq.no_option`; it asks in a native-seat (`hq_mode`) epoch. An addon that does not know the update ignores it     |
| `hq`, in `snapshot` and `changes` | `no_option` (optional)              | `{ reason, count?, seconds? }`: why `options` is empty. Only then, and only from a seat that Stavka controls and that may build bases |

Every base the side could take now has its task, so `reason` says why no new base
can be ordered. It is the first of these that holds:

| `reason`            | Why                                                                      | `count`, `seconds`                                    |
| ------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------- |
| `building`          | One base is built at a time, and one is under way                        |                                                       |
| `cannot_build`      | Stavka builds no more in this match; the server's log says why           |                                                       |
| `held_back`         | It waits after a failed build, or every site left was given up after one | the sites given up; when the first may be tried again |
| `no_truck`          | The side has no engineer truck                                           |                                                       |
| `no_squad`          | No squad is free to build, and none can be raised                        |                                                       |
| `no_supplies`       | The side does not have the supplies for a base                           |                                                       |
| `truck_for_players` | The truck is left to the side's players in the first minutes             |                                                       |
| `mined`             | There are mines on the truck's way to every site left                    | the sites                                             |
| `checking_sites`    | The game server still checks whether a truck can get to the sites        |                                                       |
| `capture`           | A capture under way brings the next control points into radio reach      |                                                       |
| `no_target`         | No control point is left that a new base would bring into radio reach    |                                                       |
| `no_site`           | There is no place left for a base toward the control points out of reach | those control points                                  |

It does not move `hq.revision`. The seat's model is not asked while there is no
option, so it is not shown the reason. The session page and `stavka session show`
say it after "Options: none", and the alarm (`apps/stavka/README.md`, "The
alarm") when the side also has no live task: `SessionSummary.hq_still` says
since when.

Every pairing of old and new works: an old Commander never asks, so a new addon
sends what it always sent; an old addon ignores the request, and the pages say
what they said before. The app's game ingress decodes the same schemas,
so it must carry this version before the addon that answers is installed.

## How the game ended

Added 2026-12-16, protocol version unchanged.

| Where                                       | Key                               | Meaning                                                                                                                      |
| ------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Tick reply, `config_updates`                | `report_outcome: true` (optional) | The Commander reads `outcome`; it asks in a native-seat (`hq_mode`) epoch. An addon that does not know the update ignores it |
| `mission`, in `snapshot` and `changes`      | `outcome` (optional)              | On every tick after the game ended, complete                                                                                 |
| `disconnect` with `reason: "mission_ended"` | `outcome` (optional)              | The same, once more, best effort                                                                                             |

`outcome` is `{ winner_factions, end_reason, own_result }`, taken only from the
engine's own end data (`SCR_GameModeEndData` given to `OnGameModeEnd`):

- `winner_factions` (at most 8, unique): the winners as protocol faction names,
  `[]` when the game named none.
- `end_reason`: the engine's `EGameOverTypes` name, verbatim.
- `own_result`: for the envelope's `faction`: `won` when it is a winner, `none`
  when there is none, `lost` otherwise. A body whose `own_result` does not fit
  is refused (400), and so is an `outcome` on a disconnect of any other reason.

An addon sends no `outcome` when the engine gave no end data, and never makes
one up. The Commander:

- takes an outcome only from a tick it applied: a delta it answers with
  `request_full_snapshot: true` is not taken, so the addon keeps its bridge
  until a tick at or after the end is answered without it;
- keeps the first outcome of the epoch; a later different one is noted and
  never shown;
- ends the side's mission with the first one, in that tick, as a
  `mission_ended` disconnect would: no command in that reply or after, a
  native seat reads `rule`, and the final debrief is written once.

Every pairing of old and new works: an old Commander never asks, so the addon
never sends the key; an old addon ignores the request.

## Squads on the seat's tasks

Added 2026-12-16, protocol version unchanged.

| Where     | Key                          | Meaning                                                                                 |
| --------- | ---------------------------- | --------------------------------------------------------------------------------------- |
| `connect` | `hq_squads: true` (optional) | Only with `hq_mode`: the game's own AI squads carry out the native tasks Stavka creates |

- Set by the epoch's first connect; a later connect that changes it, and one
  with `hq_squads` without `hq_mode`, are refused (400). An older Commander
  refuses the key: the bridge stops and the game keeps its stock AI.
- The addon runs squads only in an epoch whose `hq_squads` connect was
  accepted. The Commander still sends only `select_hq_task`; what squads do
  is the addon's, with the game's own catalog, supplies and limits
  (`mods/Stavka/README.md`).
- In such an epoch only, `hq.options[]` and `hq.tasks[]` may carry
  `squads`: `can_capture` or `cannot_capture`, from the base's own
  `SCR_CampaignSeizingComponent` (`cannot_capture` when its capture requires
  a player, the field `EvaluatePrevailingFaction` reads). Absent: unknown. A
  tick with `squads` in any other epoch is refused (400). The model and the
  owner are told that a `cannot_capture` base needs players.
- A grant on such an epoch must acknowledge the squads
  (`GrantRequest.hq_squads: true`), and a grant that acknowledges squads an
  epoch does not run is refused, so no grant made without seeing them lets
  squads act.

## Establish and logistics

Added 2026-12-16, protocol version unchanged.

| Where          | Key                                | Meaning                                                                       |
| -------------- | ---------------------------------- | ----------------------------------------------------------------------------- |
| `connect`      | `hq_construction: true` (optional) | Only with `hq_mode` and `hq_squads`: the seat may create Establish tasks      |
| `hq.options[]` | `kind: "establish"`, `position`    | A site the game's own Establish task offers; `target_id` is the base it faces |
| `hq.tasks[]`   | `activity` (optional)              | What the addon reports doing for a task now, in any `hq_squads` epoch         |

- Set by the epoch's first connect and fixed for it, like `hq_squads`; refused
  (400) without both `hq_mode` and `hq_squads`. A tick with an `establish`
  option or task in any other epoch, and one with `activity` outside an
  `hq_squads` epoch, is refused (400).
- `hq.revision` covers the seat and the options only, and only goes forward
  within an epoch: an applied tick with an older revision, or one that
  repeats a revision with a different seat or different options, is refused
  (400); an exact replay is answered as before, and a delta the Commander
  cannot apply still only asks for a full snapshot. An
  option's id never changes meaning under one revision, and a selection is
  bound to the revision the model saw. A connect in the same epoch (after a
  lost connection) keeps that floor: a restarted game process or reloaded
  world must connect with a new, greater `mission_epoch`, as its tick ids,
  receipts and grant are the old epoch's too. Activity, task state and supplies
  never bump the revision, and a change of `activity` alone neither wakes the
  model nor changes what it last saw.
- One Establish at a time per side: while a task of kind `establish` is
  live, the Commander shows the model no `establish` option and refuses a
  selection of one (`hq_establish_open`), and a model's answer naming an
  option it was not shown is `hq_option_unknown` even if the same revision
  lists it by now; with only such options it does not call the model at all. The addon lists an `establish` option only while it
  can serve it (the game's starter engineer truck is free of players, and a
  worker squad is alive or may be recruited under the `hq_squads` rule), and
  cancels a live Establish task through the game when it no longer can.
- `activity` is a closed object of at most 256 bytes: `groups` and
  `members_alive` (the AI squads on the task), `stage` (`moving`,
  `capturing`, `holding`, `building`, `awaiting_supplies`,
  `awaiting_capacity`, `idle`), and on an Establish task `supplies`
  (`delivered`, `required?`), `vehicles` and `build` (`value`, `required`).
  It is never success: only the game's objectives say a base was taken or
  built.
- A grant on such an epoch must acknowledge the construction
  (`GrantRequest.hq_construction: true`) after the owner has seen what it
  spends (`HQ_CONSTRUCTION_GRANT` in `apps/stavka/src/ui/session-view.ts`).

## Reading a contact

One contact is one enemy soldier or vehicle that a commanded squad perceives:
`estimated_count` is always 1 and an enemy squad is as many contacts as its
members were seen. Enemies nobody perceives are in no contact, so a count of
contacts is a floor, never the enemy's strength. The addon does not group
contacts by enemy group: which soldiers form a group is not something a squad
perceives. The Commander adds them up per base and per squad itself.

## Failure reasons

`KNOWN_FAILURE_REASONS` (`src/commands.ts`) lists every `reason` the addon puts
on a `failed` receipt. `destination_not_reached`: the engine gave up a move,
attack, sweep or defend while the squad was still more than the order's radius
plus 50 m from its destination, a defend only while its squad had not yet
reached its post, and the one repeat of the order the addon makes by itself
ended the same way. `cannot_despawn_now`: a living player is near the squad a
`despawn_group` names. The Commander leaves that squad alone for five minutes
and tries another. `script_error`: an error in the addon's own script ended a
squad command; the game's log has it. An error in `select_hq_task` is answered
`hq_native_refused`.
