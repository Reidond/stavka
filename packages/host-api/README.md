# @stavka/host-api

The contract of the host agent on the game host (`PRODUCT.md` section 9.3), as
the Stavka app calls it through the Cloudflare Tunnel binding `HOST_AGENT` and
as the agent's own CLI calls it in process. Schemas and an `HttpApi` definition
only; `host/agent` implements it with `HttpApiBuilder` and `apps/stavka` calls
it with `HttpApiClient`.

```ts
import { HostApi, HostAgentAuth, ServerStatus, CheckRun, LogPage } from "@stavka/host-api";
```

| Group     | Id             | Endpoint                      | Input                 | Success              |
| --------- | -------------- | ----------------------------- | --------------------- | -------------------- |
| `server`  | `status`       | `GET /v1/server`              | —                     | `ServerStatus`       |
| `server`  | `start`        | `POST /v1/server/start`       | —                     | `ServerStatus`       |
| `server`  | `stop`         | `POST /v1/server/stop`        | —                     | `ServerStatus`       |
| `server`  | `restart`      | `POST /v1/server/restart`     | —                     | `ServerStatus`       |
| `server`  | `installAddon` | `POST /v1/server/addon`       | `InstallAddonRequest` | `InstallAddonResult` |
| `server`  | `startInstall` | `POST /v1/server/addon/start` | `InstallAddonRequest` | 202 `InstallState`   |
| `server`  | `installState` | `GET /v1/server/addon`        | —                     | `InstallProgress`    |
| `builds`  | `listBuilds`   | `GET /v1/builds`              | —                     | `BuildList`          |
| `checks`  | `startCheck`   | `POST /v1/checks`             | `StartCheckRequest`   | 202 `CheckStarted`   |
| `checks`  | `listChecks`   | `GET /v1/checks`              | —                     | `CheckList`          |
| `checks`  | `getCheck`     | `GET /v1/checks/:run_id`      | —                     | `CheckRun`           |
| `observe` | `logs`         | `GET /v1/logs`                | query `LogQuery`      | `LogPage`            |
| `observe` | `doctor`       | `GET /v1/doctor`              | —                     | `DoctorReport`       |

## Decisions

- **These thirteen operations are the whole surface.** No endpoint takes a command,
  an image, a container name or a path. The only free identifiers are `build`
  and `run_id`, both `Slug`: 1–64 characters of letters, digits, `.`, `_`, `-`,
  starting with a letter or digit, never containing `..`.
- **Every endpoint carries the `HostAgentAuth` middleware**: HTTP bearer
  (`Authorization: Bearer …`), failing with 401 `UNAUTHORIZED`. The agent
  provides the implementation and compares in constant time. A client adds the
  header itself (`HttpApiClient` with `transformClient`); the bearer is a
  Worker secret on the app, never in the contract or the UI.
- **Errors are `{ code, message }` with an HTTP status**, as in the other
  contracts: 400 `BAD_REQUEST`, 401 `UNAUTHORIZED`, 404 `RUN_NOT_FOUND` /
  `BUILD_NOT_FOUND`, 409 `BUSY` / `SERVER_MISSING` / `ADDON_FROM_WORKSHOP`,
  503 `PODMAN_UNAVAILABLE`, 500 `INTERNAL`. A request the contract refuses is
  a 400 whose message names the part that is wrong (`HostAgentRefusedRequest`).
- **Lifecycle calls return the `ServerStatus` after the action** and are
  idempotent: starting a running server or stopping a stopped one is a
  success. A `missing` server (container never created on the host) is a 409
  `SERVER_MISSING` for start, stop, restart and install; `status` reports it
  as `state: "missing"` with a 200. The agent never creates the game server
  container; that is the host unit's job.
- **Unknown is `null`, never omitted**, in everything the agent returns.
  `game_version`, `addon_build`, `player_count` and `bridge_connected` are
  `null` until the agent can read them from the container's labels and log.
- **`ServerStatus.bridge` is the bridge's state for the current server
  process**, read from the addon's own lines in the server log:
  `{ state, mission_epoch, stopped_http_status, stopped_reason, last_line_at_ms }`
  with `state` one of `connecting` (the bridge started), `connected` (the
  Commander accepted it and nothing since says it stopped), `stopped` (the
  addon gave up, after the HTTP status in `stopped_http_status` or for the
  reason in `stopped_reason`; it stays stopped until the server restarts) and
  `unknown` (no bridge line of this process that the agent could read). It is
  `null` when the server is not running. The field was added in agent 0.3.0
  and is optional, as `addon_source` is, so that the reply of an older agent
  still decodes; `bridge_connected` is kept for older callers and is
  `bridge.state === "connected"`. `bridgeStopCause` and `bridgeStopMessage`
  give the usual cause of a stop by its status (401/403: credentials or the
  Access policy; 409: a replayed epoch; 400: a body the Commander refused).
- **`ServerStatus.bridges` (agent 0.6.0) are the bridges of a server with both
  HQ seats on** (`hq_dual`), which runs one for each side: the fields of
  `bridge` and `side`, `US` or `USSR`. A third one with `side: null` is a
  bridge that stopped with a line that does not say whose it was. `bridge` is
  then the one that is worst off (stopped, then unknown, connecting,
  connected), its side in front of `stopped_reason`, so `bridge_connected` and
  an install's `connected` hold only when both are connected. The list is empty
  on a server with one bridge, `null` when the server is not running, and
  optional, so that the reply of an older agent still decodes. An older app
  ignores it and shows `bridge`. `bridgeStops` gives every stop, one for sides
  that stopped for the same reason.
- **`ServerStatus.script_errors` (agent 0.7.0) are the errors in the addon's own
  scripts since the server process started**: `{ count, partial, last }`, with
  `last` the newest one as `{ at_ms, reason, file, line }`, or `null` when there
  was none. `partial` says that the agent did not read the whole log, so there
  may have been more. It holds the engine's reason and the place in the script
  and no line of the log, which may name a player. It is `null` when the server
  is not running, and optional, so that the reply of an older agent still
  decodes: the app and the CLI then say nothing of errors. What counts is in
  `host/agent/README.md`, "Script errors".
- **`ServerStatus.restarts` (agent 0.8.0) is how often Podman started the server
  again by itself**, after a crash, since somebody last started it: a start,
  restart or install through the agent and a boot set it to 0. It counts crashes
  only because the server's unit says `--restart=on-failure:5`: with `always`
  Podman would count a normal exit too. The state is
  `running` after such a start, so this number is the only sign that every
  player was dropped and a new mission began. It stays when Podman has given
  up and the server is `failed`. It is `null` when there is no container or
  Podman does not say, and optional, so that the reply of an older agent still
  decodes: the app, the CLI and the alarm then say nothing of it.
  `restartsTitle` and `RESTARTS_COST` are the words for it.
- **`installAddon` installs a build that is already on the host** (by `build`
  id, under the agent's builds directory), restarts the server and waits up to
  `wait_seconds` (default 90, at most 300) for the bridge to connect.
  `connected` means it did; `installed` means the server was restarted on the
  build but the bridge did not connect: the wait ran out, or the bridge stopped
  or the server did not stay up, in which cases the wait ends at once and
  `message` (and the `message` of the recorded `InstallState`) says why. When
  Podman gave no answer at the end of the wait, `message` says that it is not
  known, and `server` is what the agent last saw.
  `failed` (agent 0.5.0) means the host went back to the build that ran before,
  because the server crashed on the new one, or its bridge did not connect
  where the one before was connected, or, from agent 0.9.0 on, the game ended by
  itself on it, which is what a build that does not compile does (code 0); `message` says which, to which build, and
  whether that one connected, and `server` is the server after that. It goes
  back once per install and never with `wait_seconds` 0. The rule is in
  `host/agent/README.md`, "The way back from a build that does not work".
  Uploading a build through
  this API is not in the contract: builds reach the host by the modding loop
  (`pnpm mod:deploy`), and the Host page lists and installs them.
- **Nothing is installed on a server that would not run it.** `addon_source`
  (agent 0.5.0) says where the game server loads the addon from: `build`, the
  directory installs go to, or `workshop`, the published addon that its server
  configuration names. On `workshop` both install calls are a 409
  `ADDON_FROM_WORKSHOP` that has changed nothing, and `addon_build` is `null`.
- **An install can be started without waiting for it.** `startInstall` takes
  the same request, answers 202 as soon as the install is recorded as
  `running`, and refuses what `installAddon` refuses (404 `BUILD_NOT_FOUND`,
  409 `SERVER_MISSING`, `ADDON_FROM_WORKSHOP` or `BUSY`). `installState`
  returns the host's one install record, `{ install: InstallState | null }`: `running`, then
  `connected`, `installed` or `failed` with a `message`. Every install is
  recorded there, including `installAddon`'s and the CLI's. A caller behind a
  proxy with a response-header timeout uses this pair; the app does, because a
  wait of up to 300 s inside one request is not known to pass Cloudflare's
  edge (see `host/agent/README.md`).
- **`listBuilds` returns the builds on the host, newest first, at most 50**
  (`MAX_BUILDS`), with `truncated` when there are more. A `Build` is its id,
  `created_at_ms`, `size_bytes`, `installed`, and `commit`, `label` and `dirty`
  as its upload recorded them, each `null` when it did not. `keep` is the
  agent's retention setting: at every install it keeps the installed build
  and the newest `keep` and removes the rest. There is no operation that
  uploads or deletes a build.
- **The contract only grows.** The three operations above were added after
  the first deployment; nothing was changed or removed, so an app built from
  the earlier contract keeps working against a newer agent. An error code or a
  status it does not know reads as `HOST_BAD_REPLY` there, so the app is
  deployed before the agent when one is added.
- **A check is asynchronous.** `startCheck` returns 202 with a `run_id`;
  `getCheck` returns the run, whose `status` is `queued` or `running` until it
  reaches one of the four terminal values of `PRODUCT.md` section 9.4:
  `passed`, `failed`, `blocked` or `timeout`. One check runs at a time on the
  host; a second `startCheck` is a 409 `BUSY`. `listChecks` returns recent
  runs, newest first, bounded by the agent.
- **The check scenarios are one list**, `CHECK_SCENARIOS` in
  `src/scenarios.ts`: name, a one-line summary, how long a passing run takes,
  the run's time limit, the network its container gets and its `kind`. The
  agent, its CLI, the Host page and `pnpm mod:check` read it; `tools/tasks`
  imports the module by path, since it imports nothing itself. A test holds
  the names against the `case` of `host/reforger/check.sh`. Adding a scenario
  is one entry.
- **`scenario` was added beside `kind`, not in place of it.**
  `StartCheckRequest.kind` stays `compile | smoke` and required;
  `scenario` is optional and one of the list, and decides when present
  (`startCheckRequest(scenario, build)` builds the request). `CheckRun` has
  `scenario` as open text and `timeout_seconds`, both optional, so a reader
  built from an older list still decodes a run of a scenario it does not
  know; `runScenario(run)` falls back to `kind` for a run of an older agent.
- **`CheckRun` is flat**: diagnostics (`file`, `line`, `message`), assertions,
  timings (`step`, `ms`), `source_hash` and `game_version` sit on the run and
  are empty or `null` until it finishes.
- **Logs are filtered and bounded on the host.** Defaults: `source=server`,
  `level=error`, `limit=100`; the limit is at most 500 and a line at most
  2,000 characters. `contains` is a case-insensitive substring, not a
  pattern. `source=check` needs `run_id`. `truncated` says older matching
  lines were dropped, or that the log is longer than what the agent searched.
  Query values arrive as strings and are decoded by
  `LogQuery`.
- **Doctor never fails for a sick host**: it returns 200 with `ok: false` and
  one finding per problem. 503 is only for "the agent cannot reach Podman at
  all" on the other endpoints; doctor reports that as a finding. While the
  server runs there is one for its bridge (agent 0.6.0): `bridge`, or
  `bridge-US` and `bridge-USSR` with both HQ seats on, a warning when that one
  stopped or the log does not tell. The `server` finding is a warning while
  the status calls the server `failed`, and `ok` for one that runs or was stopped.
- **Times are epoch milliseconds** in fields ending `_at_ms`, as elsewhere.
