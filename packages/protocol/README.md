# @stavka/protocol

Protocol v1 between the Arma Reforger addon (`mods/Stavka`) and the Commander,
as Effect Schemas. The reference is the addon source; `PRODUCT.md` section 7
has the overview and `tests/` decodes real engine bodies from `host/captures`.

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

## Reading an objective

- `status` `contested`: an enemy of the base's owner stands in it. The
  commander's own squads on a base of another owner make it `contested`. It
  does not say a capture is running.
- `capture_progress`: the engine's capture timer. 0 while no capture runs,
  above 0 and below 1 (at most 0.99) while the faction's capture runs, 1 on a
  base the faction holds; on a held base it falls below 1 while an enemy's
  capture runs. A base takes about 30 to 100 s with squads inside its 50 m
  area.

## Failure reasons

`KNOWN_FAILURE_REASONS` (`src/commands.ts`) lists every `reason` the addon puts
on a `failed` receipt. `destination_not_reached`: the engine gave up a move,
attack or sweep while the squad was still more than the order's radius plus
50 m from its destination, and the one repeat of the order the addon makes by
itself ended the same way.
