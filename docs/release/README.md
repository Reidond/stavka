# Release 0.1: checklist

State on 2026-12-22, game 1.9.0.42, repository at `248d24d`. Release 0.1 is
milestone M4 in [PRODUCT.md](../../PRODUCT.md) section 11.

**Nothing is published yet.** The first upload to the Workshop is the step that
unblocks most of the rest, and only the owner can do it.

## Done

| What                                                                               | Where                                                              |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| The addon packs with Workbench in a container on the game host, and the pack loads | [host/README.md](../../host/README.md), "Packing for the Workshop" |
| A stock `-config` server with BattlEye registers, and one real client joins it     | [server.md](server.md), "What is proven"                           |
| The Host page reaches the game host with no public hostname (question S13)         | [server.md](server.md), "Question S13"                             |
| Workshop rules, terms and publishing steps, with sources                           | [workshop.md](workshop.md)                                         |

## Prepared

| What                                                       | Where                                                                            |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Public server configuration, no secrets                    | [server-config.example.json](server-config.example.json), [server.md](server.md) |
| Test plan with commands and pass conditions                | [test-plan.md](test-plan.md)                                                     |
| Workshop page text, with gaps for numbers not measured yet | [workshop-page.md](workshop-page.md)                                             |
| Player guide and operator guide                            | [guides.md](guides.md)                                                           |

## Needs the owner

In this order.

1. **Choose the scenario.** Arland with direct squads is what the live server
   plays today and what these documents assume. The other choice is HQ Commander
   Everon. [server.md](server.md), "Which scenario", lists what changes.
2. **Choose the Workshop licence.** The repository's GPLv3 does not meet the
   Workshop terms. Recommended: APL-SA. [workshop.md](workshop.md), "Licence".
3. **Relabel or remove `StavkaTest`.** It is public on the Workshop with a
   description of the old design. [workshop.md](workshop.md), "Before the upload".
4. **Pick a preview image and at least one screenshot.** JPG or PNG, 2 MB at
   most each.
5. **Publish 0.1.0 as Unlisted** from Workbench. [workshop.md](workshop.md),
   "First upload", step by step.
6. **Put the server configuration on the host** with a join password and an admin
   password, and forward UDP 2001 and 17777 on the router.
   [server.md](server.md), "Install it".
7. **Bring at least three friends** for one evening. [test-plan.md](test-plan.md),
   tests C to G.
8. **Fill in the measured numbers and publish 0.1.1.** Every change to the page
   needs a new version. Choose Public or stay Unlisted.

## Blocked

| What                                                | By                                                                                 |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Any test of Stavka with BattlEye                    | Step 5. A `-config` server refuses an addon that is not on the Workshop            |
| Several clients at once                             | Steps 5 to 7. The host has one game client and one Steam account                   |
| The numbers on the Workshop page                    | Tests C, F and G                                                                   |
| Installing or updating the addon from the Host page | A small host agent change. [server.md](server.md), "What the host agent needs"     |
| Packing the release                                 | `mods/acceptance-addon`, which moves the test code out of the addon, is not merged |

## Two things that would break the public server

Both were found by reading the game's scripts, our code and old logs. Neither has
been tried with Stavka on a server.

- **The second match has no commander.** 75 seconds after a Conflict match ends,
  the game reloads the world in the same process. The epoch stays the same, and
  an ended mission stays ended for its epoch. The proposed unit ends the process
  instead, so each match gets a new epoch.
- **A restart can resume a saved match.** The stock `-config` server saved its
  world when it stopped, and by default the next start loads that save. The bridge
  has never met a resumed world. The proposed configuration turns saving off.

A third is by design: **an AI grant covers one match.** After every match the
owner has to grant AI again, or the model does not command.
