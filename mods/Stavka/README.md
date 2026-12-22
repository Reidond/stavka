# Stavka

Native Arma Reforger protocol-v1 bridge. Checked on the Linux dedicated
server from loose files with `host/bin/mod-check`: on 1.9.0.42, the build
Steam's public branch serves and the one the host runs since 2026-12-11
(`host/README.md`, "Which build"), and before it on 1.9.0.47, with no change
to the scripts between the two. Last opened in Arma Reforger Tools 1.8.0.13.

The script directory is `scripts/`, lower case as in the base game: the Linux
server ignores `Scripts/`. `-stavkaSmoke 1` on the authority's command line
replaces the bridge with the acceptance runner for that process.

| File | What it is |
|---|---|
| `Worlds/StavkaConflict_Arland.ent` | The world the server and the checks play: a child of the base game's Conflict on Arland (`worlds/MP/CTI_Campaign_Arland.ent`), started on the live server with `-server Worlds/StavkaConflict_Arland.ent`, by path, because a joining client opens that string as a plain path (`host/README.md`, "The world"); the checks name it `{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent` |
| `Worlds/StavkaGM_Arland.ent` | A child of Game Master Arland: no campaign, so no bases and no objectives |
| `Missions/Stavka_Conflict.conf` | A mission header on the base game's Conflict Arland, for a server started with `-config`. The engine refuses `-config` with a loose addon, so it is unused until the addon is packed; it names no world of its own, because a loose addon's world GUID does not resolve from a header |

Start parameters the addon reads: `-stavkaSmoke 1`, `-stavkaSmokeFailure 1`,
`-stavkaRunId`, `-stavkaSourceHash`, and `-stavkaEpoch <n>`, the mission epoch
of this game process (1 to 2147483647), which replaces the profile's
`mission_epoch`. The host image sets it at every start. The first-order
trials below read six more.

`scripts/Game/Stavka/StavkaSeizing.c` is a `modded class
SCR_CampaignSeizingComponent`. Conflict's base prefab
(`Prefabs/Systems/MilitaryBase/ConflictMilitaryBase.et`) sets
`m_bCapturingRequiresPlayer`, so AI alone never seize a base. The class clears
that attribute on the authority once the bridge has started (the log says
`Conflict bases can be seized by AI squads without a player in the capture
area.`), and never otherwise: a server that only loads the addon, with no
enabled profile, plays vanilla Conflict. Everything else is the engine's: the
50 m area, the timer (15 to 90 s by the number of attackers, longer with
services), the radio rule (a base must be in range of the attacker's
headquarters network), the owner change and what follows from it. The log
names every change of owner: `[Stavka] Base base-MossHill: owner FIA -> USSR.`

An objective says whether the commander's faction can take the base now
(`capturable`, `packages/protocol/README.md`) once a tick reply has carried
`config_updates.report_capturable`; the log then says `Objectives now say
whether they can be taken (capturable).` The value is the engine's own test in
`SCR_CampaignSeizingComponent.EvaluatePrevailingFaction`:
`SCR_Faction.CanCaptureBases()` and
`SCR_CampaignMilitaryBaseComponent.IsHQRadioTrafficPossible(faction)`, on a
base that has a seizing component.

The radio network follows captured bases (`StavkaGroups.EnsureAntenna`). A
base is in a faction's network when a chain of radios with the faction's
encryption key reaches it from the headquarters, each link within the sending
base's range (`SCR_RadioCoverageSystem`, `SCR_CoverageRadioComponent`). A
base's own `RelayTransceiver` sends 1000 m (`ConflictMilitaryBase.et`); an
antenna service in the base (`SCR_AntennaServicePointComponent`,
`RADIO_ANTENNA`) raises that to the antenna's 2000 m
(`SCR_CampaignMilitaryBaseComponent.RecalculateRadioRange`), and in a played
match players build it. On Arland the bases after the first one or two are
1084 to 1333 m apart, so AI squads alone stop there. While the bridge runs
(the same switch as seizing), the addon spawns the antenna of the buildable
composition, `Prefabs/Props/Military/Compositions/USSR/Antenna_01_USSR.et` or
`.../US/Antenna_01_US.et`, on empty ground within 40 m of every base that a
playable faction holds and that has no antenna service, for either faction,
once. It sets no range and no coverage itself: the service registers with the
base and the engine recalculates. A headquarters and an FIA base get none; a
base that changes hands keeps its antenna, as it keeps services players
built. The log:

```text
[Stavka] Base base-AirportNorth: owner FIA -> USSR.
[Stavka] Base base-AirportNorth: radio antenna placed for USSR, 12 m from the base.
[Stavka] Base base-AirportNorth: radio range 1000 m -> 2000 m.
[Stavka] Base base-MilitarySouth: can be taken now; its radio range 1000 m.
```

To go back to the engine's network as shipped, remove the `EnsureAntenna`
call in `StavkaGroups.RefreshBases`. `capturable` needs no change either way:
it asks the engine.

The enemy is the engine's own (`scripts/Game/Stavka/StavkaOpposition.c`).
Conflict on Arland has FIA ambient patrols: two spawn points in every campaign
base (`ConflictMilitaryBase.et`, children of
`Prefabs/Systems/AmbientPatrol/AmbientPatrolSpawnpoint_FIA.et` with
`SCR_AmbientPatrolSpawnPointComponent`) and more placed in the world, 87 in
all, with groups from `Configs/EntityCatalog/FIA/Groups_EntityCatalog_FIA.conf`.
On a server started with `-server <world>` and no player none of them ever
appears, for two reasons:

- `SCR_AmbientPatrolSystem.OnUpdatePoint` switches the system off unless the
  game flag `EGameFlags.SpawnAI` is set. The flag comes from the mission
  header (`SCR_MissionHeader.m_eDefaultGameFlags`, 6 in
  `Missions/23_Campaign_Arland.conf`); a server without a header has 0.
- A patrol's group is created only when `ObserversSystem` has an observer
  within the despawn distance of its spawn point (776 m with the server's
  view distance), and keeps its members only while one stays in range
  (`SCR_AIGroup.LifecycleTick`). Observers are cameras and connected players.

While the bridge runs and the profile's `opposition` is not `false`, the
authority sets the flag, lets the system run again, and keeps one temporary
observer (`ObserversSystem.InsertObserverSP`) on every squad the commander
controls, moved once a second and removed with the squad. The patrols, their
faction, strength, waypoints, distances and the active-AI budget (ambient
patrols stop appearing at half the server's limit) are the engine's. So is
what follows a capture: `SCR_CampaignMilitaryBaseComponent` sends a base's
living patrols to retake it and retires those that never appeared. When the
bridge stops, the observers go and the flag goes back. The log:

```text
[Stavka] Opposition: game flag SpawnAI set, as the Conflict mission header sets it; this server had none.
[Stavka] Opposition: on. Commanded squads count as observers for the engine's ambient patrols; 87 patrol points, 0 with a group; patrols appear within 776 m of a squad; active AI 0 of 128.
[Stavka] Opposition: FIA patrol of 5 at base-MossHill, 125 m from the nearest commanded squad.
[Stavka] Opposition: g-combat-spawn-1 is under fire, 6 of 6 alive.
[Stavka] Opposition: patrol at base-MossHill 5 -> 3.
[Stavka] Opposition: patrol at base-MossHill destroyed (3 -> 0).
[Stavka] Opposition: patrol at base-MossHill withdrawn by the engine with 2 alive.
[Stavka] Opposition: off; 2 observers removed.
```

To go back to undefended bases, set `"opposition": false` in
`$profile:stavka.json` and restart the server; the log then says `Opposition:
off in the profile; the engine's ambient patrols stay asleep.` A server that
only loads the addon, with no enabled profile, is unchanged.

Manpower returns with held bases: one a minute for each base of the
commander's faction, headquarters included, up to the profile's `manpower`
(`StavkaGroups.Income`). Only the bridge turns it on.

When the engine drops the waypoint of a move, attack or sweep while the squad
is far from its destination, the addon gives the same waypoint again once and
logs the engine's reason, kept by a `modded class SCR_AIGroupUtilityComponent`
in `StavkaSeizing.c` (`OnMoveFailed`):

```text
[Stavka] Order c1796934341-201: waypoint dropped 630 m from its destination, 13 s after the order, move error STUCK; given again once.
```

A second drop fails the order with `destination_not_reached`. Far is more
than the order's radius plus 50 m (`ARRIVAL_MARGIN`). A defend is treated the
same way until its squad has once stood that close to the post: the engine
drops the waypoint of a defend it cannot walk to as well (issue 73, a squad
900 m from its post whose hold was answered `completed` within seconds). A
defend whose post the squad reached completes when its waypoint goes,
wherever the squad stands then.

## Where a squad appears and where its waypoint goes

The origin of a Conflict base is inside its command post: on Arland the
headquarters' `E_Tent_CommandPost_Conflict_USSR_01` (an
`SCR_DestructibleBuildingEntity`) with tables, chairs and arsenal boxes, one
doorway, and a sandbag wall in front of it. The Commander asks for a squad on
that origin. `SCR_AIGroup.SpawnMembers` puts the leader there and the others
on the formation's offsets, 4 to 12 m away, each snapped to the navmesh, so
some stand inside the tent and some outside its canvas. On the first order
the leader walks to the doorway while soldiers come the other way to their
places beside him; about one time in eight they block each other there, the
leader stands 3 m from where he appeared, and the engine's move task
(`AITaskMoveToWaypoint`, `AI/BehaviorTrees/Chimera/Group/MoveToLocation.bt`)
reports `EMoveError.STUCK` after 10 s; `SCR_AIProcessFailedMovementResult`
then completes the waypoint. A squad left standing in the doorway blocks
every later squad spawned on the same point.

`StavkaGroups.OpenGround` therefore moves the spawn to the nearest open
ground with the engine's own search, `SCR_WorldTools.FindEmptyTerrainPosition`:
a hexagonal grid outward from the asked point, taking the first place where a
cylinder touches no entity (tent, wall, sandbag, vehicle or soldier). The
numbers are the ones the Conflict base uses for its starting vehicles
(`SCR_CampaignMilitaryBaseComponent`): at most 40 m away, a clear radius of
6 m, then 3 m if there is none. With no open ground in reach the squad appears
where it was asked for and the log says so.

The waypoint of every order goes through the same search (`Assign`). An order
aimed at a base names the base's origin; a squad that walks onto it stands in
the command post and jams in the doorway on its next order, less often than a
squad spawned there. The base an attack or sweep is about is still the one at
the point asked for, and the squad still stands inside its 50 m capture area:
on Arland the open ground is 12 to 24 m from the origin of each of the eight
bases.

```text
[Stavka] Order c1796990111-340: squad placed on open ground 12 m from the point asked for (1168,3288).
[Stavka] Order c1796990111-352: waypoint placed on open ground 21 m from the point asked for (1032,2878).
```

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

## A player takes a squad

`PRODUCT.md` section 8: a player joining a group revokes Commander control of
it. `StavkaGroups.PlayerHold` asks the engine three things on every refresh,
for every squad:

| Reason | The engine's terms |
|---|---|
| `player_in_group` | `SCR_AIGroup.GetPlayerCount(true) > 0`: a player is in the group, or in its master or slave group (`SCR_AIGroup.AddPlayer`) |
| `player_controls_member` | `PlayerManager.GetPlayerIdFromControlledEntity` names a player for one of its characters: the Game Master's take control (`SCR_PossessingManagerComponent`) |
| `player_recruited_member` | one of its soldiers is alive and in a group whose master holds players. A Commander squad is not playable (`Group_USSR_RifleSquad.et`), so a client cannot join it from the group menu; what a Conflict player can do is recruit its soldiers one by one with the commanding menu (`SCR_RecruitAIGroupCommand`, then `SCR_PlayerControllerGroupComponent.AddAIToSlaveGroup`), which moves each into the slave group of the player's own group |

The addon keeps every character a squad has had (`StavkaManagedGroup.members`)
so a recruited soldier is still known as the squad's. While a player holds a
squad (`StavkaGroups.Take`):

- its order fails with `control_lost`, its waypoint is removed, and the event
  `group_control_lost` is sent;
- every order to it, a despawn included, fails with `group_not_controllable`;
- it stays in the registry, with its position and the number of its soldiers
  alive wherever the player took them. A recruited soldier is not a casualty.

When no test holds any more (`StavkaGroups.GiveBack`), soldiers a player let
go, who have no group or sit in a slave group nobody leads, are put back with
`SCR_AIGroup.AddAgent`, and the squad takes orders again with none pending.

On the wire the squad says `"controllable":false` and the return is the event
`group_control_returned`, but only to a Commander that asked with
`config_updates.report_player_control` (the log then says `Squads a player
takes stay in the snapshot and say so`). To one that did not, the squad
leaves the snapshot while held (`groups_destroyed`) and comes back when
returned, with no new key and no new event type.

```text
[Stavka] Group g-c1796990111-331: a player has it (player_recruited_member); its order is cancelled and it takes none until the player lets go.
[Stavka] Group g-c1796990111-331: no player has it any more (was player_recruited_member); 1 soldiers rejoined, the Commander controls it again.
```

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

The setup, packaging, configuration and acceptance guide was removed in the
2026-12-10 workspace reset. Read it with `git show f4efa4d:docs/arma/README.md`.

The bridge is disabled until the authority's external `$profile:stavka.json`
is configured. Never put credentials in this addon directory.

## The native HQ seat

`StavkaHq.c` is the opt-in path that puts the Commander in the native
faction-commander role of stock Conflict and does nothing else. Turn it on
with the profile's `"hq_mode": true` or the start parameter `-stavkaHqMode 1`.
`PRODUCT.md` section 8 explains why it exists and how it differs from the
direct-squad bridge above. Everything below was read from the game 1.9.0.42
scripts.

**The seat.** `SCR_FactionCommanderHandlerComponent` keeps one commander per
faction. `SCR_Faction.GetCommanderId()` returns 0 (`AI_COMMANDER_ID`) while no
player holds the role; that is the seat `vacant`. Any other id is a player who
volunteered or won the vote; that is the seat `player`. While the AI holds the
role, stock Conflict gives the faction a Seize task on every enemy base its
radio reaches. The work is done by
`SCR_CampaignFactionCommanderHandlerComponent.CheckSeizeTasks`, which calls
`CreateSeizeTask` with author 0. That is the AI seat's only action.

**What the addon changes.** A `modded` `CreateSeizeTask` skips the fill for
the profile's `engine_faction`, but only while all three are true:

- the bridge holds the seat;
- the faction's commander is the AI;
- the call is not the addon's own selection.

A player commander's tasks come through
`SCR_CampaignFactionCommanderPlayerComponent` and never reach this method.

**What it turns off.** In HQ mode the addon does none of the following:

- spawn, adopt or order a squad;
- lift the player-in-area capture rule;
- place antennas;
- wake the ambient patrols;
- count a reserve.

A base outside the faction's radio range, other than a headquarters, reads as
`neutral`, with no progress, as the faction's map draws it
(`SCR_CampaignMapUIBase`).

**Wire.** The Commander owns the wire; this is the addon's side.

- `connect` carries `"hq_mode":true`.
- Every tick carries `hq` in `snapshot` or `changes`:

  ```json
  {"revision":1,"seat":"vacant",
   "options":[{"option_id":"seize:47","kind":"seize","target_id":"base-SP_T3H_SpaniardsBay","label":"Seize Spaniards Bay Pier"}],
   "tasks":[{"task_id":"USSR_SeizeCampaignMilitaryBase_47","kind":"seize","target_id":"base-SP_T3H_SpaniardsBay","state":"created"}]}
  ```

  An option is a base on which all of these hold, as the game tests them:
  `IsValidForSeizeTask`, an owner that is not the faction,
  `IsHQRadioTrafficPossible`, no live Seize task of the faction, and
  `CanCreateNewTaskWithResourceName`. The faction must also be playable, have
  tasks enabled and have the AI commander. Options are ordered by callsign; a
  callsign two bases share is offered for neither.
- A label is `Seize <name>`, or `Seize control point <name>` for a base the
  game counts towards the win (`IsControlPoint()`), which the faction's own
  map marks too. At most 128 characters; the end of the name is what is cut.
- `revision` goes up when the seat or the options change, and never goes
  back within an epoch: the Commander refuses an applied tick with an older
  revision (400). A restart needs a new epoch; a reconnect of the same process
  continues its revisions. A new process (a restarted server or a reloaded
  world) starts again at 1 and its tick ids from the start, so it must connect
  with a greater `mission_epoch` (`-stavkaEpoch`, which the host image stamps
  at every start). One that reuses the epoch fails safely: a lower revision
  gets 400, and a stale tick id may also get 409; the bridge stops.
- `tasks` lists the live Seize tasks this seat made.
- The only command is
  `{"type":"select_hq_task","params":{"option_id":…,"revision":…}}`. The
  addon asks the game every condition again, then calls the game's
  `CreateSeizeTask(faction, base, -1)`. It answers `completed` with the
  native task id only after reading the task back: it must be a live Seize
  task of the faction on that base. Failures:

  | Reason | When |
  |---|---|
  | `hq_seat_held_by_player` | a player holds the commander role |
  | `hq_revision_stale` | the revision is not the current one |
  | `hq_option_unavailable` | the option is not offered now, there is no live grant, or the seat was given back |
  | `hq_native_refused` | the game made no task |
  | `hq_mode_legacy_disabled` | any other command |

**When the seat goes back to the game.** The addon calls `CheckSeizeTasks`
for the faction, and from then on the AI commander is the game's again, in
four cases:

- No tick reply says `commander_status.mode` `llm` within 300 s of the bridge
  starting (`HQ_GRANT_WINDOW_SECONDS`).
- A reply after a grant says another mode. The seat goes back before that
  reply's commands run. The bridge sends one more tick with their receipts
  and stops.
- Three requests fail in a row, or a reply is late by 25 s three times.
- An HTTP 4xx stops the bridge, or the mission ends.

No task is cancelled or deleted in any case.

**The map header.** While Stavka is in control, the faction map's commander
header reads "AI (Stavka)": the game's own AI text with the suffix. Stavka is
in control when all of these hold:

- the seat is held;
- a tick reply has said `llm`;
- the seat has not been given back;
- the faction's commander is the AI.

The server spawns one `Prefabs/Stavka/StavkaHqSeat.et`. Its
`StavkaHqSeatComponent` replicates one bit per faction, so every client sees
it, players who join later included, and an open map redraws when the bit
changes. The client draws the suffix only when its own faction's commander is
still the AI, so a player commander's name shows as the game draws it even
before the server's bit clears. No role, player name or other map changes. In
the log:

```text
[Stavka] HQ: takeover; the USSR map header reads AI (Stavka) at r1.
[Stavka] HQ: the USSR map header is the game's own again.
```

**Start parameters.** These override the profile for one game process, so an
isolated server can use the operator's profile read-only: `-stavkaHqMode 1`,
`-stavkaSessionId`, `-stavkaMissionId`, `-stavkaMapName`, `-stavkaFaction`
(letters, digits, `-`, `_` and `.`, at most 64 characters) and
`-stavkaEngineFaction US|USSR`. A bad value refuses the profile, and the log names
only the parameter.

**Both seats.** `"hq_dual": true` in the profile or `-stavkaHqDual 1`, with
HQ mode, runs two bridges in one process: the US seat as `BLUFOR` and the
USSR seat as `OPFOR`, on the same session, mission, epoch and credentials.
The Commander keeps each (session, faction) apart. Each bridge has its own
registry, snapshot, receipts, request generation, grant, 300 s window,
failure count and stop; one that stops, is revoked or is refused gives back
its own seat only, and the other keeps running. The seize fill is paused per
held faction, and a selection passes the hold only for its own faction. The
map header bit is per faction. A player who takes one role stops that seat
only. In dual mode every bridge line of the log names its seat:
`[Stavka] US: Commander connected.` `-stavkaEngineFaction` and
`-stavkaFaction` do not apply.

**Squad execution.** `"hq_squads": true` or `-stavkaHqSquads 1`, with HQ
mode, adds `"hq_squads":true` to each bridge's connect, so the Commander shows
it before a grant. An older Commander refuses the key with a 400, which stops
that bridge and gives its seat back. `StavkaHq.SquadsAccepted()` is true only
after a connect that declared it got a 200; squad code (its own section) acts
only then and only while `InControl()`. Without the flag HQ mode spawns and
orders nothing, as above. With it, AI squads work the Seize tasks Stavka
selects, as "AI squads for the HQ seat" below describes. In
such an epoch every option and task whose base has a seizing component
carries `"squads":"can_capture"` or `"cannot_capture"`: the engine's own
`m_bCapturingRequiresPlayer` on that base as the world sets it
(`SCR_CampaignSeizingComponent.StavkaRequiresPlayer()`). A headquarters has
no seizing component and no key.

**Construction.** `"hq_construction": true` or `-stavkaHqConstruction 1`,
with HQ mode and `hq_squads`, adds `"hq_construction":true` to each connect.
`StavkaHq.ConstructionAccepted()` is true only after a 200. Only then does the
seat ask the provider registered for `establish`
(`StavkaHq.RegisterProvider`, a `StavkaHqProvider`) for options and tasks; a
select of an `establish:` option in any other epoch fails
`hq_construction_disabled`. The bridge checks seat, grant, revision and that
the option is listed before the provider is asked, and accepts from it only
`hq_option_unavailable` or `hq_native_refused` (any other reason reads
`hq_native_refused`). A provider hands over complete JSON objects in the
Commander's schema, each with `"kind":"establish"`: an option of at most
512 bytes with a new `establish:<id>` option id (nonempty suffix), a task of
at most 1024 with a new nonempty `task_id`; anything else is dropped and
logged, so an option shown as one kind never runs as another. Options are
listed while the seat is vacant, before any grant; tasks are reported read
only whatever the seat, so a player in the role still sees them; only a
select, which needs the grant, makes one. Every task fragment counts toward
the live cap, a dropped one too. The
revision covers the seat and every byte of every option, so a moved site
moves it; tasks and their `activity` never do. A provider registered for
`seize` may add an `activity` object of at most 256 bytes to Stavka's Seize
tasks in an accepted hq_squads epoch. One establish task per side: while the
faction has a live one no establish option is offered and an establish select
fails `hq_option_unavailable` before the provider is asked. Whether a site can
be worked at all is the provider's to say by not listing it. A provider's task
reaches other code through `GetOnProvidedTaskMade()` (faction, kind, task id);
`GetOnTaskMade()` stays Seize only. Seats, holds and providers belong to one
world: every game mode start clears them, so a provider registers after
`super.OnGameModeStart()`. Selection, task and receipt lines name the seat
(`[Stavka] HQ US select …`, `[Stavka] Receipt US c1-7: …`). The addon's
construction (`StavkaHqConstruction`) registers for `establish`. On release
(the grant's end, the bridge stopping, the mission's end) the seat's state is
rebuilt at once, before the next tick is built: no options (the revision moves
if they were listed), Seize tasks without activity, and each establish task
the provider last reported that the game still holds live, with its id, kind,
target and the game's own state and an idle activity (`groups` 0,
`members_alive` 0, `stage` `idle`, no vehicles or supplies). From then on no
provider is asked; a later refresh only reads the game, so the final ack
tick and an outcome tick never carry the last moving activity, and an ended
task drops out. After the release no seat-change event fires and nothing
claims the seat back; the release event alone ends Stavka's work. A player
in the role is not a release: tasks stay the provider's. `-stavkaSmoke 1 -stavkaSmokeHq 1 -stavkaSmokeHqProvider 1`
checks the seam on real US bridges behind `StavkaFixtureTransport`, with a
stand-in provider: never asked without a 200 to a connect that declared
`hq_construction` (undeclared, refused), the revision, refusals, the one live
establish task, a player in the role and the handback. It writes
`stavka-hq-provider-smoke-result.json`.

**For other addon code.** `StavkaHq.ForFaction("US"|"USSR")` is the held,
unreleased seat or null. `GetOnTaskMade()` is invoked (faction, task id, base)
after a Stavka selection is read back, never for the game's own fill.
`GetOnSeatChanged()` (faction, `vacant`|`player`) fires on every change of
the role, in the refresh that sees it and before that refresh reads any
task's activity or any provider's options. So the first snapshot with a
player in the seat already shows what the subscribers stopped.
`GetOnReleased()` (faction, why) fires once per seat.

**Mission end.** At `OnGameModeEnd` (the stock end screen; the world still
runs) every bridge logs the game's own result and gives its seat back:

```text
[Stavka] US: Mission ended: winner US (FACTION_VICTORY_SCORE); US won.
```

A Commander that sent `config_updates.report_outcome` then gets the result on
`mission.outcome` of every tick until one is acknowledged (at most 30 s), and
on the disconnect:

```json
{"winner_factions":["BLUFOR"],"end_reason":"FACTION_VICTORY_SCORE","own_result":"won"}
```

It comes only from `SCR_GameModeEndData`: the winning faction indices
(`GetFactionWinnerIds`) and `EGameOverTypes` (`GetEndReason`). A winner the
process cannot resolve, or no end data, sends no outcome. Without
`report_outcome` the bridge disconnects at once, as before.

**Log.** These lines are what the film shows:

```text
[Stavka] HQ: Stavka holds the USSR AI commander seat while the bridge runs; the game's own seize tasks for it are paused. No squads are spawned or ordered in this mode.
[Stavka] HQ USSR r1: seat vacant; eligible seize:47 base-SP_T3H_SpaniardsBay; tasks 0.
[Stavka] HQ: Commander mode llm; the model may select.
[Stavka] HQ USSR select c1-7: seize:47 at r1 (current r1, seat vacant).
[Stavka] HQ USSR select c1-7: native task USSR_SeizeCampaignMilitaryBase_47 (Seize base-SP_T3H_SpaniardsBay) made by the USSR AI commander seat; visible to the faction's players.
[Stavka] Receipt USSR c1-7: completed (USSR_SeizeCampaignMilitaryBase_47).
[Stavka] HQ: a player took the USSR commander role; Stavka selects nothing while a player holds it.
[Stavka] HQ: seat returned to the game's AI commander (grant ended, Commander mode rule); its own seize tasks resume. Existing tasks are kept.
```

**Acceptance run.** It needs no network, no credentials and no player:

```bash
podman run --rm --network none -v stavka-reforger-server:/reforger:ro \
  -v <dir with Stavka>:/addons:ro,Z -v <scratch profile>:/profile:Z \
  --entrypoint sh localhost/stavka/reforger-server:latest -c \
  'cd /reforger && exec ./ArmaReforgerServer -server "{9DF143A76F5C6461}worlds/MP/CTI_Campaign_HQC_Eden.ent" \
   -profile /profile -addonsDir /addons -addons 6A4B4D6187F605E0 -maxFPS 60 -noBackend \
   -stavkaSmoke 1 -stavkaSmokeHq 1 [-stavkaSmokeHqFaction US]'
```

Add `-stavkaSmokeHqDual 1` for both seats: `StavkaHqDualSmoke.c` starts two
real bridges from a dual-mode config and puts `StavkaFixtureTransport.c` where
the network would be. The fixture answers as the Commander would; the
bridges' own connect, tick, receipt, grant, handback, outcome and disconnect
code runs unchanged, and `StavkaRuntime.Start` refuses a fixture outside an
acceptance run. After 60 s it checks, on what each bridge sent: one session
and epoch as BLUFOR and OPFOR; `hq_squads` accepted where a connect declared
it and got a 200, off where it was not declared; a grant by tick reply for
one side only; selections and receipts per side with the same command id; a
player in one role; one side's handback; a later bridge whose `hq_squads`
connect gets a 400, and one whose connect answer is invalid, each stopping and
giving its seat back with squads off while the other side runs on; and the
outcome of a native end data on ticks and the disconnect. It also builds the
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

The proof of a selection still needs a `passed` run. With `-stavkaSmokeHqStart 1` and a placeholder
`stavka.json` in the scratch profile (no credentials), two more assertions
show the HQ start parameters override that profile. On 1.9.0.42 every assertion passed for both factions:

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

With the map header (27 assertions), on 1.9.0.42:

- USSR passed twice.
- US passed three times.
- A copy that shows the header without a grant fails "no grant: the map
  header is the game's own".
- A copy that offers no option fails "no action: the game's own fill also
  finds nothing to task". A genuine no-base start has not come up in these
  runs; the earlier packed US run that met one predates this check.

## AI squads for the HQ seat

`StavkaHqSquads.c` gives the native HQ seat AI squads. It acts only in an epoch
whose connect carried `hq_squads` and got a 200 (`StavkaHq.SquadsAccepted()`),
and only while `StavkaHq.InControl()`. Without that it does nothing.

Stock Conflict 1.9.0.42 has no AI that works a Seize task: the only task
solver is `SCR_ResupplyTaskSolver`, and barracks recruitment
(`SCR_CatalogEntitySpawnerComponent`) is a player action. This file is the
disclosed adaptation that fills that gap. Everything after a squad arrives is
the game's own: the seizing area, timer, majority and radio rules, the owner
change, the task's completion and the victory.

**What it does.** For each Seize task Stavka made (`StavkaHq.GetOnTaskMade()`),
at most two squads:

- It recruits the faction's own catalog group (`Group_US_FireTeam`,
  `Group_USSR_FireGroup`) at the nearest held base with a BARRACKS service.
- It walks the squad to open ground on the soldiers' navmesh at the task's base
  with a Move waypoint. On arrival it switches to a Defend waypoint, so the
  squad stays in the seizing area while the game's timer runs.
- A squad whose task ended holds a base its faction took, or waits for the
  next task.

**Rules it keeps.**

- **Real price.** The price is the faction's GROUP catalog value
  (`SCR_EntityCatalogSpawnerData.GetSupplyCost`): US 300, USSR 300 on 1.9.0.42.
  It is checked with `RequestAvailability` before the spawn and debited once
  after the group exists, from that base's own `SCR_ResourceConsumer`, as the
  barracks spawner charges.
- **A failed debit.** A consumer that is not consuming is refused, because
  it would answer SUFFICIENT and take nothing. The amount paid is the
  consumer's own aggregate, read just before and just after the synchronous
  debit. If the debit is refused, or does not move the supplies by exactly the
  price:
  - the unpaid group is removed and not counted;
  - recruitment stops for the rest of the epoch, so an error cannot spend
    twice;
  - the WARNING line starts with `RUN INVALID FOR VICTORY PROOF` and keeps the
    before and after amounts.
  An ordinary refusal for too few supplies is normal and carries no such
  marker.
  No supplies are made and none are refunded. If a check before the spawn
  fails, nothing is spawned or charged.
- **Recruitment at the HQ.** This is an exception approved for the cold start.
  A Conflict HQ has no barracks, so while the faction holds no base with
  barracks, a squad is recruited at its own HQ at the same price, from the
  HQ's supplies, at the HQ's player respawn point (`SCR_SpawnPoint`). An HQ
  without one recruits nothing. Once it holds a barracks, a shortfall there
  never falls back to the HQ.
- **AI cap.** Before every recruitment it checks the barracks' own AI
  limit (`SCR_SpawnerAIGroupManagerComponent.IsAtAILimit`, which is
  `AIWorld.CanActivateGroup`), plus room for the fire team's four soldiers
  under the active-AI limit (128).
- **Barracks gates.** At a barracks it applies every gate of the stock
  barracks request (`SCR_CatalogEntitySpawnerComponent.GetRequestState` and
  `PerformSpawn`) that does not need a requesting player:
  - the barracks' current asset list offers the catalog squad;
  - supplies consumption is on;
  - the base can pay;
  - `GetFreeSlot` returns a free spawn slot.
  The squad appears on that slot. If no held barracks passes, there is no
  recruitment and no fallback to the HQ.
- **Gates it cannot apply.** These read a human requester's player
  controller, so they are not applied, and no player is faked for them:
  - `RankCheck`, the requester's rank;
  - `CooldownCheck`, the requester's last request;
  - group leader (`REQUESTER_NOT_GROUPLEADER`);
  - `CanRequestAI`, the size of the requester's group.
  In their place: at most one recruitment per faction every 15 s (60 s after
  a refusal), and at most two squads per task.
- **Bases AI cannot take.** A base whose seizing component requires a player
  (`m_bCapturingRequiresPlayer`; on Everon HQC only Saules) gets no squad and
  no spending. Its options carry `"squads":"cannot_capture"`.
- **Orders only while in control, for live tasks.** Each second it first
  observes members, waypoints, owners and tasks, then, only if in control,
  gives orders.
- **It removes only waypoints it gave.**
- **Strength is the group's membership.** A squad's soldiers are the live
  agents of its group (`AIGroup.GetAgents`), so its orders reach every one it
  counts.
  - A soldier who leaves the group, for example recruited by a player or moved
    by the game, is not counted, gives no position and takes no task. Stavka
    never pulls them back.
  - While a player holds such a soldier, the whole squad stays under player
    precedence.
  - A squad with no live soldier left in its group is lost: it takes no task
    and holds no capacity. If the game puts a soldier back in the group, the
    squad works again.
- **Dropped waypoints.** A waypoint the engine drops (the `EMoveError` is
  logged) is given again once from the base's own position. After a second
  drop the squad leaves that task for 300 s.
- **A human always wins.**
  - A player who takes the commander role suspends every order in the same
    tick.
  - A revoke or release stops the executor.
  - In both cases the squads stay in the world as ordinary AI of their
    faction, and nothing is refunded.
  - A squad a player joins, controls a soldier of, or recruits from gets no
    order from Stavka while that lasts.
  - **Outside orders.** A squad that is not leased and whose group holds a
    waypoint Stavka did not give gets no order, task or lease while that
    waypoint stands. Stavka removes only its own, so the outside waypoint
    stays alone. Who added it (a player commander, another addon, the game)
    cannot be told, so every waypoint Stavka did not give counts. Once it is
    gone, the squad waits for a task again. A leased group's waypoints are the
    lessee's and are left alone.

**For other addon code (lease v1).** `StavkaHqSquads.ForFaction("US"|"USSR")`
is the faction's executor once the connect accepted `hq_squads` and Stavka is
in control, even before any task; it spends nothing until a live Seize task
or a lease asks it to. `Running()` never starts one; `Last()` also returns a
stopped one, with its counters.

- `WorkerAvailable(near, out why, out payer, out price)` (alias `Leasable`):
  whether a worker can be had now, with nothing spent. An idle squad answers
  with payer `null` and price 0; otherwise every recruitment gate above is
  asked, and `payer` is the `SCR_CampaignMilitaryBaseComponent` that would pay
  the catalog `price`. Idle squads are read again at the call, membership and
  player precedence included, so a squad a player took since the last tick is
  never offered or lent. The ledger's `payer` is the base's name, for display.
- `Lease(lessee, near, establishTaskId, out why)` returns a squad id or `""`.
  It needs Stavka in control and a live (`CREATED`/`ASSIGNED`)
  `SCR_EstablishBaseTaskEntity` that Stavka selected for this faction
  (`StavkaHq.GetOnProvidedTaskMade()` with kind `establish`). It takes the idle
  squad nearest `near`, or recruits one for that task through the same gates,
  price and debit. There is one lease per Establish task.
- `LeasedGroup(squadId)` is the group for the lessee to order, and
  `Lessee(squadId)` is who holds it. Stavka gives a leased squad no order,
  counts it for no Seize task, and still watches it for player precedence.
- `Transfer(squadId, from, to)` hands a lease on in one step, with no callback
  in between.
- `Return(squadId, lessee)` gives the squad back exactly once, and it waits
  for a task. A second Return, or one by anyone else, changes nothing and logs
  `[Stavka] HQ squads <F>: Return of <squadId> by <lessee> refused: …`
  (a WARNING).
- `GetOnLeaseEnded()` is invoked with (faction, squad id, lessee, why) when the
  game ends a lease. `why` is `player` (a player holds the squad or a
  soldier), `suspended` (a player commander or the grant paused),
  `released` (the seat was given back) or `lost` (no live soldier in its
  group). After it, a Return is refused.
- `MembersNear(squadId, point, radius)` counts the live soldiers of the group
  near a point. `StavkaHqSquads.NavPoint(group, asked, halfExtents, out note)`
  is the soldier-navmesh point the squads use.
- `ledger` holds one `StavkaHqRecruit` per recruitment: `squadId`, `payer`,
  `price`, `before`, `after`, `bootstrap`, and `forTask` (the Seize or
  Establish task).
- **Activity:** each Seize task Stavka made carries
  `"activity":{"groups":N,"members_alive":N,"stage":"…"}` in the tick.
  `groups` and `members_alive` count the squads working that task. The stage
  is one of:
  - `capturing`: a live soldier of those squads is in the base's seizing area
    and the engine's seizing timer runs for this faction;
  - `holding`: a soldier is in the area and no seizing timer runs at all;
  - `moving`: the squads are on the way;
  - `awaiting_supplies` or `awaiting_capacity`: the game refused this task's
    last recruitment, within 120 s, because the payer could not pay or the
    engine's active-AI budget was full. Other refusals, and lease attempts,
    are not reported as a wait;
  - `idle`: no squad and no such refusal.

  The stage is left out while Stavka is not in control, and when it cannot
  be said: the timer runs for the other side while our soldiers are in the
  area, the base has no seizing data, or the task ended with no squad in the
  area. The activity is
  registered as the `seize` provider after each world reset and never moves
  the revision. `building` belongs to the Establish provider.

**Log.**

```text
[Stavka] HQ squads US: recruited sq-US-1 ({84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et) at its HQ #AR-Campaign_MapLocation_MOB (the faction holds no base with barracks) for task US_SeizeCampaignMilitaryBase_54; catalog price 300, supplies 1000 -> 700.
[Stavka] HQ squads US: sq-US-1 moves on #AR-Campaign_MapLocation_Pier_Laruns for task US_SeizeCampaignMilitaryBase_54, 313 m away (from <...> to <...>, on navmesh).
[Stavka] HQ squads US: sq-US-1 holds #AR-Campaign_MapLocation_Pier_Laruns.
[Stavka] HQ squads USSR: no recruitment: the HQ, with no held barracks, has 100 supplies, below the price 300.
[Stavka] Capacity v1 f=US live=2 chars=8 tasks=1 assigned=2 moving=2 stuck=0 reached=0 captures=0 spawn_fail=0 refused_res=0 refused_cap=0 lost=0 wp_drop=0 orders=2 lag_ms=0
```

A `Capacity v1` line per faction, and one `f=*` line with `active_ai` and
`ai_limit`, come every 5 s.

**Stock header flags.** `-server` with a world and no mission header leaves
the game flags at 0, so SpawnAI and SpawnVehicles are off, unlike the stock
"Conflict HQ Commander – Everon" header. `-stavkaHqStockFlags 1`
(`StavkaHqStockHeader.c`) is an explicit opt-in. It acts only when there is no
mission header and the world is `worlds/MP/CTI_Campaign_HQC_Eden.ent`. It then
ORs in exactly those two bits of `{0220741028718E7F}Missions/23_Campaign_HQC_Everon.conf`
and keeps every other flag. It logs the before and after values, and every
header value that differs from the running game:

```text
[Stavka] Stock header: game flags 0 -> 6 (the stock header's m_eDefaultGameFlags 6; SpawnAI true, SpawnVehicles true). No observer is added.
```

**Acceptance run.** It needs no network, no credentials and no player.
Use the HQ acceptance command above with these arguments:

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
   - the first recruitment charged the catalog price once, at the HQ, while
     no barracks was held;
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
   - the grant's end (mode `rule`) releases the seat, stops the squads and
     keeps the groups;
   - a new bridge whose connect the Commander refuses (400) stops, gives the
     seat back, runs no squads and spends nothing.
6. It writes `<profile>/profile/stavka-hq-squads-smoke-result.json`.

The player takeover in this run is simulated. A real client takeover is a
separate test.

**What runs on 1.9.0.42 show** (offline `-server`, no network):

- Both sides recruit at their HQ at 300 each until the HQ is below the price,
  then stop.
- Squads reach and take nearby Source bases (harbours, piers, docks). In one
  run US took Harbour Meaux and USSR took Pier Laruns and Fisherman's Bay; each
  owner change was the game's own.
- Harbour Meaux and Dock LeBosc are not control points. The 7 control points
  (5 to win, a 900 s victory timer) are out of radio range from the start.
- Source bases have a radio range of 1 m, so taking them never extends the
  network. Reaching a control point needs the native Establish Base path,
  which squads alone do not provide.
- Some runs had host load from other workloads, so their timings are not
  isolated measurements.

## Construction for the HQ seat

`StavkaHqConstruction.c` gives the native HQ seat the game's own way to grow
its radio network: an Establish Base task, an HQ composition placed from an
engineer truck, and AI soldiers who build it. It acts only in an epoch whose
connect carried `hq_construction` and got a 200
(`StavkaHq.ConstructionAccepted()`), and only while `StavkaHq.InControl()`
reads true at that moment. It is the provider registered for `establish`
(`StavkaHqEstablishProvider`), once per world.

Why: on 1.9.0.42 every harbour, pier, dock and wharf is a Source base
(`ConflictSourceBase.et`, relay range 1 m, no building provider), so taking
them never extends a faction's radio, and the stock AI commander only answers
player requests to establish. A human commander grows the network with
Establish; this file lets the HQ seat do the same. Steps 3 and 4 below are
player-only in the game (the building editor and a client user action); this
file is the disclosed adaptation, and the only one:

1. **Options.** For each control point the faction neither holds nor reaches,
   a point toward it from a base its radio reaches both ways, at
   `min(range, 1000) - 100` m, turned up to 45 degrees until the game's own
   rules accept it (`SCR_FactionCommanderEstablishBaseMenuHandlerHelper
   .CanEstablishBase`: 420 m from Source bases, 450 m from others; dry land,
   not steep). A point that placement would refuse as obstructed (the same
   trace, step 3) is not offered, nor one within 200 m of a point the game
   found no way to for the truck, nor one the truck source says no truck can
   get to (`StavkaHqTruckSource.Way`, "Logistics" below); a site still being
   judged is listed once it is, and one with no road near only when no other
   site is left. At most 4, at least 450 m apart. An option id names one
   position, label and target for the whole match. Options are listed only
   while no Stavka Establish task lives, outside a back-off, and while the
   truck source says a stock starter engineer truck and a worker can serve it.
2. **Task.** A select makes the game's Establish task exactly as the commander
   menu does (`EstablishBaseTaskEntity.et`, executor ownership, group
   visibility, the AI commander's group) and reads it back. The truck source
   is asked to deliver on the next tick, after the bridge has recorded the
   task.
3. **Placement.** The truck source (`StavkaHqTruckSource`, the logistics
   layer) brings a stock starter engineer truck (a `SERVICE_HQ` building
   provider, 35 m) and its leased squad, and hands both over
   (`OfferTruck`, then `StavkaHqSquads.Transfer`). Placement repeats the
   building editor's server side: `IgnoreSpawning`, `SpawnAsOffline`, the
   provider as temporary provider, the faction's HQ composition at the task's
   point and the provider set on it. No editor ran, so the editor's
   `GetOnEntitySpawnedByProvider` is not broadcast: only this build's own
   Establish task is told, through the game's own handler with no player id
   (its distance and `SERVICE_HQ` checks unchanged), and whether it took the
   layout as its HQ is recorded. It is attempted once. Before it, every rule is checked again: the seat, the
   lease, no outside orders on the group, a conscious AI soldier within the
   provider radius, the task live and within 100 m, an obstruction trace,
   `IsThereEnoughBudgetToSpawn`, and a supply pool that consumes and holds
   the price.

   The obstruction trace is an approximation of the building editor's. The
   editor checks each entity of the composition at its own position with its
   own safe radius. Construction instead traces one 0.5 m cylinder, four
   ways, at the HQ point, using the composition's protection radius (5 m
   when the prefab sets none). Characters and bushes a hand can clear never
   block. It can therefore refuse a point the editor would accept, or the
   reverse. A refusal blocks placement. After 240 s the build is given up
   before the layout is placed or charged; the truck keeps its supplies.
   What was already spent (such as recruiting the squad at the base) stays
   spent. Each refusal is logged to the server console only, on its first
   occurrence and whenever the trace direction, class or prefab of the
   blocker changes (not every different object), up to 4 lines per build.
   A line names the building faction and task id, the trace that hit and
   the horizontal distance along it where it hit (hit fraction × cylinder
   diameter), and the entity's class, its prefab resource name (which can
   include a resource GUID), whether the map loaded it, and its STATIC
   scene flag. It carries no entity or account id, controller, ownership or
   exact position of the blocker, and none of it reaches options or the
   wire. Neither fact proves an object is permanent.
4. **Payment.** The game's own budget hook charges the composition's catalog
   price (500) to the truck's pool. A read-only witness around that hook
   records what it took. Only exactly the catalog price counts as paid; no
   work starts before. Anything else (short, more, a second charge, a charge
   on another entity, nothing within 5 s, or leaving before it was verified)
   marks the run `RUN INVALID FOR VICTORY PROOF`, places nothing more for
   that faction and leaves the layout alone (no delete, so no refund).
5. **Work.** Reach is the stock build action's: the true 3D distance to
   the live layout's `userAction` context (the context holding the stock
   build action) within its radius. Both Conflict HQs have no entry of
   their own in the game's `CampaignBuildingCompositionOutline.conf`, so
   the game builds them on its small flat slot layout,
   `FRB_SlotFLatSmall.et`, whose context radius is 7.5 m (its base
   prefab's 10 m is overridden). Before anything is spent, construction
   reads that prefab and refuses if it is not as verified. Before any
   order or labour, it checks that the live layout is that prefab, with
   the same radius, at its origin. If not, it logs the live context in
   full, does no labour, places nothing more for the faction this match
   (no second spend), and leaves the paid layout, with no refund. Conscious, on-foot
   AI soldiers of the leased squad within that reach who carry an
   entrenching tool (carried anywhere on them: unlike the player's action,
   an AI job does not put it in hand or play its animation) each add, per
   completed action duration, the tool's construction value through
   `SCR_CampaignBuildingLayoutComponent.AddBuildingValue`, as the client
   action's RPC does (x2 only for the stock qualified role and label). Each
   credited action is logged with its distance and the radius allowed. Time
   counts only between consecutive ticks a soldier is there, never from
   before arrival, while paused, while running from a danger, or across a
   gap. No soldier there, no progress; never `SetBuildingValue`, never
   instant.

   The crew works from a spot on the truck side: on its navmesh (snapped
   within 0.5 m), with clear ground around it, 6.5 m or more from the HQ
   point (clear of the finished HQ's objects) and at least 0.5 m inside
   the reach in 3D, so 6.5 to 7.0 m. The spot is chosen before anything is spent, from the
   prefab's stock radius (no spot: no placement), and checked again against
   the live context before any order or labour. Past half built, the stock
   layout sends nearby AI away after each action (its unsafe-area danger
   event); construction keeps that. Before half, if nobody is working,
   construction's own orders are done and there was no progress for 20 s,
   the crew gets one Move back to the spot. Past half, a Move back follows
   only real progress since the last one, and only once nobody is still
   running from the danger. Both share a cap of 8 and 20 s spacing; a
   Move is never progress.
6. **Done.** Only the game's evidence counts. A new base of the faction,
   within 100 m of the point, that did not exist at placement, is a physical
   observation only; construction waits (up to 30 s, for the stock event
   order) for the game's own end of the task, and does no more labour once
   the task has a terminal state. Observed `COMPLETED` with that base, and
   the task having held this layout as its HQ, is `placed_built` (a
   `COMPLETED` that lands before the base registers is watched read-only
   for up to 30 s); `FAILED` or `CANCELLED` ends as the game's cancel; a base
   with no observed `COMPLETED` ends `base_unconfirmed`. Placement and work
   both recheck that the task is the same live Establish task of the
   faction; if it is not, construction stops on it and never cancels it.
   Every cancel through the game, the one owed after a seat lapse included,
   makes the same check first. An HQ Stavka placed has no builder player, so
   `SCR_EstablishBaseTaskEntity.OnHQCompositionSpawned` takes the faction
   Stavka placed it for; every other rule is the game's. The game's terminal
   state for that task (`SCR_Task.GetOnTaskStateChanged`, set just before it
   deletes the task) is recorded read-only: only an observed `COMPLETED`
   proves completion, `FAILED` or `CANCELLED` disprove it, and none observed
   leaves completion unproven whatever the base shows.

**Stops.** A player in the commander role, or the seat released, stops
construction at once: its own waypoints go, the lease is returned once, and
the task and any layout stay with the game, reported read only. While such a
task lives no second Establish is offered or paid; what happens to it once a
player gives the role back is below. The game ending its task
after placement, a lost lease or a lost squad stops work the same way. A short
lapse of control with no seat event pauses; after 10 s the build is released.
A task is cancelled through the game only while the live seat is Stavka's.
A stuck step is given up after 240 s, and so is any build with 240 s of
control (paused time excluded) and no real progress: a stage advance, a new
closest approach or a build value gain, whatever the reasons or comings and
goings in between. It stops once, returns the lease, removes only its own
waypoints and leaves a paid layout in place. A failed site is barred, with a
300 s back-off; 30 s when the truck source reported `unreachable`, since the
truck and the squad are sound and free for another site.

**After a player gives the role back.** The game never ends an Establish task
by itself while no base is built near it (its `DELETE_TASK_DELAY` is unused in
1.9.0.42), and one live task is the cap, so a task a takeover left open would
block every other for the rest of the match. Once the seat is Stavka's again
under the same grant, `StavkaHqConstruction.TakeBack` settles each task that
the loss of the seat stopped, by what stands there:

| State of the task                       | What Stavka does                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| The game ended it during the hold       | Nothing                                                                                |
| A player may be at work on it           | Leaves it alone and looks again every second                                           |
| Nothing placed                          | Cancels it through the game; Establish options are listed again once the truck is free |
| A paid layout stands                    | Leases a squad and builds the same layout on; nothing is placed or charged             |
| The HQ is built, the task not ended yet | Waits for the game's own task end                                                      |
| The paid layout was removed             | Cancels the task and bars the site                                                     |
| The layout's charge was never verified  | Leaves it alone, as before (`RUN INVALID`)                                             |

A player may be at work on it when someone is assigned to the task, when the
task holds an HQ layout Stavka did not place, or when a living player of the
faction is within the task's establish radius (100 m) or sits in a truck that
can place an HQ. A task a player made is never Stavka's to touch: only tasks
Stavka selected are looked at. While such a sign lasts the task keeps blocking
other Establish options. The lease for a standing layout goes through the
squads' usual gates, the nearest idle squad first; without a squad it is asked
again. The release of the seat settles nothing: the task stays with the game.

The former crew may still sit in the truck, which is then not free. An idle
squad in a vehicle is therefore told to get out (the game's GetOut waypoint,
up to three times, 30 s apart) before it takes another task, never out of a
vehicle a player is in.

`StavkaHqHandbackSmoke.c` checks both cases with simulated takeovers
(`SetFactionCommander` with an id no player has), offline:

```bash
./ArmaReforgerServer -server '{9DF143A76F5C6461}worlds/MP/CTI_Campaign_HQC_Eden.ent' \
  -profile <fresh profile> -addonsDir <addons> -addons 6A4B4D6187F605E0 \
  -maxFPS 60 -noBackend -stavkaSmoke 1 -stavkaSmokeHqHandback 1
```

`-stavkaSmokeHqHandbackCase drive` takes the role only while the truck is on
its way, `layout` only with a paid layout partly built; without it both run in
one match. `-stavkaSmokeHqFaction US|USSR` (default US) and
`-stavkaSmokeMinutes N` (default 40) are as in the other runs. The result is
`<profile>/profile/stavka-hq-handback-smoke-result.json`.

**What a native run must show** (the integrated smoke on the logistics
branch, with `StavkaHqConstructionChecks`): options only after a negotiated
connect and with no Seize task needed; the stock task; a refused transfer
costing nothing; exactly 500 charged before any work; no progress with no
one present; a new base with two-way HQ radio (`BaseBuilt`), the layout
held by the task (`HqRecorded`) and an observed `COMPLETED` (`TaskCompleted`;
`Built` is all three);
takeover, task-end and lost-truck behaviour; the transmitted activity; and no
`RUN INVALID` marker.

## Logistics

`scripts/Game/Stavka/StavkaHqLogistics.c` brings the engineer truck to a
native Establish task in an `hq_construction` epoch. Construction
(`StavkaHqConstruction.c`) owns the seam: it registers nothing of this file's,
this file registers a `StavkaHqTruckSource`, and construction asks `Ready()`
before it lists an Establish option, `Want()` once the game's task exists and
`Done()` when it is finished with the task.

Everything comes from the game:

- The truck is the engineer truck the game gives the faction at its
  headquarters at match start (`SCR_CampaignMilitaryBaseComponent`
  `SpawnStartingVehicles`; `Ural4320_engineer_filled.et` or
  `M923A1_engineer_MERDC_filled.et`, 800 supplies in its box). It is used only
  while it is intact, nobody is in it, no player owns it
  (`SCR_VehicleSpawnProtectionComponent`) and the game's transport groups have
  not selected it (`SCR_SuppliesTransportSystem`). Nothing is bought: the depot
  (`SCR_CatalogEntitySpawnerComponent.GetRequestState`) refuses a requester that
  is not a player, so an AI commander has no request to make. Losing the truck
  ends Establish for the match.
- Supplies are what the truck's box holds: the resource container of the
  building provider construction places from (`SERVICE_HQ` trait), read the
  same way construction reads it, with the pool the game's budget charges
  readable too. A truck without that provider, trait, or readable amounts is
  never taken. A reload also needs the game's load path
  (`SCR_LoadSuppliesWaypoint`, which fills the truck's own
  `SCR_ResourceComponent`) to reach that same box; otherwise a short truck is
  reported `no_supplies` before any squad is leased. A truck short of what construction
  asks for is driven to the nearest friendly base that can cover the rest and
  loaded with the game's AI load waypoint (`SCR_LoadSuppliesWaypoint`), which
  takes the supplies from that base and fills the truck up to its capacity,
  not just the shortfall. The base is checked again before the drive, every
  second on the way and before loading (it still exists, is initialized, is
  the faction's and holds what the truck lacks); a base that fails is replaced
  once by another. A load starts only with the group leader in this truck
  (the game fills the leader's vehicle), the truck inside the base's radius
  and the base's default consumer consuming, and only when the game's load
  path into the truck's box and both opening amounts (box and base) read
  right then; otherwise the load is refused before its receipt opens or the
  game's waypoint is issued, so an `unverified` receipt only ever comes from
  a load cut short later (the truck or its box gone mid-load). It stops at once if its base
  changes hands or vanishes, and ends when 30 s pass with nothing loaded. Its
  receipt logs the truck's box and the base's supplies before and after; a
  truck that gained anything without a readable, positive loss of its base,
  or half a unit or more beyond that loss, marks the match invalid (so a box
  499 -> 500 with the base 1 -> 1 is invalid, 300 -> 800 against 1000 -> 500
  is ok), refuses every later delivery
  (`no_supplies`, checked again right before a truck or squad is taken) and is
  never counted as delivered. Only a positive truck gain needs a payer: a base
  that rose during the load with no truck gain is no refill. The game credits
  an HQ a regular supply package on its own schedule, capped to its free
  storage (`SCR_CampaignMilitaryBaseComponent.AddRegularSupplyPackage`), even
  with base regeneration off; such a package landing in the base during a
  load lowers its measured loss and can only make the check stricter. Between
  two receipts it is a possible explanation of an HQ that rose (seen in two
  offline runs: 700 to 1000 at a 1000-storage MOB), not an observed deposit; the smoke logs
  every HQ supply change with the game's income figures to tell.
- A squad leased from the squad executor (`StavkaHqSquads`) boards, drives and
  parks with the waypoints of the game's own resupply solver
  (`SCR_ResupplyTaskSolver`): `E_AIWaypoint_GetInSelected`, then
  `E_AIWaypoint_Move` at a road point from
  `RoadNetworkManager.GetReachableWaypointInRoad` when that still ends within
  reach. It aims 20 m from the HQ point on its own side, since the truck would
  obstruct the HQ; standing still between 12 and 30 m from the point, with all
  of this file's waypoints removed, the truck and its crew are offered to
  construction; the offer needs unbroken samples, with the squad driver and
  leader aboard and the truck standing inside that band under the same
  order, spanning 3 s of game time from the first one (which earns
  nothing). A bad or missing sample, a new order, a stage change or a lapse
  of control starts it again. A truck that stops closer than
  12 m to the point is moved clear of it up to twice. A stall within 60 m of
  the point spends its one new move (below) on another parking approach
  instead of the same target, at most once per delivery. Candidates lie
  20 m from the point, 45 to 180 degrees round from the failed approach; a
  stock road point reachable from the truck near a candidate is preferred,
  or failing that the candidate itself on dry land rising at most 0.25 m per
  metre. The point used lies 16 to 26 m from the HQ point, so the whole 4 m
  completion circle of its waypoint stays within 12 to 30 m, and at least
  8 m from the failed order's issued point (after its road snap). The site
  leg keeps its own new move and detour allowance across reboarding, resume
  and retargets; after the alternative, progress no longer renews the move.
  The choice is logged as an adaptation; with no such point the same target
  is tried again, as before. Construction moves the squad's lease to itself
  inside that call (`StavkaHqSquads.Transfer`) before it orders the crew; a
  refused offer leaves the lease here, and a delivery stopped before acceptance
  returns it once.

**Can a truck get there.** The game has no query for "is there a way", and
its road planner leaves the road at the point nearest the goal even when a
cliff lies between: the drive then ends `UNREACHABLE` at its foot
(`StavkaHqTruckRoute.c`). So before a site is offered, `Way()` reads the
trucks' navmesh (`BTRlike`) around it once: 160 m each way in 4 m cells,
joined from the road cells outwards wherever a navmesh ray is clear. A site
is refused when a road is near but under a tenth of the ring a truck parks on
(12 to 28 m from the point) joins it, or when that ring has no navmesh. With
no road in that square nothing is known, and construction lists the site only
when it has no other: such drives go cross-country, and in the lab runs trucks
from the headquarters never reached two of five such sites. This can refuse a
site a truck could reach by a longer way round (one of 14 sites with a road in
the lab runs). It costs one frame of about 40 ms per site, one site a second.
The verdict is logged: `a truck can get to`, `no way for a truck to` or `no
road near to tell if a truck can get to` `the site at grid <grid>: <n> of <m>
parking cells on the vehicle navmesh join a road ...`.

When the game still reports `UNREACHABLE` for the current drive order (matched
as a `STUCK` is, below), the delivery ends at that second: `unreachable` on
the way to the site, `stuck` on the way to a load. The game orders the crew out
as it reports it, so another try from there would cost a whole boarding first.

**A jammed truck.** The game spawns every starting vehicle facing north,
wherever its place is, so at some headquarters the truck starts nose against a
house or a wall. The driver AI backs off a few metres, drives into it again,
and soon the stock `STUCK` orders the crew out. A crewed truck on its way, more
than 60 m from its goal, that stands still for 8 s or stays within 8 m of one
place for 45 s therefore gets a Move to a point 15 m behind it (11 m, or up to
30 degrees to a side, where a navmesh ray is clear), which the driver reverses
to, and then the same drive order again. From the second try on it drives to a
road in between (the nearest road point at least 20 m off, 40 and 60 m on
later tries), since its own way to the goal may lead back into the same place.
These are the game's Move waypoints; nothing else moves the truck. Six tries,
12 s apart at least, counted afresh once it is 60 m clear; then the delivery
ends `stuck`. Each is logged: `the truck is jammed at <pos>, ...; backing off
<n> m, then on [by the road at <pos>] (try <n> of 6)`.

A delivery that cannot happen is reported once per task
(`StavkaHqConstruction.TruckUnavailable`) with one of `no_truck`, `no_squad`,
`no_supplies`, `unreachable` (the game's path finding has no way to the site),
`stuck` (jammed for good, or one new move after 120 s without 10 m of progress,
renewed only by real progress toward the goal, then given up; three boarding
tries of at most 180 s each, a recovery try after a stock `STUCK` ending
early on 30 s of idle evidence, below) or `lost` (destroyed, gone, a player got in or owns it, or the game's
transport groups selected it; checked every second and, through `Usable()`, by
construction right before it places the HQ). Construction cancels
that task with the game's own cancel and lists no Establish option until
`Ready()` is true again.

While the truck is on its way, `Activity()` gives construction the truck
(`vehicles` 1), the box's supplies once parked within 30 m of the point, and
the leased squad with its living members (`groups` 1, `members_alive`), which
`hq.tasks[].activity` carries with stage `moving`. After an accepted offer
construction counts its own crew.

Boarding uses the game's get-in waypoint as the game's own get-in command
places it (`SCR_ContextGetInGroupCommand`, `Configs/Commanding/Commands.conf`):
at the truck, with that command's 20 m completion radius and no player
priority. With the prefab's 5 m the squad's move to the truck could fail
before any get-in started, and the waypoint then completed with nobody
aboard. The game's get-in activity fails as
a whole when a member cannot take the seat it was given; it then completes the
waypoint and drops the truck from the group's vehicles. After a failed try the
waypoint asks for the wheel only, so one member boards; the others keep their
stock orders. A failed try waits, uncounted and for at most 45 s, while a
non-leader member runs the game's unsafe-area reaction
(`SCR_AIMoveFromUnsafeAreaBehavior`, which `SCR_CampaignBuildingLayoutComponent`
broadcasts around a layout being built). The first try always uses the
prefab's `All` gate. A disclosed adaptation: a retry after `All` failed, with
the real leader within 20 m of the truck and a non-leader member held by that
reaction or more than 20 m from the truck, completes on the leader instead
(`AIWaypoint.SetCompletionType(EAIWaypointCompletionType.Leader)`, which
`SCR_AIDecoTestIsInVehicleCondition` reads as "the leader sits in a vehicle"),
asks for the wheel and cargo, and logs who was apart and where. No member is
detached, moved, or left out of the lease.

When the game reports a stock `STUCK` for the squad's move on this truck's
current drive order (the group utility's move-failed event: the truck as the
vehicle used, that order's waypoint still the group's current one, the move
location its issued point, the order issued at an earlier game time), the
callback logs the event and records it; it gives no order and adds or
removes no waypoint. The event names no waypoint, so a late `STUCK` of an
earlier order to the same point cannot be told from one of a newer order;
its effect is bounded to marking the next boarding tries as recovery tries.
Boarding tries made while that order is still the last one issued (no new
drive, no pause since) are logged as following the `STUCK`, which describes
the sequence without naming a cause. Only such a try may end before its
180 s, and never on the tick the 180 s run out: after 30 s of game time of
unbroken once-a-second samples in which the group's current action is the
stock `SCR_AIGetInActivity` with our boarding waypoint its current, pending
one, the group knows no target, every member is a readable `ALIVE`
character either on foot or in a slot of this truck, the real leader is
among them and on foot, every truck slot is empty or held by a member, no
member holds two slots, a member holds a slot exactly when its own read
puts it in the truck, and
every member on foot runs exactly `SCR_AIIdleBehavior` in a `SAFE` threat
state. Against the first sample, by identity, the leader, the members and
their order, the vehicle each is in and each slot's occupant stay the same,
the truck stays within 0.3 m, and each member on foot stays within 0.3 m of
its last place and 0.5 m of its first and never gets 0.1 m nearer the truck
than it was then. An invalid sample drops the evidence; a gap over 1.5 s or
any change starts it again; so do a new try and a pause. The try then ends
exactly as a timed-out one: the same retry, the same three tries, the same
checks for a squad driver and the leader in the truck. First and ordinary boardings keep the full 180 s.

A second disclosed adaptation: where a truck stopped with a door against a
rock or a wall, the game's AI gives up on that door (`Vehicle door obstructed`)
and every further try meets it again. When a boarding try ran to its end with a
member of the squad at the wheel and the leader within 20 m of the truck but
not in it, the driver becomes the squad's leader
(`AIGroup.SetNewLeader`, as `SCR_AIGroup.SetNewConsciousLeader` calls it when a
leader falls), the same get-in order completes on the leader, and the drive
starts. Whoever is left outside follows on foot, as the fourth soldier always
does.

Every new drive order (after boarding, a load, a replan, a stall's new move or
a repark) needs a squad member at the wheel and the real group leader in this
truck; otherwise one bounded boarding picks the leg again, and a second lapse
is `stuck`. On the way the same two are checked every second. The truck's own
move waypoints complete on the leader (`EAIWaypointCompletionType.Leader`):
the stock `AIWaypoint_Move.et` completes on any member, so a member on foot
(the engineer trucks seat three, the squad has four) could end the truck's
drive. Arrival is judged on the truck only: inside the goal's radius, crewed
and standing still for 3 s without a break. A stall window in which the truck
covered at least 50 m without getting closer is a detour, granted by the
clock only while the whole window fits what is left of 360 s for that goal;
one with less movement, or past the allowance, is a stall. The game's group
move-failed event (`SCR_AIGroupUtilityComponent.GetOnMoveFailed`, as
`SCR_ResupplyTaskSolver` observes it) is logged with its `EMoveError`, whether
the failed vehicle is the truck, the truck's position and bearing and the
goal; this file only adds and removes its own listener. Resume after a pause
checks the driver and the leader again. Nobody is put in a seat by script and
no unit is moved. Each try and each failure log the
waypoint's seat allowance, the pilot seat's lock, reservation and doors,
whether the AI may drive the truck, the group's known vehicles, the leader's
seat and distance, the waypoint's completion gate with each member's
distance, and whether the waypoint was completed or removed. While the truck
is on its way, the group's and each member's current AI action is logged when
it changed, at most once in 30 s. A drive waypoint that completes or is
removed logs the driver, whether the leader is in the truck, and every
member's distance to it.

The leased members are kept out of the engine's maximum AI LOD while
logistics holds them (`AIAgent.PreventMaxLOD`, as `SCR_ResupplyTaskSolver`
does), and each is allowed again once when the delivery stops, the lease ends
or goes back.

Every 30 s while logistics holds the lease it prints one capacity line:

```text
[Stavka] Capacity v1 lease f=<F> squad=<id> lessee=logistics task=<task id> stage=<moving|waiting|paused> dist_m=<int|-1> build=-1/-1 workers=0 since_progress_s=<int> why=<crew_spawning|boarding_no_driver|no_driver|no_progress|loading|no_supplies|->
```

Progress is a new best distance toward the current goal by 10 m (never reset
by a re-issued move), a squad driver taking the wheel, or a load gain.
`no_progress` clears when such progress resumes, moving or not.

A player always wins. A player in the commander seat, the seat's release, a
player in the truck or the squad executor ending the lease stop the delivery in
that second. Before every order, and every second, the squad must still be
leased here by the executor's own book, with no player in the group or
controlling a member and no order on the group but this file's; anything
else stops the delivery (`no_squad`) without adding to anyone's orders. A
squad still waiting for its members from the engine's spawn queue is given
nothing and not timed. Only this file's waypoints are removed, so whatever a player
ordered stays, and the truck and its supplies stay where they are. Nothing is
despawned or refunded. A player taking the worker squad (the lease ends with
`player`) while Stavka still holds the seat is reported as `no_squad`, so
construction cancels the task once. When the seat was taken or released,
before or after the lease ends, construction stops by itself, keeps the
game's task live and read-only, and its `Done("player")` or
`Done("released")` returns a lease still held here, once.

If Stavka's control lapses without a seat event (a brief `InControl()` false
before the seat poll), the delivery pauses: its waypoints come off at once,
and after 10 s the lease goes back too. Control back in time resumes the
stage; back after the lease went home, the task is reported `no_squad` once.
A stopped delivery that construction has not finished 5 s after Stavka is in
control again returns its lease and is reported once, so no build waits
forever. Nothing is reported while a player holds the seat.

The log lines, in this form (seen in offline runs on 1.9.0.42):

```text
[Stavka] Logistics: <faction> task <task id>: starter truck <prefab> with box <n>, pool <n> supplies, <d> m from the placement point; squad <id> boards it once a member of it is alive.
[Stavka] Logistics: <faction> task <task id>: boarding try <n> of 3, waypoint at the truck, radius 20, gate <All|Leader>: allowance driver=<0|1> gunner=0 cargo=<0|1>, pilot locked=… reserved=… doors=<open>/<all>, can_be_piloted=…, group vehicles=<n>, leader aboard=… at <d> m, gate type=All radius=20 within=… m<i> <to waypoint>/<to truck> m…, waypoint <pending|completed|removed>.
[Stavka] Logistics: <faction> task <task id>: a squad member is at the wheel (<seats> | <access>).
[Stavka] Logistics: <faction> task <task id>: driving (to_site), <d> m to go.
[Stavka] Logistics: <faction> task <task id>: en route (to_site), <d> m to the goal, driver squad, <v> m/s, <s> s since progress.
[Stavka] Logistics: <faction> task <task id>: truck parked <d> m from the placement point with box <n>, pool <n> supplies; construction took it and its crew (squad <id>).
```

## A real player takes the commander role

`StavkaHqPlayerSmoke.c` checks the handoff between Stavka and a player who is
really connected. The simulated takeover of the squads run stays; this one
adds the game's own way in and out, the "Volunteer for Commander role" and
"Leave Commander role" actions on the command post sign of the player's side.

```bash
./ArmaReforgerServer -server worlds/MP/CTI_Campaign_HQC_Eden.ent \
  -profile <fresh profile> -addonsDir <addons> -addons 6A4B4D6187F605E0 \
  -maxFPS 60 -noBackend -stavkaSmoke 1 -stavkaSmokeHqPlayer 1
```

`-stavkaSmokeHqFaction US|USSR` names the player's side (default US) and
`-stavkaSmokeMinutes N` the wall (default 30). The server is a throwaway one
with a fresh profile and no published port. It names the world by path and has
a network of its own, because the client opens that string and joins that
network (`host/README.md`, "The game client", "Another server"): start the
client with `STAVKA_CLIENT_SERVER` set to this server's container and
`STAVKA_CLIENT_ADDONS` to the directory it loads its addon from.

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
