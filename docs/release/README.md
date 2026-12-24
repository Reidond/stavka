# Release 0.1: checklist

State on 2026-12-23, game 1.9.0.42, repository at `9aeedad` plus the change that
last edited this file. Release 0.1 is milestone M4 in
[PRODUCT.md](../../PRODUCT.md) section 11.

**`mods/Stavka` is not published yet.** The first upload to the Workshop is the step that
unblocks most of the rest, and only the owner can do it.

## Can I run Stavka on my own server?

**Not with this release.** 0.1 is one server, run by the author. If you host a
server and add the Stavka addon, you get normal Conflict and nothing else:

- The commander is a web service, not part of the addon. The addon talks to one
  address, `https://stavka.sands.red`, and the address is not a setting
  (`PINNED_ORIGIN` in `mods/Stavka/scripts/Game/Stavka/StavkaConfig.c`).
- That service lets in one game server, by credentials in that server's own
  profile. They are not given out.
- Without that profile (`stavka.json`) the addon starts nothing, and says so once
  in the server log: `[Stavka] Off: no profile …`. With a profile of your own
  making it stops at the first request, and the log names the keys the service
  refused. Every player still has to download it, so there is no reason to add
  it.

The source is public under GPLv3, so you can build your own. Nobody has done it
and there is no guide. You would need at least:

| What                                                                    | Where the author's own values are                                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Your own copy of the addon, with your address and a new project GUID    | `StavkaConfig.c`, `mods/Stavka/addon.gproj`                                                                                                 |
| A Cloudflare account with Access, and the three services deployed there | `wrangler.jsonc` in `apps/stavka`, `services/commander` and `services/inference`; [app settings](../../apps/stavka/README.md#configuration) |
| Your own keys for the AI models. You pay for every decision             | [services/inference](../../services/inference/README.md)                                                                                    |
| A Linux game host with Podman                                           | [host/README.md](../../host/README.md)                                                                                                      |

Support for other operators is planned for after 0.1 (PRODUCT.md, section 11).
**The rest of this directory is for the author's server.**

## Done

| What                                                                                                                                                | Where                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Test code and development files are out of the playable addon                                                                                       | [workshop.md](workshop.md), "What ships"                           |
| `pnpm mod:pack` packs the addon with Workbench in a container on the game host, and the pack loads. The newest pack is `f48a2eb`, without test code | [host/README.md](../../host/README.md), "Packing for the Workshop" |
| A stock `-config` server with BattlEye registers, and one real client joins it                                                                      | [server.md](server.md), "What is proven"                           |
| The next match in the same server process gets a commander (#173). Shown on a test server, not with a player or the deployed services               | [server.md](server.md), "After a match"                            |
| The Host page reaches the game host with no public hostname (question S13)                                                                          | [server.md](server.md), "Question S13"                             |
| Workshop rules, terms and publishing steps, with sources                                                                                            | [workshop.md](workshop.md)                                         |

## Prepared

| What                                                         | Where                                                                            |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Public server configuration, no secrets                      | [server-config.example.json](server-config.example.json), [server.md](server.md) |
| Test plan with commands and pass conditions                  | [test-plan.md](test-plan.md)                                                     |
| Workshop page text, ready for 0.1.0. Numbers follow in 0.1.1 | [workshop-page.md](workshop-page.md)                                             |
| Player guide and operator guide                              | [guides.md](guides.md)                                                           |

## Next, without the owner

Operator commands, run in a checkout on the game host, or on a machine that
reaches it ([host/README.md](../../host/README.md), "Where the commands run"). A
checkout is a clone in which `pnpm install --frozen-lockfile` has run
([README.md](../../README.md), "Check a change").

1. `host/bin/agent-update`. The agent on the host is 0.5.0 (`6c9e3fc`), from
   before #273.
2. `pnpm mod:check`, then `pnpm mod:deploy`. The live server runs the addon of
   `6c9e3fc` (23 December). Its configuration does not change
   ([server.md](server.md), "The live server and the next deploy").
3. Pack the release commit with `pnpm mod:pack` and run the packed checks
   ([host/README.md](../../host/README.md), "Packing for the Workshop"). The game
   client's container must be running with Steam signed in, so this cannot run in
   CI.

## Needs the owner

In this order. 1 to 4 need no preparation.

1. **Choose the scenario:** Arland with direct squads, or HQ Commander Everon.
   These documents and the page text assume Arland, which the live server plays
   today. [server.md](server.md), "Which scenario", compares them and lists what
   changes.
2. **Choose the Workshop licence.** The repository's GPLv3 does not meet the
   Workshop terms. Recommended: APL-SA. It cannot be taken back.
   [workshop.md](workshop.md), "Licence".
3. **Relabel or remove `StavkaTest`.** It is public on the Workshop with a
   description of the old design. [workshop.md](workshop.md), "Before the upload".
4. **Pick a preview image and at least one screenshot.** JPG or PNG, 2 MB at
   most each. Keep them outside the addon folder and outside Git.
5. **Publish 0.1.0 as Unlisted** from Workbench, with your Bohemia Account.
   [workshop.md](workshop.md), "First upload", step by step.
6. **Set the two passwords** in `~/stavka/server/config/server.json` on the host.
   [server.md](server.md), "Install it", step 2.
7. **Forward UDP 2001 and UDP 17777** on the router to the game host.
   [server.md](server.md), "Install it", step 3. An agent can do the rest of that
   section, but for its step 7.
8. **Sign in for the operator commands:**
   `cloudflared access login https://stavka.sands.red`. Needed again whenever
   `pnpm stavka whoami` says so. Every AI grant needs it.
9. **Join from another internet connection**, for example a phone hotspot.
   [test-plan.md](test-plan.md), test B.
10. **Bring at least three friends** for one evening, each with their own copy of
    the game. [test-plan.md](test-plan.md), tests C, D and G. Ask them before you
    keep logs: the logs hold their names and IDs.
11. **Publish 0.1.1** with the measured numbers on the page, and choose Public or
    stay Unlisted. Every change to the page needs a new version. Before Public,
    consider the one question to Bohemia at the end of [workshop.md](workshop.md).

## Blocked

| What                                                | By                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------ |
| Any test of Stavka with BattlEye                    | Step 5. A `-config` server refuses an addon that is not on the Workshop        |
| Several clients at once                             | Steps 5 to 10. The host has one game client and one Steam account              |
| The numbers on the Workshop page                    | Tests C, F and G                                                               |
| Installing or updating the addon from the Host page | A small host agent change. [server.md](server.md), "What the host agent needs" |

## Things that can spoil a public match

- **A crashed server is started again at once, five times.** Every player is dropped
  and a new mission begins, which a grant for one mission does not cover. The server
  then runs, so only the Host page, `pnpm stavka host status` and, for 15 minutes,
  the alarm say that it happened. The sixth crash since the last start by hand leaves
  it down ([host/README.md](../../host/README.md), "The game server"). The public unit
  keeps this rule, `--restart=on-failure:5`, and the end of a match is no restart
  ([server.md](server.md), "After a match").
- **The server's memory grows with every match**, by about 0.5 GB a day on Everon if
  it plays all day. Restart it from the Host page every few days, when nobody is playing
  ([server.md](server.md), "Restart the server every few days").
- **A restart can resume a saved match.** The stock `-config` server saved its
  world when it stopped, and by default the next start loads that save. The bridge
  has never met a resumed world. The proposed configuration turns saving off. Not
  tried with Stavka.
- **An AI grant covers one match unless you choose otherwise.** With **Later missions
  too** in the dialog (`--later-missions` in the CLI) it goes on after a match end or a
  restart, until its time or its one budget runs out. Then the owner has to grant AI
  again, or the model does not command.
- **A host that goes to sleep takes the match with it.** A desktop suspends by itself
  when nobody touches it, and every container stands still until it wakes. This host
  did so twice on 2026-12-18. Turn it off before the first evening:
  [host/README.md](../../host/README.md), "The host stays awake".
- **A game update on Steam locks players out.** The server stays on its build, the
  players' clients update, and nobody is told. Ask Steam before each evening with
  `podman run --rm localhost/stavka/reforger-server:latest public`; what to do when
  it says `moved` is in [host/README.md](../../host/README.md), "Which build".
- **The host's disk is shared with everything else the machine does.** With none
  left the server cannot be stopped, restarted or installed through the agent, and
  does not start. `df -h ~` before an evening.
- **On HQ Commander Everon the game's own AI acts from 5 minutes after the start of
  a match** until a grant comes. A later grant takes the seat within half a minute.
