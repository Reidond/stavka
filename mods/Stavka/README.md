# Stavka

Native Arma Reforger protocol-v1 bridge. Checked on the Linux dedicated
server 1.9.0.47 from loose files with `host/bin/mod-check`; last opened in
Arma Reforger Tools 1.8.0.13.

The script directory is `scripts/`, lower case as in the base game: the Linux
server ignores `Scripts/`. `-stavkaSmoke 1` on the authority's command line
replaces the bridge with the acceptance runner for that process.

| File | What it is |
|---|---|
| `Worlds/StavkaConflict_Arland.ent` | The world the server and the checks play: a child of the base game's Conflict on Arland (`worlds/MP/CTI_Campaign_Arland.ent`), started with `-server {F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent` |
| `Worlds/StavkaGM_Arland.ent` | A child of Game Master Arland: no campaign, so no bases and no objectives |
| `Missions/Stavka_Conflict.conf` | A mission header on the base game's Conflict Arland, for a server started with `-config`. The engine refuses `-config` with a loose addon, so it is unused until the addon is packed; it names no world of its own, because a loose addon's world GUID does not resolve from a header |

Start parameters the addon reads: `-stavkaSmoke 1`, `-stavkaSmokeFailure 1`,
`-stavkaRunId`, `-stavkaSourceHash`, and `-stavkaEpoch <n>`, the mission epoch
of this game process (1 to 2147483647), which replaces the profile's
`mission_epoch`. The host image sets it at every start.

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

A second drop fails the order with `destination_not_reached`.

The smoke runner cannot reach two rules, because a check has no client: a
player joining a group revokes control of it (`SafeGroup` asks the engine for
the group's player count), and anything that needs a connected player. It
does assert the other half of `SafeGroup`, that a group of another faction is
not controllable.

The setup, packaging, configuration and acceptance guide was removed in the
2026-12-10 workspace reset. Read it with `git show f4efa4d:docs/arma/README.md`.

The bridge is disabled until the authority's external `$profile:stavka.json`
is configured. Never put credentials in this addon directory.
