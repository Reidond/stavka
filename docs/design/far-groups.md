# Far groups: battalion scale after release 0.1

Design for 30 to 50 groups per match under an engine limit of 128 active AI soldiers. Nothing here
is built. Spikes S2 and S7 ran on 2026-12-23; section 8 has their numbers.

**Recommendation after them (2026-12-23): do not build this plan now.** The engine part works: a
squad sleeps and wakes with the same group, place and waypoint (S2). Five squads waking at once are
fast enough but break the 50 ms frame rule (S7). Three things found on the way matter more:

1. No match has come near 128. The longest live one peaked at 32 active AI, and supplies stopped
   recruitment, never the engine. It had no players on the server, so matches with players are open.
2. The engine already rests far soldiers. Once anyone is on the server, a soldier more than about
   1 km from every observer has his AI switched off and no longer counts against the 128, unless he
   is pinned. He keeps his wounds, ammunition and place. That is most of step 1, for free.
3. The same rule stopped the HQ seat's own squads, which nobody pinned. Fixed the same day: the seat
   now keeps its squads awake (`mods/Stavka/README.md`, "Awake far from the players").

Every claim is marked by how it is known:

- **measured**: section 8, `PRODUCT.md` sections 8 and 13 (S8, S15, S17), `ENGINE_RESEARCH.md` or a
  captured session in `host/captures`.
- **read**: read in the game's own scripts, build 1.9.0.42 (the build on the game host), not run.
- **model**: output of the prototype in section 6. It shows the rules are stable, not that their
  constants are right.
- **assumed**: a guess that a spike in section 8 must replace.

## 1. Decisions

**D1. A far group is the engine's own dormant `SCR_AIGroup` plus a small record in the addon.**
Since 1.8 the engine keeps a group entity alive with no soldiers: `SCR_AIGroup.DespawnMembers()`
deletes the members and stores the count with `SetDormantCounts(alive, dead)`;
`RequestSpawn(slotsWanted, observerRange)` brings back that many through a throttled queue (read).
The group keeps its entity, its id and its replicated strength, so the squad the Commander knows
never stops existing. The addon adds what the engine does not keep: position along a route, the
current order, contact state. We do not build a second model of a squad beside the engine's.

**D2. The simulation runs in the addon, not in the Commander.** A fight between two far groups
needs the true position of both sides, and `PRODUCT.md` 5.5 says ground truth never leaves the
addon. Spawn decisions run every second, a Commander tick every five. A Commander outage must not
freeze the war. Roads, seizing and the AI budget are engine calls. With both factions commanded
there are two Commander instances and neither can referee.

**D3. A group is real only while it has a reason.** Reasons: a player or a look-ahead observer
inside the spawn ring (600 m in, 800 m out, the engine's own defaults), a seizure in progress, or
contact with a real enemy group. It stays real 120 s after the last reason goes. Everything else is data. The addon drives this itself (`SCR_EAIGroupLifecyclePolicy.Manual`)
because the engine's `ProximityDriven` policy knows only observer distance.

**D4. Two far groups fight by one cheap rule; any fight with a real group is an engine fight.**
A far group never trades casualties with real soldiers as data. It is spawned first. The rule
(section 6) is simultaneous, random and the same for both sides.

**D5. Seizing stays the engine's.** A far group ordered to seize is spawned when it reaches the
base and the engine's seizing component counts it. The bridge still never changes ownership.

**D6. The Commander sees no difference and the wire does not change.** Group rows keep their
fields. Contacts keep their shape but get ids that survive a spawn. No key that says "this group
is data" goes to a Commander.

**D7. Squads of the native HQ seat stay real** until the owner decides otherwise (question 4).
**Release 0.1 is untouched:** far mode is off unless the server profile turns it on (section 8).

## 2. What the engine and stock Conflict already give

All rows are read in 1.9.0.42 scripts unless marked.

| Need                   | Script and function                                                                                                                                                                                                                                                | Use                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Group without soldiers | `SCR_AIGroup.DespawnMembers()`, `SpawnMembers()`, `RequestSpawn(int slotsWanted = -1, float observerRange = 0)`; `ChimeraAIGroup.IsDormant()`, `GetDormantAliveCount()`, `GetDormantDeadCount()`, `SetDormantCounts()`                                             | The far group itself. `DespawnMembers` counts `GetAgentsCount()` as alive, purges queued spawns, stops a vehicle the group drives (handbrake on, engine off, vehicle stays) and deletes members with `RplComponent.DeleteRplEntity`. A group with zero dormant alive is never restored.             |
| Throttled spawn        | `ChimeraAIWorld.EnqueueSpawnRequest`, `PurgeSpawnRequestsForGroup`, `IsPartialFillEnabled`; `SCR_AIGroup.ExpandOneMember`                                                                                                                                          | One member per dispatch, "2 Hz, capped, with frametime-aware throttling" (comment in `SCR_AIGroup.c`).                                                                                                                                                                                              |
| Budget and priority    | `AIWorld.GetLimitOfActiveAIs`, `SetLimitOfActiveAIs`, `GetCurrentNumOfActiveAIs`, `CanActivateGroup`; `SCR_EAISpawnImportance` LOW 0.50, NORMAL 0.70, HIGH 0.90, CRITICAL 1.00 of the limit; `ChimeraAIGroup.SetImportance`; `ChimeraAIWorld.GetLastTickEvictions` | The cap and who gets room first. `Prefabs/AI/SCR_AIWorld.et` sets `"Active AI limit" 128`: this answers S8's open point on where the limit lives.                                                                                                                                                   |
| Distance lifecycle     | `SCR_AIGroup.SetLifecyclePolicy(policy, spawnDistance, despawnDistance, veryNearBlockDistance)`, `LifecycleTick`; defaults `m_fSpawnDistance 600`, `m_fDespawnDistance 800`, `m_fVeryNearBlockDistance 150`, tick 1 s                                              | We take the distances and the hysteresis band, not the policy (D3).                                                                                                                                                                                                                                 |
| Who is near            | `ObserversSystem.InsertObserverSP/MP`, `RemoveObserverSP/MP`, `HasObserverWithinRangeSq`, `AddFarObserver`; `ChimeraAIGroup.HasObserverInRange`                                                                                                                    | Players are observers already. `StavkaOpposition` adds one per managed squad today.                                                                                                                                                                                                                 |
| Optics                 | `SCR_2DOpticsComponent.UpdateFarObserver` calls `AddFarObserver(observer, owner, eyePos, direction, range, timeSlice)`: "Keeps distant objects along this optic's sight line simulated while the local player is looking through it"                               | Client side. Whether the server's check sees it is spike S4. Server-readable fallbacks: `CharacterControllerComponent.IsWeaponADS()`, `IsGadgetRaisedModeWanted()`.                                                                                                                                 |
| Ambient patrols        | `SCR_AmbientPatrolSystem` (check every 3 s, spawn at view distance x 0.3 clamped to 250 to 1000 m, despawn 200 m further); `SCR_AmbientPatrolSpawnPointComponent.ConfigureGroupLifecycle`                                                                          | The stock user of all of the above and the pattern to copy: it re-anchors the transform, sets importance, sets the policy and `SetEliminateWhenReached(true)`. FIA garrisons are these groups.                                                                                                      |
| Seizing                | `SCR_SeizingComponent.EvaluatePrevailingFaction`, `EvaluateEntityFaction`, `RefreshSeizingTimer`; `SCR_CampaignSeizingComponent`                                                                                                                                   | Counts characters from the tag system inside `m_iRadius`. **An AI at `AIAgent.GetMaxLOD()` is not counted**, and a dormant group has no characters. `ConflictMilitaryBase.et`: radius 50 m, 60 s falling to 5 s at 12 characters, and the campaign multiplies the time by services and radio links. |
| Roads                  | `RoadNetworkManager.GetClosestRoad`, `GetRoadsInAABB`, `GetReachableWaypointInRoad`; `BaseRoad.GetPoints`, `GetWidth`                                                                                                                                              | Routes for data movement. `StavkaHqTruckRoute.c` already builds one this way. There is no scripted path query over the navmesh.                                                                                                                                                                     |
| Saved state            | `SCR_AIGroupSerializer` writes prefab, faction, members, waypoints, `dormantAlive`, `dormantDead`                                                                                                                                                                  | It does not write the transform, the importance or the policy; the patrol component restores all three by hand.                                                                                                                                                                                     |
| Stock base defenders   | `SCR_DefenderSpawnerComponent` (importance HIGH), `SCR_CampaignBuildingProviderComponent` (sets `ProximityDriven`)                                                                                                                                                 | Not used by Stavka's opposition today. They compete for the same budget if a scenario enables them.                                                                                                                                                                                                 |
| HQ seat squads         | `SCR_PlayerControllerGroupComponent` (`SetCreatedByCommander(true)`), `SCR_GroupsManagerComponent` (playable groups CRITICAL), catalogue spawner (NORMAL)                                                                                                          | Stock groups. See D7.                                                                                                                                                                                                                                                                               |

Two things in the addon work against far groups today and change only in far mode.
`StavkaGroups.KeepNativeAIActive` pins every managed agent (`SetPermanentLOD(0)`, `ActivateAI()`),
and its comment says why: it "keeps the 1.8 dormant lifecycle from removing a squad while Commander
owns its movement". `StavkaOpposition` keeps an observer on every squad, and the engine then
creates FIA patrols within 776 m of each one (`PRODUCT.md` section 8). Both must apply to real
groups only. `StavkaGroups.Refresh` already reads `IsDormant()` and `GetDormantAliveCount()`.

Measured limits (S8): the server stops at 128 to 129 AI and `-aiLimit 400` does not raise it. At
that number, without combat, a frame costs 1.0 to 1.1 ms. With one client and up to 89 AI the live
server held 59 to 60 FPS. A script call does raise the limit, and a full load in combat costs far
more than an idle one (section 8, both measured without players).

## 3. How others do it

**General Staff** (Workshop, version 1.0.81 for 1.9.0.42; public page and changelog, saved under
`out/far-groups/sources`). "Up to 150 groups exist as lightweight data that still move, fight and
take ground off-screen. Only groups near players (default 1.2 km) become real AI, capped at 120
soldiers and spawned a few at a time. When players leave, the groups go back to data with their
losses, ammo, fuel and vehicle damage kept." Its changelog is a list of what goes wrong:

- "groups now appear a quarter second apart instead of all at once, so joining a busy server or
  spawning near a battle no longer floods your connection"
- "soldiers are only added or removed out of sight of players (300 m)"
- "off-screen cells slip away from much stronger forces instead of dying in the first minutes"
- squads of one or two men merge into the nearest squad; attacks wait for about twice the known
  enemy (it was 1.5); when the last player leaves, every spawned group goes back to data

**ALiVE** (Arma 3, `ALiVEOS/ALiVE.OS`, `addons/sys_profile`). Each group is a profile.
`fnc_profileSimulator.sqf` moves up to four profiles a frame in a straight line toward the
waypoint, and its own comment notes the line "can cut through a river bank".
`fnc_profileCombatHandler.sqf` starts a fight inside `combatRange` (default 225 m), adds damage by
unit class times elapsed time, spreads it unevenly and removes a unit at damage 1. Spawn radii are
set per type (ground, helicopter, jet), with a limit on active groups and a "smooth spawn" option.

**Complaints** (Steam and forum threads, anecdotal): groups vanish and reappear as a player
crosses the radius; reinforcements appear as if the player triggered them; aircraft outrun the
radius; a pause of seconds at spawn; slowdowns near 900 profiles. For Reforger, Bohemia report
T179917 has custom ambient patrols not spawning because the AI limit was full.

We take: spawns spread over time, none in sight at close range, hysteresis, merging of remnants, a
way for a weak far group to break off. We differ: the engine's own dormant group instead of delete
and recreate, a 600 m ring instead of 1.2 km (section 7), far speed tied to measured real speed.

## 4. The far group

The record, per group, in the addon: group entity, state (`far`, `spawning`, `real`, `leaving`), position,
route, the order as the Commander gave it, posture (holding or exposed), time of the last reason to
be real, time of the last shot, contact ids. Strength is not copied: it is
`GetDormantAliveCount()` while far and the agent count while real.

### 4.1 Movement

- Route: road points from `RoadNetworkManager` as the truck route does, then a straight last leg.
  With no road within 300 m the leg is straight, at 0.7 of road speed (assumed), and a leg whose
  ground samples fall below sea level is refused. ALiVE's river comment is the reason.
- Speed on foot: 3.2 m/s. Measured: two squads on an attack order covered 81 and 82 m in 26 s
  (`host/captures/arma-1.9.0.47-seize`).
- Speed is never higher as data than the engine achieves. Otherwise going dormant is a speed boost
  and the Commander sees squads that march faster when nobody watches.
- Vehicles moved about 500 m in 3 minutes including stalls (`ENGINE_RESEARCH.md`, measured before
  the truck work in PR 105), and `DespawnMembers` leaves the vehicle parked where it stood. Until
  step 5 and a new measurement a mounted group stays real, counted in the budget.
- One pass a second over all far groups. The group entity's transform is written only after 25 m
  of movement, to keep replication quiet (spike S3).

### 4.2 Strength, supplies, wounded

- Losses in data are written with `SetDormantCounts(alive, dead)`. At zero the group is eliminated
  and reported as destroyed, as today.
- Members come back from the prefab: full health, full ammunition (measured, S2). They also come
  back in the prefab's order, so a squad that lost its leader wakes with a leader and without its
  last man. So ammunition, wounds and roles are not carried through a despawn, and we do not pretend
  to track them. Supplies stay where
  Conflict keeps them, at bases.
- A group with an unconscious or bleeding member (`CharacterControllerComponent.IsUnconscious()`,
  the damage manager's `IsBleeding()`) is not despawned until the engine has settled it, at most
  120 s. `DespawnMembers` would otherwise count the man as alive and return him healthy.
- Two far squads of the same side at one base merge when together they fit one squad.

### 4.3 Contact and combat

- First sight between two far groups is drawn from the measured range: 16 to 156 m, median 76 m,
  90th percentile 129 m (20 first sightings in `arma-1.9.0.47-combat`). Contact ends beyond 250 m.
- From first sight each side gets contact reports in today's shape, one per enemy soldier it would
  perceive, so the general and the sergeants react as they do now.
- Fire is the rule of section 6. A holding group takes half the fire of an exposed one.
- A group on an attack order halts while it fights anyone who is not at its target. A group on a
  forced move or a withdrawal keeps moving and leaves contact by distance. This is how a weak far
  group gets away: the Commander's half-strength withdrawal works on data as on soldiers.
- A far group that comes into contact with a real enemy group is spawned. If the budget is full
  it stops 300 m out and neither side takes losses from the other until there is room.

### 4.4 Seizing

The engine cannot count a dormant group (measured: a capture at 27% fell to 0 within 3 s of the squad
going to sleep and began again when it woke), and its timer depends on services and radio links that
change during a match: one squad took Moss Hill in 103 s and two in about 30 s (S15, measured),
where the bare formula gives 35 s and 5 s. So the addon does not imitate it. A far group that
arrives at a base it must seize, with no living enemy far group there, is spawned with importance
HIGH and stays real until ownership changes and the 120 s have passed. Cost: 6 to 12 soldiers for
one to three minutes per capture.

The garrison is the ambient patrol groups within 300 m of the base, the planner's radius for known
defenders. They stay dormant and fight as data through their own dormant counts. Whether a patrol
group exists before an observer has come near is spike S6; if not, the addon keeps the count.

### 4.5 Being seen and heard

- **On foot or slow.** The 600 m ring. The server view distance defaults to 1600 m, so a soldier
  between 600 and 1600 m is drawn if he exists. Hence the next rule.
- **Binoculars and scopes.** A player with optics raised gets a watch cone: 1500 m, 10 degrees to
  each side (assumed). Far groups inside it with clear terrain between are spawned. First choice is
  the engine's far observer (spike S4); the fallback is a cone test in the addon.
- **A driver at 100 km/h.** He covers 600 m in 21.6 s. Five squads need under 5 s, because the
  queue serves the groups side by side (S7), and were complete with him 430 m away. A moving
  player's observer is placed ahead of him by 5 s of travel: 140 m at 100 km/h.
- **Helicopters.** Five squads were complete at 300 m from an observer at 55 m/s. The same lead:
  275 m. Above 300 m over ground the ring
  grows to 1200 m, since nothing hides a squad from above. This is the expensive case.
- **Sound.** A data fight is silent. A player 900 m from it hears nothing where gunfire would have
  carried (range not measured). We accept this for steps 1 to 4 and ask the owner (question 1).
- **Shot at from far away.** A scope shot is covered by the watch cone: the group is real before
  the trigger. Unobserved indirect fire at a far group does nothing until a later step. This is a
  known hole, stated so nobody finds it by surprise.

### 4.6 Spawn and despawn

- **Distances.** In at 600 m, out at 800 m, out only after 120 s with no reason. Model: with no
  band 49 of 152 group spawns an hour were of a group that had left less than two minutes before;
  the band and the 120 s bring that to 11 of 79. The 120 s cost 13 real soldiers on average, so
  they are waived while the budget is over 90% full.
- **Where.** At the record's position, moved to open ground as squads are placed today
  (`SCR_WorldTools.FindEmptyTerrainPosition`, 40 m search). Never inside 150 m of a player on a
  gradual approach (the engine's very-near block). Inside 300 m with a clear line from a player,
  try up to eight spots without one, then wait up to 10 s. General Staff's rule is the same 300 m.
- **Partial strength.** Members arrive one per dispatch. The row reports the group's alive total,
  dormant and live together, so strength never dips. The addon does not do this today: the engine
  drops its dormant count with the first member, and a squad of six was reported as 1, 3, 5, 6 over
  3 s with a false casualty event (measured). The current order is applied again when the last
  member exists.
- **Leaving.** Not while in contact or within 60 s of the last shot, not while a member is
  wounded, not while a player is inside 800 m or watching. A player who follows a group therefore
  never sees it go.
- **Eviction.** The engine may despawn a low-importance group to make room
  (`SCR_AIGroup.DespawnMembersFromC`). The addon must accept `IsDormant()` turning true under it
  and move the record to `far`. Do not count on it: with the limit full, five CRITICAL sleepers got
  no soldier in 40 s while LOW squads stayed (measured, no observer). The addon must make the room.
- **Importance.** Real because a player is within 300 m, or seizing: HIGH. Other real squads:
  NORMAL. FIA patrols keep the stock LOW. Player groups are CRITICAL in stock.

## 5. Consistency

| Concern                      | Rule                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commander sees no difference | Rows keep `id`, `faction`, `template`, `position`, `strength`, `behavior`, `status`. Position comes from the record, strength from the dormant counts, status from order and contact as now. Far speed equals real speed. A spawn takes about 4 s, inside one 5 s tick.                                   |
| Contact ids                  | Today `contact-<entity id>`. An enemy who is data has no entity and gets a new one at each spawn, so the id would break and would reveal the spawn. In far mode every contact id is a salted hash of the enemy group and slot: stable, opaque, the same real or data.                                     |
| Fog of war                   | Ground truth stays in the addon. A far group learns of an enemy only through the drawn sight range. Nothing about real or data state goes to a Commander. The operator reads it in the server log (`[Stavka] Far v1 ...`); an operator-only row field can follow when the war room needs it (question 6). |
| Wire                         | No change to bodies. `resources.max_active_units` already carries the cap. Bodies are decoded closed, so any later key is opt-in through `config_updates`, as `controllable` is.                                                                                                                          |
| Saved state                  | The addon saves nothing today, and a restarted server starts a new epoch. Later (step 6): write the records to the profile every 60 s, and after `SCR_PersistenceSystem.IsLoadInProgress()` clears, restore position, importance and policy by hand as the patrol component does.                         |
| Replication                  | A dormant group replicates counts, not soldiers. Data fights send nothing per soldier. The cost is the spawn burst, which the engine queue spreads.                                                                                                                                                       |
| Both sides commanded         | One referee in the addon, one rule, no side named in it. Section 6 tests exactly this.                                                                                                                                                                                                                    |
| Native HQ seat               | Its squads are stock groups (catalogue spawner, NORMAL, manual policy). They stay real and count in the budget; `StavkaHqSquads` already checks `IsAtAILimit` before recruiting.                                                                                                                          |
| Commander at 40 groups       | Not an addon matter but it gates the cap: prompt size, sergeant rounds of six squads, and the planner's attack ratio all assume about 12 groups today. It needs its own change before the cap goes above 20.                                                                                              |

## 6. Combat rule, calibration, test

**Rule.** Each second, for every pair of opposing far groups in contact, with strengths taken at
the start of the second:

    kills on B by A ~ Poisson( n_A x r x cover(B) x share x 1 s )

`r` = 1/300 kills per soldier-second, `cover(B)` = 0.5 if B is holding and 1 if not, `share` is
B's part of all the enemies A is in contact with. All kills are applied together at the end of the
second. No side, faction or group order appears in the rule.

**Where the constants come from.** Assaults on FIA-held bases cost 17 soldiers for 9 FIA killed
without the strength rules and 18 for 9 with them (S17, measured): two for one. Squads of six fell to three in 24 to 67 s and
to one in 108 to 238 s after the first loss (`arma-1.9.0.47-combat`). Six against four at 150 m scored
one kill in two minutes (`ENGINE_RESEARCH.md` test 11). `cover` 0.5 gives the two for one, and `r`
gives six attackers a loss every 50 s against six defenders. One squad lost five men in 30 s at
close range; the rule has no range term and will not reproduce that. This is a fit to a handful of
fights. Spike S5 replaces it.

**Prototype.** A standalone TypeScript simulation outside Git (`out/far-groups/sim.ts`, output in
`results.txt`): bases joined by roads, two commanded sides under one simple policy (attack at
twice the known defenders, withdraw at half strength, one manpower per base per minute, squads of
six, 20 groups a side), FIA garrisons of 4 to 8, the engine's seizing formula, and players as
observers to count who would be real. Results (model):

| Test                                                           | Runs     | Result                                                                                    |
| -------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------- |
| 6 v 6 meeting engagement, both moving                          | 200 000  | BLUE wins 49.94% (95% interval 49.72 to 50.16)                                            |
| The same with a planted defect: one side fires first each step | 200 000  | 50.95% (50.73 to 51.17). Found.                                                           |
| Matches on random maps, each map played from both ends         | 3000     | BLUE 1169, RED 1181, drawn 650: 49.7% of decided (47.7 to 51.8). The west end wins 50.0%. |
| Matches on mirrored maps                                       | 3000     | BLUE 1064, RED 1092, drawn 844: 49.4% (47.2 to 51.5)                                      |
| Mirrored maps with a planted 10% fire edge for BLUE            | 1500     | 55.2% (52.3 to 58.2). Found.                                                              |
| Step of 1, 5, 15, 30 s                                         | 600 each | Losses a side per hour 70.2, 69.3, 68.8, 69.7. Contact median 124, 125, 135, 120 s.       |

Reading:

- No side bias shows, at a resolution of 0.2 points in a duel and 2 points in a match. Both planted
  defects are found, so these tests can fail.
- Losses are 202 a side in a three-hour match, 68 a side per hour, for up to 20 squads. The
  captured assault has 18 casualties in 391 s for four squads, so the model's war is far quieter
  per squad than a constant assault: most squads are marching or holding.
- Contact between two groups lasts 125 s at the median, 295 s at the 90th percentile. A capture
  takes 35 s from arrival at the median and 25 minutes at the 90th percentile.
- The simple policy rarely ends a war: 5% of matches end with an HQ taken inside three hours, the
  rest are decided on bases held and 22% are drawn. That is the policy, not the rule, and says
  nothing about the real Commander.
- With 16 lone players 91% of all casualties fall in fights the engine would run and 9% in data;
  with players in four places, 72% and 28%. The data rule matters most when few people play.

Assaults on a holding garrison, 5000 runs a cell, fought to the last man:

| Attackers v defenders | Attackers win | Losses, attackers : defenders | Contact to end, median / p90 |
| --------------------- | ------------- | ----------------------------- | ---------------------------- |
| 6 v 3                 | 91.9%         | 1.6 : 2.8                     | 313 / 755 s                  |
| 6 v 6                 | 22.6%         | 5.1 : 2.4                     | 338 / 747 s                  |
| 12 v 6                | 98.1%         | 2.9 : 5.9                     | 343 / 656 s                  |
| 12 v 12               | 14.8%         | 11.0 : 4.6                    | 374 / 751 s                  |
| 18 v 12               | 88.9%         | 7.7 : 11.3                    | 519 / 967 s                  |

Six on six costs the attacker two for one, as measured. Twelve on six wins 98 times in 100, which
is the planner's `ASSAULT_RATIO` of 2 seen from the other side. A 5 s step gives the same table
within one point, and whole matches keep their losses and contact times at steps up to 30 s, so
the rule can run slower than once a second if frame time needs it.

**Calibration (spike S5).** Fight the same cells in the engine with nobody near: 6 v 3, 6 v 6,
12 v 6, 12 v 12, 18 v 12, ten runs each, at one base on Arland and one on Everon. Record time from
first sight to the end, losses on both sides and the time of the first loss. Fit `r` and `cover`.
Accept if every cell's mean losses and median duration are within 25% of the engine's. If not, add
one term at a time (range, then cover by terrain) and fit again.

**Tests in the product.**

- The rule is Enforce Script, which Tear cannot reach, and `AGENTS.md` forbids unit tests and
  test-only paths. So it is checked where the addon is checked already: the native smoke run
  (`StavkaSmoke.c`) gains cases for a despawn and respawn that keeps id and strength, a data loss
  that survives a spawn, a seizure by a squad spawned on arrival, and a seeded 6 v 6 meeting
  engagement repeated until the win share has a tight interval around one half.
- A captured far-mode session becomes a replay fixture, so the Commander and the app meet 40
  groups through the existing replay path. The prototype stays outside Git as a reference.

## 7. Cost

**Frame time.** The far pass is arithmetic: 40 groups, at most 800 distance checks a second, spread
over frames. Next to 1.0 to 1.1 ms a frame for 128 idle AI (S8) it should not show, but Enforce Script
cost is assumed until step 2 measures it.

**Soldier budget** (model; up to 40 commanded groups, 48 groups alive at the median peak with
garrisons; each player is an observer in a place of his own):

| Places with players | Ring in / out      | Real soldiers: mean / p95 / p99 | Time over 128 |
| ------------------- | ------------------ | ------------------------------- | ------------- |
| 4                   | 600 / 800 m        | 60 / 118 / 129                  | 1.0%          |
| 4                   | 600 / 800 m, 120 s | 74 / 125 / 146                  | 4.0%          |
| 4                   | 1200 / 1400 m      | 102 / 157 / 183                 | 22.4%         |
| 16                  | 600 / 800 m        | 109 / 161 / 182                 | 25.6%         |
| 16                  | 600 / 800 m, 120 s | 122 / 174 / 197                 | 40.4%         |
| 16                  | 1200 / 1400 m      | 149 / 207 / 241                 | 73.4%         |
| 32                  | 600 / 800 m        | 130 / 184 / 210                 | 51.1%         |

Reading: players in four places fit under 128. Sixteen players in sixteen places do not: demand is
over the limit a quarter of the time on the smallest ring. A 1.2 km ring is over the limit most of
the time, which rules it out. So the cap must be enforced by priority. When it was, filling
nearest first, the nearest group refused was more than 400 m from every player 87% of the over-limit
time with 16 places and 66% with 32. Far groups alone do not buy 40 groups for any number of
players (question 7). The player model is crude: each player is alone and goes to a base in
contact seven times in ten.

**Spawns** (model). Soldiers spawned per minute: mean 7 to 10, 95th percentile 26 to 34, 99th
percentile 48 to 59, worst minute 120 to 146, when a player reaches a base where many squads wait.
The engine queue passes 120 soldiers a minute, so it is half used at the 99th percentile and a
squad waits up to a minute in the worst one.

**Failure modes.**

| Failure                          | What the player or owner sees                                                              | Guard                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Budget full near players         | A squad that should be at 500 m is not there                                               | Fill nearest first; evict the farthest NORMAL or LOW group; refuse inside 300 m last of all                                        |
| A pile of squads at one base     | 120 soldiers asked for at once when a player arrives                                       | The queue spreads it over a minute; the Commander's staging should not stack 20 squads                                             |
| Spawn in view                    | Soldiers appear in the open                                                                | The 150 m block, the 300 m line-of-sight rule, the 10 s wait                                                                       |
| Engine eviction the addon misses | A row with soldiers that do not exist                                                      | Read `IsDormant()` every refresh                                                                                                   |
| Wrong constants                  | Squads win or lose more as data than as soldiers; players learn to stay away or to rush in | Spike S5, and the same 25% check repeated on every game update                                                                     |
| Silent war                       | No gunfire from a fight 900 m away                                                         | Question 1                                                                                                                         |
| Seizure with nobody near         | Capture stalls because the squad was not spawned in time                                   | Seizing is a reason with importance HIGH; alarm in the log after 5 minutes at a base without capture, the planner's own stall rule |
| Game update changes dormancy     | Far mode breaks                                                                            | The mode is a profile switch; off is today's behaviour                                                                             |

## 8. Build plan

### Spikes, in the game, before any step

They need the game host. S2 and S7 went first: they are the two that can stop the plan. Their
results are below the table.

|     | Run                                                                                                   | Measure                                                                        | If it fails                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | `SetLimitOfActiveAIs` at 160 and 200, and 128 as it is, each with two clients and a fight             | Frame time, server FPS (that the limit moves is now measured, without clients) | Nothing stops. The plan assumes 128; if 128 in combat already costs too much, the budget of section 7 shrinks to what this allows.             |
| S2  | Spawn a squad, `DespawnMembers()`, `SetDormantCounts(3, 3)`, move the entity 500 m, `RequestSpawn()`  | Three members, at the new place, same group id, time to complete               | **Stops D1.** Fall back to delete and recreate as General Staff does, with ids kept in the record. If that also loses identity, stop the plan. |
| S3  | 40 dormant groups, transforms written every 25 m of travel                                            | Server frame time and bandwidth per client                                     | Write transforms only at spawn                                                                                                                 |
| S4  | A client looks through binoculars at a dormant patrol 1000 m away on a dedicated server               | Whether it spawns                                                              | Use the cone test in the addon                                                                                                                 |
| S5  | The calibration fights of section 6                                                                   | Losses, durations                                                              | Add terms; if no fit within 25%, far fights are too unfair to ship: **stop at step 2**                                                         |
| S6  | A squad spawned on arrival at a base with no player within 2 km; a patrol point nobody has approached | Capture completes; whether the patrol group exists dormant                     | Keep garrison counts in the addon                                                                                                              |
| S7  | `RequestSpawn` for 1, 3 and 5 squads at once with two clients 400 m away                              | Time to last member, worst frame, client bandwidth                             | **Stops the plan** above 10 s a squad or with frames over 50 ms; else set the lead time from it                                                |

### Results of S2 and S7, 2026-12-23

Game 1.9.0.42, build 26634883, Everon, throwaway servers on one cloud machine (4 virtual CPUs, 8 GB)
at a 60 FPS cap. No client was connected. A "player" here is an observer the script places
(`ObserversSystem.InsertObserverSP`), so what a real client sees and receives is not measured.

**S2 passes.** Times are from `RequestSpawn` to the last soldier.

| Round trip                                        | Runs | Soldiers back | Off the place | Last soldier | Group entity, network id, prefab, callsign, waypoint |
| ------------------------------------------------- | ---- | ------------- | ------------- | ------------ | ---------------------------------------------------- |
| As written: 6 to (3, 3), moved 500 m              | 5    | 3             | 0 to 8 m      | 1.3 to 1.8 s | All kept                                             |
| 4 of 4, not moved                                 | 4    | 4             | 10 to 15 m    | 1.7 s        | All kept                                             |
| 4 to (3, 1), moved 500 m, members pinned at LOD 0 | 4    | 3             | 0 to 8 m      | 1.7 s        | All kept                                             |
| Leader killed first, 3 of 4, not moved            | 2    | 3             | 1 to 9 m      | 1.2 s        | All kept; a new leader stands in the group           |
| Fallback: delete, create again with 3             | 3    | 3             | 0 to 8 m      | 1.2 to 1.7 s | Only the prefab; the waypoint must be given again    |

- Woken squads took up the old waypoint by themselves and walked 50 to 92 m in the next 30 s (14 of 14;
  in one more run the test put the waypoint at the edge of the map).
- Not kept: a machine gunner at 50% health came back at 100%, and a grenadier stripped to 3 magazines
  and grenades had 25 again.
- The soldiers are gone in the same frame and the active count follows within a second.
- The fallback works but costs every id, so there is no reason to use it.

**S7 is on the edge.** Squads of six at a new place, observer 400 m away, four runs a cell (in the
first run of one squad the test put the observer 12 km away). The 90 extra soldiers of the full world
stood far off with their AI at rest, as shown below.

| Squads at once | Last soldier, empty world | Worst frame | Last soldier, full world | Worst frame |
| -------------- | ------------------------- | ----------- | ------------------------ | ----------- |
| 1              | 3.4 to 4.1 s              | 24 to 40 ms | 2.6 to 3.6 s             | 30 to 42 ms |
| 3              | 3.7 to 4.2 s              | 37 to 49 ms | 3.6 to 4.2 s             | 40 to 44 ms |
| 5              | 4.1 to 4.7 s              | 45 to 55 ms | 4.2 to 4.6 s             | 65 to 87 ms |

- Time is far below the 10 s. Five squads broke the 50 ms rule: one frame in two of four runs in the
  empty world, four to six frames in every run in the full one. Three at once never did. Server FPS
  had a median of 60.0 and a lowest five-second mean of 57.4 and 53.8. So: wake at most three squads
  at once.
- The engine queue is the right tool. A whole squad per dispatch (`SetPartialFillEnabled(false)`)
  took 1.1 to 2.6 s for five squads with frames of 109 to 224 ms. `SpawnMembers()` left squads empty
  for a minute in 11 of 14 runs with three or five squads.
- Client bandwidth is **open**. It needs two real clients.

**What the plan relied on and nobody had measured**

| Question                                     | Answer                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does the AI limit go down?                   | Yes, and waiting groups take the room at once: 128 fell to 106 a second after 30 soldiers slept and was 130 again 24 s later. The sleepers then could not wake.                                                                                                                                                                                                      |
| Does a sleeping squad count for a base?      | No. The capture timer went from 27% to 0 within 3 s. After waking it began again, and the base fell 46 s later. Whether an enemy takes a base held only by sleepers is open: four soldiers 25 m from it did not in 90 s, and the run does not show why.                                                                                                              |
| Does a squad pop into view?                  | With the 600 m ring, one and five squads were complete with a walker at 587 and 530 m, a car at 472 and 430 m, and a helicopter at 351 and 298 m. A standing man has a clear line to another in 9% of random pairs at 600 m, 14% at 400 m and 18% at 300 m. So sometimes yes. `RequestSpawn` has no near-player block; that is only in the engine's distance policy. |
| Stavka's direct squads (`StavkaGroups`)      | Strength stays right while asleep. The place in the row stays the old one until the squad wakes. On waking strength reads 1, 3, 5, 6 over 3 s, with one false casualty event.                                                                                                                                                                                        |
| Stavka's HQ squads (`StavkaHqSquads`)        | A sleeping squad is booked as lost within a second and a new one is bought for 300 supplies. Awake again it is idle within 2 s and free for an order; one got its old task back.                                                                                                                                                                                     |
| The game's HQ Commander task                 | It stays open. The squad only loses its place on it.                                                                                                                                                                                                                                                                                                                 |
| Do the importance shares (50, 70, 90%) hold? | Not for `RequestSpawn`: NORMAL squads filled all 128, and LOW patrols appeared with 64 active.                                                                                                                                                                                                                                                                       |

**The engine rests far soldiers already.** Six squads with a move order, the observer at one distance
for 20 s at a time:

| Observer                 | Four plain squads                      | Two squads pinned at LOD 0 | Counted against the limit |
| ------------------------ | -------------------------------------- | -------------------------- | ------------------------- |
| None on the server       | Walk 67 to 75 m                        | Walk                       | 24 of 24                  |
| 5000, 3000, 2000, 1500 m | **Stand still, AI off, LOD 10**        | Walk                       | 8 of 24                   |
| 1000 m                   | One stands, the three nearer ones walk | Walk                       | 20 of 24                  |
| 700, 400 m               | Walk                                   | Walk                       | 24 of 24                  |

`StavkaGroups` pins the direct squads. Nothing pinned the HQ seat's then. With the seat's own code,
four squads on the march stopped (0 m in 30 s) when the only observer was 4 km away, and walked again
with it at 400 m. None of the three live matches of 2026-12-23 had a player, so none could show this.
`StavkaHqSquads.StayAwake` pins them since.

A soldier at rest is not safe either: when a side captures a base, the game deletes every resting
soldier in its area (`SCR_SeizingComponent.IsDisabledAI`; measured, 0 of 4 left). A plan that lets
squads rest must keep them out of base areas, or despawn them itself.

**The limit can be raised.** `SetLimitOfActiveAIs(200)` gave 202 active soldiers. Standing and walking:
56 to 60 FPS. In a fight kept going everywhere at once: 45 to 60 FPS with 128, 23 to 45 with 200.
A player would feel the second.

### Steps

Each step is behind the profile switch, ends in a match that can be played, and is proven by a
native smoke run and a captured session.

1. **Sleep when nobody is near.** Squads with a hold or defend order and no reason to be real go
   dormant; any new order or reason wakes them. They do not move or fight as data. The pin and the
   squad's observer apply to real squads only. Proves the round trip, the rows and the budget.
   Group cap can rise to about 20, today's ceiling.
2. **Move as data.** Far groups follow routes. Measure the far pass. Cap about 30.
3. **Fight and seize.** The rule of section 6, contacts with stable ids, garrisons, spawn on
   arrival for seizures, merging. Needs S5. Cap 40.
4. **Being seen.** Watch cones, lead observers, covered spawn spots, eviction order.
5. **Vehicles and the HQ seat**, if the owner wants the seat's squads included.
6. **Saved state**, if matches are to outlive a restart.

The Commander's change for more than 20 groups runs beside steps 2 and 3.

### Must not change for release 0.1

Far mode off by default, and with it off no code path differs. Protocol v1 bodies, statuses and
the meaning of every existing field. The default cap of 12 and the ceiling of 20. The pin and the
per-squad observer for every squad. The rule that "the bridge never changes their owner". The
engine's AI limit.

## 9. Alternatives

- **Simulate in the Commander.** Rejected in D2.
- **A separate data model, groups deleted and recreated.** General Staff and ALiVE do this. It
  loses the entity, and with it group ids, engine persistence and the engine's own budget and
  queue. Kept as the fallback of spike S2.
- **Seize as data and set the owner from the addon.** Cheaper by a few soldiers. It breaks the
  ownership rule and guesses a timer the engine computes from live state.
- **Raise the AI limit and skip all this.** One call does it (section 8). It is the first thing to try
  if a match with players ever meets the limit, at about 160 and after S1 with real clients: 200
  soldiers all fighting pulled the server down to 23 FPS. Fifty groups are 300 soldiers before
  garrisons, so it does not replace this plan for that goal.
- **Leave far soldiers to the engine.** Do not pin a direct squad that holds ground with no player
  within 1 km. It stops counting against the limit and keeps its soldiers, wounds and ammunition,
  with no record to keep. It cannot march, fight or hold a base's timer that way, as a dormant group
  cannot. Better than step 1 as written.

## 10. Open questions for the owner

1. **Silent far fights.** Accept that a fight beyond 800 m makes no sound? _Recommend yes for
   steps 1 to 4. Then try an "earshot" reason at 1200 m with LOW importance, first to be evicted._
2. **Budget full.** Refuse the farthest spawn or evict another group? _Recommend evict the farthest
   NORMAL or LOW group and never refuse inside 300 m._
3. **The 128 limit.** Raise it if S1 shows room? _Recommend only when a match with players has met
   it, and only after S1 with players and combat. The design must hold at 128._
4. **HQ seat squads.** They belong to the stock game. Make them far groups too? _Recommend no
   until step 5. Until then they are real and counted._
5. **Restart.** Should a match survive a server restart? _Recommend deciding at step 6. Today it
   does not, with or without far groups._
6. **Operator view.** Should the war room show which groups are real? _Recommend the log first,
   then an operator-only field that the model never receives._
7. **Supported load.** The model fits players in four places under 128 and not sixteen lone
   players. What is the target? _Recommend promising 16 players in up to four places for the first
   far-mode release, and measuring real sessions before promising more._
8. **Speed.** Far speed equals measured real speed even where real AI is slow, as in vehicles?
   _Recommend yes. Fix the real driving, and far groups follow._

Evidence, outside Git on the machine that wrote this: `out/far-groups/` (prototype, results,
capture figures, public sources), `out/game-1.9.0.42/` (the game scripts quoted above) and
`out/far-lab/` (the spikes' code and every run of 2026-12-23).
