# Host agent

The control program for the game host (`PRODUCT.md` section 9.3). One Effect
program used two ways: an HTTP API behind the Cloudflare Tunnel, implementing
`@stavka/host-api` with `HttpApiBuilder`, and a CLI run in the same container.
Both call the operations in `src/host.ts`.

```
ssh silverblue podman exec stavka-host-agent host-agent doctor
```

| CLI                                                              | HTTP                                             |
| ---------------------------------------------------------------- | ------------------------------------------------ |
| `status`                                                         | `GET /v1/server`                                 |
| `start`, `stop`, `restart`                                       | `POST /v1/server/<action>`                       |
| `install <build> [--wait <s>]`                                   | `POST /v1/server/addon`                          |
| `check <compile\|smoke> [--build <build>]`                       | `POST /v1/checks` (the CLI waits for the result) |
| `checks`, `check-result <run_id>`                                | `GET /v1/checks`, `GET /v1/checks/:run_id`       |
| `logs [--source --level --limit --since-ms --contains --run-id]` | `GET /v1/logs`                                   |
| `doctor`                                                         | `GET /v1/doctor`                                 |
| `serve`                                                          | runs the API                                     |

## What it can and cannot do

- It talks to Podman through the rootless API socket and nothing else. There
  is no shell, no `exec`, and no operation that takes a command, an image, a
  path or a container name. The container image has no entry point but the
  agent, and the agent refuses any other command.
- It starts, stops and restarts one container, named by configuration
  (`reforger-server`). It never creates or removes it.
- It creates, waits for and always removes check containers named
  `reforger-test-<run_id>`: the configured image, the fixed command
  `check <compile|smoke>`, no network, no privilege, and three mounts
  (`/result` writable, `/addons/Stavka` read-only, the game volume read-only).
  It never touches a container with another name, including a plain
  `reforger-test`.
- Every HTTP request needs `Authorization: Bearer <machine bearer>`. The
  bearer is compared in constant time (SHA-256 of both sides, then
  `timingSafeEqual`), read from a mounted secret file, and never logged.
- One server operation and one check run at a time, enforced by lock files
  with an expiry under the data directory, so the API and the CLI exclude
  each other. A second caller gets 409 `BUSY`.

## Data directory

`~/stavka/agent` on the host, `/data` in the container.

| Path                       | Holds                                                     |
| -------------------------- | --------------------------------------------------------- |
| `builds/<build>/`          | Addon builds, put there by `pnpm mod:deploy`              |
| `sources/`                 | Synced addon sources a check runs when no build is named  |
| `addons/Stavka/`           | The installed build; the game server mounts it            |
| `agent/state.json`         | The installed build id                                    |
| `agent/runs/<run_id>.json` | Check runs                                                |
| `agent/results/<run_id>/`  | `result.json` written by the check container, and its log |
| `agent/locks/*.lock`       | Held locks                                                |

## What the game server image must provide

The agent does not know the game. It relies on three things from the
`reforger-server` image and unit, which are built elsewhere in `host/`:

- a `check <compile|smoke>` command that writes `/result/result.json` with at
  least `{"status": "passed" | "failed" | "blocked" | "timeout"}` and
  optionally `message`, `source_hash`, `game_version`, `diagnostics`
  (`file`, `line`, `message`), `assertions` (`name`, `passed`, `message`) and
  `timings` (`step`, `ms`). No file, or an unreadable one, is a `blocked` run;
- the label `stavka.game-version` on the server container, for the version;
- the server mounting `~/stavka/agent/addons/Stavka`, for `install`.

Until then `status` reports what Podman knows, `check` returns `blocked` with
the reason, and `install` copies the build and restarts the container.
`bridge_connected` is the log line `[Stavka] Commander connected.` since the
last start; `player_count` is the newest `Player: N` in the server's
statistics lines, or `null`.

## Configuration

Names only; values live in the unit and in Podman secrets.

| Name                                                          | Default                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Podman secret `stavka-host-agent-bearer`                      | required for `serve`; mounted at `/run/secrets/stavka-host-agent-bearer` |
| `STAVKA_HOST_AGENT_BEARER_FILE`                               | `/run/secrets/stavka-host-agent-bearer`                                  |
| `STAVKA_HOST_AGENT_BEARER`                                    | unset; development only, overrides the file                              |
| `STAVKA_HOST_AGENT_HOST`, `STAVKA_HOST_AGENT_PORT`            | `0.0.0.0`, `8787`                                                        |
| `STAVKA_PODMAN_SOCKET`                                        | `/run/podman/podman.sock`                                                |
| `STAVKA_SERVER_CONTAINER`                                     | `reforger-server`                                                        |
| `STAVKA_AGENT_CONTAINER`                                      | `stavka-host-agent`                                                      |
| `STAVKA_REFORGER_IMAGE`                                       | `localhost/stavka/reforger-server:latest`                                |
| `STAVKA_GAME_VOLUME`                                          | `reforger-game`                                                          |
| `STAVKA_AGENT_DATA`                                           | `/data`                                                                  |
| `STAVKA_HOST_DATA_DIR`                                        | unset; the data directory as the host sees it, needed for checks         |
| `STAVKA_CHECK_TIMEOUT_SECONDS`, `STAVKA_STOP_TIMEOUT_SECONDS` | `180`, `30`                                                              |

## Install on the host

Rootless, under the operator's account. Nothing is installed on the host; the
units go where Podman reads quadlets.

```
# from the repository root, on the host
podman build -f host/agent/Dockerfile -t localhost/stavka/host-agent:latest .
openssl rand -hex 32 | tr -d '\n' | podman secret create stavka-host-agent-bearer -
mkdir -p ~/stavka/agent ~/.config/containers/systemd
cp host/agent/stavka.network host/agent/stavka-host-agent.container ~/.config/containers/systemd/
systemctl --user enable --now podman.socket
systemctl --user daemon-reload
systemctl --user start stavka-host-agent.service
```

The same bearer is the Worker secret `HOST_AGENT_BEARER` on the app. The unit
restarts on failure and, with lingering enabled for the account, starts at
boot. The container's root is the operator's unprivileged user; it needs
`SecurityLabelDisable` because SELinux otherwise denies it the API socket.
The agent listens on `10.89.87.2:8787` on the private `stavka` network for the
tunnel connector and on `127.0.0.1:8787` on the host; no other port is
published.
