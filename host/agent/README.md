# Host agent

The control program for the game host (`PRODUCT.md` section 9.3). One Effect
program used two ways: an HTTP API behind the Cloudflare Tunnel, implementing
`@stavka/host-api` with `HttpApiBuilder`, and a CLI run in the same container.
Both call the operations in `src/host.ts`.

```
podman exec stavka-host-agent host-agent doctor
```

That is on the host itself; from a developer machine, through `ssh`.

| CLI                                                              | HTTP                                             |
| ---------------------------------------------------------------- | ------------------------------------------------ |
| `status`                                                         | `GET /v1/server`                                 |
| `start`, `stop`, `restart`                                       | `POST /v1/server/<action>`                       |
| `install <build> [--wait <s>]`                                   | `POST /v1/server/addon`                          |
| —                                                                | `POST /v1/server/addon/start` (does not wait)    |
| `install-state`                                                  | `GET /v1/server/addon`                           |
| `builds`                                                         | `GET /v1/builds`                                 |
| `prune-builds`                                                   | — (the retention rule, on demand)                |
| `check <scenario> [--build <build>]`                             | `POST /v1/checks` (the CLI waits for the result) |
| `scenarios`                                                      | — (the scenarios and the limits this agent uses) |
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
  `check <scenario> --timeout <limit>` with a scenario and a limit from the
  one list (below), no privilege, no published port, and four mounts
  (`/result` writable; `/addons/Stavka`, `/addons/StavkaTools` and the game
  volume read-only). `/addons/StavkaTools` is left out while `tools/` does not
  exist.
  The container has no network, except for the scenarios the list marks
  `outbound` (`seize`, `combat`, `capture`, `stats`), which get rootless `pasta` as
  `host/reforger/run-check.sh` gives them. It never touches a container with
  another name, including a plain `reforger-test`.
- Every HTTP request needs `Authorization: Bearer <machine bearer>`. The
  bearer is compared in constant time (SHA-256 of both sides, then
  `timingSafeEqual`), read from a mounted secret file, and never logged.
- One server operation and one check run at a time, enforced by lock files
  with an expiry under the data directory, so the API and the CLI exclude
  each other. A second caller gets 409 `BUSY`. A lock file is written whole
  under a name of its own and then linked into place, so no caller ever reads
  one that is empty or half written. A lock past its expiry belongs to a
  holder that is gone: one caller moves it aside and takes the lock, and the
  others get `BUSY`. A lock file that cannot be read (left by an agent older
  than this rule) counts as held for the lock's expiry from when it was
  written.
- A caller that gives up (the app does after its timeout) does not cut an
  operation short: the lock is held until Podman is done with the server, and
  an install or a check that was admitted runs.
- The API keeps an idle connection open for 16 minutes, longer than
  `cloudflared` (90 s) and Cloudflare's proxies (15 min) do, and announces it
  (`Keep-Alive: timeout=960`). Closed by the agent first, a connection could
  take the caller's next request with it, and an install or a restart cannot
  be repeated blindly.
- Podman gets 20 s to answer a request, plus the stop timeout for a stop or a
  restart. After that the operation fails with `PODMAN_UNAVAILABLE`. Only the
  wait for a check container has the check's own limit instead.

## Data directory

`~/stavka/agent` on the host, `/data` in the container.

| Path                        | Holds                                                                  |
| --------------------------- | ---------------------------------------------------------------------- |
| `builds/<build>/`           | Addon builds, put there whole by `pnpm mod:deploy`                     |
| `builds/.incoming/`         | Uploads on their way, or broken off; never listed                      |
| `builds/.meta/<build>.json` | What the upload recorded: `commit`, `dirty`, `label`, `uploaded_at_ms` |
| `sources/`                  | Synced addon sources a check runs when no build is named               |
| `tools/`                    | The development-only addon with the smoke runner, for every check      |
| `addons/Stavka/`            | The installed build; the game server mounts it                         |
| `agent/state.json`          | The installed build id, and when it was put in place                   |
| `agent/install.json`        | The install in progress, or the last one                               |
| `agent/way-back.json`       | The build from before an install that nobody has judged yet            |
| `agent/bridge.json`         | How far the server log was read, the bridge's state, the script errors |
| `agent/runs/<run_id>.json`  | Check runs, the newest 100; older ones go when a check starts          |
| `agent/results/<run_id>/`   | `result.json` written by the check container, and its log              |
| `agent/locks/*.lock`        | Held locks                                                             |

## Builds and retention

`pnpm mod:deploy` uploads a build, on the host itself or over SSH
(`../README.md`, "Where the commands run"): the addon sources into
`builds/.incoming/`, then, when all of them are there, one small JSON file
into `builds/.meta/` and the sources to `builds/<build>/` by a rename. An
upload that breaks off is therefore no build; what it left goes with the first
upload a day later. The agent only reads that directory. `builds` (`GET /v1/builds`) lists every
directory whose name is a valid build id, newest first and at most 50, with
its size, whether it is the installed one, and the commit, label and dirty
flag from its record when there is one. A build's time is the upload time in
its record; without a record, the time in an id of `mod:deploy`'s form
(`b-YYYYMMDDTHHMMSS-…`, UTC); otherwise the directory's modification time,
which `rsync --archive` copies from the developer's machine.

Retention runs at every install, successful or not, once the install has been
admitted: the agent keeps the build being installed, the installed build, the
one in `agent/way-back.json`, any
build a queued or running check is mounted from, and the newest
`STAVKA_KEEP_BUILDS` (default 5), and removes the rest with their records. An
upload is not seen by the agent, so nothing is pruned at upload itself;
`mod:deploy` installs straight after uploading, which is when the rule runs.
`prune-builds` applies the rule on demand and prints
`{"removed":[…],"keep":N}`. `0` keeps only the protected builds. It takes the
`server` lock, so it is refused during an install, which needs its build and the
one it may go back to until it ends. The installed addon in `addons/Stavka` is
a copy and is never touched by pruning. Pruning never fails an install: an error
is logged and the install's result stands.

To try another value once, without changing the unit:
`podman exec -e STAVKA_KEEP_BUILDS=2 stavka-host-agent host-agent prune-builds`.
To change it for the API, add `Environment=STAVKA_KEEP_BUILDS=<n>` to the unit.

## Installing without holding a request open

`install` and `POST /v1/server/addon` wait for the bridge inside the call, up
to 300 s, and longer when the host goes back to the build before (below).
`POST /v1/server/addon/start` records the install as `running`,
answers 202 and carries on in the agent; `install-state`
(`GET /v1/server/addon`) reports it until it is `connected`, `installed` or
`failed`. Both paths hold the `server` lock for the whole install and write
the same record, so the CLI's install is visible to the app and the reverse.
A `running` record whose lock is gone (the agent was stopped mid-install) is
reported as `failed` with "interrupted", and one that has ended as `running`
until the lock is gone: an install that reads as over lets the next operation
in.

The app uses the second path. Cloudflare documents no wall-clock limit for an
HTTP-triggered Worker or for one subrequest while the client stays connected,
and waiting on `fetch` is not CPU time; but it documents a 125 s Proxy Read
Timeout (error 524) between its edge and a proxied origin, tunnels' published
applications included, and no document says whether a Workers VPC service is
subject to it. A 180 s wait with no response bytes is therefore unproven on
that path, and Cloudflare's own advice for longer work is to poll. With
`start` every request of the app to the agent is short.

### The way back from a build that does not work

An install that waits (`wait_seconds` above 0) goes back to the build that ran
before it when

- the server crashed on the new build before the bridge connected: Podman
  reports it as crashed, or its `RestartCount` is above 0, even if the process
  it started again has connected by then. A restart by hand or by the agent
  sets that count to 0 (seen on podman 6.2.1); or
- the game ended by itself with code 0 on the new build, as it does when the
  addon does not compile (`../README.md`, "Findings"). Podman leaves such a
  server stopped. One that somebody stopped on the host during the wait
  (`State.StoppedByUser`, or no container after a stop of the unit) says
  nothing about the build: it stays, the server stays stopped, and the
  `message` says so; or
- the bridge of the new build stopped, or did not connect, and the bridge of the
  build before it was connected when the install began. That it was connected
  shows that the profile, the credentials and the Commander were in order.

The server must have been running on another build that is still in `builds/`
(or the way back is kept, below);
otherwise there is nothing to go back to, and the install ends as `installed`
with what happened. Going back copies the old build, restarts the server and
waits for its bridge once more. That is the end: whatever becomes of the old
build, the agent restarts nothing again. The install is recorded as `failed`,
and its `message` says what was wrong with the new build, which build the host
went back to and whether that one connected. When it did not either, the build
may not be the cause (the Commander may be down), and the message says that.

A silent bridge gets at least `STAVKA_WAY_BACK_SECONDS` (default 180), also when
`wait_seconds` is shorter. Both begin when Podman has answered the restart, so an
old process that is slow to stop takes nothing of them. On the host a healthy build
connected after 19 s and after 20 s, but the server writes its log in bursts,
and a line can come a minute or two late. An install therefore ends after at
most twice the longer of the two, plus the copies and restarts.

An install that nobody judged leaves the new build in place, and keeps the way
back for the next one: Podman refused the restart or did not answer at the end
of the wait, somebody stopped the server meanwhile, or the agent itself was
stopped. The build from before it is in `agent/way-back.json` from before the
first change until an install has been judged. When the owner then installs the
same build again, or another, and it does not work, the host goes back to that
one, unless the build that was not judged has connected by then: that one works
too, and it is newer. It also goes back to the build that was not judged when
the owner installs the kept one and the server does not stay up on it. The `message` of the install that was cut short names it.

To keep a build that does not connect, install it with `--wait 0`, or set
`STAVKA_WAY_BACK_SECONDS=0` in the unit to turn the way back off. Not covered: a
build that connects and crashes later stays in place.

### A server that loads the addon from the Workshop

A unit that starts the game with `-config` (`docs/release/server.md`) makes the
game download the addon its configuration names; it never looks at
`addons/Stavka`. The agent reads the container's command from Podman to tell
the two apart: `addon_source` in the status is `build` or `workshop`. On
`workshop` an install is refused with 409 `ADDON_FROM_WORKSHOP` (the CLI exits
1 with the same words) before anything is copied, recorded or restarted, and
`addon_build` is `null` even when a build was installed before the unit
changed. The agent never opens the server configuration, which holds
passwords. Everything else works as on any server.

### When the agent stops in the middle

The CLI's commands run in the container of `serve` and die with it, so when
`serve` starts, whatever is recorded as going on from before has nobody left
to finish it. `serve` ends it before it answers its first request: an addon
that was being replaced without its build being recorded goes back to the one
before, a queued or running check becomes `blocked` and its container is
removed, and the locks are released. If Podman does not answer then, the
container goes when the next check starts, which spends at most 30 s on it; old
runs are kept until it has gone, because a leftover container is known by its
run. A step that fails, as on a full disk, is logged and changes nothing about
the others: the locks are always released, so the server is not busy.

## What the game server image provides

The agent does not know the game. It relies on three things from the
`reforger-server` image and unit in `host/reforger` (see `host/README.md`):

- the `check <scenario> --timeout <seconds>` command
  (`host/reforger/check.sh`), which writes
  `/result/result.json` with `status` (`passed`, `failed`, `blocked` or
  `timeout`), `message`, `source_hash`, `game_version`, `diagnostics`
  (`file`, `line`, `message`), `assertions` (`name`, `passed`, `message`) and
  `timings` (`step`, `ms`), next to the detail `host/bin/mod-check` prints.
  No file, or an unreadable one, is a `blocked` run. The command ends the run
  as `timeout` at the limit it is given; the agent waits 30 s longer;
- the label `stavka.game-version` on the image, which the server container
  inherits, for the version;
- the server unit mounting `~/stavka/agent/addons` at `/addons`, for `install`.

A check with no `--build` runs `sources/`, which `host/bin/mod-check`
(`pnpm mod:check`) replaces on every run. The same command replaces `tools/`,
the development-only addon with the smoke runner. It moves the old directories
aside (`sources.before-<run>`, removed a day later) and never writes into them,
so a check that has them mounted runs what it started with. No build carries it, so every
check gets the one synced last, a check of a named build too, and `install`
never copies it.

### Check scenarios and limits

The scenarios are the list in `packages/host-api/src/scenarios.ts`, which the
contract, this agent, `pnpm mod:check` and the Host page share; the table is
in `host/README.md`, and `host-agent scenarios` prints what this agent uses.
Each entry has the run's limit, the network the container gets and the `kind`
the run is recorded with. Adding a scenario of `check.sh` is one entry there
and a new agent image.

A request names its scenario in `scenario`; `kind` (`compile` or `smoke`)
stays required, as before scenarios had names, and a request with `kind` only
runs the scenario of that name. A run records both, with `timeout_seconds`.

For a run the agent passes the scenario's limit to the command, waits 30 s
longer for the container, and then records `timeout` and removes it. The
`check` lock expires 180 s after the limit. Until 0.4.0 there was one wait of
180 s for every check and the command's own deadline of 150 s, which ended
`chain` (about 3 min) and a slow `seize` as `timeout`.
`STAVKA_CHECK_TIMEOUT_SECONDS` is unset by default; set, it replaces the wait
of every scenario, with the command's limit 30 s inside it.

An install also starts a server that was stopped, by the owner too.
`install` copies the build, restarts the container and looks at the server
every 2 s, waiting for the bridge only while the server is up and the bridge has not stopped. A server that
refuses to start without its profile, that crashes or ends, or whose bridge
stopped, ends the wait at once: the host goes back to the build before, or,
where there is none, the install ends as `installed` with the reason in
`message`.

A look that Podman does not answer, or not within its 20 s, is no news: the
next one decides. When the last looks of the wait are lost too, and those of
the 30 s after it, nobody knows how the build runs. The install then ends as
`installed`, nothing is restarted again, and `message` says that it is not
known.

## The bridge's state

`status.bridge` is read from the addon's own lines in the server log
(`mods/Stavka/scripts/Game/Stavka/StavkaRuntime.c`), for the current server
process only (lines since the container's last start; the game writes its log
in blocks and the last one as it exits, so the lines just before a start are
the previous process's and are not read):

| Line after `SCRIPT … : [Stavka] `                                                                                        | State                                                               |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `Authority bridge enabled`, `Mission epoch <n>.`                                                                         | `connecting`, with `mission_epoch`                                  |
| `Commander connected.`                                                                                                   | `connected`                                                         |
| `First snapshot acknowledged.`, `Snapshot acknowledged: tick=`, `Commander orders received:`, `Native terrain accepted.` | `connected`: the addon prints them only while the Commander answers |
| `Bridge stopped after HTTP <code>`                                                                                       | `stopped`, with `stopped_http_status`                               |
| `…; bridge stopped …`, `…; bridge disabled …`, `REST headers rejected.`                                                  | `stopped`, with the line in `stopped_reason`                        |
| `Off: …`, `Waiting: …`, `Request failed; retry in …`, `Request rejected: …`, orders, receipts, anything else             | no change                                                           |

With both HQ seats on (`hq_dual`) the addon runs one bridge for each side and
puts the side in front of its lines: `[Stavka] US: Commander connected.` The
agent keeps the state of each in `status.bridges`, and `status.bridge` is the
one that is worst off. `HQ dual: both commander seats …` begins such a mission,
and `HQ dual: the US bridge did not start` is `stopped` for that side.
`Native terrain accepted.` names no side there and changes nothing. An addon from
before 2026-12-24 names none in some of its stops either, such as `Protocol
envelope exceeds native REST limit; bridge stopped.`: that is kept as a bridge
of its own with `side: null`, because the log does not say which of the two it
was. `Profile refused: …` stops them all. A server with one seat has an empty
`status.bridges`.

After a stop the addon says that the commander seat went back to the game
(`HQ: US seat returned to the game's AI commander (bridge stopped)`), which
changes nothing: the state keeps the HTTP status of the stop.

No bridge line at all is `unknown`: the addon is not loaded, has no profile,
or has not started yet. `bridge_connected` is `state === "connected"`, so it
is no longer true for a bridge that connected and then stopped.
`last_line_at_ms` is Podman's time for the newest of those lines; the server
writes its log in bursts, so it can be a minute or two behind.

A busy server writes about 150 log lines a minute, so the lines that set the
state leave any bounded part of the log within the hour. The agent therefore
keeps the state and the time of the last line it read in `agent/bridge.json`
and only applies what was written since: each read asks Podman for the newest
5 000 lines since the start, the first read of a process for 40 000. `serve`
reads the status every 30 s so that nothing is missed while nobody is
looking. If more than 5 000 lines were written between two reads anyway (the
agent was down for more than half an hour), the agent does not pretend: the
state is what the newest 5 000 lines show, `unknown` if they show nothing,
with the epoch it knew.

## Script errors

`status.script_errors` counts the errors in the addon's own scripts since the
server process started (agent 0.7.0). The engine writes each as a block:

```
SCRIPT    (E): Virtual Machine Exception

Reason: NULL pointer to instance. Variable 'group'

Class:      'StavkaRuntime'
Function: 'Fail'
Stack trace:
scripts/Game/Stavka/StavkaRuntime.c:467 Function Fail
```

A block counts once, when its stack names a file in `scripts/Game/Stavka/`,
also below a script of the game that the addon called. One of the game's own is
not counted, nor one of `scripts/Game/StavkaTools/` alone: that addon never runs
on the live server. `last` is the newest one: Podman's time, the engine's reason,
and the file and line of the innermost of the addon's scripts on the stack.
Nothing else of the log goes into the answer, so no player's name does.

The count is kept in `agent/bridge.json` beside the bridge's state and follows
the same reads: each looks at the newest 5 000 lines, however long the log is,
and a block that is only half written then is counted by a later one. `partial`
is true when lines were not read: more than 5 000 were written between two reads,
or the first read of a process found more than 40 000, as after an update of the
agent in the middle of a long evening. There may have been more errors then.

## Other fields

`state` is `stopped` for a server that ended with code 0 or was stopped, and
`failed` for one that crashed or that the kernel ended because its memory ran
out: Podman's exit code is 137 then too, as after a stop that took too long,
and its `OOMKilled` tells them apart.

`logs` searches the newest 40 000 lines (5 000 when those are more than the
agent accepts in one answer, and of a check's log). `truncated` is true when
older matching lines were left out, and when the log is longer than that.

`player_count` is the `Player: N` of the newest statistics line
(`FPS: …, Mem: …, Player: 0, AI: …`; the unit passes `-logStats 10000`) among
the newest 5 000 lines, and `null` when there is none: a line that merely
contains `Player:` is not read as a count.

Measured on the host on 2026-12-10, game 1.9.0.47, through the CLI:
`status`, `doctor`, `checks`, `check-result` and `logs` 0.2–0.4 s;
`check compile` 2.6 s (a compile error 2.2 s); `check smoke` 23.7 s;
`start` 0.3 s; `stop` 1–7 s; `restart` 1.1 s.

## Configuration

Names only; values live in the unit and in Podman secrets.

| Name                                               | Default                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------ |
| Podman secret `stavka-host-agent-bearer`           | required for `serve`; mounted at `/run/secrets/stavka-host-agent-bearer` |
| `STAVKA_HOST_AGENT_BEARER_FILE`                    | `/run/secrets/stavka-host-agent-bearer`                                  |
| `STAVKA_HOST_AGENT_BEARER`                         | unset; development only, overrides the file                              |
| `STAVKA_HOST_AGENT_HOST`, `STAVKA_HOST_AGENT_PORT` | `0.0.0.0`, `8787`                                                        |
| `STAVKA_PODMAN_SOCKET`                             | `/run/podman/podman.sock`                                                |
| `STAVKA_SERVER_CONTAINER`                          | `reforger-server`                                                        |
| `STAVKA_AGENT_CONTAINER`                           | `stavka-host-agent`                                                      |
| `STAVKA_REFORGER_IMAGE`                            | `localhost/stavka/reforger-server:latest`; the unit sets the same        |
| `STAVKA_GAME_VOLUME`                               | `reforger-game`; the unit sets `stavka-reforger-server`                  |
| `STAVKA_AGENT_DATA`                                | `/data`                                                                  |
| `STAVKA_HOST_DATA_DIR`                             | unset; the data directory as the host sees it, needed for checks         |
| `STAVKA_CHECK_TIMEOUT_SECONDS`                     | unset: each scenario has its own limit; set, one wait for every scenario |
| `STAVKA_STOP_TIMEOUT_SECONDS`                      | `30`                                                                     |
| `STAVKA_KEEP_BUILDS`                               | `5`; the newest builds an install keeps besides the installed one        |
| `STAVKA_WAY_BACK_SECONDS`                          | `180`; how long a new build's bridge may stay silent; `0`: no way back   |

## Install on the host

Rootless, under the operator's account. Nothing is installed on the host; the
units go where Podman reads quadlets. The image is built on the host from one
commit of this repository, in one fixed place, `~/stavka/build/agent`
(next to `~/stavka/build/reforger`, the game image's context).

```
# in a checkout on the host, or on a developer machine with STAVKA_HOST=<its SSH name>
STAVKA_HOST=local host/bin/agent-update --build-only
# once, on the host
podman tag localhost/stavka/host-agent:<tag printed above> localhost/stavka/host-agent:latest
openssl rand -hex 32 | tr -d '\n' | podman secret create stavka-host-agent-bearer -
mkdir -p ~/stavka/agent ~/.config/containers/systemd
cp ~/stavka/build/agent/host/agent/stavka.network ~/stavka/build/agent/host/agent/stavka-host-agent.container ~/.config/containers/systemd/
systemctl --user enable --now podman.socket
systemctl --user daemon-reload
systemctl --user start stavka-host-agent.service
```

## Update and roll back

```
host/bin/agent-update [<commit>]   # default HEAD
host/bin/agent-update --rollback
```

`agent-update` replaces `~/stavka/build/agent` with the files of that commit
the image needs (`git archive`, so uncommitted changes are never built),
builds `localhost/stavka/host-agent:<first 12 characters of the commit>` with
the label `stavka.commit`, keeps the image the agent runs as `:previous` if
that agent answers (after an update that failed, the `:previous` before it
stays), moves `:latest` to the new image, restarts `stavka-host-agent.service` and
prints the agent's `doctor` report, whose `agent` finding says what answers: the
version and the commit the image was built from.
Only that unit is restarted: the game server and the tunnel keep running, and
an install or a check in progress is cut short ("When the agent stops in the
middle", above).
`--build-only` stops after the build and leaves `:latest` and the unit alone.

`--rollback` moves `:latest` back to `:previous`, keeps the image it left as
`:rolled-back` and restarts the unit. By hand, for any earlier image that
`podman images localhost/stavka/host-agent` still lists:

```
podman tag localhost/stavka/host-agent:<tag> localhost/stavka/host-agent:latest
systemctl --user restart stavka-host-agent.service
podman exec stavka-host-agent host-agent doctor
```

An older agent ignores `agent/bridge.json` and answers without `bridge`; the
app then shows what `bridge_connected` meant before 0.3.0. An agent older than
0.6.0 answers without `bridges` and gives the wrong `bridge` for a server with
both HQ seats on, one older than 0.7.0 answers without `script_errors` and one
older than 0.8.0 without `restarts`, of
which the app and the CLI then say nothing; one older than 0.9.0 does not go
back from a build that ends the game with code 0, and ignores
`agent/way-back.json`; an agent that finds the
`bridge.json` of such a one reads the newest 40 000 lines once more. An agent older
than 0.4.0 ignores `scenario` in a check request and runs the request's
`kind`, so the Host page's `chain`, `seize`, `capture` and `stats` run as
`smoke` against it, with the old 180 s limit; an app older than the scenarios
keeps working against 0.4.0, which runs `kind` as before. The unit file is
not copied by an update: after a change to
`host/agent/stavka-host-agent.container`, copy it from `~/stavka/build/agent`
as above, then `systemctl --user daemon-reload` and restart the unit.

The same bearer is the Worker secret `HOST_AGENT_BEARER` on the app. The unit
restarts on failure and, with lingering enabled for the account, starts at
boot. The container's root is the operator's unprivileged user; it needs
`SecurityLabelDisable` because SELinux otherwise denies it the API socket.
The agent listens on `10.89.87.2:8787` on the private `stavka` network for the
tunnel connector and on `127.0.0.1:8787` on the host; no other port is
published.
