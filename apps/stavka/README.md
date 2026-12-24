# @stavka/app

The Worker `stavka-app`, the only public origin (`stavka.sands.red`, behind Cloudflare Access).
It serves the game ingress, the operator API and the operator UI.

## Layout

- `src/api`: the contract (`HttpApi`) for the game ingress. The operator API's contract is the
  package `@stavka/operator-api`, re-exported here, so the `stavka` CLI imports the same one.
- `src/worker`: the Worker. Access verification, machine bearer, handlers, static assets.
- `src/ui`: the operator SPA (React, `@ui-sdk/react` behaviours, Stavka's own tokens), built into `dist/client` and served as Worker assets.
  - `src/ui/styles.css`: the design tokens (`@theme`) and the few component classes.
  - `src/ui/kit`: the styled components every page is built from: buttons, badges, banners, panels, tables, fields, selects, dialogs.
- [App models](../../tear/app) exercise the built Worker and the war room through Tear fixtures.

## Sessions dashboard

Live sessions are connected sessions whose mission has not ended. Open the war room to follow a
session. The game server and spend summaries link to Host and Models. The session list refreshes
every five seconds, host state every fifteen seconds and spend every minute. Refresh reads all
three again. A dash means the summary has no current reading.

History separates disconnected sessions from ended missions. Search by session ID, mission ID,
map or faction. Open a session by name or expand Details for its last tick, groups and grant.
Disconnected sessions can resume, so their controls remain available under Details.

## Actions on a mission

An action that ends something in the running mission is confirmed in a dialog: `Revoke AI`,
`End mission` and, on a native seat, `Switch to rules`, which gives the seat back to the game. A
grant and `End mission` name the epoch of the mission their dialog was opened for, so when the
mission restarts while the dialog is open the Commander refuses them (`STALE_EPOCH`) and the new
mission is not touched. A revoke and a mode switch name no epoch. `Switch to AI` waits for a grant that still has time and budget. An ended
squad session has no actions; an ended native seat keeps its grant for the debrief.

The grant dialog asks what the grant covers: `This mission only`, chosen each time it opens, or
`Later missions too`, with one budget and one expiry for all of them. Under the grant the page says
which it is, the missions covered so far with the requests of each, and, when the grant did not reach
the running mission, why. While a grant waits for the next mission an ended session keeps its
actions, so that the grant can be revoked.

`Stop all AI` ends the grants of every session at once. It is a component of its own
(`src/ui/components/stop-all-ai.tsx`) in two places: the head of the Sessions page, and the top bar of
every other page, so also above the war room. It is there while the list of sessions shows a live
grant, which the bar reads every ten seconds, and while the last read of that list failed: a grant may
have been given since the one before. A disconnected session whose row could not be written when it was
granted shows no grant there, and so may bring no button; `pnpm stavka sessions stop-ai` stops it. Its
dialog says what goes on (the game) and what is still paid for. It stays open with the result: each
session that stopped and what its grant had used, and apart from those each session that did not, with
`Try again`.

`Forget session` removes a session whose game is not connected: everything the Commander stored of
it (decisions, commands and receipts, log, debrief, earlier matches, map, grant) and its row in the list. Its dialog
says so, nothing is exported first and it cannot be undone. While the game is connected the button
is off and the Commander refuses (`SESSION_CONNECTED`). The game server is not touched: a game that
connects under the same session id and faction starts a new session.

A write has a time limit like a read (30 s; longer where the server itself may take longer: 130 s
to start, stop or restart the server, 75 s for a probe and 225 s for a save of the mapping). Past it
the controls can be used again. A write whose answer was lost, by the limit or by a broken
connection, is never called failed: the page says that the change may still have been made.

A control that goes away once it has done its work leaves the keyboard in the panel it was in
(`src/ui/kept-focus.ts`), so the next Tab does not start at the top of the page.

## Decisions, commands and the debrief

The Decisions and Commands tabs show the lists of the live read. When the mission has more than they
hold, the tab's count ends in `+`, the foot of the list says that it is cut, and `Older`, `Newer` and
`Newest` turn the pages of the whole log. A page of the log is read once, and its rows keep their
places while it is open. A row that the live read has too is shown as that read last had it; a command
the game answers moves to the front of that read. When more commands have changed between two live
reads than one holds, as while the tab was in the background, the open page is read again.

The Decisions tab can show one decider at a time. It opens on the general's decisions while the
model commands, and on every decider's otherwise. Among every decider's, three or more sergeant
checks or rule rounds in a row are one line that counts them, until it is opened. A row says why the
decision ran in words (`triggerText` in `src/ui/session-view.ts`); the trigger as the Commander
stored it is the tooltip. An open decision shows its orders and what became of them first; the facts
it was given, the raw answer and the ids are closed until asked for.

A mission that had ended when the page was opened opens on the Debrief tab, across the page; "Show
the map" brings the map of its last state back.

A model writes the debrief from what the game and its players wrote, so it is not trusted.
`src/ui/markdown.ts` reads headings, emphasis, lists, quotes, code and tables into plain values, and
`src/ui/kit/markdown.tsx` shows them with the app's own elements. Links, images and raw HTML stay the
text they are written as: nothing in a debrief can be followed, loaded or run.

The exported file is read by other programs, which would load an image and show a link as its
words. The export (`src/worker/operator-handlers.ts`) writes a backslash after the `]` that a link,
an image or a link's definition goes on from, and before a `<` that could open HTML, so a Markdown
reader shows each as the text it is; no word is taken out. The characters that turn the direction of
text (U+202A to U+202E, U+2066 to U+2069) are left out, so no line reads in another order than it was
written. An address written in full stays an address, which some readers make a link of.

The Log tab is of the match that is played. The Matches tab lists every match that is over, newest
first, and opens one: its debrief, what the game reported, and its log. The debrief there can be
exported and, when no model wrote it, written once by the model, also while a later match is played
and for a match that has none. When the model was asked and did not write it, the decision log is the
text, and the exported file begins with the reason, in the words the page shows above it.

## Command line

Everything the operator UI shows and does is also a command of the `stavka` CLI (`apps/cli`), over
the same operator API: `pnpm stavka --help` lists the commands by page. `pnpm verify` fails when
the contract, the UI and the CLI stop covering the same endpoints (`tools/tasks/src/parity.ts`).
The view modules `src/ui/{format,host-view,models-view,outage-view,revision-view,session-view,stop-view}.ts` are
exported as `@stavka/app/view/*` so the CLI prints the texts the pages and dialogs show.

The CLI signs in as the owner through Cloudflare Access, never with the game's service token. Once
per machine, run `cloudflared access login https://stavka.sands.red`; after that each command asks
`cloudflared access token -app=https://stavka.sands.red` for the application token and sends it as
the `cf-access-token` header. Access verifies it at the edge and the Worker then verifies the
identity and the owner allow-list exactly as it does for the browser. The CLI never prints, logs
or stores the token. `STAVKA_ORIGIN` names another origin. See `apps/cli/README.md`.

## Response headers

Answers of the API are never stored (`cache-control: no-store`), and every answer forbids the browser
to guess another type for it (`x-content-type-options: nosniff`). The UI's files carry a
`content-security-policy` that allows scripts, fonts, images and requests of this origin only, and
no inline script (`src/worker/assets.ts`): something the UI loads from elsewhere needs a change there.

## Scripts

- `pnpm build`: build the UI into `dist/client`.
- The Worker is bundled into `dist/worker/index.js` by `pnpm --filter @stavka/tasks bundle-workers`,
  and deployed only by the production task (`pnpm run deploy:production`, `cf deploy --prebuilt`).
- `pnpm lint:tailwind`: `better-tailwindcss` checks against `src/ui/styles.css`.

## Configuration

| Name                 | Kind    | Meaning                                                              |
| -------------------- | ------- | -------------------------------------------------------------------- |
| `ACCESS_TEAM_DOMAIN` | var     | Access team domain; issuer of the JWT and origin of the JWKS.        |
| `ACCESS_AUD`         | secret  | Audience tag of the Access application. Unset: every request is 503. |
| `OWNER_EMAILS`       | secret  | Owner allow-list of operator routes, by commas. Unset: nobody.       |
| `GAME_BEARER`        | secret  | Machine bearer the addon sends. Unset: the game ingress is 503.      |
| `HOST_AGENT_BEARER`  | secret  | Bearer the host agent expects. Unset: the Host page says so.         |
| `COMMANDER`          | binding | Service binding to `stavka-commander-v2`.                            |
| `INFERENCE`          | binding | Service binding to `stavka-inference-v2`.                            |
| `ASSETS`             | binding | The built UI.                                                        |
| `HOST_AGENT`         | binding | Workers VPC service in front of the host agent, through the tunnel.  |

White space around a bearer secret is ignored. A JWT signed with a key the team's JWKS does not hold,
as just after Access rotated its key, is answered 503 `ACCESS_UNAVAILABLE`: the addon retries that,
and stops its bridge on the 401 that every other unverifiable JWT gets.

## Host

`/api/operator/host/*` is one endpoint per operation of `@stavka/host-api`, owner-only, called with
an `HttpApiClient` over `HOST_AGENT` as `fetch("http://host-agent/v1/...", init)` with
`Authorization: Bearer <HOST_AGENT_BEARER>`. The agent's own errors keep their status and code.
When there is no usable answer the Host page shows a state instead of failing:

| Code                  | Status | Meaning                                                    |
| --------------------- | ------ | ---------------------------------------------------------- |
| `HOST_NOT_CONFIGURED` | 503    | The binding or the `HOST_AGENT_BEARER` secret is absent.   |
| `HOST_UNREACHABLE`    | 502    | `fetch` threw, or a 5xx that is not the agent's.           |
| `HOST_TIMEOUT`        | 504    | No answer within the app's limit; the request was aborted. |
| `HOST_REFUSED`        | 502    | The agent answered 401: the two bearers differ.            |
| `HOST_BAD_REPLY`      | 502    | An answer outside the contract.                            |

`GET /api/operator/host/status` answers 200 with `{ reachable: false, reason, message }` for these,
because the page polls it. The app waits 15 s for a read, for a check start and for
`POST /host/server/addon/start`, and 120 s for start, stop and restart; each limit is for a
`HOST_AGENT` that never answers. After a `HOST_TIMEOUT` the host may still have acted, so the page
says to read the status before repeating an action.

`POST /host/server/addon` answers when the install has ended, the way back to the build before
included. It has no limit of its own, because the longest install depends on settings of the host
that only the agent knows: the app starts the install, reads its record every 2 s, and the agent ends
every install. No request to the host is a long one. When the app can no longer read the record, the
answer is one of the codes above, and its message says that the install was started.

The Host page installs with `POST /host/server/addon/start`, which the agent answers as soon as it
has recorded the install, and then reads `GET /host/server/addon` every 2 s until the install is
`connected`, `installed` or `failed`. No request of the page waits for the bridge, so the install's
length is bounded by the agent, not by a Worker subrequest or a browser request.
`POST /host/server/addon`, which waits inside the request, stays for callers that still use it.
`GET /host/builds` is the list the page installs from.

The page's check select is `CHECK_SCENARIOS` of `@stavka/host-api`, every entry with its one-line
summary and how long a passing run takes; under the select the page says the chosen scenario's time
limit and whether its container has a network. It sends `scenario` beside `kind`
(`startCheckRequest`), and a run is named by its `scenario`, or by its `kind` when the host agent
reports none. A new scenario needs no change in the app besides a build with the new list.

The page keeps the document's viewport bounded like every other page. Under `xl` (1280 px) its grid
is one column and is the one scrolling pane; from `xl` each of its three columns scrolls on its own
and the log scrolls inside its panel. The kit's controls keep a hidden native input that is
`position: absolute`, so every scrolling box (`hostLayout` in `src/ui/host-view.ts`, the kit's
`Pane` and `Panel`) and every field wrapper (`field` in `src/ui/kit/form.tsx`) is `relative`:
otherwise such an input is laid out against the document at its place in the content, below the
window in a tall pane, and the document itself scrolls. A new scrolling box needs `relative` too.
The war room and the Models page follow the same rule: under `lg` (1024 px) and `xl` their panels
stand one under another in the one scrolling pane, at their own height.
No test runs in a browser, so the measured check is
`document.documentElement.scrollHeight === clientHeight` on the deployed page at 1280×800,
1100×760 and 900×700.

## The alarm

`GET /api/operator/alarm` says what keeps the models from commanding the sessions the owner granted.
The Sessions page shows it above the live sessions, every other page as a chip while something is
wrong, and the CLI as `stavka alarm`.

A session is watched while it has a grant that has not expired, unless the owner switched it to the
rules. A grant that runs out in the middle of a match is told for 15 minutes, as long as that match
runs: the text says whether the rule commander or the game's own one plays now. One that runs out
after its match, or that the owner revoked, is not told.

With no such session nothing is watched, and a server that you stopped is no trouble. A crash is told
all the same, in a mission that has not ended and whose game sent something in the last 15 minutes:
the server that Podman started again begins a new mission, which ends a grant for one mission, so no
session is left to watch. That is told while the server runs again and when it stays down.

A grant for one mission whose requests are used up is told until it is renewed or revoked, and one
that ran out for its 15 minutes, also after a switch to the rules: the Commander records that switch
only for a grant that covers later missions.

| Trouble     | When                                                                          |
| ----------- | ----------------------------------------------------------------------------- |
| `commander` | The Commander does not answer. Needs no grant.                                |
| `host`      | The host agent does not answer: the host, its network or the tunnel is down.  |
| `server`    | The game server is not running.                                               |
| `crash`     | The game server went down and Podman started it again in the last 15 minutes. |
| `bridge`    | A bridge of the server has stopped, which only a restart of the server mends. |
| `scripts`   | The addon's scripts wrote an error to the log in the last five minutes.       |
| `disk`      | `doctor` warns about the host's disk (less than 10 GiB free).                 |
| `session`   | The game stopped sending or was refused, in a mission that has not ended.     |
| `grant`     | Requests used up, time run out in this match, or a match it does not cover.   |
| `model`     | No model answers, a reached spend cap included: rules or the game command.    |
| `sergeants` | The squads' fast model is off for the same reasons.                           |

A trouble's `name` is what a program may match on. Its `message` is for the owner and says a reached
spend cap or a rejected key in the words of the war room's notices (`pauseCause` in
`src/ui/pause-view.ts`). How many script errors there were is in `so_far`, beside the message, which
stays the same while they go on.

### An e-mail when nobody looks

The Worker's schedule (`triggers` in `wrangler.jsonc`) makes the same check every two minutes. A run
that finds a trouble fails with the troubles in its error, so the owner can have Cloudflare send an
e-mail when no run has succeeded for ten minutes. That also covers a Worker that no longer runs. A
restart of your own or a change of the match is over before, so neither sends one. Nor does one error
in the addon's scripts, which is told for five minutes; one that keeps coming fails every run. A
crash and a grant that ran out are told for 15 minutes, so each does send one. The end of a match is
no crash, because the game goes on in the same process (`docs/release/server.md`, "After a match").
The app sends nothing itself and needs no secret for it. Once, in the Cloudflare dashboard,
**Alerts > Monitors > Create a Monitor**: method Threshold, evaluation window 10 minutes, result `< 1`, the owner's e-mail address as destination,
and this query with the account's id:

```sql
SELECT COUNT(*) AS value
FROM logs.workersLogs
WHERE accountTag = '<account id>'
  AND scriptName = 'stavka-app'
  AND invocationType = 'cron'
  AND logType = 'cf-worker-event'
  AND level = 'info'
```

Do not count `events.workersInvocations` instead: this Worker's invocations are sampled there, so a
few good runs can be missing. Revoke the grant when the evening is over and the server is stopped,
or the alarm goes on until the grant expires, and 15 minutes longer while a match runs.

## Live view

The pages poll the operator API; there is no WebSocket, so every read passes the Access gate
like any other request. `usePolled` (`src/ui/hooks.ts`) keeps a read going for as long as the page
is open:

- Every read has a timeout (30 s by default; the war room 8 s), after which its fetch is aborted
  and it counts as failed. `request` (`src/ui/client.ts`) always resolves, whatever the call does.
- After a failed read the next one waits 1, 2, 4 s and so on, up to 30 s (the war room 8 s).
- While the deployment is down Cloudflare answers in its place, with 502 to 504 or 520 to 530. The page
  then says that the deployment does not answer and what to do (`DEPLOYMENT_DOWN`,
  `src/ui/outage-view.ts`), as the CLI does.
- A heartbeat every second starts a read whose timer a background tab lost, and replaces a read
  that outlived its timeout without settling.
- Reads stop while the page is hidden. When it is shown again, restored from the back-forward
  cache or back online, and the last good read is older than the interval, a read starts at once
  and replaces one still hanging from before.
- A value read without an interval is read in the same way until one read succeeds, and then not
  again.

The shell shows no page until it has read who is signed in (`GET /api/operator/me`). That read
has the war room's timeout and backoff (8 s each) and is tried again until it succeeds, so a tab
opened while the API cannot be reached (the network is down, the Worker is restarting, the laptop
woke before its network) signs in by itself once the API answers. Until then the page says the
API could not be reached, or that the account is not an owner, with the reason and when it tries
again; `Try again now` reads at once.

Every read of the war room is the whole `SessionDetail`, so the first read after a gap brings the
whole view up to date. While the view is current the header says when it was read ("Updated 3 s
ago"). Once it is not, the control strip gets a View cell (`src/ui/live-view.ts`): `STALE` once the
last good read is older than two intervals and two seconds or one read failed, `DISCONNECTED` after
two failed reads in a row, each with the time of the read shown and when the next try is;
`Reconnect now` reads at once. Of an ended session the strip says `ENDED`, not who had control; a
session whose server is gone says `LAST KNOWN`.

A game whose last call was refused reads `REFUSED` in the strip and `Refused` in the list of
sessions, and a banner on both says when, the Commander's message and what to do (`refusalNotice` in
`src/ui/session-view.ts`, also in the CLI): the addon stops on a refusal and does not try again. The
one exception is a tick the app could not read (`refusal.undecoded`): the addon builds it again, so
the strip reads `TICK REFUSED` and the banner says to look at the server's log before a restart.

Ages, the time a grant has left and a seat that reads `SILENT` go by the deployment's clock, which its
answers carry (`serverNow` in `src/ui/format.ts`), on the page and in the CLI: the owner's own clock
may be minutes off.

A value that has not been read is shown as unknown or as being read, never as zero or empty. Text
that changes with the clock or a count ("again in 5 s", "3 script errors so far") stands outside the
alert it belongs to (`ticking` of the kit's `Banner`), so a screen reader reads an alert out once, not
every second. It also reads out that the alarm came, on every page but Sessions, which has the alert;
that a grant is about to end; and, on the Host page, the server's new state. A `role="status"` is read
out only when text comes into it later, so each of these is on the page before it has any.

## Pages

Each page names itself in the browser tab's title, a war room by its side and session. Following a
link leaves the keyboard on the link, or on the page's content when the link went away with the
page it was on. Every control has an accessible name, the markers of the map included; that of an
objective or a contact says where it is, to the nearest 100 m.

The war room is worked without a mouse. The map, the groups, the decisions and the commands are each
one stop for Tab, so a press or two leads past any of them however long it is. Inside, the up and
down arrows, `Home` and `End` go from marker to marker or from row to row (`src/ui/kit/rows.tsx`);
on the map typing the start of a name does too, and `Enter` chooses the marker. `Clear selection`
leads back to it. When the squad or contact the keyboard is on is lost, the keyboard moves to
another marker.

## Revision

`GET /api/operator/revision` (owner-only) answers `{ app, commander, inference, state }`: the commit
each service was deployed from. The app reads its own from the variables the production task sets
(`STAVKA_COMMIT`, `STAVKA_COMMIT_SHORT`, `STAVKA_COMMIT_DIRTY`, `STAVKA_DEPLOYED_AT`; see
`@stavka/inference-api`) and the other two from `GET /v1/revision` over `COMMANDER` and `INFERENCE`,
5 s each. A service that does not answer is `null`. `state` is `match`, `mismatch` (two services
name different commits) or `unknown` (a service did not answer or has no stamp). The shell shows
the app's short commit at the foot of the navigation rail; hovering or clicking lists all three,
and a mismatch or a dirty build is drawn as a warning.
