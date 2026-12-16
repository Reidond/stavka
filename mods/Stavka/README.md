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
- `revision` goes up when the seat or the options change.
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
orders nothing, as above. **Pending:** this addon has no squad execution yet;
it arrives with the squad execution section. Until then the flag only declares
the capability, nothing acts on it, and operators should not set it. In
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
(`[Stavka] HQ US select …`, `[Stavka] Receipt US c1-7: …`). **Pending:** no provider ships in
this addon yet. `-stavkaSmoke 1 -stavkaSmokeHq 1 -stavkaSmokeHqProvider 1`
checks the seam on real US bridges behind `StavkaFixtureTransport`, with a
stand-in provider: never asked without a 200 to a connect that declared
`hq_construction` (undeclared, refused), the revision, refusals, the one live
establish task, a player in the role and the handback. It writes
`stavka-hq-provider-smoke-result.json`.

**For other addon code.** `StavkaHq.ForFaction("US"|"USSR")` is the held,
unreleased seat or null. `GetOnTaskMade()` is invoked (faction, task id, base)
after a Stavka selection is read back, never for the game's own fill.
`GetOnSeatChanged()` (faction, `vacant`|`player`) fires on every change of
the role. `GetOnReleased()` (faction, why) fires once per seat.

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
outcome of a native end data on ticks and the disconnect. It writes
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
