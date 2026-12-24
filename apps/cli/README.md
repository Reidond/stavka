# @stavka/cli

`stavka`: the operator's command line. Every view and action of the web UI at
`https://stavka.sands.red`, over the same operator API (`@stavka/operator-api`), as the signed-in
owner. It exists so that the owner and coding agents acting for the owner can read and control
the deployment from a terminal.

```sh
pnpm stavka --help                      # every command, grouped by the page it stands for
pnpm stavka session grant --help        # one command: its page and control, its endpoint, its flags
pnpm stavka sessions list
pnpm stavka sessions list --search arland --json
pnpm stavka session show <session> <faction>
pnpm stavka session decisions <session> <faction> --limit 5 --follow
pnpm stavka host logs --level all --contains Stavka --json
```

`pnpm stavka --help` is the list of commands; it is printed from the same table the commands are
built from, so it cannot fall behind. The groups are the web UI's pages:

| Group                | Page                       | Covers                                                                                                                                                                                                     |
| -------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions`           | Sessions                   | The list of sessions; stop all AI.                                                                                                                                                                         |
| `alarm`              | Sessions                   | What keeps the models from commanding a session you granted.                                                                                                                                               |
| `session`            | Session (the war room)     | Control strip and map, decisions, one decision end to end, commands, unmatched receipts, log, the matches that are over, debrief; grant, renew, revoke, switch mode, end mission, export, rewrite, forget. |
| `models`             | Models                     | Tiers and mapping, provider state, probe, save mapping and caps, usage.                                                                                                                                    |
| `host`               | Host                       | Status, start, stop, restart, builds, install, checks and their results, logs, doctor.                                                                                                                     |
| `whoami`, `revision` | The shell around the pages | Who the deployment says you are; which commit each service runs.                                                                                                                                           |

The dashboard keeps live sessions visible when you search history. The CLI's
`sessions list --search <text>` filters all sessions, including live ones, in both text and JSON.
Both match the session ID, mission ID, map or faction without regard to case. A disconnected session
can resume. An ended mission is final for its epoch.

## How `pnpm stavka` runs

`pnpm stavka <command>` prints only what the command prints, from the root or any package
directory. No package has a `stavka` script. The root depends on this package, whose `bin` is
`bin/stavka.mjs`, and pnpm runs a name that is not a script as a command from `node_modules/.bin`,
the root's included. A script would make `pnpm` echo `$ …` on stderr before the command's own
output, and no setting short of `--silent` on every call turns that off. `pnpm --silent stavka …`
still works.

`bin/stavka.mjs` runs `src/main.ts` under tsx in a child Node process with the caller's arguments,
working directory, terminal and exit code.

## Output and exit codes

- Text on stdout by default. `--json` prints the operator API's answer instead, as one JSON document.
- Text from the game, a log or a model is printed with no control character but the line feed and
  the tab: a terminal would obey it. Each is shown as its escape, `\x1b` in text and `\u009b` in the
  strings of `--json`, which still parse to the text as it was. So are the characters that turn the
  direction of text (`\u202e`); names in a right-to-left script are printed as they are.
  `session export --out` writes the file as the API gave it.
- What a dialog or hint of the web UI would say (what a grant authorizes, whether a debrief will use
  a model, how many players a restart drops) goes to stderr, so stdout stays the answer.
- The text says of a state what the war room and the Models page say, from the same functions: a grant
  is `spent`, `expired` or `about to end` (10 minutes or a tenth of its budget left), covers this
  mission only or later ones too (`--later-missions`) or did not reach this one, a tier at its cap
  refuses calls, a decision without an intent is `Deciding…` or says why there is none, a decision or
  command of an earlier mission names its `epoch`, and a list of decisions or commands that is cut
  says so.
- `session decisions` and `session commands` print the list of the war room. Where it is cut, the last
  line is the command that reads on (`--before <place>`). `--limit` reads as many as asked for,
  newest first. With `--json`, both have the place in `next`, `null` at the end. The last `id` is no
  such place: the war room's list is cut for each decider apart, and reading on from `next` can repeat
  a decision the list already had, but skips none.
- A failure is printed on stderr with its code and, when the CLI knows it, the command to run next.
  That includes a command line it does not understand: stdout stays empty and the message names the
  `--help` to read. A session id that starts with `-` reads as a flag; it goes after `--`, which ends
  the flags: `stavka session show -- <session> <faction>`.
- While the deployment is down Cloudflare answers in its place, with 502 to 504 or 520 to 530. The CLI
  then says that the deployment does not answer, in the words of the pages, and what to do
  (`DEPLOYMENT_DOWN`, exit 1). Another status the contract does not have is `UNEXPECTED_STATUS`.
- When the connection breaks before the answer (`REQUEST_FAILED`), a change may have been made all the
  same. The failure says so and names the command that shows it.
- With `--json` stderr is JSON too, one document per line: `{ "note" }` for a hint, and for a failure
  a last line `{ "error": { "code", "message", "kind", "hint"?, "detail"? } }`. `detail` holds the
  probes of a rejected save.
- A reader that stops early (`stavka … | head -1`) is not an error: the command ends as it would have.

| Exit | Kind           | When                                                                                                                                                                          |
| ---- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | done           | The call succeeded.                                                                                                                                                           |
| 1    | `failure`      | The app, a service behind it or the game host did not do it; a check that did not pass; an install whose bridge did not connect; a probe that did not answer `ok`.            |
| 2    | `usage`        | The command line or a setting was wrong. Nothing was sent.                                                                                                                    |
| 3    | `unauthorized` | No Access token, a token Access did not accept, or an identity that is not the owner.                                                                                         |
| 4    | `not_found`    | The session, decision, check run or build does not exist.                                                                                                                     |
| 5    | `refused`      | The contract said no (a stale epoch, no grant, a busy host, a rejected probe, a mapping saved elsewhere meanwhile, a bad request), or a destructive action was not confirmed. |

The kind of a declared error follows the HTTP status the contract gives it (401 and 403, 404, 400
and 409, anything else), read from the contract itself.

## Following

- `session decisions --follow` prints the listed decisions oldest first, then each new decision and
  each one that changed, until the mission ends. With `--json` it prints one decision per line, and a
  decision that changed is printed again whole: the last line with an `id` is how it stands. Who
  commands and whether the game is connected is said on stderr when it changes, in the words of the
  war room: `AI`, `RULES` or `DEGRADED`, and on a native commander seat `PLAYER` while a human holds
  it, else `AI`, `GAME AI` or `WAITING`; `LAST KNOWN` while the game is gone and `ENDED` once the
  mission is over. When nobody reads its stdout any more it ends at the next decision it would print.
- `host check` and `host install` read the host until the check or the install has ended.

All three wait out a network that is gone for less than two minutes and say so on stderr. After that
they exit 1 with the code of the last failed read, never with that of the check or the install.
Stopping one of them (Ctrl-C, exit 130) stops only the reading; a check or an install goes on, and the
command names the one that reads it later.

## Confirmation

Stop, restart, install, end mission, forget, revoke, stop all AI and rewrite ask for confirmation. So
do a switch to rules on a native seat, which gives the seat to the game's own AI commander, and a
grant on a native seat with squads, which act on the model's choices and spend the bases' supplies.
`stavka --help` lists them all. Without `--yes`, the CLI refuses the action unless stdin and stdout
are both a terminal: it asks on stdout, and a question must not end up in a file. Only a `y`
confirms: Enter alone means no. With `--yes` the CLI still prints what the action does. The web UI
and the CLI share the dialogs of a grant, a revoke, a forget, a switch to rules and stop all AI. The
CLI also asks before rewriting a debrief because that authorizes a model call outside any grant.

`sessions stop-ai` prints each session it stopped with what its grant had used. When one did not
answer, the others have stopped all the same: it is named first and the command exits 1
(`AI_NOT_STOPPED`). With `--json` stdout is the whole answer in both cases.

## Authentication

The CLI acts as the owner, through Cloudflare Access. It never uses the game's service token: a
service token does not authorize an operator route.

1. Once, on the machine: `cloudflared access login https://stavka.sands.red`. A browser opens, the
   owner signs in, and `cloudflared` keeps the application token.
2. Every run: the CLI runs `cloudflared access token -app=<origin>` and sends the token as the
   `cf-access-token` header, which Access verifies at the edge before the app verifies the
   identity again and checks the owner allow-list.

The CLI holds the token in memory for the run, as a redacted value. It does not print, log or store
it, and it does not relay anything `cloudflared` prints. When there is no token, or Access does not
accept it (expired), the CLI says to run the login command again and exits 3. A redirect to the
Access login page is reported, never followed. `cloudflared` asks the origin about its Access
application before it looks for the token; when that fails the CLI says that the sign-in helper could
not reach the deployment (`SIGN_IN_UNREACHABLE`, exit 1), because signing in again would not help.

| Variable             | Default                    | Meaning                                                                                                                           |
| -------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `STAVKA_ORIGIN`      | `https://stavka.sands.red` | The origin to call and to ask `cloudflared` a token for. `https` only, except a loopback address: each request carries the token. |
| `STAVKA_CLOUDFLARED` | `cloudflared`              | The `cloudflared` executable, when it is not on `PATH`.                                                                           |

Running a command against the deployment is a live operator action, like using the web UI. It is
never part of `pnpm verify` or CI.

## Parity with the web UI

"They always match" is structural:

- The contract is one package, `@stavka/operator-api`. The Worker implements it, the web UI and the
  CLI derive their typed client from it (`HttpApiClient`).
- `src/table.ts` maps every endpoint to its commands. Its keys are a type derived from the contract,
  so an endpoint without a command, or a command for an endpoint that is gone, does not compile.
  The command tree and the help are built from the table, so a command outside it does not exist.
- The texts of the web UI's dialogs and states come from the app's view modules
  (`@stavka/app/view/*`), which the CLI imports instead of repeating them.
- `pnpm verify` runs the operator parity check of `@stavka/tasks` (`tools/tasks/src/parity.ts`),
  which reads the contract, this table, the command tree and the web UI's sources, and fails when
  they do not cover the same endpoints.
- The Tear model `tear/cli/commands.tear.ts` runs `pnpm stavka` as a process against a stand-in
  origin and a stand-in `cloudflared`: every command the help lists reaches its endpoint with the
  token and exits 0, the token is never printed, an unconfirmed destructive command changes
  nothing, and without a login nothing is sent. A new command needs an entry in its table. Beside
  it, `output.tear.ts` holds what a failed command prints, `outage.tear.ts` what one prints while the
  deployment is down, `states.tear.ts` what the text says of a
  grant, a cap, a decision and an earlier mission, `asks-first.tear.ts` what is typed at a question
  on a terminal, and `follow-decisions.tear.ts` and `follow-check.tear.ts` run the commands that
  follow against the built stack.

To add an operator feature: add the endpoint to `@stavka/operator-api`, implement it in the Worker,
add the control to the web UI and the command to `src/table.ts`, in one change.

## Layout

- `bin/stavka.mjs`: the `stavka` command `pnpm stavka` runs; it starts `src/main.ts` under tsx.
- `src/main.ts`: the entry point; exit codes.
- `src/table.ts`: endpoint to commands. `src/root.ts`: the command tree and the help built from it.
- `src/commands`: one file per page.
- `src/client.ts`, `src/access.ts`, `src/settings.ts`: the client, the Access token, the settings.
- `src/output.ts`, `src/text.ts`, `src/failure.ts`, `src/usage.ts`: `--json`, `--yes`, confirmation,
  text layout, failures and their exit codes, a command line that is wrong.
- `src/follow.ts`: a read that waits out a network that is gone for a while.
