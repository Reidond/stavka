# Game host

Everything Stavka runs on the game host runs in a container built from a
Dockerfile here. Nothing is installed on the host itself; state
lives under `~/stavka` and in rootless Podman storage.

| Path | What it is |
|---|---|
| `reforger/Dockerfile` | The `reforger-server` image: Debian, SteamCMD, uv with a managed Python for the helpers. No game files and no credentials. Labelled `stavka.game-version` from `game.lock` |
| `reforger/entrypoint.sh` | `install`, `version`, `public`, `server`, `check`, `report`, `capture-selftest` |
| `reforger/check.sh` | The check itself, inside the container: start the server, watch its log, build the result. Used by `mod-check` and by the host agent |
| `reforger/report.py` | Builds the one result document from a run directory |
| `reforger/run-check.sh` | Host side of `mod-check`: lock or test slot, run directory, throwaway container, outer deadline, teardown |
| `reforger/capture.py` | Check-only capture endpoint and scripted commander |
| `reforger/game.lock` | The pinned Steam build and game version: the build Steam's public branch serves (below) |
| `reforger/reforger-server.container` | Quadlet unit for the long-running server |
| `reforger/profile.example/` | Credential-free template of the server profile |
| `agent/` | The host agent: control API and CLI for the containers above (`agent/README.md`) |
| `cloudflared/` | The Cloudflare Tunnel connector (`cloudflared/README.md`) |
| `bin/host-setup` | Explicit operator action: build the image, create the volume, install or update the game, install the server unit |
| `bin/agent-update` | Explicit operator action: build the host agent on the host from a commit and restart it, or roll it back (`agent/README.md`) |
| `bin/mod-check` | The check loop, run from a developer machine or on the host |
| `bin/game-host` | Where the game host is: this machine, or the one `STAVKA_HOST` names (below) |
| `bin/host-ssh` | How the scripts here and `pnpm mod:*` reach the host: SSH, or directly on the host itself (below) |
| `bin/test-slot` | Runs one offline game test in one of the host's test slots (below) |
| `bin/boat-arena` | Runs one offline game test on a Boat machine of its own ("Test runs on Boat", below) |
| `client/` | The `game-client` image: Steam for Linux, a headless display on the GPU and the tools to drive and record it. No game files, no account. For tests that need a player ("The game client", below). `client/pack.sh` is not in the image: `pnpm mod:pack` brings it ("Packing for the Workshop", below) |
| `bin/game-client` | Explicit operator action: build, start, stop and drive the game client on the host. Never part of CI or `pnpm verify` |
| `bin/player-server` | The throwaway server `pnpm player` plays on, run through `test-slot` ("Playing it", below) |
| `captures/arma-<version>/` | Request bodies posted by the real addon on the Game Master world, byte for byte, with `index.json`. `pnpm session:replay` plays them against the deployment (below) |
| `captures/arma-<version>-conflict/` | The same scripted run on the Conflict world: every tick carries the campaign's bases as objectives |
| `captures/arma-<version>-seize/` | The `seize` scenario: two squads attack an enemy base and it becomes `friendly`, with the capture progress in between |
| `captures/arma-<version>-combat/` | The `combat` scenario of 2026-12-11 before the strength rules: three squads attack an enemy base that the engine's FIA patrols defend, with the contacts, the casualties and the destroyed squads in the tick bodies |
| `captures/arma-<version>-capturable/` | The `seize` scenario with an endpoint that asks for `capturable` in every reply: each base the faction does not hold says whether it can be taken now |

One image, one tag, one volume: `localhost/stavka/reforger-server:latest` and
`stavka-reforger-server`. Checks, the server unit and the host agent
(`STAVKA_REFORGER_IMAGE`, `STAVKA_GAME_VOLUME` in its unit) all name these.

## Where the commands run

`bin/host-setup`, `bin/agent-update`, `bin/mod-check`, `bin/game-client` and
the `pnpm mod:*` tasks do their work on the game host, wherever they are
started. `bin/game-host` finds it for all of them:

| `STAVKA_HOST` | This machine | Where the work is done |
|---|---|---|
| not set | has the host agent's unit (`~/.config/containers/systemd/stavka-host-agent.container`) | Here. No SSH, so neither an SSH server nor a host name is needed |
| not set | has no such unit | Nowhere: the command says so and stops (`mod-check`: `blocked`, `host_unknown`) |
| an SSH name | any | On that host, over SSH in batch mode |
| `local` | any | Here. For a new host, which has no agent yet |

```bash
pnpm mod:check                            # on the host itself
STAVKA_HOST=my-game-host pnpm mod:check   # from a developer machine
```

The commands, their options and what they leave under `~/stavka` are the same
both ways. Every step goes through `bin/host-ssh`, which takes ssh's arguments:
for `local` it runs the command with bash in the home directory, as sshd would,
and rsync copies through it too; for any other host it is ssh. Run them as the
user whose rootless Podman runs the containers, not as root and not inside a
toolbox. An SSH name cannot be `local`.

The other command lines in these READMEs are for a shell on the host; from a
developer machine, open one with `ssh` first.

## Setup

On a new host, `export STAVKA_HOST=local` first, until the agent is installed.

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

### The host stays awake

A suspend freezes every container, and a desktop suspends by itself: its power
manager does so after some idle minutes on mains (15 by Plasma's default).
Nothing here prevents it. On 2026-12-18 this host's power manager suspended it
twice (`journalctl -t systemd-logind`: `suspend requested from client …
('org_kde_powerde')`). The first time the game server stood still for 24
minutes and then went on in the same process: its log has one frame of
1 444 285 ms. No player waits that long, and the tunnel is down for as long.

Before the host serves players, turn that off: in System Settings, Power
Management, "When inactive: Do nothing", or as root
`systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target`,
after which `systemctl is-enabled sleep.target` says `masked`.

A reboot needs nobody. The account lingers (`loginctl enable-linger`), so the
user manager starts the server unit, the agent and the tunnel at boot, in any
order: on 2026-12-21 the bridge was connected again 56 s after the boot. The
game client's container does not come back, a server that was stopped through
the agent runs again, and the new process is a new mission ("The mission
epoch", below). After a power cut the machine has to switch itself on, which is
a firmware setting.

### Which build: Steam's public branch

The server runs the build that Steam's public branch serves, because that is
the build players have. A client joins only a server whose game scripts have
the same checksum, so a client on another game version is refused at connect.
`--install-game` installs the public branch (anonymous SteamCMD, no `-beta`),
and `game.lock` pins what it installed.

Since 2026-12-11 the pin is build 26634883 of the dedicated server, which
reports `version 1.9.0.42 built 2026-11-12 19:48:40 UTC`, engine 193598. Before
it, the volume held build 26937022, game 1.9.0.47 (built 2026-11-25), engine
193814. That build was what the public branch served when the first install
began on 2026-12-10 at about 15:24 UTC. Steam's app info says the public branch
was set back at 15:24:47 UTC (game, app 1874880, to build 26639613) and
15:25:33 UTC (server, to build 26634883), while that install was still
downloading; it finished on 1.9.0.47 at 15:38 UTC. On 2026-12-11 a client on
the public branch was refused by our server with `RplConnection::ValidationError
remote script source code checksum does not match! local=0x5B01A3DC75790A8D
remote=0x6F3D04892725EFEA`. Running 1.9.0.42 is a reversible decision of
2026-12-11 (`PRODUCT.md` section 9). The 1.9.0.47 volume is kept as an archive
(below).

The pin goes stale whenever Bohemia moves the public branch, forward or back.
To see whether it has moved:

```bash
podman run --rm localhost/stavka/reforger-server:latest public
```

It asks Steam anonymously for the public builds of the server (1874900) and
the game (1874880) and prints them next to the pin, then `status=current`
(exit 0) when the public server build is the pinned one, `status=moved`
(exit 1) when it is not, `status=unknown` (exit 2) when Steam gave no answer.
With `-v stavka-reforger-server:/reforger:ro` it also prints the installed
build. Steam's app info has build ids, not game versions. The game version is
in the server's log (`Creating game instance(ArmaReforgerScripted), version
…`) and in every check document (`game_version`). A player or a client
refused with the checksum error above is the other sign.

Nothing runs this by itself: no timer, no `doctor` finding, no alarm. The
server never updates on its own, but the players' clients do, and from then on
a player who starts the game cannot join. Run it before every evening with
players. The steps below take the server down from step 2 to step 7 and cannot
go back to the old build except from the archive, so they are for a day
without players.

When it has moved:

1. Export the volume (below), so the build that worked stays recoverable.
2. `host/bin/game-client stop` if the client exists, then stop the server:
   `systemctl --user stop reforger-server`. The install replaces the game
   files under it, so it refuses while any running container uses the volume
   (exit 75, with their names). The stop fails while the client container
   exists ("The game server", below).
3. `host/bin/host-setup --install-game`. It installs the public build and
   prints its build id (`buildid=…`).
4. In `reforger/game.lock` set `BUILD_ID`, the two depot manifests and
   `INSTALLED` from the volume's `steamapps/appmanifest_1874900.acf`
   (`buildid`, and `manifest` under `InstalledDepots` for 1874901 and 1874902),
   then run `host/bin/host-setup` again so the image carries the new lock:

   ```bash
   podman run --rm -v stavka-reforger-server:/reforger:ro --entrypoint cat \
     localhost/stavka/reforger-server:latest /reforger/steamapps/appmanifest_1874900.acf
   ```
5. `pnpm mod:check -- --scenario compile`. Its document's `game_version` and
   the log's `Initializing engine, version …` are the game and engine
   versions: set `GAME_VERSION` and `ENGINE_VERSION`, and run `host-setup`
   again for the image label.
6. Run every scenario (below). If the addon fails, fix it, or restore the
   archive and the old lock.
7. `systemctl --user start reforger-server`, then
   `podman exec stavka-host-agent host-agent status`: the bridge `connected`
   and the new `game_version`. Then `host/bin/game-client start` if the
   client is wanted.

### Keeping a build recoverable

Before a game install, export the volume to an owner-only archive:

```bash
(umask 077; mkdir -p ~/stavka/backups && chmod 700 ~/stavka/backups
  f=~/stavka/backups/stavka-reforger-server-<version>-build<build>.tar
  podman volume export stavka-reforger-server --output "$f" && chmod 600 "$f"
  sha256sum "$f" > "$f.sha256")
```

Podman writes the archive world-readable whatever the umask, hence the
`chmod`. On the host it takes about 10 s for the 12 GB. The archive kept since
2026-12-11:

| Archive | Build | Bytes | sha256 |
|---|---|---|---|
| `~/stavka/backups/stavka-reforger-server-1.9.0.47-build26937022.tar` | 26937022, 1.9.0.47 | 11998357504 | `ae23045a5eb4ca74dd74ca80fc8986add2790984cf3054b84ff7826f351c4eb0` |

To go back to an archived build:

```bash
f=~/stavka/backups/stavka-reforger-server-1.9.0.47-build26937022.tar
sha256sum -c "$f.sha256"
systemctl --user stop reforger-server   # after host/bin/game-client stop
flock -n ~/stavka/lock sh -c "
  podman run --rm --network none --entrypoint /bin/sh -v stavka-reforger-server:/reforger \
    localhost/stavka/reforger-server:latest -c 'find /reforger -mindepth 1 -delete' &&
  podman volume import stavka-reforger-server $f"
```

The volume is emptied first because `podman volume import` only adds and
overwrites; files of the newer build that the archive lacks would stay. The
lock keeps a check from starting on a half-restored volume (the host agent's
checks take their own lock, so stop them too). Then, in a checkout of this
repository, put the archived build's values back in `reforger/game.lock` (for 1.9.0.47:
`BUILD_ID=26937022`, `GAME_VERSION=1.9.0.47`, `ENGINE_VERSION=193814`,
manifests `2717250436140259120` and `2055048128810116400`, as at commit
`d412678`), run `host/bin/host-setup`, and start the server with
`systemctl --user start reforger-server`. A client on the public branch
cannot join a server on an archived build that the public branch no longer
serves.

Build contexts on the host are fixed: `~/stavka/build/reforger` for the game
image (`host-setup`) and `~/stavka/build/agent` for the host agent
(`host/bin/agent-update [<commit>]`, `--rollback` to go back to the previous
image). Both are replaced on every run; nothing is built from any other copy
of the repository on the host.

## Two ways to run a check

Both end in the image's `check <scenario>` command, so there is one
implementation of the run and one result document.

| | `host/bin/mod-check` (`pnpm mod:check`) | The host agent (`host-agent check`, `POST /v1/checks`, the Host page) |
|---|---|---|
| Runs from | A developer machine, over SSH, or the host itself | The agent's container, or the app through the tunnel |
| Playable addon | Synced from `mods/Stavka`, or a pack (`--addon`), to the run's own directory, and to `~/stavka/agent/sources`, first | `~/stavka/agent/sources` as synced last, or a named build |
| Development addon | Synced from `mods/StavkaTools` to the run's own directory, and to `~/stavka/agent/tools`, first | `~/stavka/agent/tools` as synced last, for a named build too |
| Scenarios | Every scenario of the list below | Every scenario of the list below |
| Time limit | The scenario's, unless `--timeout` is given | The scenario's |
| Container | `reforger-test.<slot>`, or `reforger-test` for a scenario with network | `reforger-test-<run_id>` |
| Lock | A test slot (below) without network; `~/stavka/lock` with network | The agent's `check` lock |
| Result | The full document on stdout and in `~/stavka/runs/<run-id>/result.json` | The contract's fields from `check-result`; the full document in `~/stavka/agent/agent/results/<run_id>/result.json` |

The agent's lock is separate, so one of its checks can run beside those of
`mod-check`; they use different containers and directories.

### Test slots

Up to three throwaway offline servers may run side by side. `bin/test-slot`
gives out the places; `mod-check` uses it for `smoke`, `chain` and `compile`,
and any other script that runs an offline server goes through it too, on the
host:

```bash
host/bin/test-slot [--wait SECONDS] ./my-game-test.sh   # or ~/stavka/bin/test-slot, as mod-check left it
```

It waits, saying on stderr for what, until a slot is free and the host is
quiet (30 GiB of memory available, load at most 16, no memory stalls), and
holds the slot until the command ends. The command has to remove its container
before it ends, and gives it a name, a profile and a copy of the addon of its
own: a `:Z` mount of a directory that another container has mounted takes it
away from that one.

Everything else that needs the host for itself takes `~/stavka/lock` as
before: `host-setup --install-game`, a volume restore, the scenarios with
network, a script with plain `flock ~/stavka/lock`. A slot holds that lock
shared, so such work waits for the running tests to end, or with `flock -n`
is refused, and no new test starts while it waits or runs. `test-slot` finds
the work that waits by its `flock` process, so wait for the lock with that
command. The host agent takes neither lock.

Measured on 2026-12-22 on the host (24 threads, 62 GB, the live server and
other work beside), game 1.9.0.42, Everon, servers started together:

| Servers | Runs | Frame rate | Dual smoke, first to last assertion | Truck drive, game time / wall time | Least memory available |
|---|---|---|---|---|---|
| 1 | 4 dual, 2 drives | 59.9–60.0 | 26.07–26.12 s | 1.00 | 33 GiB |
| 2 | 2 dual | 60.0 | 26.08–26.12 s | | 34 GiB |
| 3 | 12 dual, 9 drives | 60.0 | 26.07–26.13 s | 1.00 | 28 GiB |
| 4 | 4 dual, 4 drives | 59.9–60.0 | 26.08–26.12 s | 1.00 | 24 GiB |

None of these runs failed, and the runs of one kind had the same assertions at
every count. Four dual runs were `inconclusive`, exactly those in which a side
drew the headquarters site that is offered no base; one of them ran alone.

Of 18 runs of `--scenario smoke`, three at a time, 16 passed. Two failed one
assertion each, and not because of the servers beside them: both assertions were
wrong, and are corrected since. "Every base has open ground for a new squad" (7
of 8) looked again at places where a squad had been sent meanwhile, and "every
commanded squad has one observer" counted two squads less than a metre apart as
one, as the engine lists them.

One server takes 0.3–0.5 of a core and 2.5–4 GiB. Three is the number because
of the memory, and because of the live server: beside other work of more than 12
threads its worst frame in 10 s was over 33 ms in 4 of 48 samples with no
test, 7 of 28 with three and 10 of 31 with four (107 ms at most). With less
other work, tests made no difference to it. A load of 16, the most a test starts
at, is about 8 busy threads there.

The smoke runner is not in the playable addon. It is in the development-only
`mods/StavkaTools`, which no build carries and the live server never loads:

- `compile`, `smoke` and `chain` compile the playable addon alone first, as the
  live server does, so a reference to development code fails the check. They
  then load both addons. `smoke` and `chain` without the development addon are
  `blocked` (`sources_missing`).
- `capture`, `seize`, `combat` and `stats` play the playable addon alone.
- A build from before the split carries its own runner and is checked alone.

`acceptance_addon` in the document has the development addon's GUID and source
hash, or null when the run did not load it.

### Test runs on Boat

A throwaway offline run needs nothing of this host, so it can run on a machine
of [Boat](https://docs.boat.dev) instead of in a test slot, as many at a time as
there are machines:

```bash
host/bin/boat-arena --limit 600 -- -stavkaSmoke 1 -stavkaSmokeHqNotice 1
```

For more than one run, give the first `--keep`: it leaves the machine and prints
its id. Give every other run `--on <id>`, and end with `boat delete <id> --yes`.

Without `--on` it takes a new Default machine (4 vCPU, 8 GB) from a saved
snapshot with the game server, copies the two addons of this checkout there,
starts the server as
`mods/StavkaTools/README.md` does, waits for the result file, brings the profile
with the logs back to `out/arena/<run>` and deletes the machine. Its first lines
say what the options are. Several runs at a time are several calls.

A new machine first waits a minute or two until Boat has fetched the 12 GB of
the game: a server started before that reads through the network and hangs in
its frames. A kept machine has them.

The account may start a limited number of machines in 24 hours, for all its
projects, and a start past that costs money. The script reads what is left and
starts no machine when it is under 40; only the operator may decide otherwise,
with `--spend-last-starts`. When Boat has no machine for the moment, it tries
again each minute, five times in all.

A run of hours (`mods/StavkaTools/README.md`, "A long evening") goes on when the
connection to the machine breaks, and the script finds it again.

What keeps it apart from everything else:

- The container has no network, and the machine reaches nothing but Boat. The
  script refuses a `stavka.json` with any other credential than the word
  `placeholder`, and the machine is made without the account's stored secrets.
- The machine is deleted at the end, also after a signal. If the script itself is
  killed, Boat erases the machine within 20 minutes of the run's limit, and one
  that `--keep` left an hour after it.
- It never takes another size than Default, and stops if Boat reports one.
- The snapshot `stavka-arena-<build>` holds the game's files. It is private to
  the account: never make a share code for it.

`host/bin/boat-arena --prepare` makes that snapshot, once for each build in
`reforger/game.lock`: anonymous SteamCMD install with the image built from this
directory, which works only while Steam's public branch serves the pinned build.
It takes up to ten minutes. Remove the snapshot of an old build with
`boat snapshot rm`.

Measured on 2026-12-23, game 1.9.0.42, the notice smoke (46 assertions):

| | Boat Default | This host |
|---|---|---|
| Result | passed, twice | passed |
| From the world to the last assertion | 212.3 s, 212.5 s | 213.2 s |
| Frame rate after the start | 60.0 | 57–60 |
| Memory of the server | 2.5 GiB | 2.5–4 GiB (above) |
| From the call to the running match | 81 s, 17 s on a kept machine | the wait for a slot |

A machine's processors are shared with others. The script prints the lowest and
the median frame rate of each run; a run far below 60 says nothing about timing.
What needs a player, the engine's REST API or the deployment stays on this host.

### The scenarios and their limits

There is one list, `packages/host-api/src/scenarios.ts`. `pnpm mod:check`,
the agent, its CLI and the Host page's select all read it, and a test holds
it against the `case` of `reforger/check.sh`, so a scenario added to
`check.sh` becomes available everywhere with one entry there.
`pnpm mod:check -- --scenarios` and `host-agent scenarios` print it.

| Scenario | A passing run takes | Limit | Network |
|---|---|---|---|
| `smoke` | about 1 min 25 s | 240 s | none |
| `compile` | about 3 s | 150 s | none |
| `chain` | about 3 min | 480 s | none |
| `seize` | about 2 min from the headquarters `HQWest`, 4 min 30 s from `HQEast`; the game picks one | 400 s | outbound only |
| `combat` | about 12 min: the fight runs to its 330 ticks unless the base falls | 900 s | outbound only |
| `capture` | about 1 min | 240 s | outbound only |
| `stats` | about 1 min 45 s | 240 s | outbound only |

The limit is the run's own deadline (`check.sh --timeout`): a run that has
not finished by then ends as `timeout`. Whoever started the container waits
30 s longer and then removes it; a run removed that way is `blocked`
(`check_hung`) from `mod-check` and `timeout` from the agent. The agent holds
its `check` lock for the limit plus 180 s.

Measured through the agent (`host-agent check <scenario>`, version 0.4.0) on
2026-12-11, game 1.9.0.47, while the host also ran the public server and
seven other game containers: `compile` 2.5 s, `smoke` 81 s, `chain` 168 s
and 178 s, `seize` 86 s, `capture` 61 s, `stats` 105 s. Through `mod-check`
from a laptop on 2026-12-11, game 1.9.0.42, while the host ran the public
server, totals with the sync: `compile` 4.1 s, `smoke` 95 s, `chain` 174 s,
`seize` 81 s, `capture` 75 s, `stats` 106 s, `combat` 403 s with the
three-squad script and 726 s with the staged four-squad one
(`20261211T154242Z-55904`).

## mod-check

```bash
host/bin/mod-check
```

Prints exactly one JSON document. Exit code 0 `passed`, 1 `failed`,
2 `blocked`, 3 `timeout`.

| Option | Meaning |
|---|---|
| `--scenario smoke` | Default. Compile, load the Conflict world, run `StavkaSmoke` on the server. No network |
| `--scenario chain` | The smoke runner with `-stavkaSmokeChain 1`: after the first base it takes two more that were out of radio range at the start, squads spawned beside each, and logs when each became takeable and when it fell. It takes about three minutes, so it is its own scenario with its own limit. No network |
| `--scenario compile` | Stop as soon as the scripts compile, the playable addon alone and then with the development addon. No network |
| `--scenario capture` | Run the unmodified bridge against the loopback capture endpoint and keep every request body |
| `--scenario seize` | The same endpoint with another script: two squads are spawned 250 m out on the way from the headquarters to the enemy base nearest it and ordered to attack that base (the addon raises no squad near a base its side does not hold). Passes when that base is reported `friendly`; `capture.seize` in the document has the objective and the seconds it took |
| `--scenario combat` | The same endpoint with the opposition on (`"opposition": true` in the check's profile; the other scenarios run with it off): four squads spawn at the held base nearest the enemy base nearest the headquarters and attack that base together while the engine's FIA patrols defend it; as the Commander's rules do (`PRODUCT.md` section 5.3), a squad at half strength or less withdraws to that base, the assault withdraws when it is outnumbered by the defenders seen or held up for five minutes without a capture, and goes in again only with twice the defenders seen, while one replacement at a time is raised above the manpower reserve. Passes when a patrol appeared, a tick body carried a contact and either side lost a member; whether the base fell is reported, not required. `combat` in the document has the contacts seen, the casualties on both sides, whether the base fell, the timings and `plan`: the staging base, the defenders known, the waves, withdrawals and stalls, the orders that failed and the seconds to take the base |
| `--scenario stats --groups N --duration S` | Spawn N squads through the bridge and report the server's own `-logStats` figures. At most ten of six soldiers stand at once (`mods/Stavka/README.md`, `ai_limit`) |
| `--timeout S` | Hard deadline. Through `pnpm mod:check` the default is the limit of the scenario (above); the script run directly defaults to 240 |
| `--fail` | Make the smoke runner fail on purpose, to test the failure path |
| `--addon DIR` | Check a pack of `pnpm mod:pack` in the place of `mods/Stavka`: `DIR` is the `Stavka` directory it made. `mods/StavkaTools` still comes from the checkout, as loose files. The agent's own checks keep the sources they had: a pack is not put into `~/stavka/agent/sources`. `source_hash` covers `.c`, `.gproj` and such files only, so for a pack it is the hash of `addon.gproj`; the pack's `manifest.json` is what tells one pack from another |
| `--host NAME` | The game host's SSH name, or `local`, in the place of what `bin/game-host` finds |

What a run does: rsync `mods/Stavka` and `mods/StavkaTools` to a fresh
`~/stavka/runs/<run-id>`, put a copy of them in the place of
`~/stavka/agent/sources` and `~/stavka/agent/tools` (a check of the host agent
that has the old ones mounted keeps them), take a test slot or, for a scenario with network,
the host-wide lock `~/stavka/lock`, start the container with
`check <scenario>`, wait for it, remove it whatever happened, and print the
document it built, which it also keeps as `result.json` in the run directory:
when the link drops before the document is printed, `mod-check` fetches that.
A run waits up to 30 minutes for a slot, outside its time limit, and says on
stderr what it waits for; a held lock is `blocked` (`lock_held`) at once, and
so is a slot that does not come free. The newest 20 run directories are kept, and
any other that has no result yet, for a day.

The document's top level carries the host agent's result fields (`status`,
`message`, `source_hash`, `game_version`, `diagnostics`, `assertions`,
`timings`) next to the detail (`reason`, `game`, `timings_ms`, `compile`,
`smoke`, `server`, `capture`, `load`, `artifacts`).

`blocked` reasons: `host_unknown`, `host_unreachable`, `sync_failed`, `lock_held`,
`image_missing`, `game_not_installed`, `game_version_mismatch`,
`sources_missing`, `sync_mismatch`, `container_start_failed`, `check_hung`,
`report_failed`, `remote_failed`.

### How a check stays away from the real backend

- `smoke` and `compile` run with `--network none` and `-noBackend`. The engine
  then has no REST API at all, and an acceptance run never starts the
  profile's bridge.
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
The end of a match is no restart: the game loads its world again in the same
process (`docs/release/server.md`, "After a match").

Podman starts a crashed server again at once, without a pause, and five times
in all: it counts every such start since somebody last started the server (a
start, restart or install through the agent, or a boot), and good hours in
between do not set the count back. The sixth crash leaves the server `failed`
(Podman 6.2.1, measured on 2026-12-24). After each of them the state is
`running` again, but every player was dropped and a new mission began, which
a grant for one mission does not cover. The Host page and
`pnpm stavka host status` say how often it happened, and the alarm names it
for 15 minutes (`crash`; `apps/stavka/README.md`, "The alarm").

| Action | Effect |
|---|---|
| `host-agent start`, `stop`, `restart`, `install <build>` | The normal way; `pnpm mod:deploy` uses `install` |
| `host-agent builds`, `install-state`, `prune-builds` | The builds on the host, the last install, and the retention rule on demand |
| `systemctl --user stop reforger-server` | Removes the container; the agent reports `missing`. Fails while `stavka-game-client` exists (below) |
| `systemctl --user restart reforger-server` | Defines it again from the unit, as a boot does. Needed after rebuilding the image or editing the unit. Fails while `stavka-game-client` exists |

**The game client comes off first.** `stavka-game-client` joins this
container's network namespace, and Podman refuses to remove a container that
another one depends on (`has dependent containers which must be removed
before it`). While the client container exists, running or stopped,
`systemctl --user stop reforger-server` and `restart` fail, and so does the
unit's `podman run --replace` at a start or a boot, which leaves the game
server down. So `host/bin/game-client stop` comes first and
`host/bin/game-client start` after; `host/bin/game-client status` says so
while the client exists. A stop that failed this way leaves the unit
`failed` and the container running. `systemctl --user reset-failed
reforger-server` clears the unit; it is then inactive, so a second `stop` does
nothing, and `podman stop reforger-server && podman rm -v -i reforger-server`
(the unit's own stop command) removes the container. Seen on 2026-12-11. The
client is started with `--rm` since then, so a stopped client does not
outlive its stop or a reboot (the game client, below).

### The world

The server plays Conflict on Arland: `-server
Worlds/StavkaConflict_Arland.ent`, the addon's child of the base game's
`worlds/MP/CTI_Campaign_Arland.ent`. The game mode is `SCR_GameModeCampaign`,
so the campaign's eight bases exist with owners from the first second and the
bridge reports them as objectives (`base-HQWest`, `base-MossHill`, …; the
headquarters of the commander's side is `friendly`). Checks run on the same
world, named with its GUID (`{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent`);
no client joins a check. A build from before that world existed is checked on
`Worlds/StavkaGM_Arland.ent`, where there are no bases.

The live server names the world by its path, without the `{GUID}` prefix,
because a client has to open the same string. The server hands a joining
client its `-server` argument exactly as typed, and the client opens it as a
plain path: with `-server {F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent`
a retail client fails with `Unable to set world file to
'{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent'. File not found!`. With
`-server Worlds/StavkaConflict_Arland.ent` the server loads the same addon
world and the client gets in: its log reads `### Creating player:
PlayerId=1` and the game shows Conflict's deployment screen (the game
client's worker, 2026-12-11, on a throwaway server with the same image,
volume and addon directory; the live server since the same day).

### The mission epoch

Every game process gets its own `mission_epoch`. The image's `server` command
takes the clock in seconds and passes it to the game as `-stavkaEpoch <n>`; the
addon uses it in place of the profile's `mission_epoch`, and one more for each
further match of the process. A restart, by the agent, by Podman after a crash or
at boot, is therefore a new epoch for the Commander, which starts from tick 0
again. Without it the second process repeats tick 0 in the old epoch, the
Commander answers 409 `TICK_REPLAYED` and the addon stops its bridge. The
profile file is never read or rewritten for this. A check's capture scenario
is not stamped, so its bodies keep `mission_epoch` 1.

The last epoch given out is in `~/stavka/server/profile/stavka-epoch`, a number
and nothing else. When the clock is not past it, because the clock was ahead
then or is behind now, the next process gets that number plus 1000, which leaves
room for the matches of the process before. A clock that was more than a day
ahead leaves nothing behind: the Commander refused those epochs (400), and the
next start with the right clock takes the clock again. A clock that is more than
a day behind is told from that by the date of the image's script. Only when the
image is older than that wrong date does the Commander refuse the process (409);
restart the server once the clock is right.

Restart the game server also after the Commander was rolled back to an older
version (`AGENTS.md`, "Production deployment"): a running game keeps sending
the reports a reply asked for, and the older Commander refuses every tick that
carries one it does not know (400), so the game gets no more orders.

The server's log names the epoch and every order and receipt:

```text
reforger: mission epoch 1796927291 for this game process
[Stavka] Mission epoch 1796927291.
[Stavka] Commander connected.
[Stavka] Order c1796927291-47: spawn_group objective=base-HQWest at=1158,3282.
[Stavka] Receipt c1796927291-47: accepted (g-c1796927291-47).
[Stavka] Receipt c1796927291-47: completed (g-c1796927291-47).
[Stavka] Order c1796927291-48: attack_group group=g-c1796927291-47 at=947,2896.
[Stavka] Receipt c1796927291-48: accepted.
```

The first line is in the container's log (`podman logs reforger-server`), the
rest in the game's `console.log`. `at=` is the order's x and z in metres.

### Credentials

The server does not start without credentials. Until
`~/stavka/server/profile/profile/stavka.json` exists with a non-empty
`api_key`, `access_client_id` and `access_client_secret`, the `server` command
prints why and exits 0, and the container is `stopped`. Only two starts skip
that test, because they cannot reach a backend: `-noBackend`, and the
check-only capture mode.

### Errors in the addon's scripts

An error in a script ends the function it happens in, and the game goes on, so
the match can look well while a part of the addon does not work. The Host page
and `pnpm stavka host status` show how many errors of `scripts/Game/Stavka/`
the running server process wrote to its log, and of the last one the time, the
reason and the place in the script (`agent/README.md`, "Script errors"). While
the last one is not older than five minutes, the alarm names it too
(`apps/stavka/README.md`, "The alarm"). The whole stack is in the server log:

```
podman logs --since 10m reforger-server 2>&1 | grep -A 20 'Virtual Machine Exception'
```

### What grows on the host

Measured on 2026-12-23, after two weeks. Nothing that Stavka writes by itself
can fill the disk within months. `doctor` warns below 10 GiB.

The disk is the machine's, though, and other work on it is faster: between
2026-12-23 and the next morning the free space fell from 799 to 531 GB. With no
space left the agent still answers `status`, but it refuses start, stop,
restart, install and check with 500 ("could not read or write its data
directory"), because it cannot write its lock, and `doctor` still says `ok`
with a `disk` warning. The game does not start either: it cannot write its
mission epoch and exits 78. Look at `df -h ~` before an evening with players.

| What | Size | What removes it |
|---|---|---|
| The game's logs: `~/stavka/server/profile/logs/logs_<start>`, one directory for each process | 27 MB. About 3 MB a day without players, 1.4 MB an hour on Everon with both seats commanded | Each start of the server, once nothing was written in the directory for 30 days (`LOG_DAYS` in `reforger/entrypoint.sh`) |
| The same lines in the system's journal, where `podman logs` and the agent read them | 3.9 GB, shared with everything else on the machine; systemd's own limit is 4 GB | systemd: the oldest entries, whoever wrote them |
| Builds, check runs, their results and sources | 36 MB | The agent keeps the newest 5 builds and 100 runs, `mod-check` the newest 20 of `~/stavka/runs` |
| Images of the agent, the game server and the game client | 38 GB on 2026-12-24, 36 GB of it in 34 images without a tag: each `agent-update` leaves its build stage, about 1 GB, and each build of the game client about 2 GB | Nobody. `podman image prune` removes the ones without a tag. Do not remove a tag of `localhost/stavka/host-agent`: `--rollback` needs `:previous` |
| `~/stavka/client` (Steam, the game, recordings) and `~/stavka/backups` | 80 GB, and 12 GB for each archived game | The operator |

**Both logs hold player names and ids.** The 30 days hold for the game's own files
only. How far the journal goes back depends on what else the machine writes: 11
days on the day of the measurement.

## The game client

Some behaviour needs a player on the server ("a player joining a group
revokes Commander control of it", `PRODUCT.md` section 8). `host/bin/game-client`
runs a real Arma Reforger client on the host for that: the Windows game under
Steam for Linux and Proton, on a headless display that renders on the host's
GPU, driven by screenshots and synthetic input. It is an explicit operator
action, outside CI and `pnpm verify`, and nothing else depends on it.

```bash
host/bin/game-client build       # the image, from host/client, on the host
host/bin/game-client start       # the display
host/bin/game-client gpu-check   # Vulkan device, OpenGL renderer, vkcube
host/bin/game-client steam       # Steam on the display; the owner signs in
host/bin/game-client play        # the game, as a client of the server
host/bin/game-client shot join /tmp/join.png   # a screenshot, kept on the host
host/bin/game-client act 'move 960 540' 'click'
host/bin/game-client stop
```

There is one container, `stavka-game-client`, from
`localhost/stavka/game-client:latest`, built in `~/stavka/build/client`. It
holds the display, Steam, Proton and the game. It joins the network namespace
of `reforger-server` (`--network container:reforger-server`), so the server is
`127.0.0.1:2001` for it and no game port is published anywhere. It opens no
port itself. State is under `~/stavka/client`, every directory `0700`: `home`
(Steam's own state, its library and the game), `run` (the socket of
`client-hand` and the logs), `evidence` (screenshots, named by UTC time, and
recordings; never committed).

- **The display** is sway on its headless backend: one 1920x1080 output that
  exists in the GPU's memory only and ticks at 60 Hz, with Xwayland for Steam
  and the game. gamescope held 60 Hz here as well (vkcube, 1200 frames in
  20 s). sway was chosen because the standard tools speak its protocols: grim
  takes a picture, wf-recorder hands frames to the video encoder without
  copying them off the GPU, and a virtual keyboard and pointer are the
  compositor's own. gamescope shows only one window and wants a libei client
  and a PipeWire consumer for the same.
- **Two workspaces.** Steam is on `steam`, every window of the game on `game`,
  full screen, which comes to the front when the game opens. `windows` lists
  them, `show steam` and `show game` switch.
- **Signing in to Steam.** Nobody types a password here. Steam's sign-in window
  shows a QR code for Steam's mobile app: `steam`, then `shot signin
  /tmp/signin.png`, and give the owner that picture privately. They scan it with
  the app (Steam Guard, "Scan a QR code") within about a minute, before Steam
  replaces the code. Steam keeps its own session in `~/stavka/client/home`, so
  this is needed again only when that session ends. No tool here enters, reads
  or stores a credential.
- **Another server.** `STAVKA_CLIENT_SERVER=<container name>` starts the
  client in the network of another game server container on the host, for
  example a throwaway one, instead of `reforger-server`;
  `STAVKA_CLIENT_ADDONS=stavka/test/<name>[/...]` mounts that server's addon
  directory, which has to be under `~/stavka/test/` (relative to `~`, no `.` or
  `..` segments), at `/addons`; and `STAVKA_CLIENT_ADDON_IDS` gives its
  `-addons` list for `play` as comma-separated 16-digit GUIDs (empty for a
  server with no addon; `6A4B4D6187F605E0,FC679038AE413B23` for one that runs
  an acceptance run). Anything else is refused before Podman runs. The
  server must name its world by path and run with a network of its own (not
  `--network none`). The defaults are the live server's.
- **A restart of `reforger-server` ends the shared network.** A stopped
  container's network namespace is gone and the new one is another. `status`
  says `network: stale` then; `host/bin/game-client restart` starts the client
  in the new one. Steam stays signed in.
- **The client blocks the server unit.** While `stavka-game-client` exists,
  running or stopped, `systemctl --user stop` and `restart reforger-server`
  fail, and so does the unit's `podman run --replace` at a start or a boot
  ("The game server", above). Before any of those, `host/bin/game-client
  stop`; after, `host/bin/game-client start`. The client container runs with
  `--rm`, so it is gone once it stops and does not survive a reboot: Podman
  removes such a container in the state refresh of its first command after a
  boot, at the latest the server unit's own `podman run`, before that command
  replaces anything. Tested on 2026-12-11 on throwaway containers in a separate
  Podman storage on the host, a reboot simulated by killing conmon and the
  container process and removing the storage's `alive` file: without `--rm`
  the stopped dependent survived both a stop and the simulated reboot and
  `podman run --replace` of the other container failed with `has dependent
  containers`; with `--rm` it was gone both times and the replace worked. The
  cost: once the client container exits, `podman logs` for it is gone too;
  the display's and Steam's logs stay in `~/stavka/client/run`.
- **The addon.** The client mounts the directory the server loads its addon
  from, `~/stavka/agent/addons`, read-only at `/addons`, so both always run the
  same build. The container runs with SELinux labelling off for that reason:
  the directory carries the server container's private label, and relabelling
  it would lock the server out.
- **The game's parameters.** `play` runs
  `steam -applaunch 1874880 -client -addonsDir Z:\addons -addons 6A4B4D6187F605E0 -window -noSplash`.
  `-client` makes the game connect to a server on its own machine, which here
  is the shared loopback (its log: `Starting RPL client … 127.0.0.1:2001`);
  `-addonsDir` and `-addons` are the server's own pair, with Wine's `Z:` for
  the container's root. Steam starts it through BattlEye's launcher under
  Proton Experimental. The game's logs are in
  `~/stavka/client/home/.local/share/Steam/steamapps/compatdata/1874880/pfx/drive_c/users/steamuser/Documents/My Games/ArmaReforger/logs`.
- **Client and server must be the same game version.** The server compares
  script checksums and drops a client of another version at once
  (`RplConnection::ValidationError remote script source code checksum does not
  match`, `group=4 reason=2`; the client shows "Unable to initialize the
  game"). On 2026-12-11 Steam's public branch gave the client 1.9.0.42 (build
  26639613) while the server volume held 1.9.0.47 (build 26937022, no longer
  the public build of the server app either). The server has run 1.9.0.42 since
  then ("Which build: Steam's public branch", above).
- **The server names its world by path.** The client opens the server's
  `-server` string as typed, as a plain path. Against a server started with
  `{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent` it failed with `Unable
  to set world file to '{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent'.
  File not found!`; against `Worlds/StavkaConflict_Arland.ent` it logged
  `### Creating player: PlayerId=1` and showed Conflict's deployment screen
  ("The world", above).
- **Only the retail executable gets in.** The game's diagnostic executable is
  refused by a retail server: `RplConnection::ValidationError isDevBinary value
  does not match! local=0 remote=1`, `group=4 reason=6`.
- **`-client` is the only way in.** Direct Join in the game's server browser
  answers "No server found": a server started with `-server <world>` is not a
  room in Bohemia's backend, so the browser cannot find it by address.
- **A crash at startup happens.** The client crashed once at startup with an
  access violation and started normally on the next try (2026-12-11).
- **A `-client` connection is not an authorised one.** For the connection the
  server logs `Server L2 connection authentication passed
  (identity=0x00000000)` and then `NETWORK (E): Trying to register connection
  of possibly unauthorized client.`: the client did not come through
  Bohemia's backend, so it has no identity there. On 2026-12-11 the connection
  got as far as the checksum test. In a running match (same day, game
  1.9.0.42) the identity of zero changed nothing for the player: they had their
  Steam name, chose the Soviet Army, joined a playable group, was made its
  leader and deployed.
- **The GPU.** `--device /dev/dri`, Mesa in the image, nothing on the host.
  `gpu-check` shows the Vulkan and OpenGL devices and runs vkcube, which waits
  for the display at every frame: 600 frames take about 10 s at 60 Hz.
- **Steam's runtime** makes its own user namespaces (pressure-vessel), so the
  client container runs with `seccomp=unconfined` and `unmask=ALL`, as the
  owner's user (`--userns=keep-id`), with no added capability.

### Driving the game

The game fills the 1920x1080 display. Look with `shot`, act with `act`. Each
argument of `act` is one step; without an argument it lists them all:

```bash
host/bin/game-client act 'move 960 540' 'click'             # a menu entry
host/bin/game-client act 'hold w 3000' 'turn 400 0 500'     # walk 3 s, turn right
host/bin/game-client act 'down shift' 'hold w 5000' 'up shift' 'key m' 'settle 500'
```

`client-hand` in the container carries them out. It is the compositor's own
virtual keyboard and pointer, so a key goes the way a real one goes:
compositor, Xwayland, Wine, game. All steps of a call are read before the first
one is done. Whatever is held is released at the end of the call, when a step
fails, when the caller dies and after 10 s without an order. One caller has the
devices at a time.

- **Menus** need a held click; `click` holds for 80 ms.
- **In the world the pointer turns the view.** `turn DX DY` turns it by about
  that many screen pixels; the crosshair is the centre of the display. Take a
  screenshot, measure from the centre to the target, turn, and look again:
  soldiers walk.
- **The commanding menu** opens and closes with the grave key (`key grave`); it
  is a toggle, not a hold. What it offers is decided when it opens: with the
  crosshair on a friendly AI soldier a few metres away its top item is
  **Recruit**, or **Remove from group** for a soldier already recruited;
  otherwise neither is there. Recruiting needs the player to lead their group.
  While the menu is open the pointer chooses the item, not the view: move it
  onto the item, check the highlight in a screenshot, then click. To close the
  menu without an order, bring the pointer back to the centre and press grave
  again.
- **The pause menu** is Escape; "Exit to main menu" and its confirmation
  leave the server and keep the game open.
- **One action per look** across a change of screen. When the host stalls, the
  game falls back to the main menu, and a queued click lands on whatever is
  there. Never open the server browser: `-client` is the only way in.

### Recording

`client-capture` records the display and the game's own sound in the client
container, so nothing is installed on the host. `client-session` makes two
PipeWire null sinks: `discard`, the default, where every new stream starts
and plays into nothing, and `game`, whose monitor the capture records.
`client-audio-route` moves, once a second, every stream whose application
name or binary, lower-cased and without spaces, starts with `armareforger`
(`STAVKA_CLIENT_GAME_AUDIO`; under Proton the game's stream is `Arma Reforger`
from `wine64-preloader`) to `game`
and every other stream (Steam, its notifications) to `discard`, and logs each
move to `~/stavka/client/run/audio-route.log`. So the sound is the game's
only: no microphone, no voice chat input, no other application.
`client-capture start` refuses to record unless `discard` is the default and
the router runs, and `stop` warns when the recording has no sound.

```bash
host/bin/game-client capture start battle-1 observer   # stream id, role
host/bin/game-client capture status battle-1
host/bin/game-client capture privacy battle-1 2026-12-16T09:03:00Z 2026-12-16T09:03:40Z 80x20+1460+215 "account name in menu"
host/bin/game-client capture stop battle-1
host/bin/game-client stage battle-1        # to output/battle-capture/battle-1/
```

- **Picture.** The whole 1920x1080 display, no pointer, H.264 at a constant 60
  frames a second, encoded on the GPU by VAAPI at constant QP 24, a keyframe
  every 2 s. `CAPTURE_FPS` and `CAPTURE_QP` change the defaults.
- **Sound.** AAC, 48 kHz stereo.
- **Files**, in `~/stavka/client/evidence/capture/<stream-id>/`: during the
  recording `video.mkv`, which plays up to the last moment whatever ends the
  recorder; from the stop on `video.mp4`, the same streams for any player,
  without encoding again (`video.mkv` goes once every packet of both is the
  same, and stays, with a warning, when not);
  `capture.json`, with `pts0_host_utc_ns` at the stop: the host UTC of the
  video's time 0; `privacy.json` (spans to hide: UTC from and to, `full` or a
  `WxH+X+Y` rectangle); the recorder's log; and `SHA256SUMS` over all of them.
- **Staging.** `stage` copies a stopped stream to the checkout's ignored
  `output/battle-capture/<stream-id>/`, or to a directory given after the id,
  and checks it against `SHA256SUMS`. The destination is created owner-only; an
  existing one must already be the caller's with mode 700.
- **The recorder ends by itself.** `stop` signals only a process whose command
  line writes this stream's file; when it has already ended, `stop` keeps what
  it wrote. A new recording takes a new stream id.
- **Image.** `STAVKA_CLIENT_IMAGE=localhost/stavka/game-client:<tag>` (or a
  full image id) starts another build of the image; `start` prints the id it
  runs. `CAPTURE_*` variables set for `capture` reach `client-capture`.
- **Privacy.** The game's menus show the Steam account name at the top right.
  Record every span where it, or anything else of the account, is on screen
  with `capture privacy`.

### Playing it

`pnpm player` plays the real game on a throwaway server of its own and records
it. It is for an agent, or a person at a terminal: every command looks, does
one thing, checks the result against the test server and says what it saw. It is
an explicit operator action on the game host, outside CI and `pnpm verify`.

```bash
pnpm player up                      # server, game, recording; about two minutes
pnpm player scenario arrive role    # play scenarios through, pass or fail
pnpm player scenario arrive role escort recruit
pnpm player down                    # stop all of it, write the timeline and stills
```

Between `up` and `down` single commands do the same by hand: `pnpm player help`
lists them. A round of play is `know` (what the server says about you and what
is near), `see` (a picture, its path printed), then a skill (`walk X Z`,
`recruit`, `commander take`) or `act STEP...` for anything there is no skill for.
`watch SECONDS`, beside other commands, prints a line for each thing that changes
in the match: a task, a squad's work and strength, who holds a base, who commands.

- **Only its own server.** `up` starts `host/bin/player-server` in a test slot
  ("Test slots", above): this checkout's addons on Everon, the scripted
  commander of `mods/StavkaTools`, a network of its own, no published port. The
  client joins that network and nothing else, there is no command that names a
  server, and nothing is pressed or clicked while no player is on that server,
  because the game shows its main menu then. `up` refuses while a client runs
  that it did not start: Steam knows one account, and it may be somebody's.
  `down` also ends an `up` that still waits for its slot.
- **What it knows** beside the picture is the report the test server writes
  (`StavkaReporter.c`, `mods/StavkaTools/README.md`): place, view, side, group,
  vehicle, the tasks, Stavka's squads, who has the commander role. It is used to
  check and to steer. Everything the player does goes through the keyboard and
  the mouse.
- **Closed loops.** `turn`, `aim`, `walk` and `follow` read the report
  about eight times a second and correct with the mouse, so the caller names a
  place and not a movement. `walk` climbs over or goes around what is in the
  way, but knows no map: from inside a tent or a yard it may take a minute, and
  into a house it does not find the door.
- **`respawn`** gives the life up in the game's menu and deploys again; the game
  makes a player wait a quarter of a minute for it. Nobody can change sides in
  one stay: the game closes the other sides after the first choice.
- **Driving** is not a skill. `board` and `alight` get in and out; with `act` one
  can drive, but both tries at a closed loop for it killed the player (a jeep
  turned over at 55 km/h, another drove into a tent).
- **Small questions about the picture** are functions with a closed set of
  answers in `tools/player/src/glance.ts` (whom does the map name as commander,
  which tab of the task list is open, how many tasks does it show), answered
  from the colours of a known part of the display.
- **The quick eye** answers one such question that colours cannot: what the
  commanding wheel's top item says, before `recruit` or `dismiss` clicks it. It
  is a small vision model (`EYE_MODEL` in `tools/player/src/eye.ts`), about a
  second and 0.00015 US dollars a look, at most 1,000 looks a session; `down`
  prints how many there were and what they cost. It is sent the middle of the
  display only, where the Steam account's name never is. Its key comes from the
  machine's keyring and can only run models:
  `secret-tool store --label='Stavka eye' app stavka what ai-run-token`. The
  account is `CLOUDFLARE_ACCOUNT_ID`, or the only one of the `cf` login. Without
  a key or a network the tool says so and plays on without it.
  `pnpm player eye DIRECTORY [MODEL]` measures a model on pictures with known
  answers: JPEGs of that part of the display and an `answers.json`
  (`{"one.jpg": "recruit"}`), kept outside Git.
- **A session leaves**, in `~/stavka/client/evidence/play/RUN/`: `log.jsonl`
  (each step with its time, each look, each check), `timeline.txt` (the same at
  the times of the video), `sheet.jpg` (up to 25 stills with their times), the
  stills and one `result-SCENARIO.json` each; the video is in
  `evidence/capture/RUN/`. Steam's account name is in some of the pictures.
- **The scenarios** are in `tools/player/src/scenarios.ts`. `arrive` comes
  first, once a session, and `role` before `escort`: it needs the sign at the
  main base. A check that fails for a filed reason is printed as a
  known failure and does not fail its scenario.
- **Another acceptance run** of `mods/StavkaTools` instead of the scripted
  commander handoff: name its parameters after the run's name. `up popups
  -stavkaSmokeHqNotice 1 -stavkaSmokeHqNoticeSpeed 1` and `scenario notices`
  show the popups about who commands the side.

What was taken from other tools that let a model use a screen: from browser-use,
the loop of inspect, act, verify, and a list of steps in one call; from the
computer-use tools of Anthropic and OpenAI, pictures of a fixed small size with
coordinates of one fixed display, and few plain actions; from Cradle, skills
that are code with a check at their end, so that a look is needed for a
decision and not for every movement. Not taken: a model that chooses the next
step, memory, and support for any other game.

### The player-takeover test

What `PRODUCT.md` asks ("a player joining a group revokes Commander control
of it"), with a real client on the live server. Run on 2026-12-11, game
1.9.0.42; both cycles matched the war room's notes to the second. Since
2026-12-23 a recruited soldier no longer takes the squad; steps 2 to 4 say what
the addon logs now, and were not repeated with a real client since.

1. `host/bin/game-client start`, `steam`, `play`. On the deployment screen
   choose the Soviet Army (the Commander's side), open its group
   (`Kompas-31`) and click a slot: the first player in becomes its leader.
   Continue, and deploy at the Main Operating Base, where the Commander's
   squads appear. The addon logs nothing for the join, the faction or the
   spawn; the server's statistics line shows `Player: 1`.
2. **Recruit.** Crosshair on a soldier, commanding menu, Recruit. The game
   says "AI <name> joined the group", and the server:

   ```text
   [Stavka] Group g-c<epoch>-<n>: a player recruited 1 of its soldiers; 5 stay in the squad and keep its order.
   ```

   The line names the squad the soldier belongs to; both soldiers recruited in
   the run were the Commander's. The war room shows the squad with one soldier
   fewer, and the squad is ordered as before.
3. **Dismiss.** Crosshair on the soldier, commanding menu, Remove from group:

   ```text
   [Stavka] Group g-c<epoch>-<n>: a player let 1 of its soldiers go; they rejoined, 6 in the squad.
   ```
4. **Recruit, then leave.** Recruit a soldier again and leave from the pause
   menu while the soldier is recruited. The server logs `Player disconnected:
   connectionID=0` and, within a fifth of a second, the same "they rejoined"
   line.

The addon's two reasons to hold a squad are not reachable this way:

- `player_controls_member` is the Game Master's take control. The client has
  no Game Master rights on the server: the Game Master key (Y) answers "No
  Game Master to ping". Testing it needs those rights given on the server.
- `player_in_group` needs a player inside the Commander's squad itself. Its
  groups are not playable, so they are not in the group menu.

What the base smoke covers of these is in `mods/StavkaTools/README.md`.

## Builds

`pnpm mod:deploy [-- --wait <0-300>] [--label <text>]` copies `mods/Stavka`,
and nothing of `mods/StavkaTools`, to the host, where it becomes
`~/stavka/agent/builds/<build>/` once all of it is there, records the commit, whether the addon
sources were dirty, the label and the upload time in
`~/stavka/agent/builds/.meta/<build>.json`, and asks the agent to install the
build. It prints one JSON document: the agent's install result with `build`,
`commit`, `dirty` and `label`, or, when the agent did not install it, those
four with `"status":"not_installed"` and a non-zero exit. When the server
restarted on the build and its bridge then stopped (`server.bridge.state` is
`stopped`), the agent ends the wait at once, and the task prints the same
document and exits non-zero with the reason: the HTTP status the bridge
stopped after and its usual cause (401/403: the profile's credentials or the
Access policy; 409: a replayed epoch; 400: a body the Commander refused). When
the build crashed the server, ended it because it does not compile, or did not
connect where the one before was connected, the agent goes back to that one (`agent/README.md`, "The way back
from a build that does not work"): `status` is `failed`, `server` shows the
older build, and the task exits non-zero with the reason. `--wait 0` keeps the
new build whatever happens.

The task exits 0 only when the agent says the bridge connected. The agent goes
back by itself only where it can compare: when the bridge of the build before
was not connected at the start (or the server was down, or there was no other
build, or `--wait` is 0), a build whose bridge stays silent is left in place
and the result is `installed`. The task then exits non-zero and says what is
known: the server's state and its bridge now, what ran before, and the command
that puts that build back (`pnpm stavka host install <build> --wait-seconds
180`, with nobody on the server). It reads the agent's `status` first and
warns before the upload when the bridge is not connected at that moment. It
also warns, without refusing, when the commit is not on `origin/main` as far
as the checkout has fetched.

The agent lists builds (`host-agent builds`, the Host page) and, at every
install, keeps the installed build and the newest `STAVKA_KEEP_BUILDS`
(default 5) and removes the rest; see `agent/README.md`. A build is about
100 KB of loose files, so the rule is about a tidy list more than about disk.

## Session replay

`pnpm session:replay` checks the whole live path without the game: it plays a
captured session (`captures/arma-1.9.0.47` by default) against the deployment
as the addon would, through Cloudflare Access, the app's game ingress and the
Commander. It runs from a developer machine, not on this host. It is an
explicit operator action: it sends real requests with the game server's
credentials, and it is not part of `pnpm verify` or CI.

### Once: the service token and the bearer

1. In Cloudflare Zero Trust, under Access, create a service token (for example
   `stavka-game-server`). Copy the client id and the client secret; the secret
   is shown once.
2. Open the Access application that protects `stavka.sands.red` and add a
   policy with the action **Service Auth** that includes that service token.
   An Allow policy does not admit a service token: without a Service Auth
   policy Access answers with a redirect to its login page, which the replay
   reports as `AccessRefused`.
3. The app Worker needs its `GAME_BEARER` secret (`apps/stavka/README.md`).
   The game's machine bearer is that same value.
4. Keep the three values outside the repository, in the environment or in
   owner-only files (`chmod 600`) that the environment names:

   | Value | Variable | Or a file named by |
   |---|---|---|
   | Access client id | `STAVKA_ACCESS_CLIENT_ID` | `STAVKA_ACCESS_CLIENT_ID_FILE` |
   | Access client secret | `STAVKA_ACCESS_CLIENT_SECRET` | `STAVKA_ACCESS_CLIENT_SECRET_FILE` |
   | Machine bearer | `STAVKA_GAME_BEARER` | `STAVKA_GAME_BEARER_FILE` |

   They are never options of the command: pnpm prints the command line it
   runs. An option that looks like a credential, or a credential found in the
   origin, the session id or a path, stops the run before anything is sent.

The same three values go into the game server profile on this host,
`~/stavka/server/profile/profile/stavka.json`, as `access_client_id`,
`access_client_secret` and `api_key` (`reforger/profile.example/README.md`).
A replay that passes proves that pair of token and bearer; the profile then
only has to hold the same strings.

### Run

```bash
export STAVKA_ACCESS_CLIENT_ID_FILE=$HOME/.config/stavka/access-client-id
export STAVKA_ACCESS_CLIENT_SECRET_FILE=$HOME/.config/stavka/access-client-secret
export STAVKA_GAME_BEARER_FILE=$HOME/.config/stavka/game-bearer
pnpm --silent session:replay > replay.json
```

The file names are examples. Progress goes to stderr, one line per request.
Stdout is exactly one JSON document; without `--silent`, pnpm adds a line of
its own to stdout when the command fails. The exit code is 0 only when the
document says `"ok": true`.

| Option (after `--`) | Meaning |
|---|---|
| `--pace capture` | Default. Each body goes out at the capture's own offset, about 48 s in all |
| `--pace hint` | The addon's rhythm: wait the reply's `tick_rate_hint`, held to 0.1–60 s |
| `--pace fast` | As fast as replies allow |
| `--session-id replay-<id>` | Default `replay-<UTC time>-<random>`. The prefix is required, so a replay is never mistaken for a match |
| `--faction <name>` | The faction to play when a capture holds more than one |
| `--capture <name or path>` | A directory under `captures/`, or any capture directory |
| `--origin <url>` | Default `https://stavka.sands.red`, or `STAVKA_ORIGIN`. `https` only, except a loopback address |
| `--timeout <seconds>` | Per request, default 20 as in the addon |
| `--retries <count>` | Retries of one body before giving up, default 3. The addon never gives up |

### What it does

- Sends each captured body with the engine's method, path, media type, user
  agent, `Expect: 100-continue` and chunked transfer encoding, and the addon's
  three headers. Only the session id changes, in the envelope and in event
  ids; every other byte is the capture's, timestamps included.
- Accepts a reply only if the addon would: the `@stavka/protocol` schemas, and
  the tick id echoed. The first reply it would not accept ends the run.
- Follows the addon on retries (5xx, 408, 429, a timeout and an empty-body 400
  are retried with the identical body and its 2, 4, 8 … s backoff; any other 4xx
  stops, also the 401 or 403 that the addon waits out for 10 minutes once its
  keys were accepted, the `MALFORMED_BODY` after which it sends the same body
  again, and one for the map, without which it goes on), on the full snapshot
  interval a reply sets, and on `request_full_snapshot`: where the capture holds
  a delta, it sends a full snapshot folded from the bodies so far (`"body":
  "synthesized_full"`).
- Always sends the disconnect last, also after a failure or Ctrl-C.

It does not execute commands. Orders in replies are listed under `commands`
and get no receipt; the receipts in the captured bodies name the capture's own
commands. With the default pace the capture lasts about 48 s and holds one
group and, near the end, one objective, so a rule commander on its default
interval may order nothing: `commands: []` is not a failure.

### Reading the result

| Field | Meaning |
|---|---|
| `ok` | True when every reply was one the addon accepts |
| `session_id` | The id to look for on the Sessions page; AI is off for it until granted |
| `steps[]` | One entry per request: `path`, `status`, `latency_ms`, `attempt`, `outcome`, and a summary of the `reply` |
| `totals` | Requests, retries, ticks acknowledged, full and delta bodies, latency, whether the disconnect was accepted |
| `commands[]` | Every command a tick reply carried, with its tick |
| `warnings[]` | What differed from a real session, and replies off the contract that the addon tolerates |
| `failure` | Null, or `kind`, the failing `step`, `path` and `status`, a `message`, what was `expected`, and a `hint` |

| `failure.kind` | Meaning | What to do |
|---|---|---|
| `MissingCredentials` | A value is unset, unreadable, or one the addon would refuse | Set the variables above |
| `SecretWouldBeEchoed` | A credential was on the command line or in a shown value | Move it to the environment; rotate it if it was typed into a shell |
| `AccessRefused` | Access did not admit the service token, or the app saw no service token identity | Add the Service Auth policy; check the id and secret pair and its expiry |
| `BearerRefused` | Access passed, the app answered 401 `MACHINE_AUTH_REQUIRED` | Make `STAVKA_GAME_BEARER` equal the Worker's `GAME_BEARER` |
| `ProtocolInvalidReply` | A 2xx reply the addon would discard | A defect in the app or the Commander; `expected` names the rule |
| `ReplayTimeout` | No reply within the timeout, retries included | Check the deployment and the Commander binding |
| `RequestRefused` | Another 4xx. The addon stops its bridge on it, or builds again a tick the app could not read | Read `steps[].reply.error_code`; for a 409 run again with a fresh session id |
| `OriginUnavailable` | 5xx, 408, 429 or no connection, retries included | `INGRESS_MISCONFIGURED` means `GAME_BEARER` is unset on the Worker |
| `CaptureInvalid`, `SessionReplayUsage` | The capture directory or an option is wrong | Nothing was sent |
| `ReplayInterrupted` | Stopped by the operator | The disconnect was still sent |

## Release readiness on the host

What the host showed for release 0.1 (`PRODUCT.md` M4) on 2026-12-15, game
1.9.0.42 (server build 26634883), addon at `f2c24c0`. **Measured** marks what
was run and seen; **Not shown** marks what is still assumption or untested.

### Checks

**Measured.** With the host's addon sources equal to `mods/Stavka` at
`f2c24c0` and the live server running beside it, the image's `check` command
passed `compile` in 2.6 s and `smoke` in 97 s with 134 assertions; the live
server kept running with its bridge `connected`.

**Not shown.** `pnpm mod:check` itself: it reached the host over SSH only, and
the host runs no SSH server of its own, so those two runs used the host side of
the same check. Since then `pnpm mod:check` also runs on the host itself
("Where the commands run", above).

### A retail client on the live server

**Measured.** The game client (`host/bin/game-client`, Steam already signed
in) joined a freshly started live server with `-client` and stayed about
7 minutes: the server logged `Player connected` and then `Player
disconnected`. The 40 `-logStats` lines (one every 10 s) with `Player: 1`
read 59.9–60.0 FPS (average frame time 16.7 ms), `AI` 94–117 and `AIChar`
69–87; these are 10 s samples, not a continuous measurement. The bridge stayed
`connected`. The client chose the Commander's side and an empty playable
group, deployed at the Main Operating Base and stood still; it ordered and
recruited nothing. As before, the server logged the connection as `possibly
unauthorized client` (no identity from Bohemia's backend).

### Players and load

`Player: N` in the server's `-logStats` line (every 10 s) and `player_count`
from `host-agent status` count connected clients. `AI` and `AIChar` count AI
agents and AI characters, not clients. The `stats` scenario reports the same
figures for squads spawned on a throwaway server.

**Not shown.** Several simultaneous clients: the host has one game client and
one Steam account. Real clients reach only a listed server, which needs the
packed addon, a server config, published UDP ports and a firewall and router
opening ("What is left for the operator", below).

### Packing for the Workshop

```bash
host/bin/game-client start && host/bin/game-client steam   # wait until Steam is up, signed in
pnpm mod:pack                                              # or: -- --out <new directory>
host/bin/game-client stop
```

`pnpm mod:pack` packs `mods/Stavka` of the checked-out commit into
`out/pack/<commit>/`, a directory Git ignores:

| | |
|---|---|
| `Stavka/` | The packed addon: `addon.gproj`, `data.pak` and its index `resourceDatabase.rdb`, the layout of the game's own `addons/core`. This is what a server and a player load |
| `manifest.json` | The commit, the engine's version, and path, size and SHA-256 of the three files and of every file inside `data.pak`. It is printed too |
| `workbench.log` | What Workbench said |

It publishes nothing. It stops, and leaves no output, when

- `mods/Stavka` has changes that are not in a commit: the addon comes from Git,
  not from the working tree, and without its `README.md`;
- a file of `mods/StavkaTools` is in the addon, or its project as a dependency,
  or a start parameter that only `StavkaTools` reads;
- the output directory is there already, or Git would take it in;
- Workbench does not report success, or the pack is not the commit: the task
  unpacks `data.pak` and compares every file with Git.

**It needs the game client with a Steam session, so it cannot run in CI.** Only
Workbench packs, in Arma Reforger Tools (Steam app 1874910, about 726 MB, in the
game client's Steam library); the dedicated server has no pack mode. And
Workbench packs only when a running, signed-in Steam started it. Nobody has to
be at the screen: the session of the client is kept ("The game client", "Signing
in to Steam"), and only when Steam has ended it does the owner scan a QR code
again. The task signs in nowhere. It refuses while the game or Workbench runs in
the client, and it needs no game server but the one whose network the client
joins.

What it runs in the client's container is `client/pack.sh`:

```bash
steam -applaunch 1874910 -wbModule=ResourceManager \
  -gproj 'Z:\<writable copy>\Stavka\addon.gproj' \
  -addonsDir 'Z:\<game library>\common\Arma Reforger\addons' \
  -packAddon -packAddonDir 'Z:\<output>\Stavka'
```

Bohemia documents `-packAddon` and `-packAddonDir`, in its example together with
`-wbModule=ResourceManager`
([Startup Parameters](https://community.bistudio.com/wiki/Arma_Reforger:Startup_Parameters)).
Seen here: Workbench ends by itself after the pack; it writes
`resourceDatabase.rdb` into the source directory, so it gets a copy. Steam hands
on no exit code, so the task reads in Workbench's log whether it packed
(`Packaging project successful`). `-publishAddon` and its relatives publish an update; the task never
gives them.

**Measured on 2026-12-23: no Steam, no pack.** In a container of the same image
with no network and no Steam, Workbench (build 26634956) read the addon, wrote
its index beside the sources and compiled the scripts. Then it logged
`Steamworks: SteamAPI_Init failed. Is Steam running?`, showed "Could not
initialize Steam platform." with an OK button, and ended with 255 and no
`data.pak`; with `-wbSilent` the same without the dialog. The task does not
write `data.pak` itself: the file's header holds a scrambled checksum, and a
pack that only looks like Workbench's is no use for the Workshop. A Steam that
runs but is signed out was not tried.

**Measured on 2026-12-23: the pack of `bad9559`.** Started with the client's
stored Steam session, the task took 16 s: `data.pak` of 158,664 bytes with the 18
files of the commit, and no test code. Then the packed addon ran beside
`mods/StavkaTools` as loose files on throwaway servers with no network
(`"loaded_from": "packed"`, `pak count: 1`):

- `host/bin/mod-check --addon out/pack/<commit>/Stavka --scenario compile` passed
  on the host;
- the notice smoke on Everon passed all 46 assertions at 60 FPS, as the loose
  sources did;
- the smoke on the Arland world passed all 144 assertions, so the world in the pack
  resolves by its GUID.

Against the loose run the pack's log differs in the index, below, and in nothing
else that is not chance, such as where the headquarters starts.

The pack of `f48a2eb`, made the same day after #289 took the one prefab out, has 17
files in a `data.pak` of 160,917 bytes. `compile` passed with it; the smokes were not
repeated. The real client joined a test server that ran this pack (`pnpm player`, run
`s20`): both loaded it as packed, the map named "AI (Stavka)", and `arrive` and `role`
passed. `escort` failed there, after it had passed with loose files earlier that day:
the engine dropped the squad's waypoint twice in its first 25 s (`move error STUCK`),
so the squad left its task for 300 s. Nothing in the logs points at the pack, but
`escort` has not passed with a pack yet.

**A pack has an index, loose files do not.** The engine finds a resource that
only its GUID names through the addon's `resourceDatabase.rdb`. `mods/Stavka` in
Git has none, so a server that loads it as loose files logs `could not open the
cache file '/addons/Stavka/resourceDatabase.rdb'`. For the prefab the addon had
until #289 it also logged `Wrong GUID/name for resource` and `Attempting to insert an
entity with invalid prefab resource GUID`: the server spawned it, a client did not
find it (#278). Today the addon has no prefab of its own.
**A new prefab or other resource of our own would meet the same wall wherever the
addon runs as loose files**, on the live server too. Two offline runs of the
notice smoke on 2026-12-23, which differed only in that file beside
`addon.gproj`, both passed all 46 assertions; with the file both errors were
gone.

**Not shown.** A Workshop-installed addon on a `-config` server, BattlEye
with it, and players who download it (see below). Publishing is the owner's,
from Workbench ([docs/release/workshop.md](../docs/release/workshop.md));
nothing here does it.

### BattlEye

**One line of the server's configuration, once Stavka is on the Workshop.** The image,
the unit of [server.md](../docs/release/server.md) and the ports stay as they are.

| | |
|---|---|
| Switch | `game.gameProperties.battlEye` of a `-config` server. A `-server <world>` start, as today, has no configuration and never loads BattlEye |
| The addon | From the Workshop; Unlisted is enough. `-config` refuses `-addons`, and with `-addonsDir` a packed local copy ends in `Addon was not found on workshop` |
| Ports | UDP 2001, which BattlEye shares with the game (`MasterPort 2001`), and UDP 17777 for the query. RCON stays off |
| Container | The library comes with the game and loads from the read-only volume. It connects outwards to BattlEye when the first player joins |
| A player | Sees nothing of it. One whose game runs without BattlEye is kicked with the reason, usually `Game restart required`, and starts the game through Steam |
| The log | Gets each player's IP address and Steam ID beside the name: more personal data than today |

**Measured** on 2026-12-16 on a stock `-config` server that was registered with
Bohemia: BattlEye 1.220 started, connected to its master, and one retail client played
with it for 12 minutes and was not kicked. Without a network the same configuration, also with
Stavka's packed copy and the undocumented `-addonsForceLocal`, gets as far as
`BattlEye Server: Initialized` and then stops with `Backend services are not
available` (2026-12-23), so a test slot cannot show more.

**Not shown.** Stavka under BattlEye, which is test A of
[test-plan.md](../docs/release/test-plan.md); and an update of BattlEye itself. The
library can replace its own file, which the read-only volume does not allow. If
players are kicked for an outdated BattlEye, update the game with
`host/bin/host-setup --install-game` while the server is stopped.

## What is left for the operator

As of 2026-12-23. The game, the bridge profile, the agent and the tunnel are on
the host, and the live server plays matches with them; only the operator's own
game client can join it. What is left makes it a public server, and each step
is written down where it belongs:

1. **Publish the addon to the Workshop**, from Workbench, with the owner's
   Bohemia account: [docs/release/workshop.md](../docs/release/workshop.md).
2. **Open the server to players**: the server configuration with its two
   passwords, UDP 2001 and 17777 on the router, and the unit that publishes both
   ports and loads the published addon:
   [docs/release/server.md](../docs/release/server.md), "Install it". Published
   UDP ports of a rootless container are untested on this host. The agent installs
   no build on that server (`agent/README.md`).
3. **Choose how the commands reach the host.** On the host itself they need
   nothing (above). From a developer machine they need SSH in batch mode under
   the name in `STAVKA_HOST`; a Tailscale policy that asks for a browser check
   makes them report `blocked` (`host_unreachable`) or fail rather than wait.

A new host needs its bridge profile first: `reforger/profile.example/README.md`.
The credentials in it stay on the host; nothing here reads them back.

## Findings on game 1.9.0.47

They hold on 1.9.0.42 as far as the checks show: on 2026-12-11 the same
scripts compiled and every scenario passed there (`PRODUCT.md` section 9),
the `-logStats` line has the same form, and the user agent is
`Arma Reforger/1.9.0.42 (Headless; LINUX)`. The captures under `captures/`
were made on 1.9.0.47.

- A loose addon loads with `-addonsDir <parent> -addons <guid>`; its script
  directory must be `scripts/` in lower case.
- `-config` cannot be combined with `-addons`. Use `-server <world.ent>`.
- `-server` takes a Conflict world with a loose addon loaded, no mission
  header and no `-config`: both the base game's
  `{DC924A8DDECC73AD}worlds/MP/CTI_Campaign_Arland.ent` and a loose sub-scene
  of it load in about 7 s and run `SCR_GameModeCampaign` with no player
  connected. Headquarters are assigned at once, `HQWest` and `HQEast` to
  either side; the other six bases have an owner that is not the commander's
  side, so the bridge reports them as `enemy`.
- Every base of Conflict Arland except the two headquarters is the prefab
  `ConflictMilitaryBase.et`, whose `SCR_CampaignSeizingComponent` has
  `m_bCapturingRequiresPlayer` set: with no player in the 50 m capture area
  an AI squad contests the base and never takes it. The world sets the timer
  to 15–90 s. With the requirement lifted by the addon, twelve AI took Moss
  Hill about 30 s after it was lifted and six in 103 s. Only a base in radio
  range of the attacker's headquarters can be taken: from `HQEast` that is
  Moss Hill alone at the start, the other five answer `in_radio_range=false`;
  from `HQWest` the live server's first base was Airport North.
- The engine completes a group's waypoint when a move on foot fails
  (`SCR_AIProcessFailedMovementResult`), so a waypoint that disappears is not
  proof of arrival. On the live server an attack order 440 m from the squad
  lost its waypoint 12 s after it was given; the same order sent again held.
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
