# Game host

Everything Stavka runs on the game host (`silverblue`) runs in a container
built from a Dockerfile here. Nothing is installed on the host itself; state
lives under `~/stavka` and in rootless Podman storage.

| Path | What it is |
|---|---|
| `reforger/Dockerfile` | The `reforger-server` image: Debian, SteamCMD, uv with a managed Python for the helpers. No game files and no credentials. Labelled `stavka.game-version` from `game.lock` |
| `reforger/entrypoint.sh` | `install`, `version`, `server`, `check`, `report`, `capture-selftest` |
| `reforger/check.sh` | The check itself, inside the container: start the server, watch its log, build the result. Used by `mod-check` and by the host agent |
| `reforger/report.py` | Builds the one result document from a run directory |
| `reforger/run-check.sh` | Host side of `mod-check`: lock, run directory, throwaway container, outer deadline, teardown |
| `reforger/capture.py` | Check-only capture endpoint and scripted commander |
| `reforger/game.lock` | The pinned Steam build and game version |
| `reforger/reforger-server.container` | Quadlet unit for the long-running server |
| `reforger/profile.example/` | Credential-free template of the server profile |
| `agent/` | The host agent: control API and CLI for the containers above (`agent/README.md`) |
| `cloudflared/` | The Cloudflare Tunnel connector (`cloudflared/README.md`) |
| `bin/host-setup` | Explicit operator action: build the image, create the volume, install or update the game, install the server unit |
| `bin/mod-check` | The check loop, run from a developer machine |
| `captures/arma-<version>/` | Request bodies posted by the real addon on the Game Master world, byte for byte, with `index.json` |
| `captures/arma-<version>-conflict/` | The same scripted run on the Conflict world: every tick carries the campaign's bases as objectives |

One image, one tag, one volume: `localhost/stavka/reforger-server:latest` and
`stavka-reforger-server`. Checks, the server unit and the host agent
(`STAVKA_REFORGER_IMAGE`, `STAVKA_GAME_VOLUME` in its unit) all name these.

## Setup

```bash
host/bin/host-setup --install-game   # image, volume, game (anonymous SteamCMD, about 12 GB)
host/bin/host-setup --server         # image, volume, the reforger-server unit
```

Copy the printed build id into `reforger/game.lock` when updating the game on
purpose, then run `host-setup` again: the image carries the lock and the
version label, and a check is `blocked` (`game_version_mismatch`) when the
volume holds another build. Checks mount the volume read-only and never
contact Steam. The host agent and the tunnel connector are installed as their
own READMEs describe.

## Two ways to run a check

Both end in the image's `check <compile|smoke|capture|stats>` command, so
there is one implementation of the run and one result document.

| | `host/bin/mod-check` (`pnpm mod:check`) | The host agent (`host-agent check`, `POST /v1/checks`) |
|---|---|---|
| Runs from | A developer machine, over SSH | The agent's container, or the app through the tunnel |
| Sources | Synced from `mods/Stavka` to `~/stavka/agent/sources` first | `~/stavka/agent/sources` as synced last, or a named build |
| Scenarios | `smoke`, `compile`, `capture`, `stats` | `compile`, `smoke` |
| Container | `reforger-test` | `reforger-test-<run_id>` |
| Lock | `~/stavka/lock` | The agent's `check` lock |
| Result | The full document on stdout and in `~/stavka/runs/<run-id>/result.json` | The contract's fields from `check-result`; the full document in `~/stavka/agent/agent/results/<run_id>/result.json` |

The two locks are separate, so one check of each kind can run at the same
time; they use different containers and directories and neither has network.

## mod-check

```bash
host/bin/mod-check
```

Prints exactly one JSON document. Exit code 0 `passed`, 1 `failed`,
2 `blocked`, 3 `timeout`.

| Option | Meaning |
|---|---|
| `--scenario smoke` | Default. Compile, load the Conflict world, run `StavkaSmoke` on the server. No network |
| `--scenario compile` | Stop as soon as the scripts compile. No network |
| `--scenario capture` | Run the unmodified bridge against the loopback capture endpoint and keep every request body |
| `--scenario stats --groups N --duration S` | Spawn N squads through the bridge and report the server's own `-logStats` figures |
| `--timeout S` | Hard deadline, default 240 |
| `--fail` | Make the smoke runner fail on purpose, to test the failure path |
| `--host ALIAS` | SSH alias, default `silverblue` (or `STAVKA_HOST`) |

What a run does: rsync `mods/Stavka` to `~/stavka/agent/sources`, take the
host-wide lock `~/stavka/lock`, copy the sources into a fresh
`~/stavka/runs/<run-id>`, start the container `reforger-test` with
`check <scenario>`, wait for it, remove it whatever happened, and print the
document it built. The newest 20 run directories are kept.

The document's top level carries the host agent's result fields (`status`,
`message`, `source_hash`, `game_version`, `diagnostics`, `assertions`,
`timings`) next to the detail (`reason`, `game`, `timings_ms`, `compile`,
`smoke`, `server`, `capture`, `load`, `artifacts`).

`blocked` reasons: `host_unreachable`, `sync_failed`, `lock_held`,
`image_missing`, `game_not_installed`, `game_version_mismatch`,
`sources_missing`, `sync_mismatch`, `container_start_failed`, `check_hung`,
`report_failed`, `remote_failed`.

### How a check stays away from the real backend

- `smoke` and `compile` run with `--network none` and `-noBackend`. The engine
  then has no REST API at all, and smoke mode never creates the bridge.
- `capture` and `stats` need the engine REST API, which exists only when
  Bohemia's backend is reachable, so they have outbound network and no
  published port. Inside that container `stavka.sands.red` is pinned to
  127.0.0.1 in `/etc/hosts`, the entrypoint refuses to start the server unless
  the name resolves to loopback only, and the capture endpoint presents a
  certificate generated for that container. The profile holds placeholder
  values, never credentials. The addon and its origin pin are unchanged.

## The game server

`reforger/reforger-server.container` defines the long-running container
`reforger-server`: the game volume read-only, the installed addon build from
`~/stavka/agent/addons` (the agent's `install` puts it in `Stavka` there), the
profile from `~/stavka/server/profile`, outbound network, no published port.

The host agent starts, stops and restarts that container through the Podman
API and never creates it, so the unit is not a stock quadlet service. It is a
oneshot that defines the container, at `host-setup --server` and at every
boot, and leaves the rest to Podman: the container is kept when it stops, and
Podman restarts it after a crash (`--restart=on-failure:5`). A stop through
the agent is not a failure and stays stopped until the next start or boot.

| Action | Effect |
|---|---|
| `host-agent start`, `stop`, `restart`, `install <build>` | The normal way; `pnpm mod:deploy` uses `install` |
| `systemctl --user stop reforger-server` | Removes the container; the agent reports `missing` |
| `systemctl --user restart reforger-server` | Defines it again from the unit, as a boot does. Needed after rebuilding the image or editing the unit |

### The world

The server plays Conflict on Arland: `-server
{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent`, the addon's child of the
base game's `worlds/MP/CTI_Campaign_Arland.ent`. The game mode is
`SCR_GameModeCampaign`, so the campaign's eight bases exist with owners from
the first second and the bridge reports them as objectives (`base-HQWest`,
`base-MossHill`, …; the headquarters of the commander's side is `friendly`).
Checks run on the same world. A build from before that world existed is
checked on `Worlds/StavkaGM_Arland.ent`, where there are no bases.

### The mission epoch

Every game process gets its own `mission_epoch`. The image's `server` command
takes the clock in seconds, keeps it above the last value it gave out
(`~/stavka/server/profile/stavka-epoch`, a number and nothing else), and
passes it to the game as `-stavkaEpoch <n>`; the addon uses it in place of the
profile's `mission_epoch`. A restart, by the agent, by Podman after a crash or
at boot, is therefore a new epoch for the Commander, which starts from tick 0
again. Without it the second process repeats tick 0 in the old epoch, the
Commander answers 409 `TICK_REPLAYED` and the addon stops its bridge. The
profile file is never read or rewritten for this. A check's capture scenario
is not stamped, so its bodies keep `mission_epoch` 1.

The server's log names the epoch and every order and receipt:

```text
reforger: mission epoch 1796926494 for this game process
[Stavka] Mission epoch 1796926494.
[Stavka] Commander connected.
[Stavka] Order c1796926494-6: spawn_group.
[Stavka] Receipt c1796926494-6: accepted (g-c1796926494-6).
[Stavka] Receipt c1796926494-6: completed (g-c1796926494-6).
```

### Credentials

The server does not start without credentials. Until
`~/stavka/server/profile/profile/stavka.json` exists with a non-empty
`api_key`, `access_client_id` and `access_client_secret`, the `server` command
prints why and exits 0, and the container is `stopped`. Only two starts skip
that test, because they cannot reach a backend: `-noBackend`, and the
check-only capture mode.

## What is left for the operator

1. **The game profile.** Follow `reforger/profile.example/README.md`: create
   `~/stavka/server/profile/profile/stavka.json` on the host with the session,
   the game's machine bearer and the Access service token for
   `stavka.sands.red`. Then `pnpm mod:deploy`, or
   `ssh silverblue podman exec stavka-host-agent host-agent start`. The
   credentials stay on the host; nothing here reads them back. The profile's
   `mission_epoch` is only what a server started without the image would use;
   leave it at 1.
2. **Game ports.** The unit publishes none. To let players in, add
   `PublishPort=2001:2001/udp` (game) and, if wanted, `PublishPort=17777:17777/udp`
   (Steam query) to the unit, open the same ports in the host firewall and on
   the router, and `systemctl --user restart reforger-server`. Rootless
   published UDP ports are untested on this host (`PRODUCT.md` S14), and a
   server started with `-server <world>` has no server config, so its name,
   password and visibility in the server browser are untested too.
3. **Steam sign-in for the Tools.** Workbench (Steam app 1874910) cannot be
   downloaded anonymously. Packing the addon for the Workshop needs one Steam
   sign-in with Steam Guard inside a container (`PRODUCT.md` S1). Nothing in
   the check loop or the loose-file server depends on it.
4. **Tailscale SSH policy.** `mod-check` and the `pnpm mod:*` tasks use SSH in
   batch mode; if the policy asks for a browser check they report `blocked`
   (`host_unreachable`) or fail rather than wait.

## Findings on game 1.9.0.47

- A loose addon loads with `-addonsDir <parent> -addons <guid>`; its script
  directory must be `scripts/` in lower case.
- `-config` cannot be combined with `-addons`. Use `-server <world.ent>`.
- `-server` takes a Conflict world with a loose addon loaded, no mission
  header and no `-config`: both the base game's
  `{DC924A8DDECC73AD}worlds/MP/CTI_Campaign_Arland.ent` and a loose sub-scene
  of it load in about 7 s and run `SCR_GameModeCampaign` with no player
  connected. Headquarters are assigned at once (`HQWest` to USSR, `HQEast` to
  US in every run so far); the other six bases have an owner that is not the
  commander's side, so the bridge reports them as `enemy`.
- `WidgetManager.Translate` works on the headless server, so a base's
  `#AR-…` name key becomes "Moss Hill". `GetCallsignDisplayName()` is empty
  there.
- `string.ToInt()` raises a VM exception ("Wrong parameter value") on text it
  cannot convert, and the script goes on. The addon parses digits itself.
- A squad the bridge spawns far from every player stays alive and active:
  with no player connected the server shows `AIChar` rising by six per spawn.
- With `-profile /profile`, logs are in `/profile/logs/logs_<time>/` and
  `$profile:` is `/profile/profile/`.
- Offline without `-noBackend` the server waits 60 s for the backend and then
  exits after loading the world.
- Compile errors appear as `SCRIPT (E): @"<file>,<line>": <message>` followed
  by `Can't compile "Game" script module!`; the server then exits with code 0.
- The engine posts `application/x-www-form-urlencoded` bodies with
  `Transfer-Encoding: chunked` and `Expect: 100-continue`, no
  `Content-Length`, and the user agent `Arma Reforger/1.9.0.47 (Headless; LINUX)`.
- With `-noBackend` and no network the server stays up on the loose addon
  (watched for half a minute) and prints its `-logStats` line
  (`Player: 0, AI: 0`) to standard output; it stops on SIGTERM in 1–7 s.
