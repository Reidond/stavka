# @stavka/protocol

Protocol v1 between the Arma Reforger addon (`mods/Stavka`) and the Commander,
as Effect Schemas. The reference is the addon source; `PRODUCT.md` section 7
has the overview, and the Commander replay (`pnpm eval -- --replay`) decodes real
engine bodies from `host/captures`.

Bodies are decoded closed: a key the schema does not name is refused (HTTP 400,
which stops the addon's bridge), not stripped. A new key is therefore additive
only together with a way to ask for it.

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
a player in the group, a player controlling one of its characters, or a
soldier of it recruited into a player's group. While it lasts the squad's
order has failed with `control_lost`, every order to it fails with
`group_not_controllable`, and `strength.current` counts its living soldiers
wherever the player took them.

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

## Reading an objective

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
ended the same way.
