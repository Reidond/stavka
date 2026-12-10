# Game host

Everything Stavka runs on the game host (`silverblue`) runs in a container
built from a Dockerfile here. Nothing is installed on the host itself; state
lives under `~/stavka` and in rootless Podman storage.

| Path | What it is |
|---|---|
| `reforger/Dockerfile` | The `reforger-server` image: Debian, SteamCMD, uv with a managed Python for the helpers. No game files and no credentials |
| `reforger/entrypoint.sh` | `install`, `version`, `server`, `report`, `capture-selftest` |
| `reforger/game.lock` | The pinned Steam build and game version |
| `reforger/run-check.sh` | Host side of a check: lock, throwaway container, deadline, teardown |
| `reforger/report.py` | Builds the one result document from a run directory |
| `reforger/capture.py` | Check-only capture endpoint and scripted commander |
| `reforger/reforger-server.container` | Quadlet unit for the long-running server. A template: not installed and not tested |
| `bin/host-setup` | Explicit operator action: build the image, create the volume, install or update the game |
| `bin/mod-check` | The check loop, run from a developer machine |
| `captures/arma-<version>/` | Request bodies posted by the real addon, byte for byte, with `index.json` |

## Setup

```bash
host/bin/host-setup --install-game
```

This builds `localhost/stavka/reforger-server:dev`, creates the volume
`stavka-reforger-server` and installs Steam app 1874900 with an anonymous
SteamCMD login (about 12 GB). Copy the printed build id into
`reforger/game.lock` when updating on purpose. Checks mount the volume
read-only and never contact Steam.

## mod-check

```bash
host/bin/mod-check
```

Prints exactly one JSON document. Exit code 0 `passed`, 1 `failed`,
2 `blocked`, 3 `timeout`.

| Option | Meaning |
|---|---|
| `--scenario smoke` | Default. Compile, load the world, run `StavkaSmoke` on the server. No network |
| `--scenario compile` | Stop as soon as the scripts compile. No network |
| `--scenario capture` | Run the unmodified bridge against the loopback capture endpoint and keep every request body |
| `--scenario stats --groups N --duration S` | Spawn N squads through the bridge and report the server's own `-logStats` figures |
| `--timeout S` | Hard deadline for the host side, default 240 |
| `--fail` | Make the smoke runner fail on purpose, to test the failure path |
| `--host ALIAS` | SSH alias, default `silverblue` (or `STAVKA_HOST`) |

What a run does: rsync `mods/Stavka` to `~/stavka/src`, take the host-wide
lock `~/stavka/lock`, copy the sources into a fresh `~/stavka/runs/<run-id>`
with a fresh profile, start the container `reforger-test`, watch the server
log, remove the container whatever happened, and build the result. The newest
20 run directories are kept.

`blocked` reasons: `host_unreachable`, `sync_failed`, `lock_held`,
`image_missing`, `game_not_installed`, `game_version_mismatch`,
`sync_mismatch`, `container_start_failed`, `remote_failed`.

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

## Findings on game 1.9.0.47

- A loose addon loads with `-addonsDir <parent> -addons <guid>`; its script
  directory must be `scripts/` in lower case.
- `-config` cannot be combined with `-addons`. Use `-server <world.ent>`.
- With `-profile /profile`, logs are in `/profile/logs/logs_<time>/` and
  `$profile:` is `/profile/profile/`.
- Offline without `-noBackend` the server waits 60 s for the backend and then
  exits after loading the world.
- Compile errors appear as `SCRIPT (E): @"<file>,<line>": <message>` followed
  by `Can't compile "Game" script module!`; the server then exits with code 0.
- The engine posts `application/x-www-form-urlencoded` bodies with
  `Transfer-Encoding: chunked` and `Expect: 100-continue`, no
  `Content-Length`, and the user agent `Arma Reforger/1.9.0.47 (Headless; LINUX)`.
