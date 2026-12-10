# @stavka/host-api

The contract of the host agent on the game host (`PRODUCT.md` section 9.3), as
the Stavka app calls it through the Cloudflare Tunnel binding `HOST_AGENT` and
as the agent's own CLI calls it in process. Schemas and an `HttpApi` definition
only; `host/agent` implements it with `HttpApiBuilder` and `apps/stavka` calls
it with `HttpApiClient`.

```ts
import { HostApi, HostAgentAuth, ServerStatus, CheckRun, LogPage } from "@stavka/host-api";
```

| Group     | Id             | Endpoint                  | Input                 | Success              |
| --------- | -------------- | ------------------------- | --------------------- | -------------------- |
| `server`  | `status`       | `GET /v1/server`          | —                     | `ServerStatus`       |
| `server`  | `start`        | `POST /v1/server/start`   | —                     | `ServerStatus`       |
| `server`  | `stop`         | `POST /v1/server/stop`    | —                     | `ServerStatus`       |
| `server`  | `restart`      | `POST /v1/server/restart` | —                     | `ServerStatus`       |
| `server`  | `installAddon` | `POST /v1/server/addon`   | `InstallAddonRequest` | `InstallAddonResult` |
| `checks`  | `startCheck`   | `POST /v1/checks`         | `StartCheckRequest`   | 202 `CheckStarted`   |
| `checks`  | `listChecks`   | `GET /v1/checks`          | —                     | `CheckList`          |
| `checks`  | `getCheck`     | `GET /v1/checks/:run_id`  | —                     | `CheckRun`           |
| `observe` | `logs`         | `GET /v1/logs`            | query `LogQuery`      | `LogPage`            |
| `observe` | `doctor`       | `GET /v1/doctor`          | —                     | `DoctorReport`       |

## Decisions

- **These ten operations are the whole surface.** No endpoint takes a command,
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
  `BUILD_NOT_FOUND`, 409 `BUSY` / `SERVER_MISSING`, 503 `PODMAN_UNAVAILABLE`,
  500 `INTERNAL`.
- **Lifecycle calls return the `ServerStatus` after the action** and are
  idempotent: starting a running server or stopping a stopped one is a
  success. A `missing` server (container never created on the host) is a 409
  `SERVER_MISSING` for start, stop, restart and install; `status` reports it
  as `state: "missing"` with a 200. The agent never creates the game server
  container; that is the host unit's job.
- **Unknown is `null`, never omitted**, in everything the agent returns.
  `game_version`, `addon_build`, `player_count` and `bridge_connected` are
  `null` until the agent can read them from the container's labels and log.
- **`installAddon` installs a build that is already on the host** (by `build`
  id, under the agent's builds directory), restarts the server and waits up to
  `wait_seconds` (default 90, at most 300) for the bridge's connected marker.
  `connected` means the marker appeared; `installed` means the server is up on
  the build but the marker did not appear in time. Uploading a build through
  this API is not in the contract: builds reach the host by the modding loop
  (`pnpm mod:deploy`), and the Host page lists and installs them.
- **A check is asynchronous.** `startCheck` returns 202 with a `run_id`;
  `getCheck` returns the run, whose `status` is `queued` or `running` until it
  reaches one of the four terminal values of `PRODUCT.md` section 9.4:
  `passed`, `failed`, `blocked` or `timeout`. One check runs at a time on the
  host; a second `startCheck` is a 409 `BUSY`. `listChecks` returns recent
  runs, newest first, bounded by the agent.
- **`CheckRun` is flat**: diagnostics (`file`, `line`, `message`), assertions,
  timings (`step`, `ms`), `source_hash` and `game_version` sit on the run and
  are empty or `null` until it finishes.
- **Logs are filtered and bounded on the host.** Defaults: `source=server`,
  `level=error`, `limit=100`; the limit is at most 500 and a line at most
  2,000 characters. `contains` is a case-insensitive substring, not a
  pattern. `source=check` needs `run_id`. `truncated` says older matching
  lines were dropped. Query values arrive as strings and are decoded by
  `LogQuery`.
- **Doctor never fails for a sick host**: it returns 200 with `ok: false` and
  one finding per problem. 503 is only for "the agent cannot reach Podman at
  all" on the other endpoints; doctor reports that as a finding.
- **Times are epoch milliseconds** in fields ending `_at_ms`, as elsewhere.
