# Stavka development addon

Development-only addon `FC679038AE413B23`, depending on the playable Stavka
addon (`mods/Stavka`, `6A4B4D6187F605E0`). It holds all acceptance code: the
smokes, the first-order trials, their stand-in for the network and the evidence
they read. The playable addon does not know it exists; `pnpm mod:deploy` ships
only the playable one, and `pnpm mod:check` loads both.

The engine compiles both addons' `scripts/Game` into one module, this one after
Stavka, so this addon reaches in with `modded class` and `override` and the
playable one needs no hook:

| File in `scripts/Game/StavkaTools/` | What it is |
|---|---|
| `StavkaAcceptance.c` | Starts, updates and finishes the run the start parameters ask for, on `SCR_BaseGameMode`. With `-stavkaSmoke 1` no bridge starts from the profile, but for the two matches; without it the bridges start as they do alone, and one built on the fixture is refused |
| `StavkaEvidence.c` | What the runs read or switch inside Stavka's own classes: dropped waypoints, spawns and waypoints on the exact point asked for, a parked truck, receipts |
| `StavkaFixtureTransport.c` | Stands where the network would be and answers as the Commander would |
| `StavkaSmoke.c`, `StavkaOppositionSmoke.c` | The base smoke |
| `StavkaTrials.c` | The first-order trials |
| `StavkaCoreSmoke.c` | The run of the bridge's own rules |
| `StavkaJoinSmoke.c` | The run of a worn squad that joins another |
| `StavkaOffSmoke.c` | What a bridge does when the service refuses it or does not answer |
| `StavkaCaptureTime.c` | What the placed antenna costs a capture |
| `StavkaMatchesSmoke.c` | Two matches in one server process |
| `StavkaEvening.c` | Hours of matches in one server process |
| `StavkaWireSmoke.c` | What the bridge writes and reads, at its limits |
| `StavkaHq*Smoke.c`, `StavkaHqConstructionChecks.c` | The HQ runs below |
| `StavkaPatrolsSmoke.c` | The game's patrols beside both seats |
| `StavkaFramesRun.c`, `StavkaFrameCost.c` | What Stavka costs the server's frames: the run, and the clock with the parts it times |
| `StavkaHungRun.c` | A soldier's run from an unsafe area that never ends, given to a soldier by a run below |
| `StavkaReporter.c` | What a test needs to know about the players ("The report about the players", below) |

Two development files that used to ship with the playable addon are here too,
with the same resource ids and paths:

| File | What it is |
|---|---|
| `Worlds/StavkaGM_Arland.ent` | A child of Game Master Arland: no campaign, so no bases and no objectives. `StavkaSmokePlugin` opens it; no server run needs it |
| `Missions/Stavka_Conflict.conf` | A mission header on the base game's Conflict Arland. Nothing uses it: a public server names the base game's own mission |

The script directory is `scripts/`, lower case: the Linux server ignores
`Scripts/`.

## Running it

On the game host's throwaway check server, `pnpm mod:check` runs the base smoke
(`host/README.md`, "mod-check"). Every other run is a server started by
hand with both addons, `-addonsDir <directory with Stavka and StavkaTools>
-addons 6A4B4D6187F605E0,FC679038AE413B23`, a fresh profile without
credentials, and `-stavkaSmoke 1`. Without this addon the parameters do nothing.

| Added to `-stavkaSmoke 1` | Run | Result in `<profile>/profile/` |
|---|---|---|
| none, on `{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent` | Base smoke | `stavka-smoke-result.json` |
| `-stavkaSmokeChain 1`, same world | Base smoke, then two more bases | `stavka-smoke-result.json` |
| `-stavkaSmokeFirstOrder <trials>`, same world | First-order trials | `stavka-smoke-result.json` |
| `-stavkaSmokeCore 1`, same world | The bridge's own rules | `stavka-core-smoke-result.json` |
| `-stavkaSmokeJoin 1`, either world | A worn squad joins another near a player | `stavka-join-smoke-result.json` |
| `-stavkaSmokeOff 1`, same world | A service that refuses or does not answer | `stavka-off-smoke-result.json` |
| `-stavkaSmokeCaptureTime 1`, same world | What an antenna costs a capture | `stavka-capture-time-result.json` |
| `-stavkaSmokeNotice 1`, same world | What the players of both sides are told on Arland | `stavka-notice-smoke-result.json` |
| `-stavkaSmokeMatches none` or `grant` | Two matches in one process | `stavka-matches-smoke-result.json` |
| `-stavkaSmokeEvening <minutes>`, either world | Matches one after the other for hours | `stavka-evening-smoke-result.json` |
| `-stavkaSmokeWire 1` | What the bridge writes and reads, at its limits | `stavka-wire-smoke-result.json` |
| `-stavkaSmokeHq 1` | HQ seat | `stavka-hq-smoke-result.json` |
| `-stavkaSmokeHq 1 -stavkaSmokeHqDual 1` | Both seats | `stavka-hq-dual-smoke-result.json` |
| `-stavkaSmokeHq 1 -stavkaSmokeHqProvider 1` | Construction provider seam | `stavka-hq-provider-smoke-result.json` |
| `-stavkaSmokeHqOff 1` | The seat while the service refuses or does not answer | `stavka-hq-off-smoke-result.json` |
| `-stavkaSmokeHqNotice 1` | What players are told about who commands | `stavka-hq-notice-smoke-result.json` |
| `-stavkaSmokeHqAfterEnd 1` | What players read after the match | `stavka-hq-after-end-smoke-result.json` |
| `-stavkaSmokeHqSquads 1` | AI squads | `stavka-hq-squads-smoke-result.json` |
| `-stavkaSmokeOneSide 1` | Players may join one side only | `stavka-hq-squads-smoke-result.json` |
| `-stavkaSmokeHqLimits 1` | What squads may take and hold | `stavka-hq-limits-smoke-result.json` |
| `-stavkaSmokeHqChoices 1` | What the seat is offered and which task squads take | `stavka-hq-choices-smoke-result.json` |
| `-stavkaSmokeHqLapse 1` | What squads do when the seat is lost and back | `stavka-hq-lapse-smoke-result.json` |
| `-stavkaSmokeHqDrops 1` | What a squad does whose waypoint goes too early | `stavka-hq-drops-smoke-result.json` |
| `-stavkaSmokeHqBuilder 1` | What the squad does that built a base | `stavka-hq-builder-smoke-result.json` |
| `-stavkaSmokeHqWorn 1` | Squads that cannot do their task any more | `stavka-hq-worn-smoke-result.json` |
| `-stavkaSmokeHqRecruit 1` | Where squads are recruited after the first control point | `stavka-hq-recruit-smoke-result.json` |
| `-stavkaSmokeHqAside 1` | Where squads stand up at every base | `stavka-hq-aside-smoke-result.json` |
| `-stavkaSmokeHqEnds 1` | How the seat's tasks end | `stavka-hq-ends-smoke-result.json` |
| `-stavkaSmokeHqAwake 1` | Squads far from every player | `stavka-hq-awake-smoke-result.json` |
| `-stavkaSmokePatrols hold`, `roam` or `off`, with `-stavkaHqStockFlags 1` | The game's patrols beside both seats | `stavka-patrols-smoke-result.json` |
| `-stavkaSmokeHiddenBase 1`; with `-stavkaSmokeHiddenBaseSquads 1` on the Arland world | Which built bases the Commander is told of | `stavka-hidden-base-smoke-result.json` |
| `-stavkaSmokeHqErrors 1` | What one script error costs | `stavka-hq-errors-smoke-result.json` |
| `-stavkaSmokeHqFacts 1` | What the seat is told once asked | `stavka-hq-facts-smoke-result.json` |
| `-stavkaSmokeHqLogistics 1` | Trucks, supplies and construction | `stavka-hq-logistics-smoke-result.json` |
| `-stavkaSmokeHqHandback 1` | Construction after a takeover | `stavka-hq-handback-smoke-result.json` |
| `-stavkaSmokeHqVisit 1` | Seize tasks a player commander leaves | `stavka-hq-visit-smoke-result.json` |
| `-stavkaSmokeFrames match`, `stock` or `sites` | What Stavka costs the server's frames; a measurement, no verdict | `stavka-frames-result.json` |
| `-stavkaSmokeHqPlayer 1` | A real player takes the role | `stavka-hq-player-smoke-result.json` |

The HQ runs use `{9DF143A76F5C6461}worlds/MP/CTI_Campaign_HQC_Eden.ent`.
`-stavkaSmokeFailure 1` makes the base smoke fail on purpose; `-stavkaRunId`
and `-stavkaSourceHash` are copied into its result.

## The bridge's own rules

`-stavkaSmoke 1 -stavkaSmokeCore 1` runs `StavkaCoreSmoke.c`, about six minutes.
A direct-squad bridge talks to `StavkaFixtureTransport.c`. The run checks which
of a mission's groups are adopted, 8193 orders in one epoch with old ones asked
again, the manpower of a spawn whose squad is destroyed, ordered or despawned
while it forms up, that eight squads asked for under an engine AI limit of 40
and one asked for in its last tenth leave a player's barracks open, that at that
limit a worn squad goes only when a new one fits in its place, what a base
out of radio range says with and without a squad at it, that a squad at its
first objective reads `idle`, that an enemy killed 700 m from every squad stays
a contact, and that a move to a place where one of the squad's soldiers already
stands lasts until its leader is there. Last, a 409 stops the bridge while two
squads capture a base: the capture ends, the base asks for a player again and is
not taken in the next 45 s. Then a registry of its own places antennas: at a
base where the engine finds no clear ground for ten seconds, and at one whose
antenna is deleted. No client is connected, so an enemy player's absence from
`player_count` is not shown.

## A worn squad joins another

`-stavkaSmoke 1 -stavkaSmokeJoin 1` runs `StavkaJoinSmoke.c`, about six minutes
on either world: what `despawn_group` does where a player would see the squad
vanish (`mods/Stavka/README.md`, "Nobody sees a squad vanish"). A soldier of
another squad stands in for the player. Five pairs of a worn squad and one of
four stand 90 m apart, on open dry ground. The run checks:

- Two soldiers, one of them at a tripod machine gun, join. The other squad has
  six at once and keeps its post and its order; the two keep their weapons and
  get there; the empty group goes, no loss is reported, the order is answered
  `completed` and the wire has the one squad gone and the other with six.
- With as many squads as the commander may have, a spawn is refused; a worn
  squad joins and the same spawn forms up.
- No join, and the order fails, while a player leads either squad or has
  recruited a soldier of it, while the other has a waypoint of somebody else's,
  with a soldier in a car, and of three soldiers with four. Each time the same
  squad joins once that is over. Nor does a squad in deep water join one on the
  shore.
- One joiner is held where he is: after three minutes he leaves the squad, with
  no loss reported, and stands there while the player is near. A player recruits
  him and lets him go again: he goes once no player is near.
- One is unconscious for that long and one is held where he is under fire: both
  stay in their squads. The first wakes and walks there. The other leaves the
  squad a minute after the fire ends. Then the bridge stops: he too stands there
  while the player is near, and goes afterwards.
- A whole squad of four takes nobody in. With two of them lost two others join
  it, and its full strength is still four.
- `StavkaFootWay` alone: a way over open ground and up a bank, none through deep
  water or up a cliff. The cliff is a step the run adds to the ground it reads.

No client is connected: what a player sees of it is not shown.

## A service that refuses or does not answer

`-stavkaSmoke 1 -stavkaSmokeOff 1` runs `StavkaOffSmoke.c`, about seven minutes
on Conflict Arland. It first reads what the log would say of a profile that is
not there, is turned off, is not JSON, lacks a key, has a wrong value or has
misspelt keys (`StavkaConfig.Off`, from a file of its own), and that no line
holds a value of the profile. Then direct-squad bridges, one after the other,
talk to `StavkaFixtureTransport.c`. An HTTP 401 and a 403 at the first connect
each stop a bridge after one request, and bases need a player again. A third
bridge gets no status at all three times and connects once the fixture answers;
then a 503 and a 401 at its ticks leave it running, with AI squads alone still
able to take a base, and it goes on with the same session and no new connect.
Last, a 403 at a tick is waited out too, the run moves the start of that wait
ten minutes back (not the clock), and the next 403 stops the bridge.

Later bridges stand for later matches of the same server process. A 401 at the
connect of the next one is final, since the keys were just refused for the whole
wait. Once a connect is accepted, a 401 at the next bridge's connect is waited
out, and one for other keys stops the bridge at once. A connect that arrives cut
off twice (400 `MALFORMED_BODY`) is sent again and accepted; one that always
does stops the bridge after four requests; a map comes again 30 s later. A tick
that was no JSON when it was sent is built again at once, and so is one that
arrives cut four times. One whose answer was lost and whose next four tries
arrive cut is sent a sixth time byte for byte, which the fixture, like the
Commander, takes only so. Last, the orders: a move and a spawn whose reply comes
a minute after its tick (the run moves that tick's start) fail as
`order_too_old` and cost nothing, a move whose reply comes 27 s after it, as
after one lost answer, runs, and a spawn at a base of the other side fails as
`spawn_not_at_held_objective`.

Then what is not worth a match. A map refused with a 413 is not sent again, one
answered 503 every time is sent three times, and the ticks go on around both. A
401, ten minutes of 503 (the run moves the start of the wait) and another 401
are not a key refused for ten minutes. And a bridge whose first tick after the
match's end gets a 409 still disconnects with the result.

`-stavkaSmoke 1 -stavkaSmokeHqOff 1` is the same file on the HQ world, about two
minutes: one bridge in the US commander seat under a grant. Three ticks answered
503 lend the seat to the game and the next answer takes it again; three answered
401 do the same, on the same session. Then a selection whose reply comes a
minute after its tick fails as `hq_revision_stale`, and the next one makes its
task. From one of the starting places the game draws, no base is in reach and
there is nothing to select; `-stavkaReportStart US_5375_11057,USSR_2745_4033`
starts the US at another.

The run checks what the bridges do. What the owner reads is in the server log
of the same run, after `[Stavka] ` (`mods/Stavka/README.md`, "When Stavka does
not command"). To see a server say the lines for a profile, start it with
`-noBackend`, that profile and no `-stavkaSmoke`; one whose keys are the word
`placeholder` connects to nothing and says that the service does not answer.

## What the bridge writes and reads

`-stavkaSmoke 1 -stavkaSmokeWire 1` runs `StavkaWireSmoke.c`, about two minutes
on the HQ world. No request leaves it: the run calls `StavkaWire`, the snapshot
and the bridge's builders and reads what they return.

- How the engine reads and writes what the wire rests on: escapes, characters
  of several bytes at the end of a text and at the cut, the spaces `Trim` takes
  off, numbers with many digits, too large, or not numbers.
- Replies: every optional key present and absent, unknown keys at each level,
  another order of keys, 64 orders with the longest texts, and an order the
  bridge cannot read between two it can.
- The end of a match for each side under each name `stavka.json` may give it: the
  winner is never named as this side when this side lost.
- The largest bodies, each under the 900,000 bytes the bridge may send:
  Everon's terrain, both HQ seats with every list full, and the direct squad
  bridge at its own ceilings.

The bodies are left in the profile as `stavka-wire-<bridge>-<body>.json`, to be
sent to a built Commander. What the Commander takes is held by
`tear/commander/addon-limits.tear.ts` and `addon-recorded.tear.ts`.

## Two matches in one process

`-stavkaSmoke 1 -stavkaSmokeMatches none` (or `grant`), about seven minutes on
the HQ world, needs a placeholder `stavka.json` in the scratch profile with
`hq_mode`, `hq_squads`, `hq_construction`, `"engine_faction": "US"` and no
credentials. The bridge starts from it in each match as on a server, but talks
to `StavkaFixtureTransport.c`. The first match gets a grant, a selection and a
squad, and is then restarted with `GameStateTransitions.RequestScenarioRestart`,
the way an administrator restarts one: the game mode never ends. The second gets
a 401 at its first connects, as while a key is replaced, and must go on asking,
then start in the next epoch with nothing of the first. With `grant` it gets a
grant after a minute. With `none` it gets none until after the 300 s window
(the run moves the window's start, not the clock): the game's AI commander acts
and a player can take the role meanwhile, the bridge ticks about every 30 s, and
the late grant takes the seat. A random start may offer the US no base; such a
run is `inconclusive`.

## A long evening

`-stavkaSmoke 1 -stavkaSmokeEvening <minutes>` plays matches one after the other
in one server process until that many minutes have passed since its start, as a
server does that nobody plays on. It is for what only time shows: things that
grow, squads that stop, a second match unlike the first.

- It needs a `stavka.json` in the profile with the word `placeholder` for each
  credential. The profile decides what is played: `hq_mode`, `hq_dual`,
  `hq_squads` and `hq_construction` on the HQ world for both seats with
  construction, or none of them on `StavkaConflict_Arland` for direct squads.
- Every match starts its bridges from that profile, on `StavkaFixtureTransport.c`.
  After a minute the fixture grants, and a scripted commander gives orders every
  ten seconds. A seat gets a building site as soon as one is offered and two live
  Seize tasks; direct squads are raised to the profile's limit, go in threes and
  more to the nearest base that can be taken, hold up to four taken bases, and are
  replaced at half strength. It is no model and not the Commander's own rules: what
  it leaves undone says nothing about them.
- A match ends as the game ends it, or after `-stavkaSmokeEveningMatch <minutes>`
  (default 120) with the game's own end for a time limit. The game then loads the
  world again by itself, after 75 s or as `-autoreload` says.

Only the start of each match is asserted: every side the profile asks for has its
bridge, connected in the next epoch and in control of its seat. The rest is for
reading. Each minute the console log gets these lines, all with `min=` (since
the server's start) and `match=`:

| Line | What it says |
|---|---|
| `server` | Frames of the minute in whole milliseconds (`p50`, `p99`, `max`, `over50` their number above 50 ms), active AI of the engine's limit, all tasks of the game |
| `bridge` | One a side: ticks, bytes of the last one, failed requests, orders given, receipts and other records kept, bases and control points held |
| `seat` | The seat: who has it, options offered, supplies of the headquarters, builds begun and `built`, deliveries by stage, what the truck source says |
| `squads` | Live tasks of all kept, how many have a squad (`manned`), squads and soldiers, squads by phase, and the executor's counters since the match began |
| `task`, `squad` | Every live task as `id:state:squads:recruited`, every squad as `id:phase:soldiers:x,z:task` |
| `bases` | Every ten minutes and at the end: each base as `id:owner:kind:verdict:supplies` |

How to read it: a number in `server` or `bridge` that is higher at the same
minute of a later match grows with the process; one that rises all through a
match grows with the match. A squad whose place does not change while its phase
is `moving` has stopped. A task with no squad for long is `manned` below `tasks`.
Order lines name every base anybody was sent to; the others in `bases` nobody
went for. The engine's own `-logStats` lines beside them have its memory.

## First-order trials

`-stavkaSmoke 1 -stavkaSmokeFirstOrder <trials>` runs the first-order trials
(`StavkaTrials.c`) in place of the smoke: each trial spawns a squad on the
headquarters' origin, orders it at once to attack the nearest base that is
not the commander's, watches it for 40 s and counts the waypoints the engine
dropped. `-stavkaTrialDelay <seconds>` waits before the order and
`-stavkaTrialKeep 1` leaves the squads in the world. `-stavkaTrialEnter 1`
first orders each squad onto the headquarters' origin, so the trial's order
finds it where an order aimed at a base leaves a squad. `-stavkaSpawnAsAsked
1` and `-stavkaWaypointsAsAsked 1` put squads and waypoints exactly on the
point asked for, as before this change: the "before" counts. The result is
`first_order` in `stavka-smoke-result.json`. Counts on game 1.9.0.47 are in
pull request 49.

## What an antenna costs a capture

`-stavkaSmoke 1 -stavkaSmokeCaptureTime 1` runs `StavkaCaptureTime.c`, about ten
minutes. One squad of six stands in the nearest base it can take, and the base is
given to the other side before each of five captures: without an antenna, with
the one the bridge places, with its two nearest bases held by the same owner,
with an antenna at all three, and without again. The result,
`stavka-capture-time-result.json`, has the seconds of each, the engine's own
timer, and the services and radios it counted. It measures and asserts nothing
about the numbers; `PRODUCT.md` section 8 has them.

## A player takes a squad

A check has no client, so the smoke (`StavkaSmoke.CheckPlayerControl`) uses a
player id no client holds and otherwise the engine's own calls:
`SCR_AIGroup.AddPlayer` and `RemovePlayer` on the squad, and for recruitment a
group of players made by `SCR_GroupsManagerComponent.CreateNewPlayableGroup`
with its slave group, then the two server calls a client's recruit and
dismiss commands end in (`AddAgentFromControlledEntity` with
`AskAddAiMemberToGroup`, `RemoveAgentFromControlledEntity` with
`AskRemoveAiMemberFromGroup`). What it cannot show is in pull request 49: a
real client's group menu and commanding menu, and the Game Master's take
control. It also asserts that a group of another faction is not controllable.

For recruitment it asserts that the squad keeps its order and waypoint without
the recruited soldier, that the soldier goes back when dismissed and when the
player leaves, that a player who joins the group still takes the squad, and
that a squad whose every soldier is recruited ends as `control_lost`, not as
destroyed. On the addon before 2026-12-23 these fail: one recruited soldier
took the whole squad.

## The native HQ seat

It needs no network, no credentials and no player:

```bash
podman run --rm --network none -v stavka-reforger-server:/reforger:ro \
  -v <dir with Stavka and StavkaTools>:/addons:ro,Z -v <scratch profile>:/profile:Z \
  --entrypoint sh localhost/stavka/reforger-server:latest -c \
  'cd /reforger && exec ./ArmaReforgerServer -server "{9DF143A76F5C6461}worlds/MP/CTI_Campaign_HQC_Eden.ent" \
   -profile /profile -addonsDir /addons -addons 6A4B4D6187F605E0,FC679038AE413B23 \
   -maxFPS 60 -noBackend \
   -stavkaSmoke 1 -stavkaSmokeHq 1 [-stavkaSmokeHqFaction US]'
```

Add `-stavkaSmokeHqDual 1` for both seats: `StavkaHqDualSmoke.c` starts two
real bridges from a dual-mode config and puts `StavkaFixtureTransport.c` where
the network would be. The fixture answers as the Commander would; the
bridges' own connect, tick, receipt, grant, handback, outcome and disconnect
code runs unchanged, and `StavkaRuntime.Start` (`StavkaAcceptance.c`) refuses a
fixture outside an acceptance run. After 60 s it checks, on what each bridge
sent: one session and epoch as BLUFOR and OPFOR; `hq_squads` accepted where a connect declared
it and got a 200, off where it was not declared; a grant by tick reply for
one side only; selections and receipts per side with the same command id; one
side's Commander silent for three ticks (the game's AI gets that seat and its
own task, the retries are the same bytes) and answering again (the seat is
Stavka's, the game's unclaimed task is gone); a player in one role; that each
side's players read what their own general wants and never the other's; one side's
Commander in mode `degraded` (the seat is lent, offers nothing, and comes back
no sooner than a minute after its last return); one side's grant ending (the seat
is lent, the bridge asks about every 30 s, and a new grant in the same match
takes it and selects again), then a 409 while it waits, which stops that bridge
for good; a later bridge whose `hq_squads` connect gets a 400 and stops, and
one whose connect answer is invalid until the fourth try, which keeps trying
and connects, while the other side runs on; the keys both sides share refused
for ten minutes on one side (the run moves the start of the wait), which stops
that bridge, then refused on the other, whose own wait begins; and the outcome of a native end
data on ticks and the disconnect. It also builds the
Seize label of every base in the world and compares its control point mark
with the game's own. It writes
`stavka-hq-dual-smoke-result.json`. No acceptance flag is ever set by hand.

After 60 s of world time, `StavkaHqSmoke.c` writes
`<profile>/profile/stavka-hq-smoke-result.json` with 27 assertions, six of
them on the map header flag; stop the container then. Its `status` is
`passed`, `failed`, or `inconclusive`. The start is random, so a match can
offer a faction no base. That match is `inconclusive`, never `passed`: its
`unproven` list names what it could not show. When the run's own faction has
no option, the run checks the no-action case instead:

- a selection is refused and adds no task;
- the seat stays held;
- after release, the game's own fill also finds nothing.

The proof of a selection still needs a `passed` run. With
`-stavkaSmokeHqStart 1` and a placeholder `stavka.json` in the scratch profile
(no credentials), two more assertions show the HQ start parameters override
that profile. On 1.9.0.42 every assertion passed for both factions:

| Faction | Fill paused for it | Other faction's tasks | Options at the start |
|---|---|---|---|
| USSR | 0 tasks | US had 2 | Spaniards Bay Pier |
| US | 0 tasks | USSR had 1 | Fisherman's Bay Harbor, Pier Laruns |

The selected task in the USSR run was the game's
`USSR_SeizeCampaignMilitaryBase_47`. The player-seat assertions set the role
through `SetFactionCommander(faction, 4242)`, a player id no client holds.
After the US release, the game's fill made the second task. A copy with the
`CreateSeizeTask` guard removed fails ("the seat lists bases the game would
task"), because the game had already filled them.

A server cannot see a client's map. What it can check, and does, is that
replication has the component with the header's flag (`Replication.FindItemId`):
without that no client gets it, whatever the server itself reads. That the
header, the popup and the line then show takes a client ("What players are told
about who commands").

With the map header (27 assertions), on 1.9.0.42:

- USSR passed twice.
- US passed three times.
- A copy that shows the header without a grant fails "no grant: the map
  header is the game's own".
- A copy that offers no option fails "no action: the game's own fill also
  finds nothing to task". A genuine no-base start has not come up in these
  runs; the earlier packed US run that met one predates this check.

`-stavkaSmoke 1 -stavkaSmokeHq 1 -stavkaSmokeHqProvider 1` checks the seam
for a construction provider ("The native HQ seat" in
`mods/Stavka/README.md`) on real US bridges behind `StavkaFixtureTransport`,
with a stand-in provider: never asked without a 200 to a connect that declared
`hq_construction` (undeclared, refused), the revision, refusals, the one live
establish task, a player in the role and the handback. It writes
`stavka-hq-provider-smoke-result.json`.

## AI squads

It needs no network, no credentials and no player. Use the command of "The
native HQ seat" with these arguments:

```text
-stavkaSmoke 1 -stavkaSmokeHqSquads 1 [-stavkaSmokeHqFaction US|USSR|both]
  [-stavkaSmokeUntil capture|victory] [-stavkaSmokeMinutes N] [-stavkaHqStockFlags 1]
```

`StavkaHqSquadsSmoke.c` does the following:

1. For each seat it starts a real bridge (`StavkaRuntime`) from an HQ config
   that declares `hq_squads`. Only the transport is the acceptance fixture
   (`StavkaFixtureTransport`), which answers as the Commander would; `Start`
   refuses that fixture without `-stavkaSmoke 1`. The connect's 200 is what
   accepts `hq_squads`. Nothing sets the acceptance directly.
2. After 60 s it logs the effective settings and each control point's owner,
   verdict and supplies. Its tick replies then switch to mode `llm`, which is
   the grant.
3. Every 10 s, while fewer than two tasks are live, it queues a
   `select_hq_task` for the nearest `can_capture` option (control points
   first). The bridge reads the command from the next tick reply. This is a
   grant-free test policy, not a model.
4. In `capture` mode each side is shown on its own, so one run normally
   proves both:
   - every 2 s it reads each side's own snapshot. Once one shows a crew at
     work and a squad of it is 20 s past its recruitment, that side's
     simulated commander takeover runs, and its squads then go on with their
     task;
   - the run goes on until a squad took a base, both takeovers ran and both
     sides' `capturing` stages were observed, or until 60 s are left of
     `-stavkaSmokeMinutes`. The membership, grant and refusal checks run then,
     within the wall. What the game did not offer by then is `UNPROVEN` and
     the run is `inconclusive`; nothing is forced, moved or captured for it;
   - a side with no live Seize task and no base in reach for 20 s is not
     waited for. The game picks the two HQ sites at random from eight, and
     the one at (7584, 8875) reaches no base, so about one start in four is
     `inconclusive` for the side that got it;
5. It asserts that:
   - after the game mode's start each seat is still its bridge's and Stavka
     holds the role (the run starts in `StavkaRuntime` after the world's
     seat reset, so it does not depend on the order of modded game modes);
   - the connect carried `hq_squads:true` and its 200 accepted it;
   - the grant put each side in control within 20 s, options or none; a
     side never in control fails the run;
   - at that first control, before any selection, the executor runs with no
     task and spends nothing; a task event without a base changes nothing; a
     lease for a task that is not a live Stavka Establish is refused with
     nothing spent; a Return of a squad nobody leased is refused;
   - an outside waypoint added to a suspended squad stays the group's only
     waypoint after the AI seat is back, and that squad gets no order, task
     or lease; once it is removed, the squad works again;
   - every 2 s, each task's stage is compared with the engine's
     seizing timer, read once through `StavkaProgress`: `capturing` only with
     the timer running for that faction and a squad soldier in the area,
     `holding` only with no timer at all, and no stage with the other side's
     timer or no seizing data. A side
     where `capturing` was never observed is unproven. The waiting stages
     are not compared;
   - a side whose squads had a Seize task sent that task's `activity` in a
     tick (recorded as seen, since the fixture keeps only the last 64 ticks; a
     side with no Seize task is unproven, not failed); the spend ledger holds
     every recruitment and its price;
   - the first recruitment charged the catalog price once, at the HQ;
   - every charge moved the supplies by exactly the price;
   - a player in the commander role (the fake id 4244 used by
     `SetFactionCommander`, so no client is involved) suspends every order
     and keeps the squads, and giving the seat back resumes the orders. The
     first snapshot with that player in the seat has the same tasks and no
     crew at work, though the one just before it had one (the log prints
     both). A side that never had a crew at work leaves this unproven;
   - squad strength follows the engine's group membership, by real
     `AddAgent` moves to another AI group of the same faction: one soldier
     leaves (counted one fewer, not pulled back, the other group gets no
     order); it is put back (counted again); all leave (the squad is lost and
     takes no task); the engine deletes the emptied group, and the squad
     stays lost (were the group kept, one put back would make it work
     again). A player's group cannot be made without a
     client, so the player cases rest on the takeover checks and a real
     client test;
   - the grant's end (mode `rule`) suspends the squads and keeps the groups; a
     new grant sets the same squads to work again;
   - the bridge's stop releases the seat, stops the squads and keeps the groups;
   - a new bridge whose connect the Commander refuses (400) stops, gives the
     seat back, runs no squads and spends nothing.
6. It writes `<profile>/profile/stavka-hq-squads-smoke-result.json`.

The player takeover in this run is simulated. A real client takeover is a
separate test.

## Players on one side

`-stavkaSmoke 1 -stavkaSmokeOneSide 1 [-stavkaSmokePlayerFaction US|USSR]
[-stavkaSmokeMinutes N]` runs `StavkaOneSideSmoke.c` on Conflict HQ Commander
with no player. It is the squads' run above with both seats, under the profile
key `player_faction` (default `US`, so the USSR is closed) and without the
simulated takeovers. It checks besides that:

- the key takes `US` and `USSR`, and any other value, the key without `hq_mode` and
  the side of the only seat are refused with the line that names the key;
- one second into the match a player could join the named side only, while the
  game still counts the closed sides as playable; asked by a player controller of
  the game's own, the server refuses the closed sides; `SetIsPlayable(false)`
  changes nothing in Conflict;
- after a scenario restart the second match closes them again; everything below
  is in that match;
- a bridge of the closed side whose connect is refused (409) opens every side
  again, and a new bridge closes them;
- the closed side recruits, and its squads take a base on foot; the run waits for
  that, and is `inconclusive` when it does not come in time or that side's start
  reaches no base;
- the closed side wins: the run gives it the control points it lacks by the
  game's owner change and an HQ radio that reaches them, the game starts its
  victory clock, and the run moves that clock from fifteen minutes to five
  seconds.

`-stavkaSmokePlayerFaction US|USSR` alone gives the key to any other run that
starts bridges. What a player sees needs a real client.

## How the seat's tasks end

`-stavkaSmoke 1 -stavkaSmokeHqEnds 1` runs `StavkaHqEndsSmoke.c` on Conflict HQ
Commander, about four minutes, with no player. Both seats run on real bridges;
the one the game offers more bases makes Seize tasks. What the bridge sent is
read from its ticks. It checks that:

- a Commander that never asked is told nothing of how a task ended;
- a task the run cancels, fails or deletes the way the game does is reported so,
  once, with no reason;
- while no tick is answered the entry is sent again, and it is gone after the
  answer;
- a cancel while a (simulated) player holds the role says that;
- a base out of radio reach, after the main base's radio was cut to 1 m, has its
  task cancelled, and one given to the side by the game's owner change has it
  completed, both by the game itself;
- of 20 ends at once 16 are sent, and an answer clears only what its tick
  carried;
- the other side hears nothing of these tasks.

A start that offers neither side a base ends `inconclusive`. That Stavka's own
cancel of an Establish task says why is checked in the handback run (case
`drive`).

## What one script error costs

`-stavkaSmoke 1 -stavkaSmokeHqErrors 1` runs `StavkaHqErrorsSmoke.c` on Conflict
HQ Commander, about three minutes, with no player. Both seats run on the game
mode's own bridges, so its frame and its end of the match are the real ones. The
run first checks what the engine does after an error ("After a script error" in
`mods/Stavka/README.md`), then plants errors, a field read or a method call on
nothing, in one side at a time. It checks that:

- an error in every refresh of the registry or of the seat comes once a second,
  that bridge ticks on, and so does the other;
- the same in the squads' timer and in construction's, which both sides share;
- an order that ends in an error is answered `failed`, and the same order again
  is not carried out again; the same for an order to a squad, on a registry of
  its own as a direct-squad bridge has it;
- an error in what a side is offered sends neither the other side's options nor
  a tick without any; one that cuts a tick off sends no older tick in its place;
  one that leaves an empty text in a tick has that tick refused; each costs that
  tick, and the next one is good;
- errors in every tick lend the seat, which comes back when they stop, with no
  new connect;
- a tick the app cannot read ends a wait for refused keys, so an old refusal
  does not stop the bridge at the next one;
- the match ends as the game ends it, with an error in one bridge's end and one
  in the trucks' end.

The `Virtual Machine Exception` lines of this run are the planted ones.

## What the seat is told

`-stavkaSmoke 1 -stavkaSmokeHqFacts 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqFactsSmoke.c` on Conflict HQ Commander, about four minutes, with no
player. The seat is a real bridge with `hq_squads` on. What the bridge sent is
read from its ticks and compared with what the game says at that moment. It
checks that:

- a Commander that never asked hears none of it, and no executor is started;
- once asked, the tick carries the game's win rule and count, and every base
  says whether it is a control point, with its radio range only where the
  faction's map shows the base;
- with the HQ one supply short of a squad beyond what it keeps, the wire says so
  and the executor raises none; with exactly the price, both say it would;
- while the game's victory timer runs for the faction (the run sets it as the
  game does), what is left is said, stands still while the game holds the
  timer, and is gone with it;
- squads raised for a Seize task the seat selected are counted and none is
  free; once the task is ended the way the game ends one, all are;
- after the game's owner change gives the faction the control point nearest
  its HQ, `held` is the game's count, 1; a second one, out of its radio's reach,
  is the faction's and is not counted, as the game does not count it.

No control point is in a side's radio reach at the start, so the run makes the
HQ's radio reach the nearest one (`StavkaRangeNow` in `StavkaEvidence.c`). A
start that offers the side no base AI squads can take ends `inconclusive`. The
name of a built base is checked in the logistics run.

## What squads may take and hold

`-stavkaSmoke 1 -stavkaSmokeHqLimits 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqLimitsSmoke.c` on Conflict HQ Commander, about thirteen minutes, with
no player. The seat is a real bridge with `hq_squads` and `hq_construction` on.
The run makes Seize tasks with the game's own call on the three bases nearest
the HQ, and the seat's own code recruits, sends and holds. What takes a match
hours is made: supplies are filled or emptied, the engine's AI limit is lowered,
squads are deleted, a squad is moved to its target, and a base changes hands by
the game's owner change. It checks that:

- the squads leave the HQ a player's loadout and the crew of the next build, and
  that crew can still be recruited;
- a squad a player recruits a soldier from keeps its task with the others, and
  that soldier gets no order from Stavka (the player is an id no client holds, as
  in "A player takes a squad");
- a soldier of a squad on its way who hangs in a run from danger goes on with the
  squad (`StavkaHungRun.c` gives the soldier a run that never ends);
- with an empty engineer truck the HQ keeps a load for it, a full HQ still pays
  a squad then, and with a full truck the supplies kept before pay one;
- with the truck half empty, as after a build, the squads leave the HQ a crew and
  what the truck lacks, and the next build is still offered;
- in the last tenth of the AI limit Stavka recruits none while the game's own
  test for a player's barracks still passes;
- a seat's soldiers stay within a quarter of the limit;
- one squad stays at a base the side took, the one that stood there; it does not
  leave in the first five minutes, leaves later for a task no other squad can be
  had for, and does not go on holding a base the side lost;
- squads that die at one task are replaced twice, the other task gets its squads
  too, and after the wait the first gets squads again.

## Offers and the order of tasks

`-stavkaSmoke 1 -stavkaSmokeHqChoices 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqChoicesSmoke.c` on Conflict HQ Commander, about two minutes, with no
player. The seat is a real bridge with `hq_squads` and `hq_construction` on. The
run gives a squads' executor of its own, for a faction with no seat, two live
tasks, a near base and a control point far away, and asks which one the next
recruit and an idle squad take. It reads the seat's options as the next tick
would carry them. It checks that:

- the control point comes first until it has its two squads, then the other base;
- a squad on its way to the other base turns to a control point that is nearer to
  it, and goes on when that is farther;
- every Seize label ends with the base's own radio range, or says that the base
  relays none;
- while the side has a live Seize task on a base whose own radio reaches a
  control point, no site toward that control point is offered; the site is back
  when 20 minutes pass without the capture, and at once when the task ends
  without it. The run takes the base nearest the HQ with such a control point
  farther out, widens the HQ's radio until the game says the base is in reach
  and a base one build from the control point can be ordered (the stand-in for
  the forward bases a match has by then), and makes the game's own Seize task.
  With
  `-stavkaSmokeHqFaction USSR -stavkaReportStart US_5375_11057,USSR_2745_4033`
  that is the live match of 23 December at 11:41:13: Calvary Hill and
  Montignac. `inconclusive` when the start has no such pair, or lists no site
  toward that control point even without the task;
- a base only players can take is not offered while no player is in the game,
  and is offered as `cannot_capture` while one is (a stand-in number, since the
  server has no client);
- once a player of the side has deployed (the same stand-in) no build is offered
  in the first five minutes of the match (two when the side has no base in
  reach), and from then on it is; it is offered at any time while nobody has
  deployed or the side has no player. A player who fell before a truck and a
  worker were ready counts too. The match's clock stands still on a server with
  no player, so the run sets what it reads;
- the label of a site says whether a base there brings its control point into
  radio reach, by the distance between the two (993 m at most, since the game's
  base stands up to 7 m from the site);
- the label of a site that leads to such a base says so, and after one and two
  failed builds the labels of the sites toward that base say how many failed,
  and no others do.

## Losing the seat and having it back

`-stavkaSmoke 1 -stavkaSmokeHqLapse 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqLapseSmoke.c` on Conflict HQ Commander, about eleven minutes, with no
player. The seat's own code recruits two squads. One is moved to a base that the
game's owner change then gives its side; the other is on its way to a base that
is no control point, and a control point is open. The seat is lent (the fixture
answers `degraded`, then `llm`), then taken by an id no player has. It checks
that:

- while the seat is lent or taken there is no order and no waypoint of Stavka's;
- after the loan the first squad holds its base again, with the time it had, and
  the second goes on with its task, not to the control point;
- after the takeover a squad does not go back to a base its side lost meanwhile,
  and a squad with somebody else's waypoint keeps only that one;
- a squad on its way that left its first soldier behind (the others are moved on)
  keeps its order. It walks out of the base first: when somebody takes a base, the
  game deletes the soldiers in it whose AI is switched off;
- a squad on its way that stands still (its soldiers' AI is switched off, and the
  seat's own switch held back) gets one new order after 120 s and leaves the task
  after 120 s more.

The crew that leaves its truck is checked in the handback run (case `drive`).

## A waypoint that goes before the squad is there

`-stavkaSmoke 1 -stavkaSmokeHqDrops 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqDropsSmoke.c` on Conflict HQ Commander, about seventeen minutes, with no
player. The seat's own code recruits one squad. A failed move is simulated with
the call and the reason the game uses for one; the last case is the game's own.
It checks that:

- a squad whose move fails five times, each time 40 m closer to the base, still
  goes there;
- a squad whose moves fail at one place is sent to three other points of the
  seizing area and then leaves the task. With no other task open it goes there
  again within 75 s; with another one open it takes that;
- when one soldier stands at the waypoint and the others are 200 m behind, the
  game completes the waypoint, the squad has arrived, and the others follow into
  the seizing area;
- when that one soldier is no longer there (the run moves him back) and the order is
  dropped, the squad goes on to the base; when the order is still there and nobody
  walks (the soldiers' AI is switched off), it has one new order after 120 s and then
  leaves the task;
- when the base it has arrived at is taken down (the game's own call for a dismantled
  base), the squad takes the other open task;
- a squad that an enemy squad pins on its way (nobody can be hurt, and both are put
  back when they leave their places) still has its task after 270 s. That a squad
  that only stands still leaves it is checked in the lapse run.

There is no case for a squad on its way whose AI the engine has switched off. The
seat wakes its squads every second (`StavkaHqSquads.StayAwake`), also when the
engine's AI limit is full (measured: 16 sleeping soldiers, all awake within a
second under a limit of 4), so none stays that way.

## The squad that built a base

`-stavkaSmoke 1 -stavkaSmokeHqBuilder 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqBuilderSmoke.c` on Conflict HQ Commander, about seven minutes, with no
player; start it with `-stavkaReportStart US_5370_11064,USSR_2740_4040`. The fixture
selects one Establish option, and the seat builds that base for real. A base that is
no control point has a Seize task meanwhile. It checks that:

- the squad that built the base stays free for the control point the base brought
  into reach, for a lease too, and takes its task the moment there is one;
- without such a task it takes the other one after 30 s;
- it takes the other one at once after a takeover by a player (an id no player has),
  after an order somebody else gave it, and when the new base is lost;
- it does not stay when another free squad is nearer to the point, nor with fewer
  than three soldiers.

For all but the first, the run gives the squad back itself, with the real base.

## Squads that cannot do their task any more

`-stavkaSmoke 1 -stavkaSmokeHqWorn 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqWornSmoke.c` on Conflict HQ Commander, about five minutes, with no player.
The seat's own code recruits two squads for the only task. It checks that:

- with one soldier left in each (the run kills the others) a squad is recruited for
  the task;
- when one of two whole squads gives up on the task, another is recruited for it at
  once, not when that one may try again;
- a squad that holds a base it has not reached has the order again within a minute
  after its walk failed (the game's own call), and has held the base for as long as
  before.

## Where squads are recruited after the first control point

`-stavkaSmoke 1 -stavkaSmokeHqRecruit 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqRecruitSmoke.c` on Conflict HQ Commander, about four minutes, with no
player. The side gets the control point nearest its HQ by the game's owner
change, the radios of both are widened to reach each other, and one Seize task is
made on the base nearest that point. The seat's own code recruits. It checks that:

- the side still recruits at its HQ, with nothing in the control point's store;
- with supplies there, the next squad is paid and stands up at the control point,
  which keeps what its players need, and its four soldiers walk to the task;
- that squad and the one from the HQ stand up at least 20 m from every place the
  game spawns players at, and within 130 m of the base's respawn point;
- a control point that is short, out of radio contact, or that somebody fights
  for is left out; a far one pays when the HQ cannot, but no crew for a truck
  nearer to the HQ;
- the side's players read where its squads are going and, after a purchase, what
  it cost and what the base has left; the other side's players read nothing of
  it, and nobody does while a player commands;
- the game's own barracks sells no squad;
- a refusal for supplies names every base that was asked;
- a build's crew nobody can pay, asked for every second, is refused once a minute
  and holds up no squad for a Seize task that the control point can pay.

## Where squads stand up at every base

`-stavkaSmoke 1 -stavkaSmokeHqAside 1` runs `StavkaHqAsideSmoke.c` on any
Conflict world, with no seat and no player. A FIA fire team, which the patrols at
the bases do not fight, stands up at the place the addon picks beside the
respawn point of every base, eight bases at a time, and is sent to the nearest
other base. It checks for each that the place is dry, not steep, on the soldiers'
navmesh, at least 20 m from every place the game spawns players at and within
130 m of the respawn point, and that within two minutes all five soldiers left
the place, by 20 m, and at least four got 60 m on the way. One may hang on
something farther on, which the log shows with the soldier's position: at the
St Philippe harbour one climbs 3 m up by the fuel pump, 28 m on, and stays there.
A team that does not set out may have no way to that base: it is sent to
a place players respawn at, and must get there within a minute. Nothing harms the
teams, so the map's own mines on the way do not count. It also logs how many of
the places round the respawn point the game's own search accepts at the
waterline, on a slope or off the navmesh.

## Squads far from every player

`-stavkaSmoke 1 -stavkaSmokeHqAwake 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHqAwakeSmoke.c` on Conflict HQ Commander, about seven minutes, with no
player. A server without a player has no observer, and then the engine keeps
every soldier awake; so one of its own observers stands 4 km or more from the
squads all the time, as a player there would. The seat's own code recruits four
squads and sends them. The run chooses where a squad meets an enemy and which base it
holds, makes the last step of a capture with the game's own call, and takes the
seat with an id no player has. It checks that:

- the squads walk to their tasks;
- a squad on its way, and a squad that holds a base, shoot back at an enemy squad
  in sight, which the run keeps awake (shots are the rounds that leave the
  magazines; the game's own event comes only for players);
- the game does not delete a garrison when its base is captured;
- a squad a delivery takes and lets go of stays awake;
- a soldier who leaves a squad gets their own LOD back, and so do all when a
  player takes the seat or Stavka stops; they wake up when the seat comes back;
- no soldier, also one who spawned late, was switched off for more than 3 s while
  the seat had the squad.

`-stavkaSmokeEye 1` puts the same observer beside any other run of the HQ seat
(`StavkaEye.c`). The log then says every 30 s how long a soldier was switched
off, by what the squad did: `[StavkaEye] 12 soldiers seen, the longest switched
off 1 s, …; moving 1 s, logistics to_site 0 s, construction building 0 s`.

## The game's patrols beside both seats

`-stavkaSmoke 1 -stavkaSmokePatrols hold -stavkaHqStockFlags 1` runs
`StavkaPatrolsSmoke.c` on Conflict HQ Commander, about nine minutes, with no
player. Four of the engine's own observers stand at the four bases nearest to the
middle between both headquarters and wake the patrols as players do. Both seats
are real bridges with `hq_squads`; the run keeps their headquarters full of
supplies. It counts the patrols' soldiers itself, twice a second, and checks that:

- the patrols get 48 soldiers and the others are held, while a group of the same
  tier and faction that is no patrol gets its soldiers;
- both seats then recruit 32 soldiers each and the engine's limit is not reached;
- when three patrols die (the run kills them), held ones come in their place;
- when a base is captured (the run changes its owner), its held patrols are gone
  for good: none appears there once the other observers leave and there is room;
- there are never more than 48, and no living one left the world with an observer
  near;
- the patrols stay held when the first bridge stops, and come when the second does.

It logs what the test in front of the game's group calls costs (`COST`).

`-stavkaSmokePatrols roam` takes about 22 minutes. In place of the killing, the
observers drive for 15 minutes at 15 m/s from base to base and stop 60 s at each.
Held patrols must come, and there must be patrols at most of the stops.

`-stavkaSmokePatrols off` takes two minutes: with `"opposition": false` the patrols
fill the world as in the game, and Stavka asks about none.

An observer is not a player's soldier. The game's rule that a patrol is gone for
good when a player reaches its place while the server is full does not run here.

## Which built bases the Commander is told of

`-stavkaSmoke 1 -stavkaSmokeHiddenBase 1 [-stavkaSmokeHqFaction US|USSR]` runs
`StavkaHiddenBaseSmoke.c` on Conflict HQ Commander with a bridge that holds the
side's seat; with `-stavkaSmokeHiddenBaseSquads 1` on
`{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent` the bridge orders squads.
About two minutes, no players. The run places the game's own headquarters
composition twice, whole, as a finished build leaves it: the other side's 300 m
from that side's main base and the side's own 300 m from its main base. The
game makes a base of each and marks it as built. Then the run widens the main
base's radio until it reaches the other side's base, and puts it back. At each
of the three moments it reads the game's own map test
(`SCR_MapCampaignUI.IterateBaseInit`), the bridge's objectives and its ticks. It
checks that:

- the base the side built is an objective at once, `friendly`;
- the base the other side built out of the side's radio is no objective and in
  no tick;
- once the radio reaches it, it is an objective with its owner;
- when the radio no longer reaches it, a delta names it in `objectives_removed`
  and no tick carries it after;
- on the seat's path, the Seize task the run had made on it ends `cancelled`,
  and no option or live task names the base after.

A base that is in the side's radio from the start, a radio that does not reach,
or a seat that offers no Seize task on the base leaves the run `inconclusive`.

## What players are told about who commands

`-stavkaSmoke 1 -stavkaSmokeHqNotice 1` runs `StavkaHqNoticeSmoke.c` on
Conflict HQ Commander, under four minutes, with no player. A server has no
screen, so it asks the rule every client asks (`StavkaHqSeatNotice`) and keeps
the answers: first for a table of holders and times, among them lapses under
30 s, a player who joins late and a seat that changes hands every 40 s for an
hour; spawns with a new plan, with one the player has read, and with none; and
an hour with a death every four minutes, whose notices it counts. Then for a
real US seat that is granted, lapses for 20 s, has a player who spawns, is taken
and given back by a simulated player commander, and lapses for good, which is a
fourth notice within the hour and must not come. The rule's clock runs ten times
faster than the match. The USSR side must hear once that Stavka commands the
enemy, and nothing else.

The same run checks the general's line (`commander_status.intent`): which lines
the tick decoder takes, with markup, format parameters, string-table keys, a line
break and 161 characters among those it must not, and in each step above what
the server would send to a US player, to a USSR player and to one of no side.

**The popup itself** takes a client. Start the server with
`-stavkaSmokeHqNoticeSpeed 1` as well, which makes the run 27 minutes long, and
join the US side in the first minute; `pnpm player` does both and checks the
three (`host/README.md`, "Playing it"). The server's log names each notice as it
is due; the client must show the same three popups, each within a few seconds of
its line, and log `[Stavka] HQ notice to this player (US): …`:

1. about 5½ minutes into the world, "Stavka's AI commands your side", and under
   it "Take Laruns, then the relay on the hill.";
2. nothing during the lapse about 9 minutes in, and "The AI commander's plan" if
   the player spawns between the 10th and the 14th minute;
3. about 14 minutes in, "Stavka's AI has handed over command";
4. about 18½ minutes in, "Stavka's AI commands your side again";
5. nothing about 23 minutes in, when the game's AI takes over: three in an hour
   are enough.

Look at whether the two lines fit the popup, and whether one lands on the
popup of a new objective. A client on the USSR side must show one, "Stavka's AI
commands the enemy side". For the takeover by a real player use the run below:
the same popup comes 5 s after the vote, and "again" 30 s after the withdraw,
but not before 3 minutes have passed since the last notice.

**On Arland** `-stavkaSmoke 1 -stavkaSmokeNotice 1` runs `StavkaNoticeSmoke.c`,
under three minutes, with no player: the same rule for squads Stavka orders
directly. After its table a real bridge for the USSR has rules only, a grant, a
model away for 20 s, a grant that ends, a service that does not answer and one
that ends the session (409), and each step asks what a player of either side
reads. For a client add `-stavkaSmokeNoticeSpeed 1`: the run then waits for the
first player in the world and takes 21 minutes from there. On the USSR side
three popups must come, and none after them:

1. half a minute in, "Stavka commands USSR squads";
2. about 4½ minutes in, "Stavka's AI commands USSR squads";
3. about 13 minutes in, "Stavka's AI has stopped commanding".

On the US side one must come, half a minute in: "Stavka commands the enemy's AI
squads".

**The line under the commander's name** takes a client too, in the same slow
run. Open the map on the US side and look at the header at the top right:

1. from about 5¼ minutes, under "AI (Stavka)": "Take Laruns, then the relay on
   the hill.";
2. from about 9¾ minutes: "Hold what we have; build a base toward Levie
   (north).", also when the map was open all the time;
3. from about 14 minutes, while the simulated player commands: no line; from
   about 18 minutes the second line again; from about 22 minutes none.

The client logs each change as `[Stavka] HQ intent for this player (US): …`, and
an empty line when it is taken back. Look at whether the line stays inside the
header's width, wraps, and covers nothing. A client on the USSR side must log no
such line at all, and its header shows none. The game offers no change of side
within one stay: leave and join again.

## The players' debrief

`-stavkaSmoke 1 -stavkaSmokeHqAfterEnd 1` runs `StavkaHqAfterEndSmoke.c` on
Conflict HQ Commander, in under two minutes, with no player. A server has no
screen, so it reads what a client's end screen reads
(`StavkaHqSeatView.AfterEnd`) and asks for the heading it would draw.

- **The tick decoder:** one and three plain lines are taken; four lines, none,
  and a list with one line of markup, a format parameter, a string-table key, a
  line break, a `|` or 161 characters leave nothing to show, and the reply is
  still good. So is one whose `players_debrief` is no list of strings.
- **The replicated text:** a record with a faction this world does not have,
  with four lines or with markup is left out, and the next record is shown.
- **The heading:** "YOUR COMMANDER", "ENEMY COMMANDER", or the faction's key for
  somebody of no side.
- **Two real seats:** the US and the USSR bridge are granted, and their fixture
  Commanders send lines with every reply. Nothing is published while the match
  runs. The game ends for the US bridge: its lines are published when its
  Commander has taken the result, and the USSR's are not. The game ends for the
  USSR bridge while its Commander asks for a full snapshot: nothing is
  published until an answer takes the result.

**The screen itself** takes a client and a real Commander, so both parts must
be deployed and the server must run the addon of that commit:

1. Conflict HQ Commander on Everon with `hq_mode` on, and a grant. Let the model
   decide at least twice with some minutes between (two different lines under
   the commander's name on the map).
2. Before the end, look at the map and the task list on both sides: nothing of
   the block's text is anywhere, and the client's log has no line
   `[Stavka] End screen`.
3. Let the game end the match by its own rules, or end it as Game Master with a
   faction victory. Not with "End mission" in the war room.
4. Record the end screen from the fade to the restart, at 1920x1080. Expected:
   under the game's sentence, within about 3 s, "YOUR COMMANDER (STAVKA AI)" on
   the seat's side with two or three lines, each wrapped inside the column,
   nothing cut off, nothing over the image, the countdown or the buttons.
5. The same match from a second client on the other side: the same lines under
   "ENEMY COMMANDER (STAVKA AI)". With `hq_dual`, two blocks, the viewer's own
   side first.
6. The server's log has `[Stavka] HQ: the players read after the end, of <side>:`
   once for each seat, after `Mission outcome acknowledged.` Each client's log
   has `[Stavka] End screen: the debrief of <side> (<n> lines) is shown to this
   player (<its side>).`
7. Once more with "End mission" in the war room while the game runs, then the
   game's own end: no block, and neither log line.

## Construction after a takeover

`StavkaHqHandbackSmoke.c` checks a takeover during an Establish task in both
cases, a truck on its way and a layout partly built. The takeovers are
simulated (`SetFactionCommander` with an id no player has), offline:

```bash
./ArmaReforgerServer -server '{9DF143A76F5C6461}worlds/MP/CTI_Campaign_HQC_Eden.ent' \
  -profile <fresh profile> -addonsDir <addons> -addons 6A4B4D6187F605E0,FC679038AE413B23 \
  -maxFPS 60 -noBackend -stavkaSmoke 1 -stavkaSmokeHqHandback 1
```

`-stavkaSmokeHqHandbackCase drive` takes the role only while the truck is on
its way, `layout` only with a paid layout partly built; without it both run in
one match. `charge` takes it after the game charged the layout and before Stavka
read that charge: the fixture looks every frame and holds construction's tick
back until the takeover has landed (the gap is a second at most otherwise). The
charge must be read, nothing may be marked invalid, and the same layout must be
built once the role is back (about eight minutes). `boarded` takes no role: in
that gap the truck source reports a player in the truck
(`StavkaHqConstruction.TruckUnavailable`), and the build must go on and be
built. `unread` does the same a frame earlier, before the game has charged: the
build must wait for its charge and then be built. `abandoned` is `drive` with
the assignee never taken off the task, a player's HQ layout 60 m from Stavka's
HQ point (spawned as the game's layout and told to the task as a player's
placement) and no player anywhere. The role is taken once more for 615 s: the
task must stay. From the second return on it must be left alone for 600 s, then
be cancelled through the game; the layout must still stand, and no Establish
option may lie within the game's base distance of it (about 27 minutes). `-stavkaSmokeHqHandbackBy outage` lends the seat instead: the
fixture answers `degraded`, then `llm` again, after 25 s or
`-stavkaSmokeHqHandbackLent N`. For less than 300 s the same squad must go on
with the same task. When the control really ends during the drive (a player, or
more than 300 s lent), the crew must get one order, to leave the truck, and no
other. With `visit` a player also takes the role and leaves it
while the seat is lent, and the squad's lease must end at once. `-stavkaSmokeHqFaction US|USSR`
(default US) and `-stavkaSmokeMinutes N` (default 40) are as in the other runs.
The result is `<profile>/profile/stavka-hq-handback-smoke-result.json`.

**What a native run must show** (`-stavkaSmokeHqLogistics 1`, with
`StavkaHqConstructionChecks`): options only after a negotiated connect and
with no Seize task needed; the stock task; a refused transfer
costing nothing; exactly 500 charged before any work; no progress with no
one present; a new base with two-way HQ radio (`BaseBuilt`), the layout
held by the task (`HqRecorded`) and an observed `COMPLETED` (`TaskCompleted`;
`Built` is all three); the new base named on the wire by its map square;
takeover, task-end and lost-truck behaviour; the transmitted activity; and no
`RUN INVALID` marker.
When the engineer truck changed places with another starting vehicle, both are
looked at 10 s later (`StavkaHqBerthCheck.c`): where the other one stood, as level
as it did, on the ground, undamaged, with nothing within half a metre, and not
counted down by the game's clean-up.

`-stavkaSmokeHqLogisticsCase <case>` runs the first delivery only and forces one
case; the head of `StavkaHqLogisticsSmoke.c` lists them. With `income` the game's
regular supplies arrive during the load at the headquarters: its receipt must be
ok and the truck drive on. With `gift` the supplies that arrive are nobody's: that
delivery must end, the marker be logged and another Establish be offered (about
eight minutes). With `broken` the truck's gearbox is destroyed: after two
stuck deliveries nothing may be offered until it stands repaired somewhere else
(about half an hour; give it `-stavkaSmokeMinutes 45`). With `dead` the crew is
killed at the wheel, and the next delivery must drive on with the same truck
(about ten minutes). With `reboard` the crew is put out of the truck before the
load at the headquarters and again after it: each time it must board again and
the truck drive on (about five minutes).

Three cases put a soldier from a player loadout near the engineer truck before
Stavka has control (`StavkaHqStandIn.c`); the product lists him as a living
player, and no client is needed. With `near` he stands beside the truck, which
must hold nothing back, then gets in and takes supplies, which must. With
`watched` the product is asked whether it would turn the truck or change its
place with him 60 m off looking at it, with his back to it, behind a vehicle,
20 m and 150 m off; then he turns his back, and nothing may be held back for
him. With `looked` he goes on looking: the first delivery takes the truck as it
stands, and if it ends stuck there, the truck must change places before the next
one all the same (up to an hour; give it `-stavkaSmokeMinutes 60`). The last two
need a headquarters whose engineer truck stands shut in, like
`-stavkaReportStart US_11623_1499,USSR_7583_8874` with the USSR.

With `recruited` a player recruits one soldier of the crew on its way to the
truck (`StavkaHqCrewRecruited.c`; no client, the calls his command ends in on the
server): the three left must keep their lease, drive and build the base, and no
other squad be recruited (about seven minutes). With `emptied` he recruits two
and then a third: two must keep the lease, and with one left it must end (two
minutes). With `driver` he recruits the soldier at the wheel of the moving truck:
the delivery must end within 15 s as a player's action, with nothing counted
against the site (three minutes).

## Seize tasks a player commander leaves

`StavkaHqVisitSmoke.c` checks that a player who visits the commander role does
not leave Stavka without a task to choose. Offline, with both seats held:

```bash
./ArmaReforgerServer -server '{9DF143A76F5C6461}worlds/MP/CTI_Campaign_HQC_Eden.ent' \
  -profile <fresh profile> -addonsDir <addons> -addons 6A4B4D6187F605E0,FC679038AE413B23 \
  -maxFPS 60 -noBackend -stavkaSmoke 1 -stavkaSmokeHqVisit 1
```

The role is taken three times on the first side that has a base AI alone can
take. The visitor leaves a Seize task on every base the seat had listed; takes
the role while a squad works one of them, and assigns it to a group of players;
cancels it and leaves another, assigned from the start. After each visit the
seat must be offered the bases again, take over the task that is there and send
a squad. `-stavkaSmokeUntil capture` goes on until the base is taken, and
`-stavkaSmokeMinutes N` (default 10) is the limit. The status is `inconclusive`
when no side has such a base, when the game assigns no group, or when the limit
or the end of the match comes before the last check.

The visits are simulated (`SetFactionCommander` with an id no player has, and
the calls the game's server code makes for a player commander's task), so what
a real client sees is not covered. The result is
`<profile>/profile/stavka-hq-visit-smoke-result.json`.

## A real player takes the commander role

`StavkaHqPlayerSmoke.c` checks the handoff between Stavka and a player who is
really connected. The simulated takeover of the squads run stays; this one
adds the game's own way in and out, the "Volunteer for Commander role" and
"Leave Commander role" actions on the command post sign of the player's side.

```bash
./ArmaReforgerServer -server worlds/MP/CTI_Campaign_HQC_Eden.ent \
  -profile <fresh profile> -addonsDir <addons> -addons 6A4B4D6187F605E0,FC679038AE413B23 \
  -maxFPS 60 -noBackend -stavkaSmoke 1 -stavkaSmokeHqPlayer 1
```

`-stavkaSmokeHqFaction US|USSR` names the player's side (default US) and
`-stavkaSmokeMinutes N` the wall (default 30). The server is a throwaway one
with a fresh profile and no published port. It names the world by path and has
a network of its own, because the client opens that string and joins that
network (`host/README.md`, "The game client", "Another server"): start the
client with `STAVKA_CLIENT_SERVER` set to this server's container,
`STAVKA_CLIENT_ADDONS` to the directory it loads its addons from, and
`STAVKA_CLIENT_ADDON_IDS` to `6A4B4D6187F605E0,FC679038AE413B23`: the client
must load the same addons as the server.

One side runs a real bridge that declares `hq_squads` and `hq_construction`,
behind the acceptance transport, which plays the Commander: it grants after
60 s, then selects the farthest Seize task AI squads can complete and one
Establish task if one is listed. It selects nothing until a living player of
the side is within 3 m of a command post sign, or half the wall has passed. A
player who takes the role within about 10 s of the first `READY` finds Stavka's
second recruitment still due; about 40 s later an Establish crew is out as
well.

The run never sets the commander and never votes. It listens to the game's
voting and commander events and reads every tick the bridge sent. In order:

1. Stavka controls the seat and a crew is at work on the last tick before the
   change (the log says `READY`).
2. The role went to a connected player of the side, on a remote client, by a
   vote that player cast. A change of commander without one is a failure.
3. The first tick that says `"seat":"player"` has no crew at work, the same
   task ids and no option. The log gives its delay after the game's change and
   the ticks sent in between.
4. On every tick of the hold (20 s and 20 ticks at least; the log says `HELD`
   after 30 s) there is no crew at work and no new task. No order, recruitment,
   build, placement or charge is added, and the squads carry no waypoint. One
   selection sent during the hold is refused with `hq_seat_held_by_player`.
   The squads are still in the world at its end.
5. The same player withdraws by the game's own vote. The seat is vacant and
   Stavka's again on the same connection, epoch and grant, and at least one of
   the squads of the takeover has a new order and is at work on the wire.
6. If an Establish task was open at the takeover, Stavka works on it again, or
   it ended and another Establish option is listed. Without one this is not
   asked.

Anything not seen is `UNPROVEN`, so a run no player joins ends `inconclusive`
at the wall. The result is
`<profile>/profile/stavka-hq-player-smoke-result.json`.

Two things are there for the person or agent at the client, in this run only:
the time of day is set to 10:00, since the world starts at a random hour, and
the log gives the player's distance to the sign and the turn toward it.
Players are written by their session number, never by name.

## The report about the players

`-stavkaReport 1`, beside any run or none, makes the server write
`<profile>/profile/stavka-report.jsonl` for `pnpm player` (`host/README.md`,
"Playing it"). A `player` line ten times a second gives a player's side, group,
place, view, health and vehicle; a `world` line every second gives who has the
commander role, who holds which base, the live tasks, Stavka's squads, and the
soldiers, vehicles and command post signs within 60 m of a player. It names players by their session
number, reads only, and is written by the server, so it says what is, not what
the player sees. The client prints to its console log what the map's commander
line reads each time that changes.

`-stavkaReportStart US_8215_2181,USSR_2539_7304` puts the main bases on the
starting places nearest to these points, first the US one; the game draws them
at random otherwise.

## Workbench plugins

`StavkaSmokePlugin` loads the fixed Arland child world and starts native play.
It excludes the unrelated arsenal component from the in-memory test world;
it never saves that change. `StavkaResourcesPlugin` queries Workbench's resource
database and emits bounded GUID/path results. Neither exposes arbitrary code
execution or networking.

The repository's `mod:smoke` and `mod:resources` commands drove these plugins.
They provided unique native profiles and logs, validated completion identity and
owned process cleanup. Both were removed in the 2026-12-10 workspace reset; read
their guide with `git show f4efa4d:docs/arma/cli-tooling.md`.

## What Stavka costs the frames

`-stavkaSmokeFrames match` plays both seats with squads and construction on the
fixture, sends the terrain, and fills the world with patrols up to the engine's
limit of active AI. `stock` is the same world and as many soldiers without a
bridge. The log gets, every five minutes and at the end, one `[Frames]` line per
part of the addon (calls, mean, 99th percentile, longest), one for the whole
frames and one for Stavka's share of them, and each frame of 33 ms or more with
the parts that ran in it. Compare runs with the same headquarters:

```
-stavkaSmoke 1 -stavkaSmokeFrames match -stavkaSmokeMinutes 30 -stavkaReportStart US_2539_7304,USSR_7536_6058
```

- `-stavkaSmokeFramesStorm 1`: ten times the usual ticks and orders.
- `-stavkaSmokeFramesFine 1`: times each call in microseconds. The script clock
  has whole milliseconds, so this waits for its next step before and after each
  call: such a run tells nothing about the frames.
- `sites` asks whether a truck can get to each point of a fixed grid. Its
  `Logistics:` lines are the same before and after a change that only makes the
  answer cheaper.

`-logStats 1000` beside it gives the engine's own frame times and memory.
