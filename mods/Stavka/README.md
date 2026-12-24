# Stavka

Native Arma Reforger protocol-v1 bridge. Checked on the Linux dedicated
server from loose files with `host/bin/mod-check`: on 1.9.0.42, the build
Steam's public branch serves and the one the host runs since 2026-12-11
(`host/README.md`, "Which build"), and before it on 1.9.0.47, with no change
to the scripts between the two. Last opened in Arma Reforger Tools 1.8.0.13.

The script directory is `scripts/`, lower case as in the base game: the Linux
server ignores `Scripts/`.

This addon holds no test code and reads no `-stavkaSmoke*` parameter: alone,
its bridge talks to the Commander and nothing else. The acceptance runs (the
smokes, the first-order trials and their stand-in for the network) are in the
development-only addon `mods/StavkaTools`, loaded beside this one by
`pnpm mod:check` and never deployed; its README says how to run each.

| File | What it is |
|---|---|
| `Worlds/StavkaConflict_Arland.ent` | The world the server and the checks play: a child of the base game's Conflict on Arland (`worlds/MP/CTI_Campaign_Arland.ent`), started on the live server with `-server Worlds/StavkaConflict_Arland.ent`, by path, because a joining client opens that string as a plain path (`host/README.md`, "The world"); the checks name it `{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent` |

The development world `Worlds/StavkaGM_Arland.ent` and the unused mission header
`Missions/Stavka_Conflict.conf` are in `mods/StavkaTools`. What ships, file by
file: `docs/release/workshop.md`, "What ships".

Start parameters the addon reads: `-stavkaEpoch <n>`, the mission epoch of this
game process (1 to 2147483647), which replaces the profile's `mission_epoch`
(the host image sets it at every start), the HQ parameters under "The native HQ
seat", and `-stavkaHqStockFlags 1` ("AI squads for the HQ seat"). The game loads
its world again in the same process after a match
(`SCR_BaseGameMode.RestartSession`, 75 s after the end in Conflict); each such
world takes the next epoch, one above the last.

`scripts/Game/Stavka/StavkaSeizing.c` is a `modded class
SCR_CampaignSeizingComponent`. Conflict's base prefab
(`Prefabs/Systems/MilitaryBase/ConflictMilitaryBase.et`) sets
`m_bCapturingRequiresPlayer`, so AI alone never seize a base. The class clears
that attribute on the authority once the bridge has started (the log says
`Conflict bases can be seized by AI squads without a player in the capture
area.`), and never otherwise: a server that only loads the addon, with no
enabled profile, plays vanilla Conflict, and so does one in HQ mode ("What it
turns off" below). The attribute belongs to the base, not to an attacker, so
the rule is lifted for every faction in the process, also for one Stavka does
not command. When the bridge stops the attribute goes back ("When the bridge
stops" below). Everything else is the engine's: the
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

The Commander is told what its side can know and no more (`PRODUCT.md` 5.5).
A base reads as the faction's own map draws it (`SCR_CampaignMapUIBase`): its
owner, `contested` and capture progress only for a headquarters or a base in
the faction's radio range. Any other base reads `neutral`, with no progress
and `capturable` false, its own bases included, until one of the commander's
squads stands there (`StavkaGroups.SquadAt`). So `neutral` can mean "not
known". The log keeps the engine's truth for the operator, and manpower counts
the bases really held. An enemy who dies where no squad saw him in the last 5 s
stays a contact until it expires. The number of enemy players never leaves the
addon: `player_count.enemy` is always 0, because the protocol requires the
field. `player_count.friendly` counts the players of the commander's faction in
the game (`StavkaSnapshot.PlayersOf`), also one who is dead or choosing where to
spawn.

A base built in the match is no objective while the faction's map does not draw
it. The game marks every base that comes after the world's own as built
(`SCR_CampaignMilitaryBaseManager.OnBaseInitialized`), and its map leaves such a
base out for a faction that does not hold it and whose radio does not reach it
(`SCR_MapCampaignUI.IterateBaseInit`,
`SCR_CampaignMilitaryBaseMapDescriptorComponent.MapSetup`).
`StavkaGroups.OffMap` asks the same each time the bases are read, in both modes,
also where one of the commander's squads stands in the base. A base the faction
built is an objective at once. One another side built becomes an objective when
the faction's radio reaches it or the faction takes it, and when the map takes it
away again the next delta names it in `objectives_removed`. The game cancels a
Seize task on a base the radio no longer reaches, so no live task points at it;
the report of how that task ended (`hq.ended_tasks`) still names the base, as the
task a player had named it. The log says both changes:

```text
[Stavka] Base base-0x0x4000000000002e44: built in the match and out of USSR's radio; not on its map, so no objective.
[Stavka] Base base-0x0x4000000000002e44: on USSR's map now; an objective.
```

The radio network follows captured bases (`StavkaGroups.EnsureAntenna`). A base
is in a faction's network when a chain of radios with the faction's encryption
key reaches it from the headquarters, each link within the sending base's range
(`SCR_RadioCoverageSystem`, `SCR_CoverageRadioComponent`). A base's own
`RelayTransceiver` sends 1000 m (`ConflictMilitaryBase.et`); an antenna service
in the base (`SCR_AntennaServicePointComponent`, `RADIO_ANTENNA`) raises that
to the antenna's 2000 m
(`SCR_CampaignMilitaryBaseComponent.RecalculateRadioRange`), and in a played
match players build it. On Arland the bases after the first one or two are 1084
to 1333 m apart, so AI squads alone stop there. While the bridge runs (the same
switch as seizing), the addon spawns the antenna of the buildable composition,
`Prefabs/Props/Military/Compositions/USSR/Antenna_01_USSR.et` or
`.../US/Antenna_01_US.et`, on empty ground within 40 m of every base that a
playable faction holds and that has no antenna service, for either faction,
once: one that is destroyed is not placed again. A base with no empty ground
gets none for now and is looked at again every 30 s (`ANTENNA_RETRY_SECONDS`).
It sets no range and no coverage itself: the service registers with the base
and the engine recalculates. A headquarters and an FIA base get none; a base
that changes hands keeps its antenna, as it keeps services players built. The
log:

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
faction, strength, waypoints and distances are the engine's. So is
what follows a capture: `SCR_CampaignMilitaryBaseComponent` sends a base's
living patrols to retake it and retires those that never appeared. When the
bridge stops, the observers go and the flag goes back.

**At most 48 patrol soldiers at a time** (`StavkaPatrols.c`,
`SCR_AmbientPatrolSystem.STAVKA_SOLDIERS`), on Arland and in the HQ seat. The
engine lets patrols appear until all 128 AI soldiers are in use, and on Everon
players at two places are enough for that. Then no seat recruits and no player
hires (`docs/release/server.md`). Two seats have 64, so 16 stay for the
soldiers players hire and for the defenders of their bases.

- A patrol that would pass the number is held: it gets no soldiers yet. The game
  asks again each second while a player is within the spawn distance, so it
  comes when others are dead or gone. Which held patrol comes first is chance;
  all of them have a player near.
- A capture ends the wait: the game retires a base's patrols that have nobody in
  the world, and Stavka's override tells it that a held patrol is one of them.
- A player who walks through a held patrol's empty place does not end the wait.
  The game retires a patrol there only at the full limit, so this one may still
  come later, once the player is more than 150 m away.
- A match restored from a save loses the patrols held at that moment. The public
  server saves nothing (`docs/release/server.md`).
- A patrol with soldiers in the world is never touched, also when a bridge
  starts with more than 48 of them.
- Only groups of the game's patrol points count
  (`SCR_AmbientPatrolSpawnPointComponent`). Base defenders, soldiers players
  hire and Stavka's squads are not held and do not count.
- With both seats the patrols stay held until the second bridge stops. Then the
  held ones come as in the plain game.

The log:

```text
[Stavka] Opposition: the game's ambient patrols are held to 48 soldiers at a time.
[Stavka] Opposition: game flag SpawnAI set, as the Conflict mission header sets it; this server had none.
[Stavka] Opposition: on. Commanded squads count as observers for the engine's ambient patrols; 87 patrol points, 0 with a group; patrols appear within 776 m of a squad; active AI 0 of 128.
[Stavka] Opposition: FIA patrol of 5 at base-MossHill, 125 m from the nearest commanded squad.
[Stavka] Opposition: g-combat-spawn-1 is under fire, 6 of 6 alive.
[Stavka] Opposition: patrol at base-MossHill 5 -> 3.
[Stavka] Opposition: patrol at base-MossHill destroyed (3 -> 0).
[Stavka] Opposition: patrol at base-MossHill withdrawn by the engine with 2 alive.
[Stavka] Opposition: off; 2 observers removed.
[Stavka] Opposition: the game's ambient patrols are not held back any more.
```

To go back to undefended bases, set `"opposition": false` in
`$profile:stavka.json` and restart the server; the log then says `Opposition:
off in the profile; the engine's ambient patrols stay asleep.` In the HQ seat
the game's own mission wakes the patrols, not Stavka, so there `false` only
ends the hold: they come until the limit is full, and the log says `Opposition:
off in the profile; the game's ambient patrols are not held back.` A server that
only loads the addon, with no enabled profile, is unchanged.

When the bridge stops, for good or at the mission's end, the rest of the match
is the game's (`StavkaRuntime.Leave`, `StavkaGroups.Leave`):

- each base asks for a player in its capture area again, at its next
  evaluation, 1 to 3.6 s later; a capture by AI alone that is running ends
  there;
- the patrols' observers and the `SpawnAI` flag go;
- every Commander order ends (`control_lost` in the log), its waypoint is
  removed, and the engine may put the squads to sleep again
  (`AIAgent.SetPermanentLOD` gets its old value).

What was done is not undone: the Commander's squads stay in the world and
defend themselves where they stand, bases keep the owner they have, and the
antennas stay, because without them bases already held would fall out of their
faction's radio network. A mission's own squads that the bridge adopted do not
get back the waypoints they had before the first order. The log:

```text
[Stavka] The bridge is over: seizing a base needs a player again; 4 squads stay in the world without orders, 2 antennas stay.
```

Manpower returns with held bases: one a minute for each base of the
commander's faction, headquarters included, up to the profile's `manpower`
(`StavkaGroups.Income`). Only the bridge turns it on.

When the engine drops the waypoint of a move, attack or sweep while the squad
is far from its destination, the addon gives the same waypoint again once and
logs the engine's reason, kept by a `modded class SCR_AIGroupUtilityComponent`
in `StavkaSeizing.c` (`OnMoveFailed`):

```text
[Stavka] Order c1796934341-201: waypoint dropped 630 m from its destination, the squad at 1201,3340, 13 s after the order, move error STUCK; given again once.
```

A second drop fails the order with `destination_not_reached`. Far is more
than the order's radius plus 50 m (`ARRIVAL_MARGIN`). A defend is treated the
same way until its squad has once stood that close to the post: the engine
drops the waypoint of a defend it cannot walk to as well (issue 73, a squad
900 m from its post whose hold was answered `completed` within seconds). A
defend whose post the squad reached completes when its waypoint goes,
wherever the squad stands then.

The waypoints of a move, a sweep and a patrol complete on the squad's leader
(`EAIWaypointCompletionType.Leader`), whose place is the squad's place here. The
game's own complete on any member: a soldier left behind at a base ended every
later move to that base within two seconds, and with the squad still far away
the order failed as `destination_not_reached`. The game's attack and defend
waypoints do not complete on any member, and stay as they are.

A spawn that names an objective (`target_objective`) or `behavior: defend`
gives its squad a first order under the spawn's own command id. The spawn's
receipt answers for it; the squad reads `moving` or `defending` until that
waypoint goes, or a move has run 900 s, and `idle` from then on.

A squad appears at a base only while the base is the commander's faction's:
within 300 m of campaign bases of which none is, a spawn fails with
`spawn_not_at_held_objective` and costs nothing (`StavkaGroups.HeldAt`). The
Commander checks the same (`SPAWN_AT_HELD_METERS`) against the last snapshot,
and the base may have fallen since. Away from every base nothing is asked.

An order to a squad that is still forming up fails with `group_initializing`,
and its spawn goes on. A spawn that fails for any reason, also because its
squad was destroyed or despawned meanwhile, returns its manpower.

The engine's active-AI limit (128) is shared with the soldiers players hire at a
barracks, which the game refuses once it is reached
(`SCR_SpawnerAIGroupManagerComponent.IsAtAILimit`). `StavkaGroups.AIRoom` keeps
the rule of the HQ seat's squads ("AI cap" below): no squad of six appears that
would take the active AI above 90% of the limit (115), or the commander's own
soldiers above half of it (64), which is what both seats may have. A squad still
forming up counts whole. Such a spawn fails with `ai_limit` and costs nothing.
`resources.max_active_units` is the profile's `max_groups`, or fewer while there
is no room for that many: then the squads there are and those that still fit.

With `adopt_existing_groups` the mission's own groups of the faction are
adopted at the bridge's start. One that has no soldier yet is adopted when its
first is there, and one that never gets any is not.

Nobody sees a squad vanish. While a living player of either side is within
300 m of one of its soldiers (`StavkaGroups.PlayerSees`), a `despawn_group`
does not remove a squad. Its soldiers join another one (`StavkaGroups.Host`,
`Join`): the nearest squad of the commander's own that

- stands at its post or has no order, and does not move or attack;
- has room for all of them, up to its own full strength (six soldiers, four on
  the US side), so that its strength still means what it did;
- has its leader within 150 m of each of them, on ground they can walk
  (`StavkaFootWay.c`: nowhere steeper than 40 degrees, no water deeper than
  0.8 m, no way round of more than 200 m). The navmesh is loaded only around
  soldiers, so this reads the terrain: a wall or a building is not seen, and a
  bridge counts as the water under it.

Neither squad may be forming up, have a soldier in a vehicle, a player in it or
leading one of its soldiers, or a waypoint that is not the Commander's. A
soldier who mans a machine gun leaves it. They keep their weapons, take up the
other squad's order and walk there. When there is no such squad the order fails
with `cannot_despawn_now`, and the squad stays as it is, with its order.

A soldier who has not arrived after 180 s and has come to a stop (less than 15 m
from where he set out, or in any further minute) leaves the squad, so that it is
not stretched for good: it no longer counts him, no loss is reported, and he is
removed once no player is within 300 m of him, also after the bridge is over. A
player who recruits him first has him until he lets him go.
One who is unconscious or under fire stays in the squad, and has a minute from
when that ends (`StavkaGroups.Pinned`).

The order is answered `completed`, as for a squad that was removed: it is gone
for the Commander, and the next snapshot has the other squad with the strength
of both. The wire does not say which of the two it was. The owner sees the order
done in the war room, one squad fewer and another stronger; the server's log
says `its 2 soldiers joined group g-c1-7`. The soldiers go on counting for the
engine's AI limit, so where that limit is what allows no more squads
(`AIRoom`, above) no new squad comes in the place of the one that joined.

It fails with `ai_limit` when no squad of six would fit after it either
(`AIRoom` without its soldiers). The Commander removes a squad only to raise a
new one, and cannot tell a cap that the engine's limit makes from the profile's:
a squad of two would go and nothing come for it.

In either mode the bridge keeps the receipts of an epoch, so that an order
given again gets its first answer and does not run twice. Past 8192 of them
(`MAX_RECEIPTS`) the oldest goes that is final and that the Commander has
acknowledged. The Commander numbers an epoch's orders upwards
(`c<mission_epoch>-<number>`), so the bridge still knows an older one by its
number: it neither runs nor answers it. An id of another form is never
forgotten.

An order that comes late is not carried out. After an outage the bridge sends
the tick again that got no answer, and the Commander answers one it already has
with the reply it gave then, orders included. When that tick was first sent more
than 40 s ago (`StavkaRuntime.ORDERS_SECONDS`; one lost answer costs 27 s, two
cost 56 s), its orders are answered `failed` with `order_too_old`, in HQ mode
with `hq_revision_stale`, nothing is paid, and the log says `They answer a
snapshot 95 s old and are refused`. The Commander decides again on the next
snapshot.

## After a script error

Enforce Script has no `try`. What the server of 1.9.0.42 did after an error, in
probes and in the errors run of `mods/StavkaTools`:

- The function with the error may be left at once (reading a field of nothing:
  `x = none.value`) or go on with 0, an empty text or null (calling a method of
  nothing).
- **Its caller always went on**, up to the engine's own call. An error in a
  refresh does not skip the next line of `StavkaRuntime.Update`, the other
  side's bridge, the next listener of an invoker, or `super` after it. A timer
  runs again at its next time. So the order of the calls protects nothing here.
- **A function that is left gives back what it gave last time**, also for
  another object: text, numbers, bools and `out` parameters. An object comes
  back as null. A field that was not written keeps its value.

What the bridge does about it:

- A tick and its `hq` part are handed over in a field (`StavkaSnapshot.message`,
  `StavkaHq.message`) that is emptied first. A return value could be an older
  tick, whose answer the bridge would refuse for ever, or the other side's
  options, on which the Commander's 400 stops the bridge. A tick that is cut off
  is not sent; it is built again under the same tick id after the usual
  back-off.
- So is a tick that was no valid message when it was sent: the app answers 400
  `INVALID_MESSAGE`, as with an empty text in it, or `MALFORMED_BODY` when it is
  no JSON. One that is JSON was cut on its way and is first sent again as it was
  ("When Stavka does not command" below). Three failures in a row lend
  the seat, as for a Commander that does not answer; the log then says `HQ: no
  valid tick after 3 attempts` in place of `HQ: Commander unreachable`.
- An order without an answer is answered `failed` and is not carried out again:
  `script_error` for an order to a squad, `hq_native_refused` for the seat's,
  since its general is told to choose another option after that one.

The engine writes an error with its stack to `console.log` as `Virtual Machine
Exception`; the addon cannot see or count them. It adds one line for each order
or tick an error cost.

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

`StavkaTrials` of `mods/StavkaTools` counts dropped first orders, with these
points or with the ones asked for.

## A player takes a squad

`PRODUCT.md` section 8: a player joining a group revokes Commander control of
it. `StavkaGroups.PlayerHold` asks the engine two things on every refresh,
for every squad:

| Reason | The engine's terms |
|---|---|
| `player_in_group` | `SCR_AIGroup.GetPlayerCount(true) > 0`: a player is in the group, or in its master or slave group (`SCR_AIGroup.AddPlayer`) |
| `player_controls_member` | `PlayerManager.GetPlayerIdFromControlledEntity` names a player for one of its characters: the Game Master's take control (`SCR_PossessingManagerComponent`) |

While a player holds a squad (`StavkaGroups.Take`):

- its order fails with `control_lost`, its waypoint is removed, and the event
  `group_control_lost` is sent;
- every order to it, a despawn included, fails with `group_not_controllable`;
- it stays in the registry, with its position and its strength.

When neither holds any more (`StavkaGroups.GiveBack`), the squad takes orders
again with none pending.

On the wire the squad says `"controllable":false` and the return is the event
`group_control_returned`, but only to a Commander that asked with
`config_updates.report_player_control` (the log then says `Squads a player
takes stay in the snapshot and say so`). To one that did not, the squad
leaves the snapshot while held (`groups_destroyed`) and comes back when
returned, with no new key and no new event type.

```text
[Stavka] Group g-c1796990111-331: a player has it (player_in_group); its order is cancelled and it takes none until the player lets go.
[Stavka] Group g-c1796990111-331: no player has it any more (was player_in_group); 0 soldiers rejoined, the Commander controls it again.
```

### A player recruits a soldier of a squad

A Commander squad is not playable (`Group_USSR_RifleSquad.et`), so a client
cannot join it from the group menu. What a Conflict player can do is recruit
its soldiers one by one with the commanding menu (`SCR_RecruitAIGroupCommand`,
then `SCR_PlayerControllerGroupComponent.AddAIToSlaveGroup`), which moves each
into the slave group of the player's own group.

The addon keeps every character a squad has had (`StavkaManagedGroup.members`),
so a recruited soldier is still known as the squad's (`StavkaGroups.Recruits`):

- the squad stays `controllable` and keeps its order, its waypoint and its slot
  with the others; its strength falls by one, with no `casualty` event;
- once no player leads the soldier, who then has no group or sits in a slave
  group nobody leads, a soldier still alive goes back with
  `SCR_AIGroup.AddAgent` and is counted again;
- when the last soldier is recruited the engine deletes the empty group. The
  squad then ends with `control_lost` for its order and the event
  `group_control_lost`, not `group_destroyed`. Its soldiers have no squad to go
  back to.

```text
[Stavka] Group g-c1796990111-331: a player recruited 1 of its soldiers; 5 stay in the squad and keep its order.
[Stavka] Group g-c1796990111-331: a player let 1 of its soldiers go; they rejoined, 6 in the squad.
```

The setup, packaging, configuration and acceptance guide was removed in the
2026-12-10 workspace reset. Read it with `git show f4efa4d:docs/arma/README.md`.

## When Stavka does not command

The bridge starts only from the authority's external `$profile:stavka.json`,
the file `profile/stavka.json` in the directory the server's `-profile` names.
Never put credentials in this addon directory. Whenever the addon does not
command, the server log says so in one line: that it is off or waiting, why,
and which file or key to look at. A key is named; its value is never printed.
Players are shown nothing, and there is no setting for any of it
(`StavkaConfig.Off`, `Stopped`, `KeysRefused` and `Waiting`; `StavkaRuntime.StartAll`
and `Fail`).

| The server has | The log says, after `[Stavka] ` | How often, and what follows |
|---|---|---|
| No profile | `Off: no profile ($profile:stavka.json is not there), so this server plays the stock game. The AI commander is a service that serves only its author's server; there is nothing to set up here.` | Once in a server process. Nothing starts |
| A profile with `"enabled": false` | `Off: "enabled" is false in $profile:stavka.json, so this server plays the stock game.` | The same |
| A profile that is not JSON | `Profile refused: $profile:stavka.json is not valid JSON; bridge disabled, so this server plays the stock game. Correct it and restart the server.` | At every match. Nothing starts |
| A profile with a missing or wrong value | `Profile refused: session_id in $profile:stavka.json is missing or not acceptable; bridge disabled, so this server plays the stock game. Correct it and restart the server.` | The same. A start parameter is named as `the start parameter -stavkaHqSquads, or the key it replaces in $profile:stavka.json` |
| A profile with keys the addon does not know, most likely misspelt | `Unknown keys in $profile:stavka.json, which do nothing: "hq_squad". Check their spelling and restart the server.` | Once in a server process. The bridge starts, unless something else in the profile stops it |
| Keys the service has never accepted in this server process | `Bridge stopped after HTTP 401: the service refused api_key. The game goes on without the AI commander. Check api_key in $profile:stavka.json and restart the server. The service gives keys to its author's server only.` | Once; the bridge stops ("When the bridge stops" above). HTTP 403 names `access_client_id and access_client_secret` |
| Keys the service refuses after it had accepted them | `Waiting: the service refused api_key (HTTP 401), which it had accepted before. The game goes on without new orders and the bridge keeps asking for 10 minutes before it stops. This passes by itself while the service is being changed; if a key was replaced, put the new one in $profile:stavka.json and restart the server.` | Once for an outage. Then, if the keys were refused for 10 minutes with no other failure between: `Bridge stopped after HTTP 401: the service refused api_key for 10 minutes. The game goes on without the AI commander. Check api_key in $profile:stavka.json and restart the server.` |
| Any other HTTP 4xx but 408 and 429: a replayed epoch, a body the service refuses (but not one that was cut on its way, a tick that was no valid message, or the terrain map, below) | `Bridge stopped after HTTP 409: the service refused the request and would refuse it again. The game goes on without the AI commander. Restart the server to try again.` | Once; the bridge stops. The line before it has the service's own word for why: `Request rejected: path=/api/connect tick=0 chars=231 status=409 code=STALE_EPOCH` |
| A service that does not answer: no reply within 25 s, HTTP 408, 429 or 5xx, a reply that is not understood, a server started with `-noBackend` | `Waiting: the service at https://stavka.sands.red does not answer (HTTP 503). The game goes on without new orders and the bridge keeps asking. $profile:stavka.json needs no change; check that this server reaches the internet and was not started with -noBackend.` Without an HTTP status it says `(no usable reply)` | Once for an outage, at its first failed request. Every failed request also says `Request failed; retry in 4 seconds.` |
| A body that was lost or cut on its way: HTTP 400 `EMPTY_REQUEST_BODY` or `MALFORMED_BODY` | `Server received an empty or cut body; retrying retained payload.` | Each time, three times at most, but a tick the Commander may have for as long as it takes (below). Then a connect stops the bridge as above, and a cut tick is built again |
| A terrain map that does not get through | `The match goes on without the terrain map: 3 tries to send it failed.` or `… the service refused it (HTTP 413).` or `… it could not be read from the world.` | Once. After each failed try the ticks go on, and the next try comes 30 s later. The profile's `"upload_terrain": false` sends none |
| No valid tick to send, after a script error of the addon's own ("After a script error" above) | `No message to send: /api/tick tick 41 could not be built; the script error is above.` or, when the app could not read it, `Tick 41 was not a valid message and is built again; a script error may be above.` | Each time it happens. The tick is built again; the service is not to blame, so no `Waiting: ` line follows |

An outage ends with the first answer the bridge can use. Until then the same
request, or the tick built again, is sent after 2, 4, 8, 16, 32 and then every
60 s. The Commander's squads keep the orders they have; in HQ mode the seat is
lent to the game after three failed requests ("When the Commander does not
answer" below).

Refused keys are waited out when the service had accepted the same keys earlier
in this server process, and only then, because a refusal can be the service's
own doing: on 2026-12-23 the game server's key was replaced, part of Cloudflare
still held the old one a minute later, and one HTTP 401 on a tick ended the
bridge for the rest of the server process, with twelve squads left standing. The
same request is sent again like in any other outage, on a running session with
no new connect, for `KEYS_WAIT_MINUTES`. That holds at the connect of a later
match too: every match has a bridge of its own, and the process remembers the
keys (`StavkaRuntime.s_sAcceptedKeys`). Keys it never accepted are final at
once: such a server has nothing to wait for. So are, in every later match, keys
it refused for the whole of that wait, until it accepts them once more. With
both seats a side that has connected waits for as long, also when the other side
has given the keys up.

Only the Commander's own squad rules read the terrain map, to give no order to a
place outside it or in the water. Without one they stay within 500 m of what the
ticks have shown (`checkPosition` in `services/commander/src/session/world.ts`).
A commander seat does not use it.

A connect or a tick that did not arrive whole is sent again as it was, and not
built again, because the Commander may have that tick from an earlier try whose
answer was lost. It takes a tick a second time only with the same content;
another content is a 409, which stops the bridge. So a tick that arrives cut
four times is built again only when each of its tries ended so, and the
Commander cannot have it; once one ended without a usable answer, the same body
is sent until it arrives.

The host agent reads the bridge's state from these lines by how they begin
(`host/agent/README.md`, "The bridge's state"): `Profile refused: ` and
`Bridge stopped after HTTP <status>` are a stop, `Off: ` and `Waiting: ` change
nothing.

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
(`SCR_CampaignMapUIBase`), as in the direct-squad bridge. That bridge also
reports a base one of its squads stands at; HQ mode has no such squads. A base
another side built in the match, out of the faction's radio, is no objective at
all, in either mode ("A base built in the match" above).

**Wire.** The Commander owns the wire; this is the addon's side.

- `connect` carries `"hq_mode":true`.
- Every tick carries `hq` in `snapshot` or `changes`:

  ```json
  {"revision":1,"seat":"vacant",
   "options":[{"option_id":"seize:47","kind":"seize","target_id":"base-SP_T3H_SpaniardsBay","label":"Seize Spaniards Bay Pier; relays no radio"}],
   "tasks":[{"task_id":"USSR_SeizeCampaignMilitaryBase_47","kind":"seize","target_id":"base-SP_T3H_SpaniardsBay","state":"created"}]}
  ```

  An option is a base on which all of these hold, as the game tests them:
  `IsValidForSeizeTask`, an owner that is not the faction,
  `IsHQRadioTrafficPossible`, no live Seize task this seat made or took over,
  and `CanCreateNewTaskWithResourceName`, which is not asked when the faction
  has another live Seize task there ("When a player gives the role back"
  below). The faction must also be playable, have
  tasks enabled and have the AI commander. Options are ordered by callsign; a
  callsign two bases share is offered for neither.
- A label is `Seize <name>`, or `Seize control point <name>` for a base the
  game counts towards the win (`IsControlPoint()`), which the faction's own
  map marks too. A note follows with the base's own radio range, the game's
  number at that moment: `; relays radio 2000 m around it`, so taking it brings
  the bases within that distance into reach, or `; relays no radio` for a range
  of 1 m or less (every harbour, pier and the airport). At most 128 bytes; the
  end of the name is what is cut, never the note and never inside a character.
- `revision` goes up when the seat or the options change, and never goes
  back within an epoch: the Commander refuses an applied tick with an older
  revision (400). A restart needs a new epoch; a reconnect of the same process
  continues its revisions. A restarted server or a reloaded world starts again
  at 1 and its tick ids from the start, so it connects with a greater
  `mission_epoch`: the host image stamps every start (`-stavkaEpoch`), and the
  addon adds one for every world after the first in the same process. A bridge
  that reuses the epoch fails safely: a lower revision gets 400, and a stale
  tick id may also get 409; the bridge stops.
- `tasks` lists the live Seize tasks this seat made or took over.
- The only command is
  `{"type":"select_hq_task","params":{"option_id":…,"revision":…}}`. The
  addon asks the game every condition again, then takes over the Seize task the
  faction already has on the base, or else calls the game's
  `CreateSeizeTask(faction, base, -1)`. It answers `completed` with the
  native task id only after reading the task back: it must be a live Seize
  task of the faction on that base. Failures:

  | Reason | When |
  |---|---|
  | `hq_seat_held_by_player` | a player holds the commander role |
  | `hq_revision_stale` | the revision is not the current one, or the order came too late (above) |
  | `hq_option_unavailable` | the option is not offered now, there is no live grant, or the seat was given back or is lent |
  | `hq_native_refused` | the game made no task, or a script error ended the order |
  | `hq_mode_legacy_disabled` | any other command |

**When the seat goes back to the game.** The addon calls `CheckSeizeTasks`
for the faction, and from then on the AI commander is the game's again, when an
HTTP 4xx stops the bridge ("When Stavka does not command" above) or the mission
ends. No task is cancelled or deleted then. In every other case below the seat
is only lent.

**When no grant comes.** If no tick reply says `commander_status.mode` `llm`
within 300 s of the bridge starting (`HQ_GRANT_WINDOW_SECONDS`), the seat is
lent to the game's AI commander (`StavkaHq.Yield`): its own fill makes the
tasks and a player may take the role, as in a game without the addon. The
bridge goes on with one tick every 30 s (`HQ_GRANT_WAIT_SECONDS`), so a grant
given at any time of the match still takes the seat, within half a minute. A
world the process loads again is a new mission. A second match of an evening
does the same, unless the first one's grant covers later missions too
(`PRODUCT.md` section 5.3): then its first reply says `llm`.

**When a grant ends.** A reply after a grant says `rule`: the grant expired, was
revoked, spent its requests or was switched to rules. The seat is lent in the
same way, before that reply's commands run, so they fail. The next tick carries
their receipts, and from then on the bridge asks every 30 s as before the first
grant. A new grant in the same match takes the seat again; so does a switch back
to `llm` under a grant that still runs.

**When the Commander does not answer.** After three failed requests in a row
(`HQ_FAILURES`; a reply late by 25 s is one, and so is a 401 or 403 for keys the
service had accepted), about six seconds of quick errors, the seat is lent to
the game's AI commander in the same way, so the faction is not left waiting. The
bridge does not stop: it sends the same request again after 8, 16, 32 and then
every 60 s. Squads, construction and logistics pause as
in any lapse of control. A leased squad stays with its truck or its build for up
to 300 s (`StavkaHqSquads.LENT_SECONDS`) and goes on with it when the seat is
back. The Commander keeps a silent session, its epoch and its grant, and answers
a tick it already took with the stored reply, so no new connect is needed. A
reply that says `rule` after a grant ends the grant as above. A seat lent
without a grant stays the game's until one comes, and the bridge asks for it
every 30 s as above.

**When the Commander has no model.** After three failed model calls, a rate
limit or a rejected key the Commander answers `degraded` for two minutes or
more, and its grant lives on. The seat is lent in the same way, and the bridge
ticks on.

**When a lent seat is taken again.** The first reply that says `llm` takes it
(`StavkaHq.Retake`) before its orders run, but at most once in 60 s
(`RETAKE_SECONDS`), so a Commander that comes and goes does not switch the seat
back and forth. While it is lent, `options` is empty and a selection fails with
`hq_option_unavailable`. By then the game's fill has put a Seize task on every
base in reach, as if Stavka had chosen them all; the ones no player has taken
are cancelled and deleted (`WithdrawFilled`). The rest stay, and their bases are
offered like those of a player's tasks (next paragraph). Stavka's own stay too.

```text
[Stavka] HQ: Commander unreachable after 3 attempts; the bridge keeps trying.
[Stavka] HQ: USSR seat lent to the game's AI commander (Commander unreachable); its own seize tasks resume. Existing tasks are kept.
[Stavka] HQ: the Commander is back in mode llm; Stavka holds the USSR AI commander seat.
[Stavka] HQ: 1 seize tasks the game made for USSR meanwhile, and nobody took, withdrawn.
```

**When a player gives the role back.** The game keeps the Seize tasks a player
commander made after they resign or leave, and only a player commander can
cancel one. So a base with such a task is offered like any other, and a
selection takes the task over (`StavkaHq.Select`): no second one is made, it
keeps its id, its name and its assignees, and from then on it is reported in
`tasks` and worked by the squads like one Stavka made. Nothing is taken over
without a selection.

- A task players are assigned to is offered too. They stay assigned, and the
  squads help them.
- When a player holds the role again, the squads stop and the task stays in
  `tasks`; when they give it back, the squads go on.
- When that player cancels the task, it leaves `tasks`, and its base is offered
  again once the seat is Stavka's.
- Only the faction's own tasks count, so with `hq_dual` neither side takes one
  of the other's.

```text
[Stavka] HQ US select c1-9: native task US_CampaignMilitaryBaseTask_54_3 (Seize base-Laruns) taken over by the US AI commander seat; visible to the faction's players.
```

**The map header.** While Stavka is in control, the faction map's commander
header reads "AI (Stavka)": the game's own AI text with the suffix. Stavka is
in control when all of these hold:

- the seat is held;
- a tick reply has said `llm`;
- the seat has not been given back;
- the faction's commander is the AI.

`StavkaHqSeat.c` adds one replicated bit per faction to the game mode's own
`SCR_CampaignFactionCommanderHandlerComponent`, so every client sees it,
players who join later included, and an open map redraws when the bit changes.
The addon spawns no replicated prefab of its own: replication refuses one that
no `resourceDatabase.rdb` lists, and an addon used as loose files has no such
file ("Attempting to insert an entity with invalid prefab resource GUID" in the
server's log). The server then has the entity and no client gets it.

The client draws the suffix only when its own faction's commander is still the
AI, so a player commander's name shows as the game draws it even before the
server's bit clears. No role, player name or other map changes. In the log:

```text
[Stavka] HQ: takeover; the USSR map header reads AI (Stavka) at r1.
[Stavka] HQ: the USSR map header is the game's own again.
```

**What the general wants.** Under the commander's name in the same header the
players of the side read the general's own sentence, such as "Take Laruns, then
the relay on the hill." It comes with the tick reply
(`commander_status.intent`, "What the seat wants" in
`packages/protocol/README.md`) and is there only while Stavka is in control.
`StavkaWire.IsPlayersLine` lets through one line of plain text, and the widget
looks up no string table, so nothing in it is read as markup.

The line is no replicated property. The server sends it to each player of the
side alone (`SCR_CampaignFactionCommanderPlayerComponent.StavkaSendIntent`, an
owner RPC), looks once a second who is on which side, and takes it back from a
player who leaves the side. The other side's machines never receive it. The
server's log and the client's:

```text
[Stavka] HQ: the players of US read: Take Laruns, then the relay on the hill.
[Stavka] HQ intent for this player (US): Take Laruns, then the relay on the hill.
```

**What the AI does.** Under that line the same players read where their side's
squads and truck are going and, for three minutes after a purchase, what it cost
and what the base has left:

```text
Squads: 2 to Levie, 1 taking Laruns, 1 holding Morton, 1 waiting. Truck: on its way to build a base toward Levie. New squad: 300 supplies from Levie, 585 left there.
```

The addon puts it together from its own state (`StavkaHqReport`); no word of it
is the model's, and nothing is marked on the map. An empty line parts it from the
general's sentence, and both stand in a shaded box at the header's right edge,
because snow and bare rock are as white on the map as the words. The game's own
messages ("… objective has been canceled") begin at the same height; while there
are any, the box stands below the last of them. It goes the way of the
general's line, so the other side's machines never have it, and there is none
while Stavka is not in control. A squad that a player leads or ordered is left
out. What is left is the stock right after the purchase; how much of it stays
for the players is under "What stays for the players".

**What the players read after the match.** On the game's own end screen, under
its sentence about who won, the players of every side read what the model in
each seat Stavka held wanted: its first plan, the game's result with the bases
it held, and its last plan.

```text
ENEMY COMMANDER (STAVKA AI)
Opening plan: Take Morton first, then the relay on Signal Hill.
It won. It grew from 2 bases to 9 and was never stronger than at the end.
Last plan: Hold the three control points and cut the road at Levie.
```

A player of the seat's own side reads "YOUR COMMANDER (STAVKA AI)", somebody of
no side the faction's key. With both seats there are two blocks, the viewer's
own side first.

The lines come with the Commander's answer to the tick that carried the game's
result (`commander_status.players_debrief`, "What the players read after the
match" in `packages/protocol/README.md`). The bridge reads them from that one
answer and from no other, so nothing can be shown while a match runs, whatever
a Commander sends. `StavkaWire.IsPlayersDebrief` lets through one to three
plain lines. `StavkaHqSeat.c` then replicates them to every machine in one text
on the game mode's own commander component (`m_sStavkaAfterEnd`, beside the
seat's bits, so no prefab of the addon's is needed), each machine checks them
again, and `StavkaHqAfterEnd.c` draws them into the end screen's text column in
widgets that look up no string table, and only while the game mode says it is
over. A Commander that sends none, a match the model decided nothing in, a
bridge that was not asked for the result (Arland) and an end screen of another
layout leave the screen as the game draws it. The text lives with the game mode,
so the next match, in a world loaded anew, starts with none. The server's log
and the client's:

```text
[Stavka] HQ: the players read after the end, of US: Opening plan: Take Morton first, then the relay on Signal Hill. It won. ...
[Stavka] End screen: the debrief of US (3 lines) is shown to this player (USSR).
```

The block has not been seen on a client yet; `mods/StavkaTools/README.md`,
"The players' debrief", has the steps.

**What the players are told.** A player whose side Stavka commands, or fights,
sees the game's own popup (`SCR_PopUpNotification`, the one of a new
objective), for 8 s:

| When                                                  | Popup                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Stavka took the seat, or the player joined after that | **Stavka's AI commands your side** The general's sentence, or "Its plan is on the map, under the commander's name." |
| The player spawns, and the general wants something new | **The AI commander's plan** The general's sentence.                                                      |
| The seat is lent to the game's AI, or given back      | **The game's AI commands your side for now** Stavka's AI gives no orders until it is back.              |
| A player took the role from Stavka                    | **Stavka's AI has handed over command** It returns if the commander steps down or is relieved by vote (player list). |
| Stavka is back                                        | **Stavka's AI commands your side again** The general's sentence, as above.                              |
| Stavka commands the enemy; once in a match            | **Stavka's AI commands the enemy side**                                                                 |

- A new holder is told of after 30 s in the seat, a player after 5 s. So a lapse
  of half a minute says nothing.
- After a notice the next one waits 180 s, and is not shown when the seat is back
  by then. Only that a player took over does not wait.
- At a spawn the sentence comes only when none of these came in the last 180 s,
  and only if the player has not read it in a popup yet.
- What passes between the game's AI and a player is left to the game, which has a
  radio line for it.
- The vote is the game's own: "Start vote to relieve Commander" in the player
  list. When it passes, the game gives the seat to its AI, and Stavka takes it
  back as after a commander who stepped down.
- Of the enemy a player learns only that. What its general wants is not on their
  machine.

**How many.** In an hour in which nobody touches the commander's role a player
reads one popup, or two on a server where Stavka commands both sides, and at
most one at each of their own spawns. A seat that changes hands brings more, but
never more than three in an hour that the player's own spawn did not bring; a
fourth waits, and is dropped when it is no longer true.

Each client decides this for its own player from the replicated bit, the game's
commander id and the general's line it has (`StavkaTellPlayer`,
`StavkaHqSeatNotice`). The server sends nothing for it. The
player's own setting "show notifications" turns it off. It waits its turn behind
the game's own popups, so at a spawn it comes some seconds after the name of the
base. Over an open map it is drawn too, but pale and hard to read there; the
same sentence is then in the header. The client's log has the line
`[Stavka] HQ notice to this player (US): …`.

**On Arland**, where Stavka holds no seat and orders the squads itself, the
players get the same popup by the same rules. Two more values per faction on the
same component say whether its AI squads get orders and whether a language model
decides them (`StavkaGroups.Say`, from the `commander_status.mode` of each tick
reply). The map header stays the game's own. For a side `US`:

| When                                                  | Popup                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The model gives the orders                            | **Stavka's AI commands US squads** A language model gives the game's AI soldiers their orders. You get none. The next time with "again" |
| Only the rules do                                     | **Stavka commands US squads** Simple rules give the orders, not a language model. You get none.         |
| The model stopped, the rules go on                    | **Stavka's AI has stopped commanding** Simple rules give US squads their orders now.                    |
| The bridge stopped, or three requests in a row failed | **Stavka has stopped commanding** US AI squads get no new orders.                                       |
| The player fights that side; once in a match          | **Stavka commands the enemy's AI squads** A language model decides, or simple rules while it is off.    |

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
failure count and stop; one that stops, loses its grant, is refused or cannot
reach the Commander gives back its own seat only, and the other keeps running. The seize fill is paused per
held faction, and a selection passes the hold only for its own faction. Each
bridge reads the bases and its seat once a second, the two half a second apart, so
that no frame pays for both. The
map header bit is per faction. A player who takes one role stops that seat
only. In dual mode every bridge line of the log names its seat:
`[Stavka] US: Commander connected.` `-stavkaEngineFaction` and
`-stavkaFaction` do not apply.

**One side for the players.** `"player_faction": "US"` (or `"USSR"`) in the
profile, with HQ mode, lets players join that side only; the other is Stavka's
(`StavkaPlayers.c`). Off without the key: nothing of it runs. It needs
`hq_mode`, and with one seat (`engine_faction`) it must name the other side; with
`hq_dual` either will do, and Stavka also commands the players' own side while no
player holds its commander role. Any other value refuses the profile and the log
names the key. There is no start parameter for it.

- **How.** One frame after the match starts, the addon sets the game's own player
  limit of every other playable faction, FIA and the renegades too, to 0
  (`SCR_Faction.SetPlayerLimit`). The server then refuses each request to join
  one (`SCR_PlayerFactionAffiliationComponent.CanRequestFaction_S`), and the deploy
  screen does not offer it (`SCR_FactionRequestUIComponent`). The log says
  `[Stavka] Players: they may join US only (player_faction); USSR is Stavka's, and FIA, USSR, RNGD are closed to players.`
- **Not `SetIsPlayable`.** In Conflict that call does nothing: its faction manager
  sets `m_bCanChangeFactionsPlayable 0`. Where it works, a side that is not
  playable takes no base, gets no task and cannot win. The limit leaves
  `IsPlayable` alone on the server, so the closed side recruits, takes bases,
  builds and wins as before. In a scenario whose manager does allow the change
  the key does nothing, and the log says so.
- **Every match.** At the end of a match the sides open; the next one, also in the
  same process, closes them again. Nobody is moved: a player who is already on a
  closed side stays there.
- **When the bridge stops for good** (section "When Stavka does not command") the
  sides open again: `[Stavka] Players: they may join FIA, USSR, RNGD again (bridge stopped).`
  A player who joined while they were closed may see them only after
  reconnecting. While the seat is only lent (no grant, no answer) they stay
  closed, and the players' enemy is then the game's own AI commander, which has
  no squads.
- **A Game Master** can still put a player on a closed side by giving them one of
  its characters. The server browser shows nothing of it.
- **What it is not good for.** "Too easy" is what players say of matches against
  AI, and Stavka has not been shown to be a match for a team: `PRODUCT.md`
  section 8, "Players on one side".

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
no seizing component and no key. A `cannot_capture` base is not offered while no
player of the faction is in the game (`StavkaHq.NobodyCanTake`): its task would
wait for nobody. It is offered again when one joins.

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
(the bridge stopping, the mission's end) the seat's state is
rebuilt at once, before the next tick is built: no options (the revision moves
if they were listed), Seize tasks without activity, and each establish task
the provider last reported that the game still holds live, with its id, kind,
target and the game's own state and an idle activity (`groups` 0,
`members_alive` 0, `stage` `idle`, no vehicles or supplies). From then on no
provider is asked; a later refresh only reads the game, so the final ack
tick and an outcome tick never carry the last moving activity, and an ended
task drops out. After the release no seat-change event fires and nothing
claims the seat back; the release event alone ends Stavka's work. A player
in the role is not a release: tasks stay the provider's.

**How a task ended.** The game sets a task's final state and deletes the task in
the same frame, so a look once a second only finds it gone. The seat therefore
listens to `SCR_Task.GetOnTaskStateChanged()`. To a Commander that sent
`config_updates.report_ended_tasks` it says on `hq.ended_tasks` how each task it
reported ended, on every tick until one is acknowledged, at most the newest 16:

```json
{"task_id":"US_SeizeCampaignMilitaryBase_47","kind":"seize","target_id":"base-Farm","outcome":"cancelled","reason":"the base is out of the faction's radio reach"}
```

`outcome` is the state the game set: `completed`, `failed` or `cancelled`.
`deleted` is a task that is gone with no final state seen. The game keeps no
reason, so `reason` is only what can be read from it at that moment:

| `reason`                                       | Read from                                                    |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `the base is the faction's`                    | A completed Seize task whose base the faction holds          |
| `the base is out of the faction's radio reach` | A cancelled Seize task: `IsHQRadioTrafficPossible()` is false |
| `a player held the faction's commander role`   | Any other end while the role was a player's                  |
| `Stavka cancelled it: <why>`                   | Construction gave the Establish task up (its own section)    |

The second and third can both hold; then both are given, with `; ` between them.
Anything else, such as a Game Master's cancel, has no reason. A task still live
when the seat is given back for good is not followed further. In the log:
`[Stavka] HQ US task US_SeizeCampaignMilitaryBase_47 ended: cancelled (…).`

**What the seat is told.** To a Commander that sent
`config_updates.report_hq_facts` the seat says, read from the game on every
tick and never moving the revision (`packages/protocol/README.md`, "What the
seat is told"); the log then says `HQ: the win rule, the seat's squads and
supplies, and each base's radio will be reported (hq facts).`

- On every base: `control_point` (`IsControlPoint()`), and
  `radio_range_meters` (`GetRadioRange()`, the range the game's radio rule
  uses) unless the faction's map does not show the base.
- `hq.victory`: `GetControlPointTreshold()`, the number of control points,
  `GetVictoryTimer()`, the faction's `GetControlPointsHeld()`, and
  `seconds_left` from `GetVictoryTimestamp()` while the game has set one,
  measured from `GetPauseByBlockTimestamp()` while the timer is held.
- `hq.squads` and `hq.supplies`, with squad execution accepted: the squads that
  live and those of them that are idle with a live soldier; and, of the bases
  that raise squads, the stock, what recruitment leaves there (`Keep`) and the
  catalog's price of one squad. The executor is started for it on the first
  tick Stavka is in control, and spends nothing.

The game calls every base built in the match "Base"; an objective names it by
its map square, `Built base at grid 39 61`, as the Establish option that made
it was named. This does not wait for a request.

**For other addon code.** `StavkaHq.ForFaction("US"|"USSR")` is the
unreleased seat or null; `InControl()` is false while it is lent to the game. `GetOnTaskMade()` is invoked (faction, task id, base)
after a Stavka selection is read back, whether it made the task or took one
over, never for the game's own fill.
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
`mission.outcome` of every tick until one is acknowledged (at most 50 s), and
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
[Stavka] HQ: the grant ended; the bridge goes on asking for a new one every 30 s.
[Stavka] HQ: USSR seat lent to the game's AI commander (grant ended, Commander mode rule); its own seize tasks resume. Existing tasks are kept.
```

The acceptance runs of the seat, for one side, both sides and a stand-in
construction provider, are in `mods/StavkaTools/README.md`.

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

**What it does.** For each Seize task Stavka made or took over
(`StavkaHq.GetOnTaskMade()`), at most two squads:

- It recruits the faction's own catalog group (`Group_US_FireTeam`,
  `Group_USSR_FireGroup`) at the HQ or a held base with a BARRACKS service, the
  nearest to the task that can pay.
- It walks the squad to open ground on the soldiers' navmesh at the task's base
  with a Move waypoint. On arrival it switches to a Defend waypoint, so the
  squad stays in the seizing area while the game's timer runs.
- When a base is taken, one squad holds it: one that stands there before one on
  its way. The others wait for the next task.
- A squad holds a base for at least 300 s, because the game sends the defenders
  that are left to take it back. It goes on when the base is lost. It leaves a
  base the faction still has, and nobody is taking, only for a task that no
  squad has been on for 60 s while none waits.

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
- **Where it recruits.** A Conflict HQ has no barracks, and no barracks of
  Everon's control points sells a squad (1.9.0.42). So a squad is recruited at
  the HQ or at a held base with a barracks, at the same price, from that base's
  supplies. Of those that can pay and keep what stays for the players, it is the
  one nearest to the task. It stands up beside the base's respawn point
  (`SCR_SpawnPoint`), on open ground 30 to 60 m from it, or up to 130 m where
  there is no room, on the side toward the task if it can
  (`StavkaHqSquads.Aside`). The game spawns a base's players at any of the
  places in it that carry `SCR_SpawnPositionComponent`; the squad is at least
  25 m from each, so that nobody spawns among its soldiers. The game's search for
  open ground (`SCR_WorldTools.FindEmptyTerrainPosition`) refuses the open sea,
  but takes the waterline and a steep slope. Such a place is passed over for the
  next side, as is one off the soldiers' navmesh (`StavkaHqSquads.CanLeave`).
  The game stands the soldiers up in a wedge, the last 8.5 m behind the first, so
  a place where one of them would stand against something comes last too
  (`RoomForAll`): that soldier could start on top of it and never get down.
  - Only where the game lets the faction's players respawn now: a base in radio
    contact with the HQ that nobody is capturing.
  - A barracks that does sell the squad, for example another addon's, comes
    first, wherever it is, and the squad appears on its spawn slot.
  - A build's crew walks to its truck, so it is not recruited farther from the
    truck than the HQ is. If the HQ cannot pay then, the crew waits for the HQ's
    next supplies.
- **What stays for the players.** A recruitment leaves at the base that pays it
  what the base charges a player (`StavkaHqSquads.SupplyReserve(base)`), in the
  game's prices on 1.9.0.42, the same for both sides:
  - 170 for a loadout, the dearest ready-made one (169). A base charges it to
    respawn, half with barracks; at an HQ respawning is free, and its armory
    charges for the gear;
  - 300 for a group of four soldiers, where the base has barracks;
  - 200 for a transport truck, where the base has a vehicle depot.

  So an HQ keeps 170, since the game gives it no barracks and no depot, and
  a control point with both 585. A squad for a Seize task also leaves the HQ
  what the next build takes from it: a crew (300), and what the engineer truck
  lacks of the 500 a build costs. With a crew on lease, or a free squad to be
  one, only what the truck lacks; without construction, a site or a truck
  nothing. A build's own crew does not have to leave that. An HQ starts with
  1000 and a truck with 800: one squad, the crew of the first build and what a
  player needs. After that build the truck has 300, and the HQ keeps 670.
  With an empty truck it would keep 970, and an HQ that holds 1000 could never
  pay a squad; so it keeps at most what a full store has left after one squad
  (700 of 1000).
- **The builders take their control point.** A new base may bring a control point
  into reach: one in that base's own radio range and in that of no other base of
  the side. The Seize task for it is made some seconds later. The squad that built
  the base stands about 1 km from the point, so it stays free for that task for up
  to 30 s (`StavkaHqSquads.Await`): it takes no other task and no lease meanwhile.
  - Only with at least three soldiers, and only if no other free squad is nearer
    to the point.
  - It ends at once when a player takes or orders the squad, when Stavka loses
    control of the seat, and when the new base is lost.
  - The next build takes another squad, or recruits its crew as it does with no
    free squad. If it can do neither, no Establish task is offered until the 30 s
    are over.
  - If no task comes in time, the squad takes what is there, as any other.
- **Four squads per task.** A task gets its two squads and one replacement of
  each. Then none is recruited for it for 900 s, the time a side has to hold its
  control points to win. A squad that is free still goes there.
- **AI cap.** Before every recruitment it checks the barracks' own AI
  limit (`SCR_SpawnerAIGroupManagerComponent.IsAtAILimit`, which is
  `AIWorld.CanActivateGroup`), and that the squad's four soldiers fit below
  90% of the active-AI limit (115 of 128). The rest is for the soldiers players
  recruit. The engine refuses nobody below the full limit: its shares for each
  tier (`SCR_EAISpawnImportance`) do not hold. With 48 patrol soldiers and more
  than three hired ones, the last squad of the second seat has to wait.
- **A seat's share.** The squads of one seat are at most a quarter of that limit
  (32 soldiers, eight squads), also when there is only one seat. The 64 of two
  seats in one fight is about what a server frame at 60 FPS holds (measured on
  2026-12-24, `docs/release/server.md`). The game's patrols have a number of
  their own ("At most 48 patrol soldiers" above). A build's crew is not held back
  by this.
- **Awake far from the players.** As soon as one player is on the server, the
  engine switches off every soldier more than about 1 km from all players (the
  maximum AI LOD): no walking, no shooting. Such a soldier does not count in a
  base's seizing area, and the game deletes them when a side captures that base
  (`SCR_SeizingComponent.IsDisabledAI`). So each second Stavka pins the soldiers
  of every squad the seat has to LOD 0 (`StavkaHqSquads.StayAwake`,
  `AIAgent.SetPermanentLOD`), as it does for direct squads: while they walk,
  hold, wait or are on lease, and also while the seat is lent. A soldier who
  leaves the squad gets the old value back within a second. So do a squad a
  player has, and all squads when a player takes the seat or Stavka stops. A
  delivery's own switch ("Logistics" below) is another one: neither undoes the
  other.
- **Barracks gates.** At a barracks it applies every gate of the stock
  barracks request (`SCR_CatalogEntitySpawnerComponent.GetRequestState` and
  `PerformSpawn`) that does not need a requesting player:
  - the barracks' current asset list offers the catalog squad;
  - supplies consumption is on;
  - the base can pay;
  - `GetFreeSlot` returns a free spawn slot.
  Where the barracks does not offer the squad, as no stock one does, the base
  recruits at its respawn point. Where it does and another gate fails, the base
  recruits nothing.
- **Gates it cannot apply.** These read a human requester's player
  controller, so they are not applied, and no player is faked for them:
  - `RankCheck`, the requester's rank;
  - `CooldownCheck`, the requester's last request;
  - group leader (`REQUESTER_NOT_GROUPLEADER`);
  - `CanRequestAI`, the size of the requester's group.
  In their place: at most one recruitment per faction every 15 s (60 s after
  a refusal), and at most two squads per task. A refused squad for a Seize task
  does not make a build's crew wait, nor a refused crew a squad: another base may
  pay it.
- **Bases AI cannot take.** A base whose seizing component requires a player
  (`m_bCapturingRequiresPlayer`; on Everon HQC only Saules) gets no squad and
  no spending. Its options carry `"squads":"cannot_capture"`, and are listed
  only while a player of the faction is in the game.
- **Control points first.** Only control points win the match. An idle squad
  takes a live task on a control point before any other, then the task with the
  fewest squads, then the nearest. The next squad is recruited for a control
  point first as well. One that has its two squads holds nobody back from other
  tasks. A squad with one soldier left goes on, but is not one of the two: another
  is sent beside it. A squad on its way to another base turns to a control point
  that opens meanwhile (a build brings it into reach), but only to one nearer than
  its base.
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
  - A soldier a player recruits is that player's. The others keep their task,
    and while two are left no squad is recruited in their place. A crew on lease
    keeps its lease too, as after a death, while two of it are left and one of
    them can drive (`StavkaHqSquads.Crew`): the delivery or the build goes on
    with them. With fewer its lease ends, and the one left waits for a task. A
    recruited soldier stays where he was; if that is the wheel of the truck, the
    crew cannot drive, and the delivery ends as that player's action
    (`CrewFault`), not as a truck that got stuck. The game leaves a soldier the
    player lets go without a group, and Stavka does not take them back.
  - A squad with no live soldier left in its group is lost: it takes no task
    and holds no capacity. If the game puts a soldier back in the group, the
    squad works again.
- **A soldier who hangs.** A soldier's run from an unsafe area should end after
  10 s, but sometimes one never ends: the soldier stands still in it and takes
  no order, and the squad goes on without them. After 20 s in one and the same
  run Stavka ends it with the game's own `Fail()`, as construction does for a
  crew. It does so for the squads it orders, not for one on lease, under a
  player or an outside order, or while Stavka is not in control.
- **Arrived.** The game completes a move waypoint when any one member is
  there. The squad has then arrived, also when the others are far behind: it
  gets its Defend waypoint, and they follow. When nobody is in the area any more
  and the base is not taken yet (the one who was there died, say), the squad is on
  its way again: the next two rules hold for it.
- **Dropped waypoints.** A waypoint the engine drops with nobody in the seizing
  area (the `EMoveError` is logged) is given again, up to three times: to the
  base's own position, to the side of the area the squad comes from, and to the
  side next to it. Before that the squad steps aside, because its leader may
  stand against a tree, where the same order fails again (#333): it is sent 20 m
  back and to one side, the next time to the other, until its leader is 10 m
  away, at most 15 s. A squad that got more than 10 m closer to the base since
  has its three tries again. After the last one it leaves that task for 300 s,
  or for 60 s when no other task is open for it. Meanwhile it does not count as free
  for that task, so another squad is recruited for it or leaves its base for it.
- **Standing still.** A squad whose middle gets no further than 10 m in 120 s has
  one new order, after a step aside, and then leaves the task in the same way,
  so another squad may have it. The time in which it fights does not count (one
  of it sees an enemy, or is under fire). One that stands still inside the seizing
  area holds there.
- **A garrison that is not there yet.** When a base is taken while the squad is
  still on its way, that squad holds it all the same, and walks on. When the engine
  drops that order before anybody is in the seizing area, the squad has it again, at
  most once a minute.
- **A human always wins.**
  - A player who takes the commander role suspends every order in the same
    tick.
  - A revoke or release stops the executor.
  - In both cases the squads stay in the world as ordinary AI of their
    faction, and nothing is refunded.
  - **The last order.** When a player takes the role, the grant ends or the
    seat has been lent for 300 s, a squad that sits in a vehicle, such as the
    crew of the engineer truck, is told once to get out: the side may have no
    other truck that can place an HQ. Nothing follows that order. A squad a
    player has or ordered does not get it, nor one in a vehicle a player is in.
  - **When Stavka has the seat again,** a squad that held a base holds it again
    if it is still its side's, and one on its way goes on if its task still
    lives. The others wait for a task. A squad a player ordered meanwhile stays
    the player's.
  - A squad a player joins or controls a soldier of gets no order from Stavka
    while that lasts.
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

- `WorkerAvailable(near, out why, out payer, out price)`: whether a worker can
  be had now, with nothing spent. An idle squad answers with payer `null` and
  price 0; otherwise every recruitment gate above is asked, and `payer` is the
  `SCR_CampaignMilitaryBaseComponent` that would pay the catalog `price`. Idle
  squads are read again at the call, membership and player precedence included,
  so a squad a player took since the last tick is never offered or lent. The
  ledger's `payer` is the base's name, for display.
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
- `Return(squadId, lessee, built)` gives the squad back exactly once, and it waits
  for a task. `built` is the base it made meanwhile, or `null` ("The builders take
  their control point"). A second Return, or one by anyone else, changes nothing and logs
  `[Stavka] HQ squads <F>: Return of <squadId> by <lessee> refused: …`
  (a WARNING).
- `GetOnLeaseEnded()` is invoked with (faction, squad id, lessee, why) when the
  game ends a lease. `why` is `player` (a player holds the squad or a
  soldier), `suspended` (a player commander, the grant ended, or the seat was
  lent for longer than 300 s), `released` (the seat was given back) or `lost`
  (no live soldier in its group). After it, a Return is refused.
- `StavkaHqSquads.NavPoint(group, asked, halfExtents, out note)` is the
  soldier-navmesh point the squads use.
- `ledger` holds one `StavkaHqRecruit` per recruitment: `squadId`, `payer`,
  `price`, `before`, `after`, `bootstrap`, and `forTask` (the Seize or
  Establish task).
- **Activity:** each Seize task Stavka made or took over carries
  `"activity":{"groups":N,"members_alive":N,"stage":"…"}` in the tick.
  `groups` and `members_alive` count the squads working that task. The stage
  is one of:
  - `capturing`: a live soldier of those squads is in the base's seizing area
    and the engine's seizing timer runs for this faction;
  - `holding`: a soldier is in the area and no seizing timer runs at all;
  - `moving`: the squads are on the way;
  - `awaiting_supplies` or `awaiting_capacity`: the game refused this task's
    last recruitment, within 120 s, because the payer could not pay and keep
    what stays for the players, or because the engine's active-AI budget or the
    seat's share of it was full. Other refusals, and lease attempts, are not
    reported as a wait;
  - `idle`: no squad and no such refusal.

  The stage is left out while Stavka is not in control, and when it cannot
  be said: the timer runs for the other side while our soldiers are in the
  area, the base has no seizing data, or the task ended with no squad in the
  area. The activity is
  registered as the `seize` provider after each world reset and never moves
  the revision. `building` belongs to the Establish provider.

**Log.**

```text
[Stavka] HQ squads US: recruited sq-US-1 ({84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et) at its HQ #AR-Campaign_MapLocation_MOB for task US_SeizeCampaignMilitaryBase_54; catalog price 300, supplies 1000 -> 700.
[Stavka] HQ squads US: sq-US-1 moves on #AR-Campaign_MapLocation_Pier_Laruns for task US_SeizeCampaignMilitaryBase_54, 313 m away (from <...> to <...>, on navmesh).
[Stavka] HQ squads US: sq-US-1 holds #AR-Campaign_MapLocation_Pier_Laruns.
[Stavka] HQ squads US: sq-US-2 stays free up to 30 s for #AR-Campaign_MapLocation_PowerPlant, 990 m away: the base it built brought it into reach.
[Stavka] HQ squads USSR: no recruitment: no held base can raise a squad for 300 supplies; #AR-Campaign_MapLocation_MOB has 700 and keeps 470.
[Stavka] Capacity v1 f=US live=2 chars=8 tasks=1 assigned=2 moving=2 stuck=0 reached=0 captures=0 spawn_fail=0 refused_res=0 refused_cap=0 lost=0 wp_drop=0 orders=2 lag_ms=0
```

A `Capacity v1` line per faction comes within 5 s of a change of any number in it
but `lag_ms`, every minute otherwise, and when the seat's squads stop. One `f=*`
line with `active_ai`, `ai_limit`, `patrols` (the soldiers of the game's patrols, in
the world or on their way) and `patrols_held` (patrols near a player that wait for
room) comes with each line of the first faction.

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

The acceptance run is in `mods/StavkaTools/README.md`, "AI squads".

**What runs on 1.9.0.42 show** (offline `-server`, no network):

- Both sides recruit at their HQ at 300 each until the HQ is down to the price
  and what it keeps, then stop.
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
   a point toward it from a base its radio reaches. None toward a control
   point that needs no build: one within the own radio range of a base of the
   faction's network, or of a base in reach that the faction has a live Seize
   task on, since taking that base brings it into reach (the game passes the
   signal on from every base that hears it). Such a task counts for 20 minutes
   from when it is first seen; the six control
   points taken in the two live matches of 23 December fell 406 to 935 s after
   the order. After that the sites are listed again for as long as that task
   lives, and they are back at once when it ends without the capture. The log
   says both: `no site toward <name> while the Seize task <id> on <name> is
   live` and `sites toward <name> … are listed again`. First choice: a point
   990 m from the control point, where the new base's own radio (1000 m)
   reaches it, on the line or up to 45 degrees off it. That one build opens the
   control point, and the option's label says `; brings it into radio reach`.
   It says so of any site within 993 m: the game's base stands up to 7 m from
   the HQ point.
   Where the game allows none of those: a step of
   `min(range, 1000) - 100` m, on the line or turned up to 45 degrees. A point
   counts when the game's own rules accept it
   (`SCR_FactionCommanderEstablishBaseMenuHandlerHelper.CanEstablishBase`:
   420 m from Source bases, 450 m from others; dry land, not steep), when it
   is not within those 450 m of an unbuilt HQ layout that this side's Stavka did
   not place (the game's rule for a player who places one, `IsNearAnyHQ`), and a
   commander could order it from the map ("How far out" below). A point that placement would refuse as obstructed (the same
   trace, step 3) is not offered, nor one within 200 m of a point the game
   found no way to for the truck, nor one the truck source says no truck can
   get to (`StavkaHqTruckSource.Way`, "Logistics" below); a site still being
   judged is listed once it is. Where a point has no road near, the next one is
   tried, and it is offered only when no other site is left. Where the truck's
   way leads over mines of the map (`StavkaHqTruckSource.Mined`), the next one is
   tried too, but that point is not offered at all while they lie there. At most 4, at least 450 m apart. An option id names one
   position, label and target for the whole match. Options are listed only
   while no Stavka Establish task lives, outside a back-off, and while the
   truck source says a stock starter engineer truck and a worker can serve it.
   Once a player of the side has deployed, none is listed in the first five
   minutes of the match (`StavkaHqConstruction.LeftToPlayers`): that truck is
   the side's only one, and a crew would drive it off before a player can get to
   it. At a start with no base in reach it is two minutes: only a new base gets
   that side further. These minutes are the match's own clock, which the game
   stops while nobody is on the server: a match that ran without players has them
   when the first one comes, and only once. It does not hold while nobody has deployed, nor after the
   side's last player left. Meanwhile the seat goes on with its Seize tasks, the sites are
   judged, and the HQ keeps the price of the build's crew
   (`StavkaHqSquads.BuildNeeds`), so the build can start when the time is up.
2. **Task.** A select makes the game's Establish task, at the point a commander
   would order it, exactly as the commander menu does
   (`EstablishBaseTaskEntity.et`, executor ownership, group
   visibility, the AI commander's group) and reads it back. The truck source
   is asked to deliver on the next tick, after the bridge has recorded the
   task.
3. **Placement.** The truck source (`StavkaHqTruckSource`, the logistics
   layer) brings a stock starter engineer truck (a `SERVICE_HQ` building
   provider, 35 m) and its leased squad, and hands both over
   (`OfferTruck`, then `StavkaHqSquads.Transfer`). Placement repeats the
   building editor's server side: `IgnoreSpawning`, `SpawnAsOffline`, the
   provider as temporary provider, the faction's HQ composition at the HQ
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
   on another entity, nothing within 5 s) marks the run
   `RUN INVALID FOR VICTORY PROOF`, places nothing more for that faction and
   leaves the layout alone (no delete, so no refund). The game charges a
   frame after the placement and the charge is read at the next tick, a
   second or two later. What happens in between (a player boards the truck,
   recruits from the crew or takes the role, the crew or the truck is lost)
   is judged only after the charge is read (`CheckPayment`), so the paid
   layout gets its next crew or is taken up again like any other. In the
   frame before the game has charged, nothing can be judged yet: Stavka
   stops on the build (`Unread`), the following ticks read the charge, and
   the paid layout is taken up again. A build the seat ended in that frame
   is read the same way. If no charge comes within the 5 s, only that layout
   is left alone: nothing a player does and no loss disables placement.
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
   the live context before any order or labour.

   The whole crew works. The game ends the walk as the leader stands on the
   spot, and the others used to stop 9 to 18 m out, beyond the 7.5 m reach,
   so that mostly one soldier built. Now each other soldier within 40 m of the
   HQ point and out of reach walks on to a place of his own (`Join`): chosen
   by the same rules as the spot, 2 m or more from it and from the others'
   places, only if no vehicle stands in his way, with the game's move for one soldier
   (`SCR_AIMoveIndividuallyBehavior`), at most three times each, and leaves
   the formation. Logged:
   `m<n> of the crew for <task> walks to a place of his own at the layout`.
   Whoever is within reach stands still with the game's wait
   (`SCR_AIWaitBehavior`) until the work or the walk ends: an idle soldier
   goes back to the formation or into cover after 10 to 15 s.

   Past half built, the stock layout sends nearby AI away after each action
   (its unsafe-area danger event), so that nobody stands where the finished
   HQ appears. A soldier of the crew at work on that layout who stands 6.5 m or
   more from the point is clear of it and goes on working
   (`SCR_AIDangerReaction_UnsafeArea`); one closer in, and everybody else, still
   runs. If nobody is working,
   construction's own orders are done and there was no progress for 20 s,
   the crew gets one Move back. If nobody ever worked from the spot it was
   sent to, the Move goes to another spot: every side of the HQ point is
   tried, the one nearest the crew first, and none again before all were.
   Past half, a Move back also follows real progress since the last one at
   once, and never while somebody is still running from the danger. Both
   share a cap of 8 and 20 s spacing; a Move is never progress.
   The game ends such a run after 10 s, but sometimes one never ends: the
   soldier stands still in it, takes no order, and the crew would never go
   back. After 20 s in one and the same run construction ends it with the
   game's own `Fail()`, as the game's behaviour tree does.

   The crew leaves the truck with the game's `AIWaypoint_GetOutInstant`.
   The plain `AIWaypoint_GetOut` first gathers the whole group at the
   point, so one soldier the truck left behind kept the others sitting in
   it for up to three and a half minutes of the 240 s the step has.
   A crew is out in 6 to 8 s, but about one soldier in thirty never ended
   his get-out: he sat on in the truck, the walk below was never ordered and
   no later delivery could use the truck. So 15 s after the order his get-out
   is ended with the game's `Fail()` and he gets a new one; 15 s later he is
   put out at the door the way the game's editor does it
   (`EGetOutType.TELEPORT`); and 15 s after that the crew walks without him.

   Once they are out, the soldier with the shortest open way to the spot
   leads the walk. A group walks in formation on its leader, and left alone
   that is the soldier who never sat in the truck, so the others would run back
   there first. The game's path does not know parked vehicles either: a
   straight way through the truck ends with the leader stuck against it. If a
   vehicle stands in the way, the walk goes first to the nearest point with an
   open way past it. Nobody is moved by hand on that walk. A crew that goes on to
   the next delivery first waits, up to 120 s, for a soldier still more than
   60 m from another: he comes to them by himself. Then the soldier farthest
   from the truck leads again: the game's next boarding walks everybody to
   the truck first, and a leader who already stands there runs into it.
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

**How far out.** The limits are the game's for a player commander
(`SCR_EstablishBaseMapCommandCursor.CanExecuteCommand`): the task lies within
the radio range of an own base its headquarters' radio reaches, less the 100 m
in which the HQ may stand and the truck's 35 m, and the faction may build one
more base (`CanFactionBuildNewBase`). The HQ may then stand up to 100 m from
the task. So the task is ordered at the HQ point when that is near enough, else
up to 100 m short of it, and the HQ is built up to 965 m from a base with 1000 m
of range, up to 1965 m from one with 2000 m, as most control points have.

A new base has 1000 m of range. One built farther than that from the base it
hangs on hears the network and is not heard by it: the game reads that as
one-way radio. It counts in full for what Stavka needs: bases in its range can
be seized, control points there count for the win, and the next base can be
ordered from it. What needs both ways does not work there or behind it until a
nearer base closes the gap: players cannot respawn, no regular supplies arrive
and no AI squad is recruited. Among sites equally near to their control point
the one nearest to an own base is listed.

**Stops.** A player in the commander role, or the seat released, stops
construction at once: its own waypoints go, the lease is returned once, and
the task and any layout stay with the game, reported read only. While such a
task lives no second Establish is offered or paid; what happens to it once a
player gives the role back is below. The game ending its task after placement
stops work the same way. A short lapse of control with no seat event pauses;
after 10 s, or 300 s when the seat is only lent under a live grant, the build is
released, and settled like a takeover once the seat is back.
A task is cancelled through the game only while the live seat is Stavka's.
A stuck step ends after 240 s, and so does any build with 240 s of control
(paused time excluded) and no real progress: a stage advance, a new closest
approach or a build value gain, whatever the reasons or comings and goings in
between. Before placement that gives the site up: the game cancels the task, and
options come back after a 300 s back-off; 30 s when the truck source reported
`unreachable`, since the truck and the squad are sound and free for another
site. A site is barred for the match at once when it failed itself (no way to
it, or nothing gained there for 240 s). A crew or a truck that failed on the way
says nothing about the site, so that bars it only the second time. A player who
gets into the truck or takes the crew before the layout is placed is no failure
at all: the task stays, and another truck and crew are asked for. When none can
be had for 60 s the task is cancelled, and options come back as soon as a truck
is free again; the third time at one task they come back after 300 s, so a
player cannot make Stavka buy crews without end. A delivery that ended because
the seat was taken, or lent for longer than 300 s, counts as no failure at all:
once the seat is back its task is cancelled, and options come back at once.

**A paid layout and its crews.** Once the layout is paid for, a crew that got
nowhere, was lost or was taken by a player is not the end of the build. The
payment and the build value are in the layout, so construction removes its own
waypoints, returns the lease and leases another squad for the same layout,
with nothing placed or charged again: another idle squad or one recruited
through the usual gates, and the same squad only when neither can be had.
Without any squad it is asked again; nothing else could be built without one
either. While a player may be at work there (the signs below) no new crew is
sent; a player who is only near it, or only sits in such a truck, holds the crew
up for 240 s at most, since it works on the same layout. Three crews in a row that add no build value give the layout up. The
server console then says what is lost: the supplies paid and the build value
reached. The layout stays for a player to finish, the site is barred, and the
game cancels the task, so another Establish can be chosen after the back-off.
A task the game still holds after any other end of a placed build is cancelled
the same way, never while a player may be at work on it: the layout removed, a
base the game made without ending the task, a layout that is not the verified
one, a charge that could not be verified. After the last two Stavka places
nothing more, but the task no longer takes the slot from a player commander.

**After a player gives the role back.** The game never ends an Establish task
by itself while no base is built near it (its `DELETE_TASK_DELAY` is unused in
1.9.0.42), and one live task is the cap, so a task a takeover left open would
block every other for the rest of the match. Once the seat is Stavka's again
under the same grant, `StavkaHqConstruction.TakeBack` settles each task that
the loss of the seat stopped, by what stands there:

| State of the task                       | What Stavka does                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| The game ended it during the hold       | Nothing                                                                                |
| A player may be at work on it           | Leaves it alone and looks again every second (at most 240 s or 600 s, below)           |
| Nothing placed                          | Cancels it through the game; Establish options are listed again once the truck is free |
| A paid layout stands                    | Leases a squad and builds the same layout on; nothing is placed or charged             |
| The paid layout was given up            | Cancels the task; the layout stays                                                     |
| The HQ is built, the task not ended yet | Waits for the game's own task end                                                      |
| The paid layout was removed             | Cancels the task and bars the site                                                     |
| The layout's charge was never verified  | Cancels the task; the layout is left alone                                             |

A player may be at work on it when someone is assigned to the task, when the
task holds an HQ layout Stavka did not place, or when a living player of the
faction is within the task's establish radius (100 m) or sits in a truck that
can place an HQ. A task a player made is never Stavka's to touch: only tasks
Stavka selected are looked at. While such a sign lasts the task keeps blocking
other Establish options. A player who is only near a paid layout or in such a
truck holds it for 240 s at most (above). An assignment or a layout of theirs
would last for the rest of the match, so it holds the task only while players
come by: after 600 s with no living player of the side within the radius or in
such a truck (`LEFT_SECONDS`), Stavka settles the task as the table says, and
the reason it gives ends "and no player was at it for 600 s". 600 s is the game's
own figure for an Establish task nobody acts on (`DELETE_TASK_DELAY`), and more
than twice any other wait here. Players who are on their way for longer than
600 s in anything but an HQ truck lose the task, and without a live task within
100 m the game lets them place no HQ when they arrive. Who has laid a layout
loses only the task: the layout is not touched, and the game makes its base
when it is built. The 600 s count only while the seat is Stavka's: they start
again whenever a player is seen and whenever the seat comes back. Stavka then
offers no site within the game's base distance of that layout while it is not
built. The lease for a standing layout goes through the
squads' usual gates, the nearest idle squad first; without a squad it is asked
again. The release of the seat settles nothing: the task stays with the game.

The former crew may still sit in the truck, which is then not free. An idle
squad in a vehicle is therefore told to get out (the game's GetOutInstant
waypoint, up to three times, 30 s apart) before it takes another task, never
out of a vehicle a player is in. The plain GetOut waypoint first gathers the
whole group, so one soldier the truck left behind kept the others in it.

The acceptance run of both cases, and what a native construction run must show,
are in `mods/StavkaTools/README.md`, "Construction after a takeover".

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
  while it is intact, nobody alive is in it, no living player is getting into
  it or took supplies out of it in the last minute (its box lost some with him
  within 15 m; one who only stands or spawns beside it holds nothing back, as
  somebody is at the headquarters most of the time), it stands within 150 m of its headquarters or within
  50 m of where Stavka last stopped it, or where a squad that had not got out
  yet then took it (anywhere else somebody drove it, perhaps with a load of
  their own), no player owns it
  (`SCR_VehicleSpawnProtectionComponent`) and the game's transport groups have
  not selected it (`SCR_SuppliesTransportSystem`). Nothing is bought: the depot
  (`SCR_CatalogEntitySpawnerComponent.GetRequestState`) refuses a requester that
  is not a player, so an AI commander has no request to make. Losing the truck
  ends Establish for the match.
- The game deletes a vehicle some time after its crew got out
  (`SCR_GarbageSystem`: 40 minutes with supplies in it, 20 almost empty; only a
  crew or a player within 35 m stops that). A truck the side may still use is
  held back from it (`Keep`), as the game does for its own transport groups. The
  game has it back once it is destroyed, a player owns it or drove it off, or it
  is given up as stuck (below).
- The dead stay in their seats for ten minutes and more. They do not make a truck
  taken, and are put out at the door before the new crew comes (`PutOutDead`, as
  the game's own action for a soldier does it). Logged:
  `<n> dead soldier(s) put out of the truck at <pos> for its new crew`.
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
  takes the supplies from that base. It fills the truck, not just the
  shortfall, but leaves the base what its players need
  (`StavkaHqSquads.SupplyReserve(base)`, "What stays for the players"): only a
  base that can spare the shortfall beyond that is a load base, and the one
  transfer takes no more than it can spare. The base is checked again before the drive, every
  second on the way and before loading (it still exists, is initialized, is
  the faction's and can spare what the truck lacks); a base that fails is replaced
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
  or half a unit or more beyond that loss, is an unexplained refill (so a box
  499 -> 500 with the base 1 -> 1 is invalid, 300 -> 800 against 1000 -> 500
  is ok). It ends that one delivery (`no_supplies`) and marks the match as no
  evidence in the log (`RUN INVALID FOR VICTORY PROOF`); the next delivery is
  offered as ever, for both sides. Only a positive truck gain needs a payer: a base
  that rose during the load with no truck gain is no refill. The game credits
  an HQ a regular supply package on its own schedule, every five minutes in
  the runs (200 to 250 supplies), capped to its free
  storage (`SCR_CampaignMilitaryBaseComponent.AddRegularSupplyPackage`), even
  with base regeneration off. Such a package landing in the base during a
  load hides that much of its loss, so the check allows for its size, and the
  log says so: `the game's regular supplies, up to <n>, reached <base> during
  the load`. Between
  two receipts it is a possible explanation of an HQ that rose (seen in two
  offline runs: 700 to 1000 at a 1000-storage MOB), not an observed deposit; the smoke logs
  every HQ supply change with the game's income figures to tell.
- A squad leased from the squad executor (`StavkaHqSquads`) boards, drives and
  parks with the waypoints of the game's own resupply solver
  (`SCR_ResupplyTaskSolver`): `E_AIWaypoint_GetInSelected`, then
  `E_AIWaypoint_Move` at a road point from
  `RoadNetworkManager.GetReachableWaypointInRoad` when that still ends within
  reach. It aims 20 m from the HQ point on its own side (or for the nearest
  place to that which it can get to, below), since the truck would
  obstruct the HQ; standing still between 12 and 30 m from the point, with all
  of this file's waypoints removed, the truck and its crew are offered to
  construction; the offer needs unbroken samples, with the squad driver and
  leader aboard and the truck standing inside that band under the same
  order, spanning 3 s of game time from the first one (which earns
  nothing). A bad or missing sample, a new order, a stage change or a lapse
  of control starts it again. A truck that stops closer than
  12 m to the point is moved clear of it up to twice, to within 4 m of the spot
  20 m off (within the usual 8 m it would already stand there); it stands still
  only once the move had its time to start (below). A stall within 60 m of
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
the lab runs). The reading takes 12 to 57 ms per site and is spread over frames,
2 ms in each (all of it in one frame was the longest regular frame of a match);
one site at a time, one a second at most. The verdict is logged: `a truck can get to`, `no way for a truck to` or `no
road near to tell if a truck can get to` `the site at grid <grid>: <n> of <m>
parking cells on the vehicle navmesh join a road ...`.

**Mines on the way.** Everon has live anti-tank mines across the road at six
places, two of them on main roads, and the driver AI drives into them. At one of
the game's starts for the US the first site lay behind such a row: seven of nine
trucks were lost on it, and a side has only one. So `Mined()` tells
beforehand whether the way of the whole trip leads over a mine: from the base
the truck stands at to the one it loads at, if its box is short, and on to the
site (`StavkaHqRoads.c`). The game plans a drive only for a vehicle that has its
order, so all roads of the map are read once per match, 2 ms a frame, each road's
ends are joined to the roads within 6 m, and the shortest way over them counts;
to a place off the roads it leaves them at the point nearest to it. The driver's
own way can differ from that one.

Such a site is not offered, not even when no other is left. The side then has no
site, but it still has its truck, for the sites that the next point it takes
opens. Offered as the last one, it would most likely cost the truck, and every
later base with it. Only a mine the map itself brought counts, and only while it
is live: one that went off or was disarmed no longer does, and the site is
offered again within 10 s (`MINED_SECONDS`). A mine that anybody laid in the match never counts, whoever laid
it, so a side cannot learn of it here. The game tells the two apart:
`IEntity.IsLoaded` is true for what came from the map's file and false for what
was spawned later, and a mine that a minefield spawned goes by that minefield.
A map without such mines changes nothing. Logged when a site is held back: `the truck's way to the site at grid <grid> toward
<name> leads over a mine of the map at <pos>: not offered while it lies there`.

**Where it parks.** The reading of the trucks' navmesh around the site also says
where on the ring the truck may park. The spot 20 m from
the point on the truck's own side can lie on a ledge although the rest of the
ring joins a road: every drive to one such site ended `UNREACHABLE`, at the
foot of the ledge or hundreds of metres before it. The truck then makes for
the nearest place that joins a road, 16 to 24 m from the point, to within 4 m
as with a second parking approach, and the log
says so: `no way for the truck to <spot>, 20 m from the HQ point on its own
side; it parks at <place>`.

When the game still reports `UNREACHABLE` for the current drive order (matched
as a `STUCK` is, below), the delivery ends at that second: `unreachable` on
the way to the site, `stuck` on the way to a load. The game orders the crew out
as it reports it, so another try from there would cost a whole boarding first.

**The way out.** The game spawns every starting vehicle facing north, wherever
its place is, and a truck that delivered stands as it parked. Turning round
there takes the driver AI most of a minute, and at some headquarters, nose
against a house or a wall, it never got away. So once per delivery, before the
crew walks to the truck or boards, an empty truck that faces more than about 45
degrees away from its way is turned on the spot (`Face`). The way is the
cheapest one over the same grid, read around the truck, towards the site or the
load base (not one the truck already stands in), with open ground three times
as dear as road, as the driver AI goes; the truck faces the farthest point of
it within 24 m in a clear line. The grid is read 2 ms a frame like a site's,
once the crew is there to go (12 to 112 ms in all, within about a second); the
crew waits a second for it. The truck is not turned while anybody is in it,
when it lies on its side, before a player's eyes (below), or when it
would not stand clear of everything by half a metre; then it starts as it
stands. Each delivery logs one of `the empty truck at <pos> is turned
from <n> to <m> degrees, its way out` and `the truck at <pos> starts as it
stands: <why>`.

**A truck shut in.** The game puts a headquarters' starting vehicles down
wherever it finds room for one. At some headquarters the engineer truck then
stands shut in by a house, trees and the others: at grid 075 088 the only way
out led through a parked transport truck, and the truck hardly ever got away.
So once per match, as soon as the vehicles are there, the same grid tells
whether any way leads from the truck's place 160 m out (`Berths`). The navmesh
does not know parked vehicles, nor does the driver AI's way, which leads into
them; a navmesh ray goes through trees, but the driver AI goes round them,
however far. So this grid leaves out the ground within 1.5 m of a vehicle and,
off the road, within 2.8 m of a tree, as far as 60 m from the truck. If no way
leads out, the truck changes places with the first of the other starting
vehicles from whose place one does. Both must stand empty where the game put
them, Stavka must be in control of the side, no player may own one or see it
happen (below), and no other vehicle and nobody on foot may stand where one of
the two would go; if that does not hold it is tried again every second. A
delivery may take the truck as it stands meanwhile: if it gets away, that was
all, and if that delivery ends stuck with the truck not yet 60 m from the
place, the two change places after it. One that is deleted, destroyed or driven off meanwhile is
passed over for the next. The game itself put each of them where nothing stood
within 6 m, so either fits in the other's place. These vehicles come from the
headquarters (`SpawnStartingVehicles`), not from the map's ambient vehicle
points, so no spawn point misses the one it made. Logged: `the engineer truck
at <pos> stood shut in; it changed places with <prefab> at <pos>, from where a
way leads out`, or once `stands shut in, and no vehicle beside it has a better
place`.

**Before a player's eyes.** A truck that turns on the spot or stands somewhere
else from one moment to the next is nothing a player should watch. But somebody
is at the headquarters most of the evening, and a truck that cannot leave ends
the side's building. So neither is done while a living player of either side is
within 30 m of the vehicle (he stands among the vehicles that move: the two
places at grid 075 088 are 24 m apart), nor while one nearer than 100 m has it
in view: its middle, nose or tail within 70 degrees of where his head points
(the widest view the game's settings give is 90 degrees, about 67 to each side
on a wide screen) and neither ground nor anything a bullet does not pass
between his eyes and that point (`Looks`). At 100 m a truck is at most a sixteenth
of the default view's width; farther off, or behind him, or behind a house, it is
moved. Once a delivery from where the truck stands has ended stuck, only the
30 m count, also for its turn at the place it then changes to: that it gets
away is worth more than that nobody sees it. Logged
as the reason in `starts as it stands: ...` and once in `stands shut in, and
stays there for now: ...`: `a player is within 30 m`, `a player nearer than
100 m looks at it`.

**A jammed truck.** Elsewhere too a truck can stand nose against something. The
driver AI backs off a few metres, drives into it again,
and soon the stock `STUCK` orders the crew out. A crewed truck on its way, more
than 60 m from its goal, that stands still for 8 s or stays within 8 m of one
place for 45 s therefore gets a Move to a point 15 m behind it (11 m, or up to
30 degrees to a side, where a navmesh ray is clear), which the driver reverses
to, and then the same drive order again. From the second try on it drives to a
road in between (the nearest road point at least 20 m off, 40 and 60 m on
later tries, and none with a live mine of the map within 4 m of the straight line
to it), since its own way to the goal may lead back into the same place.
These are the game's Move waypoints; but for the turn above nothing else moves
the truck. Six tries, 12 s apart at least, within 10 minutes from the first,
counted afresh once it is 60 m clear; then the delivery ends `stuck`. For the
game a truck that stands in water or has no working gearbox is not a destroyed
one, and would be sent again and again. So
one that ended `stuck` twice within 20 m of one place, for any reason, is left
alone (`no_truck`: no Establish is offered) until it stands
more than 20 m from there. Where the game's `STUCK` comes first all the same
(seen: 5 to 16 s after the order, on a truck that never moved off, and near the
goal, where a truck may turn on the spot for half a minute and is not backed off
for that), it counts as a jam: the crew boards again, and the truck backs off
before anything else. Such a boarding is not the one new boarding of a crew that left the truck (below);
the six tries and the 10 minutes bound it, and once they are spent the crew is
not sent back in. Each is logged: `the truck is jammed at <pos>, ...; backing off
<n> m, then on [by the road at <pos>] (try <n> of 6)`.

**A closed gate.** Where a gate closes the road, the game itself stops the
truck, sends one soldier out to open it, waits until he sits again, and drives
on (`HandleFailedNavlinkDoor.bt`). That takes longer than the 8 s above, and a
new order in the middle of it leaves the soldier behind, so the truck counts as
neither jammed nor stalled in that time, for at most 120 s a gate: the game
prefers a soldier on foot, who may come from 400 m away. If he dies, the game
sends another. If the 120 s run out, the rule for a jammed truck applies again,
up to its end `stuck`; the wait is none of that rule's 10 minutes. Logged: `the truck waits at <pos> for a soldier to open a
gate, <n> m from the goal`.

A parked truck needs about 10 s to start: the driver plans its way, releases
the handbrake and starts the engine first. So after every drive order, the ones
of a back-off too, standing still is no jam until the truck has moved 1 m or
20 s have passed. A truck that has still not moved by then gets the same order
once more, and after another 20 s a back-off. Before this rule the 8 s ran out as
the truck pulled away, and nearly every delivery began with a needless back-off:
a turn on the spot that at some headquarters was a jam of its own.

When a boarding ended on the leader alone (below), a soldier left behind on foot
follows the same order on his own. When he gets stuck, the game ends the order
for the whole squad, and the truck stops wherever it is. More than 60 m from
the goal it therefore gets the same order again at once: `the game ended the
drive order <n> m from the goal; the same drive order again`. A soldier who is
stuck for good would end that one too, some 9 s later. The game moves a group in
parts, each vehicle's crew and those on foot, and only the last end the order,
so from then on he follows as one of the truck's crew
(`AIGroupMovementComponent.MoveAgentToHandler`, as the game does when a soldier
gets in) until the drive is over. The 120 s without progress below still bound
this. Nearer than that, a truck that stands 6 s without an order and without
having arrived is stalled at once, not after 120 s.

A delivery that cannot happen is reported once per task
(`StavkaHqConstruction.TruckUnavailable`) with one of `no_truck`, `no_squad`,
`no_supplies`, `unreachable` (the game's path finding has no way to the site),
`stuck` (jammed for good, or one new move after 120 s without 10 m of progress,
renewed only by real progress toward the goal, then given up; three boarding
tries of at most 180 s each, a recovery try after a stock `STUCK` ending
early on 30 s of idle evidence, below), `lost` (destroyed, gone, or the game's
transport groups selected it; checked every second and, through `Usable()`, by
construction right before it places the HQ) or `player` (a player got into the
truck, owns it, or took the squad). After `player` construction keeps the task
and asks once more (`Done("again")`, then `Want()`). Otherwise it cancels
that task with the game's own cancel and lists no Establish option until
`Ready()` is true again.

While the truck is on its way, `Activity()` gives construction the truck
(`vehicles` 1), the box's supplies once parked within 30 m of the point, and
the leased squad with its living members (`groups` 1, `members_alive`), which
`hq.tasks[].activity` carries with stage `moving`. After an accepted offer
construction counts its own crew.

A squad whose nearest soldier is more than 60 m from the truck walks to it
first (stage `walk`): its truck may stand a kilometre away, at the last site it
served. The boarding tries below begin when it is there, so their time is for
getting in and no new try breaks into the way. The walk is the game's Move to a
point 10 m beside the truck, done when everybody is within 10 m of that point:
the get-in order leads to the truck's middle, where whoever comes first is stuck
against the truck, and that ends the order for all while the others are still on
their way. The walk has one second for each metre and 60 s more (squads make
about 3 m/s). It is ordered again when the game ended it early or nobody came
10 m nearer in 60 s. Once the first soldier is at the truck, the others are
waited for as long as they come 10 m nearer every 20 s. Logged: `the squad walks
to the truck, <n> m; ...` and `the walk to the truck ends after <n> s, the squad
<n> to <n> m from it`.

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
broadcasts around a layout being built). A soldier who hangs in such a run
from danger can hold up the whole group: with one of them the truck stood
still, its driver at the wheel, until the delivery was given up. So a delivery,
like construction, ends a run after 20 s. The first try uses the prefab's `All`
gate. A disclosed adaptation: a retry after `All` failed or a try after a walk
that not everybody ended, with
the real leader within 20 m of the truck and a non-leader member held by that
reaction or more than 20 m from the truck, completes on the leader instead
(`AIWaypoint.SetCompletionType(EAIWaypointCompletionType.Leader)`, which
`SCR_AIDecoTestIsInVehicleCondition` reads as "the leader sits in a vehicle"),
asks for the wheel and cargo, and logs who was apart and where. No member is
detached, moved, or left out of the lease. Such a try ends as the leader sits
down, often while the driver is still getting in, and a new order would call the
driver back: so while the wheel is reserved for a soldier, the next try waits up
to 30 s for him.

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
starts. When it is the driver who cannot get in, others sit in the cab beside an
empty wheel; after 30 s of that one of them moves over to it, by the call with which the game's own AI changes seats
(`CompartmentAccessComponent.GetInVehicle`, as in `SCR_AIChangeCompartment`),
and the get-in order completes on the leader (`moves over to it from his seat`
in the log). Whoever is left outside follows on foot, as the fourth soldier
always does.

Every new drive order (after boarding, a load, a replan, a stall's new move or
a repark) needs a squad member at the wheel and the real group leader in this
truck; otherwise one bounded boarding picks the leg again, and a second lapse
on the same leg is `stuck`: once the truck has loaded, the leg to the site has
its own boarding, and its own six tries and 10 minutes for a jam. On the way the same two are checked every second. The truck's own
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
or goes back. The seat keeps its squads awake all the time by a switch of its
own ("AI squads for the HQ seat", "Awake far from the players"), so a crew is
awake in every stage, also before it boards and while it builds.

Every 30 s while logistics holds the lease it prints one capacity line:

```text
[Stavka] Capacity v1 lease f=<F> squad=<id> lessee=logistics task=<task id> stage=<moving|waiting|paused> dist_m=<int|-1> build=-1/-1 workers=0 since_progress_s=<int> why=<crew_spawning|crew_gathering|boarding_no_driver|no_driver|no_progress|loading|no_supplies|->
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
and after 10 s the lease goes back too, unless the seat is only lent
(`StavkaHqSquads.Lent`). Control back in time resumes the stage; back after the
lease went home, the task is reported `no_squad` once.
A stopped delivery that construction has not finished 5 s after Stavka is in
control again returns its lease and is reported once, so no build waits
forever. Nothing is reported while a player holds the seat.

The log lines, in this form (seen in offline runs on 1.9.0.42):

```text
[Stavka] Logistics: <faction> task <task id>: starter truck <prefab> with box <n>, pool <n> supplies, <d> m from the placement point; squad <id> boards it once a member of it is alive.
[Stavka] Logistics: <faction> task <task id>: the squad waits up to 120 s for its last soldier before it boards; not aboard: <members>.
[Stavka] Logistics: <faction> task <task id>: boarding try <n> of 3, waypoint at the truck, radius 20, gate <All|Leader>: allowance driver=<0|1> gunner=0 cargo=<0|1>, pilot locked=… reserved=… doors=<open>/<all>, can_be_piloted=…, group vehicles=<n>, leader aboard=… at <d> m, gate type=All radius=20 within=… m<i> <to waypoint>/<to truck> m…, waypoint <pending|completed|removed>.
[Stavka] Logistics: <faction> task <task id>: a squad member is at the wheel (<seats> | <access>).
[Stavka] Logistics: <faction> task <task id>: driving (to_site), <d> m to go.
[Stavka] Logistics: <faction> task <task id>: en route (to_site), <d> m to the goal, driver squad, <v> m/s, <s> s since progress.
[Stavka] Logistics: <faction> task <task id>: truck parked <d> m from the placement point with box <n>, pool <n> supplies; construction took it and its crew (squad <id>).
```
