# Deploying and rolling back with a game running

For the author's deployment. [AGENTS.md](../../AGENTS.md), "Production
deployment", has the commands. This file says what a deployment and a rollback
cost a match that runs through them.

Proven on 2026-12-23 on built Workers in workerd, the deployed `6c9e3fc` against
main up to `c3629e9` (#378), on one storage directory. What was only read says
so.

## Before you deploy

- **Deploy between matches, or accept one lost model call.** A Worker answers
  with its new code at once. The production task uploads the Commander with
  `--durable-objects-code-update-mode immediate`: each of its objects that is
  awake restarts once, with the new code, at the deployment (from Cloudflare's
  documentation and the pinned `cf`, not tried on the account).
  - The restart ends a model call that is open. It is charged at the most it can
    cost and made again at once.
  - A debrief being written is replaced by the one from the rules three minutes
    later. The owner can have it written again.
  - Ticks go on. The addon sends a tick that got no answer again after 2 s and
    gets the stored answer.
- **Do not deploy while a debrief is being written**, also with nobody playing.
  The restart above ends it; Cloudflare's default would have let it finish.
- **An upload without that option is a deferred one**: by hand, or by a
  production task from before it had the option. A Durable Object that a game or
  an open page keeps awake then goes on with the code it has for up to five
  minutes before it restarts. Until then the decisions, commands and matches
  pages and Forget answer 500 for that session.
- **Inference is always uploaded deferred.** Its Worker only passes requests on
  to its object, so in a running match inference as a whole is the older one for
  up to five minutes. The newer Commander and the newer app each work with it
  (run as pairs).
- **The addon and the host agent need no order with the Workers.** Those of the
  release before work with the new Workers, and the new ones with the old
  Workers. The exceptions are the next two points and an app rolled back under a
  newer addon.
- **Update the host agent before the game server restarts on a new addon.** The
  alarm reads the bridges from the agent, and an agent older than 0.6.0 reports
  none for a server with both HQ seats on.
- **A Commander from #378 on: deploy the addon first, or both while nobody
  plays.** Its rules retire worn squads, also with players in the game (the
  Commander of #378 itself only when the game reports no living player of the
  faction). They rely on the addon to refuse beside a player
  (`cannot_despawn_now`, #332). An addon from before #332 removes the squad at
  once, so squads vanish in front of players (read, not run). For the same
  reason roll the addon back past #332 behind this Commander only on a server
  without players.

## After you deploy

- **Probe the general's model, then look once whether its instructions are
  read from the prompt cache.** With the general on
  `anthropic/claude-opus-5.6`, `pnpm stavka models probe commander` sends the
  cache marker: `ok` means it is accepted. `failed` with a text about the
  request means it is refused and every decision of a general would fail: make
  the inference version before it live again ([AGENTS.md](../../AGENTS.md),
  "Production deployment"), or set `PROMPT_CACHE` to `"off"` in
  `services/inference/wrangler.jsonc` and deploy. After a seat's second
  decision, the `inference call` line of that call in the inference Worker's
  log has `cache_read_tokens` above zero; AI Gateway's log of gateway
  `default` shows the same as `usage.cache_read_input_tokens`
  ([services/inference/README.md](../../services/inference/README.md), "Prompt
  cache").

## Before you roll back

- **Roll the app back only between matches while the game server runs a newer
  addon.** The app answers a tick with a key it does not know with 400.
  - An addon from before #369 stops its bridge on that until the game server
    restarts.
  - One from #369 on builds the tick again, at most a minute apart, and gets the
    same answer until the app is forward again. After three of them a native
    seat goes back to the game's own commander (read in the addon, not run).
  - Known case: an app from before #243 under an addon from after it, at the
    first task of a native seat that ends. A match that starts after the
    rollback is not affected.
- **Pause the alarm's monitor before the app goes back past #314.** A version
  rollback does not take the app's cron trigger away (from Cloudflare's
  documentation, not tried). An app from before #314 has no handler for it, so
  every run fails, and the monitor
  ([apps/stavka/README.md](../../apps/stavka/README.md), "The alarm") sends its
  e-mail after ten minutes.
- **Roll the app back no further than the version that ran on 2026-12-24.** A
  Worker version keeps the secrets it was uploaded with, and the game's key
  (`GAME_BEARER`) was replaced since the versions before that one were made.
  An older version checks the game against the key of its time and answers
  every call of the game with 401 (read from the account's versions on that
  day, not tried). Cloudflare refuses a rollback to a version whose secret
  differs unless the command names `--bypass-deployment-checks` (from the
  pinned `cf`, not tried): do not add it for the app. The same holds after
  every later change of that key.
- **Put an earlier addon build back with `pnpm stavka host install <build>
  --wait-seconds 180`, on an empty server.** `pnpm stavka host builds` lists
  the builds the host has. The install restarts the game server on the build,
  which ends a running match, and waits for its bridge
  ([host/agent/README.md](../../host/agent/README.md), "The way back from a
  build that does not work").
  - The bridge connects: exit 0.
  - The server crashes on the build, or its bridge stays silent where the
    bridge of the build it replaced was connected: the agent goes back to the
    replaced build once. The command fails and says whether that one connected
    again.
  - Its bridge stays silent, and the bridge of the replaced build was not
    connected either, or the server was down before: the earlier build stays,
    the command exits 1, and the agent restarts nothing more. The build is
    then hardly the cause: look at the profile's credentials, the Access
    policy and the Commander (`pnpm stavka host logs`).
- **Restart the game servers after the Commander went back past a protocol
  addition.** A running game keeps sending the reports the newer Commander asked
  it for, and the older one refuses every tick that carries one (400).
- **Roll the Commander back with `--durable-objects-code-update-mode
  immediate`.** Cloudflare keeps that setting with no Worker, so every
  `cf workers deployments create` has to name it; the commands the production
  task prints after a failed upload do. With it the rollback reaches a running
  match in one step, like the deployment. Without it the Worker is the older
  one at once and an object that is awake up to five minutes later, with the
  same restart.

## What each part loses

A rollback loses no session. An older Commander and inference read what newer
ones stored and drop what they do not know. Nothing below is deleted.

- **Addon, back to `6c9e3fc`**, on the game server's next start. Besides the
  squads that vanish beside players (above), with the Workers of today (read in
  both addons, not run):
  - A refused key (401 or 403) stops the bridge at once, until the next mission
    starts. The newer addon asks again for ten minutes first.
  - A grant that ends stops the HQ bridge: the seat goes back to the game's own
    commander, and a new grant in the same match does nothing. The newer addon
    lends the seat and goes on asking.
  - A tick that a script error cut off stops the bridge ("Empty protocol
    envelope"). The newer addon builds the tick again (#369) and answers the
    order as failed (#412).
  - `player_faction` in the profile is not read: players may join every side.
  - The HQ seat's squads are not kept awake. With a player on the server, squads
    far from every player stand still and take nothing.
  - `intent`, `players_debrief`, `report_ended_tasks` and `report_hq_facts` are
    not read: no line of the general on the map, no popups, no lines on the end
    screen, and the general hears neither how its tasks ended nor the win rule
    and what squads and supplies it has.
  - Direct squads: `max_active_units` is the profile's number, whatever the
    engine's AI limit holds, and no squad is refused at that limit.
- **App.** The decisions, commands and matches pages and Forget, until it is
  forward again.
- **Commander.** A grant for later missions: it ends with the running mission.
  The same pages and Forget answer 502 from a newer app.
- **Commander, back past #326.** It answers 500 to every tick of a session that
  stored a name ending in a no-break space, until the newer one is back.
- **Commander, back past #351.** The newer one moves a session's `debrief` and
  `earlier_matches` documents into its `matches` table when the session's object
  first starts. The older one does not read that table.
  - It shows neither that debrief nor the earlier matches. With the newer one
    they are back.
  - A debrief being written at the rollback is not shown either and cannot be
    written again there. The newer one ends it with the one from the rules,
    which the owner can have written again.
  - A match that ends under the older one comes back with its debrief and
    without its result.
  - The older one lets the owner end an ended match a second time, at one more
    `stavka/heavy` call. Going forward again, that debrief replaces the moved
    one.
- **Commander, back past #378.** It forgets that the game refused to remove a
  squad, and that a squad just left. Forward again the rules ask for the refused
  squad once more without waiting their five minutes. Ticks and the session's
  pages answer as before.
- **Inference.** Nothing stored. The older one does not show `usage.lost`.
- **Host agent** (`host/bin/agent-update`, and `--rollback`). Nothing of the match:
  the game does not use the agent. The Host page does not answer while the agent
  restarts, and an install that ran at that moment reads "interrupted": install
  again. Each of 0.5.0 and 0.7.0 reads the other's data directory, also when the
  change comes in the middle of an install (run on copies, 2026-12-24).
