# @stavka/commander-api

The contract of the private Commander service as the Stavka app calls it over
the service binding. Schemas and an `HttpApi` definition only; `services/commander`
implements it with `HttpApiBuilder` and `apps/stavka` calls it with
`HttpApiClient`.

```ts
import { CommanderApi, SessionDetail, GrantRequest } from "@stavka/commander-api";
```

| Group      | Id             | Endpoint                                                  | Payload             | Success           |
| ---------- | -------------- | --------------------------------------------------------- | ------------------- | ----------------- |
| `game`     | `connect`      | `POST /v1/game/connect`                                   | `ConnectRequest`    | `ConnectResponse` |
| `game`     | `map`          | `POST /v1/game/map`                                       | `MapRequest`        | `Acknowledgement` |
| `game`     | `tick`         | `POST /v1/game/tick`                                      | `TickRequest`       | `TickResponse`    |
| `game`     | `disconnect`   | `POST /v1/game/disconnect`                                | `DisconnectRequest` | `Acknowledgement` |
| `operator` | `listSessions` | `GET /v1/sessions`                                        | —                   | `SessionList`     |
| `operator` | `getSession`   | `GET /v1/sessions/:session_id/factions/:faction`          | —                   | `SessionDetail`   |
| `operator` | `grantAi`      | `PUT /v1/sessions/:session_id/factions/:faction/grant`    | `GrantRequest`      | `SessionSummary`  |
| `operator` | `revokeAi`     | `DELETE /v1/sessions/:session_id/factions/:faction/grant` | —                   | `SessionSummary`  |
| `operator` | `setMode`      | `PUT /v1/sessions/:session_id/factions/:faction/mode`     | `ModeRequest`       | `SessionSummary`  |
| `operator` | `getDebrief`   | `GET /v1/sessions/:session_id/factions/:faction/debrief`  | —                   | `Debrief`         |

## Decisions

- **The game group carries protocol messages unchanged**, as JSON. The app's
  ingress owns everything about the engine's transport (Access, the machine
  bearer, the form-urlencoded label, the 900,000-byte limit, the
  `EMPTY_REQUEST_BODY` reply) using `decodeGameBody` from `@stavka/protocol`,
  and forwards the decoded value. The Commander routes to its Durable Object
  by the body's `session_id` and `faction`; there is no session in the path
  and so no path/body mismatch to handle.
- **The Commander does not authenticate.** It has no public route; the app is
  its only caller. `GrantRequest.granted_by` is the Access identity the app
  verified.
- **Errors are `{ code, message }` with an HTTP status**: 400 `BAD_REQUEST`,
  404 `SESSION_NOT_FOUND`, 409 `STALE_EPOCH` / `TICK_REPLAYED` /
  `GRANT_REQUIRED`, 500 `INTERNAL`. The app decides what the addon sees;
  remember the addon stops on any 4xx except 408 and 429, so a stale epoch
  stopping the bridge is intended and a 5xx is retried with the same body.
- **A repeated tick is a success**, not an error: the same `tick_id` with the
  same body returns the stored `TickResponse`.
- **A grant is one object per session and faction**: `mission_epoch`,
  `request_budget`, `expires_at_ms`, `granted_by`. `PUT` replaces it, `DELETE`
  removes it, and both return the `SessionSummary`. A grant for another epoch
  than the session's is a 409 `STALE_EPOCH`.
- **`setMode` accepts `rule` or `llm`.** `degraded` is entered and left by the
  Commander. `llm` without a live grant is a 409 `GRANT_REQUIRED`.
- **`SessionDetail` is the whole war room in one read**: summary, mission,
  resources, groups, objectives, contacts, decisions and receipts, newest
  first, bounded by the Commander. Live updates poll it; a WebSocket or a
  paged log is a later addition, not a change to this shape.
- **A decision log entry** has an overall `intent`, and `orders` each with
  their own one-line `intent` and an `outcome` of `rejected` (by the planner),
  `queued`, `accepted`, `completed` or `failed`. The full log record of
  `PRODUCT.md` section 5.4 (raw input and output) is not in this contract yet;
  add a `getDecision` endpoint when the Session page needs it.
- **`Debrief.status`** is `unavailable` until the mission ends, then
  `writing`, then `ready` with `markdown`, or `failed`.
- **Times are epoch milliseconds** in fields ending `_at_ms`. Unknown values
  are `null`, never omitted, in everything the Commander returns.
