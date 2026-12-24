# @stavka/commander-api

The contract of the private Commander service as the Stavka app calls it over
the service binding. Schemas and an `HttpApi` definition only; `services/commander`
implements it with `HttpApiBuilder` and `apps/stavka` calls it with
`HttpApiClient`.

```ts
import { CommanderApi, SessionDetail, GrantRequest } from "@stavka/commander-api";
```

| Group      | Id              | Endpoint                                                  | Payload             | Success            |
| ---------- | --------------- | --------------------------------------------------------- | ------------------- | ------------------ |
| `game`     | `connect`       | `POST /v1/game/connect`                                   | `ConnectRequest`    | `ConnectResponse`  |
| `game`     | `map`           | `POST /v1/game/map`                                       | `MapRequest`        | `Acknowledgement`  |
| `game`     | `tick`          | `POST /v1/game/tick`                                      | `TickRequest`       | `TickResponse`     |
| `game`     | `disconnect`    | `POST /v1/game/disconnect`                                | `DisconnectRequest` | `Acknowledgement`  |
| `game`     | `undecoded`     | `POST /v1/game/undecoded`                                 | `UndecodedCall`     | `Acknowledgement`  |
| `operator` | `listSessions`  | `GET /v1/sessions`                                        | —                   | `SessionList`      |
| `operator` | `stopAllAi`     | `DELETE /v1/sessions/grants`                              | —                   | `StoppedAi`        |
| `operator` | `getSession`    | `GET /v1/sessions/:session_id/factions/:faction`          | —                   | `SessionDetail`    |
| `operator` | `forgetSession` | `DELETE /v1/sessions/:session_id/factions/:faction`       | —                   | `ForgottenSession` |
| `operator` | `grantAi`       | `PUT /v1/sessions/:session_id/factions/:faction/grant`    | `GrantRequest`      | `SessionSummary`   |
| `operator` | `revokeAi`      | `DELETE /v1/sessions/:session_id/factions/:faction/grant` | —                   | `SessionSummary`   |
| `operator` | `setMode`       | `PUT /v1/sessions/:session_id/factions/:faction/mode`     | `ModeRequest`       | `SessionSummary`   |
| `operator` | `getDebrief`    | `GET /v1/sessions/:session_id/factions/:faction/debrief`  | —                   | `Debrief`          |

The `operator` group also has `listDecisions`, `listCommands`, `getDecision`, `listMatches`,
`getMatch`, `endMission` and `rewriteDebrief`, each described below.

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
  remember the addon stops on each of these 4xx, so a stale epoch
  stopping the bridge is intended and a 5xx is retried with the same body.
- **`refusal` says why a game was refused.** The addon stops on a 400 or a 409
  and logs the status only, so the session keeps the last one: which call, the
  status, the Commander's own message and when. The refused call changes
  nothing else. A message the app cannot decode never reaches the Commander:
  the app sends its session, faction, epoch and call, and nothing more of it,
  as `undecoded`, and the refusal says so. On such a tick the addon does not
  stop: it builds the tick again. A body that names no session, one over the size
  limit and one without the right credentials are kept nowhere, and neither is
  a refusal of a session the Commander does not have, nor one of an earlier
  epoch, or of none that can be read, while the running one is connected: that
  is a straggler, and the game that plays is fine. The key goes with the next
  connect or tick that is accepted.
- **A repeated tick is a success**, not an error: the same `tick_id` with the
  same body returns the stored `TickResponse`.
- **`listSessions` never leaves out a session that plays or has a grant.** It
  returns every connected session, then every other one whose grant has not
  expired, then the 200 others that changed last, each kind newest first.
  Connected is what the summary says while the last tick, or without one the
  connect, is under a minute old. A session publishes its row when something
  changes and every 10 s while it ticks. A row is dropped 60 days
  after its last change, and after one day when its session never sent a
  tick, but not before the grant it shows has expired; the registry looks for
  such rows at most once an hour, before a publish or a list, whichever comes
  first. That drops the row only: the session keeps what it stored, answers
  under its own path and is listed again when its game comes back. A session
  that is not connected and has no such grant can still be past the 200: it is
  listed again when its game connects.
- **`forgetSession` removes a session that is not connected**: everything its
  object stored, its earlier matches included, and its row in the list. While
  its game is connected (the summary's `connected`) it is a 409
  `SESSION_CONNECTED` and nothing is touched. A session and faction that
  stored nothing is a 404, unless only a row was left of it: that row goes and
  the answer is the 200. A game that connects under the same names afterwards
  starts a new session, also in the same mission epoch. A game that was only
  silent connects no second time and uploads its map no second time: its next
  tick starts the new session, as what the game connected as in that epoch,
  with its native seat (`hq_mode`, `hq_squads`, `hq_construction`), its
  doctrine and its map. All the object keeps is that, and the numbers the
  session's commands and model requests had reached. A game that connects
  afterwards gets none of it but the numbers: it sends its own map, or none.
  The new session goes on from those numbers, because the game holds a receipt
  for every command id and the inference service an answer for every request id: no
  `c<epoch>-<seq>` and no request id of these names comes twice. By the same
  numbers it knows the squads that its own spawns of that epoch raised
  (`g-c<epoch>-<seq>`), so it can still send a worn one away. The answer
  to a model call that was still out when the session was forgotten is
  dropped, whether or not a new session has begun by then.
- **A grant is one object per session and faction**: `mission_epoch`,
  `request_budget`, `expires_at_ms`, `granted_by`. `PUT` replaces it, `DELETE`
  removes it, and both return the `SessionSummary`. A grant for another epoch
  than the session's is a 409 `STALE_EPOCH`.
- **`stopAllAi` ends the grant of every session** as `DELETE` on that one grant
  does. It asks every session with a row in the list, also one `listSessions`
  leaves out and whatever the row says, because the row can be older than the
  session's last grant: all at the same time, and each for at most 5 seconds.
  The answer is a 200 also when some fail: `stopped` has each session that had a
  live grant, as it is now and with that grant as it ended (`requests_used`
  counts the calls still out, and the requests of a sergeants' round that the
  stop kept from leaving); `not_stopped` has each session that failed, was
  silent or answered outside its contract, with the grant its row last showed
  and why. An expired grant that could still pay for a debrief is ended and not
  listed. A second call finds nothing more to stop. It is a 500 only when the
  list of sessions itself cannot be read within 5 seconds: then no session was
  asked.
- **`GrantRequest.later_missions` lets a grant go on to the next epochs.**
  Absent, the grant ends with its epoch. `true`, its `mission_epoch` moves to
  each epoch that starts while it has time and budget, `requests_used` counts
  over all of them, and `AiGrant.missions` lists each one with its own count, at
  most `GRANT_MISSION_LIMIT` (50). `AiGrant.rules` is set by `setMode` to
  `rule` and cleared by `llm`: the next epoch starts in that mode. When an epoch
  starts that the grant does not cover, it stays on its last epoch with
  `AiGrant.ended` saying why: `expired`, `spent`, or `other_kind` (the native
  seat, its squads or its construction, not as granted). It covers no epoch
  after that.
- **`setMode` accepts `rule` or `llm`.** `degraded` is entered and left by the
  Commander. `llm` without a live grant is a 409 `GRANT_REQUIRED`.
- **`SessionSummary` says why a model path is paused.** `degraded` is set while
  the general's tier is limited, unauthenticated or failing (the mode is then
  `degraded`, or `llm` again during the one-call retry; on a native seat it
  stays `degraded` until that call succeeds); `sergeants_suspended`
  is set while only the sergeant tier is, and the mode stays `llm`. Each is a
  `ModelPause`: `reason`, `since_ms`, `until_ms` (when it is tried again) and
  `flagged` (a key was rejected; the operator has to act). `SessionDetail.notes`
  is the session's own log of mode changes, newest first, at most 50. All three
  keys are optional on the wire: a Commander from before them sends none.
- **`listMatches` and `getMatch` are the matches that are over.** A restart of
  the game starts a new mission epoch, and `notes` and `summary.outcome` start
  empty with it. `GET …/matches` lists the matches before it, newest first, and
  the current one once it has ended: epoch, map, last tick and outcome, at most
  `LIST_PAGE_LIMIT` at a time; `before` is the `next` of the page before.
  `GET …/matches/:mission_epoch` is one `MatchDetail`: the same, its notes, its
  timeline of what the game reported and its `Debrief`. The current epoch can be
  read too, as it is now. An epoch with no tick, no outcome and no debrief is
  not kept, also under a grant, so a game that dies at every start pushes no
  match out; it is a 404 `MATCH_NOT_FOUND`. A match from an older Commander has
  what that one kept: no `timeline`, and a debrief only if it was the last one.
  Its `map_name` is `null` when nothing but that debrief was kept.
- **`endMission` is the owner's end of a mission**: `POST …/end` with the
  `mission_epoch` (another epoch is a 409 `STALE_EPOCH`) and `ended_by`, the
  Access identity the app verified. The Commander marks the mission ended,
  drops orders it has not sent, decides nothing more in that epoch and starts
  the debrief. It is idempotent and returns the `SessionSummary`.
- **`Debrief.cause` says what started it**: `mission_ended` (the addon's
  disconnect), `operator` (`endMission`), or `disconnected` / `timed_out` for
  a granted session that had logged a decision and went away without ending
  the mission. The last two are interim: one per epoch, replaced by the
  debrief of a later `mission_ended` or `operator` end of the same epoch. A
  session without a grant in the epoch, or without a decision, gets none.
- **`Debrief.without_model` says why no model wrote it**: `no_grant` (none for
  the epoch, or revoked), `budget_spent`, `grant_expired` (interim debriefs
  only: a final one may make its one `stavka/heavy` call after the grant's
  expiry) or `model_failed`, with what inference answered in
  `Debrief.model_error`. When that answer was a limit and no failure,
  `Debrief.model_limit` names it: `reason` is `rate_limit`, `usage` or
  `spend_cap`, and `reset_at_ms` is when inference expects it to lift, or
  `null`. At `spend_cap`, the daily spend cap of `stavka/heavy`, no model was
  asked. `Debrief.rewritable` is true for a match that is over
  when no model wrote its debrief and the owner has not asked for it yet, also
  for an earlier match that is `unavailable`, and for an interim debrief a
  model wrote when the game reported again after it was started (`model` is
  then set and `rewritable` true). All four keys are optional on the
  wire. While the model writes, `markdown` is the text without a model: it is
  what stays if the model fails.
- **`getDebrief` answers the last debrief there is.** The game starts the next
  mission epoch about a minute after a mission ends. Until that epoch has a
  debrief of its own the last one stays, with `Debrief.earlier_mission_epoch`
  saying which epoch it is of. It is `unavailable` only in a session that never
  had one. `getMatch` answers that of any match.
- **`rewriteDebrief` is the owner's one heavy call for such a debrief**:
  `POST …/debrief/rewrite` with the `mission_epoch` of the match, the current one
  or an earlier one (a later epoch is a 409 `STALE_EPOCH`), and `requested_by`,
  the Access identity the app verified. It needs no grant and is charged to
  none; it answers the `Debrief` as it now stands (`writing`, with the text
  without a model, which an earlier match that had none gets here) and a 400 when there is nothing to
  rewrite. A call that no model answered may be asked again: one inference
  refused before any provider (the spend cap, no saved model, no price, a
  call it did not send in time: `failure: "not_started"`), one a provider's
  limit answered (`limited`), and one lost in a restart of the Commander;
  at the spend cap it is refused the same way until a higher cap is saved or
  the cap's day ends, and the debrief it leaves has `model_limit` again.
- **`SessionDetail.decisions` is bounded per decider** (`DECISION_LIST_LIMITS`:
  200 for the general, 100 each for the rule commander and the sergeants),
  merged newest first, so sergeant entries cannot push the general's out.
- **`SessionDetail` is the whole war room in one read**: summary, mission,
  resources, groups, objectives, contacts, decisions and receipts, newest
  first, bounded by the Commander (the 200 commands that changed last). Live
  updates poll it; a WebSocket is a later addition, not a change to this shape.
  `older` says where its lists end: a cursor for each decider and one for the
  commands, `null` where nothing is left out.
- **Lists that go on**: `GET …/decisions` and `GET …/commands` read the whole
  log, newest first, at most `LIST_PAGE_LIMIT` (100) at a time. `before` is a
  cursor from `next` or `older`, `next` is `null` on the last page, and `actor`
  keeps the decisions of one decider. Decisions stand where they were made.
  Commands are ordered by their last change, so one that changes while the log
  is read moves to the front. A cursor that is none, and a `limit` outside 1 to
  100, is a 400.
- **A decision log entry** has an overall `intent`, and `orders` each with
  their own one-line `intent` and an `outcome` of `rejected` (by the planner),
  `queued`, `accepted`, `completed` or `failed`. The full log record of
  `PRODUCT.md` section 5.4 is read one decision at a time with `getDecision`.
- **`getDecision` is one decision end to end**: `GET …/decisions/:decision_id`
  returns a `DecisionDetail`: the same `entry`, the `input` the decider was
  given, the model's `raw_output` before validation (`null` when no model
  answered), and each order with the planner's `verdict` (`accepted`,
  `rejected` when refused at decision time, `dropped` when its queued command
  was taken back before sending), the `verdict_reason`, the proposed `params`
  and the `command` it became, a `ReceiptEntry` with the addon's answer.
  Logged values are indented JSON text of at most `DECISION_JSON_LIMIT`
  characters; `truncated` says the log holds more. An unknown decision is a
  404 `DECISION_NOT_FOUND`.
- **A receipt entry is one command the Commander queued**, and its `order`
  says what was ordered and why: the protocol `command`, the `intent`, the
  `state` and the addon's `answer`. `state` is the Commander's own tracking:
  `queued`, `sent`, `resent` (sent again after the resend interval with no
  receipt), then the addon's `accepted`, `completed` or `failed`, or `expired`
  when the Commander closed the command without a terminal receipt
  (`receipt_timeout` after the last resend, `epoch_ended` on a new mission
  epoch, `hq_grant_ended` when the owner changed the grant or the mode before a
  selection on the native seat was answered, `mission_ended` when the mission
  ended before any answer). A receipt that comes after `receipt_timeout` or
  `mission_ended` replaces it. `answer` is the addon's status
  and reason and is `null` until it reports. The older `status` and `reason` fields are unchanged.
- **`unmatched_receipts` are receipts for command ids this session did not
  send** in the epoch they arrived in: an id it never issued, one of an earlier
  epoch, or an order the planner rejected before it reached the addon. The
  Commander acts on none of them. It keeps the newest
  `UNMATCHED_RECEIPT_LIMIT` (128: twice the 64 commands of one reply, so a
  full reply's worth of foreign commands keeps both receipts each) per session
  and faction, newest first, each with the addon's `status` and `reason`, the
  `mission_epoch`, the `tick_id` that first carried it and `received_at_ms`. A
  receipt the addon repeats is kept once. They are in `SessionDetail` rather
  than behind their own endpoint: at the bound they add about 20 kB to a read
  the war room already makes.
- **`ReceiptEntry.order` and `SessionDetail.unmatched_receipts` are optional
  keys.** The Commander always sends them; they are optional only so that an
  app built on this contract still decodes a Commander deployed before it (the
  services deploy one after another and roll back one by one). A reader
  treats a missing key as "not known", not as empty.
- **`Debrief.status`** is `unavailable` until the mission ends, then
  `writing`, then `ready` with `markdown`, or `failed`.
- **Times are epoch milliseconds** in fields ending `_at_ms`. Unknown values
  are `null`, never omitted, in everything the Commander returns.
