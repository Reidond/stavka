# Test plan for release 0.1

Answers the open parts of milestone M4 and question S8. Every test needs Stavka on
the Workshop, at least Unlisted.

| Test | Shows                                  | Needs                           | Time   |
| ---- | -------------------------------------- | ------------------------------- | ------ |
| A    | Workshop install, BattlEye, one client | The host's own game client      | 30 min |
| B    | Players can join from the internet     | The owner on another connection | 15 min |
| C    | Several clients at once                | The owner and three friends     | 45 min |
| D    | Disconnect and reconnect               | The same people                 | 20 min |
| E    | Match end and the next match           | The operator, one client        | 30 min |
| F    | 8 groups per side                      | Two clients or more, Everon     | 60 min |
| G    | The live group ceiling                 | Four clients, Arland            | 2 h    |

The host can run one real client, with one Steam account. C, D and G need other
people. Each person needs their own copy of the game.

## Rules for every test

- Record the addon version, the game version and the commit of the deployment
  (`pnpm stavka revision`).
- The host must be quiet: load below 8, free memory above 16 GB, no swapping. In an
  earlier run a busy host caused a client timeout that had nothing to do with the
  game. Check with `uptime; free -g; vmstat 5 3`.
- Use `-logStats 1000` in the test unit, for one sample a second.
- Stop at the first server crash or bridge stop, and keep the log.
- Keep logs in `~/stavka/logs/release/` on the host, never in Git. They hold player
  names and IDs. Ask the friends before you keep them.

Save this once on the host as `~/stavka/bin/server-stats.sh`. It prints the numbers
the pass conditions use. It was tried on 2026-12-23 on a log of the live server:

```bash
#!/bin/sh
# usage: server-stats.sh <log> [from HH:MM:SS] [to HH:MM:SS], times as in the log (UTC)
t=$(mktemp); trap 'rm -f "$t"' EXIT
awk -v a="${2:-00:00:00}" -v b="${3:-23:59:59}" '
  /FPS: [0-9.]+, frame time/ {
    if (!match($0, /[0-9][0-9]:[0-9][0-9]:[0-9][0-9]\.[0-9]+/)) next
    at = substr($0, RSTART, 8); if (at < a || at > b) next
    match($0, /FPS: [0-9.]+/);    f = substr($0, RSTART + 5, RLENGTH - 5)
    match($0, /max: [0-9.]+/);    m = substr($0, RSTART + 5, RLENGTH - 5)
    match($0, /Player: [0-9]+/);  p = substr($0, RSTART + 8, RLENGTH - 8)
    match($0, /AIChar: [0-9]+/);  c = substr($0, RSTART + 8, RLENGTH - 8)
    print f, m, p, c }' "$1" > "$t"
n=$(wc -l < "$t"); [ "$n" -gt 0 ] || { echo "no samples"; exit 1; }
at() { cut -d' ' -f"$1" "$t" | sort -n | sed -n "$(( (n - 1) * $2 / 100 + 1 ))p"; }
echo "samples=$n fps_p5=$(at 1 5) worst_frame_p99_ms=$(at 2 99)"
echo "players_min=$(at 3 0) players_max=$(at 3 100) ai_median=$(at 4 50) ai_max=$(at 4 100)"
```

**The server passes** when, over the measured time, `fps_p5` is at least 30 and
`worst_frame_p99_ms` is at most 100. These limits were set before the first
capacity run in December. For comparison, the stock server with one client ran at
60 FPS with a worst frame of 21 ms.

Use the game's own log file. `podman logs` prints the same lines without times:

```bash
mkdir -p ~/stavka/logs/release && chmod 700 ~/stavka/logs/release
cp "$(ls -td ~/stavka/server/profile/logs/logs_* | head -1)/console.log" ~/stavka/logs/release/<test>.log
sh ~/stavka/bin/server-stats.sh ~/stavka/logs/release/<test>.log 18:05:00 18:35:00
```

## A. Workshop install and BattlEye

1. Start the server as in [server.md](server.md), "Install it".
2. Read the log:

   ```bash
   podman logs reforger-server 2>&1 | grep -E 'JSON is Valid|6A4B4D6187F605E0|not downloadable|BattlEye Server:|registered with address|Direct Join Code|\[Stavka\]|SCRIPT +\(E\)'
   ```

3. Join with the host's client. It must not use `-client`, which skips Bohemia and
   BattlEye. Steam in the client must be signed in: the owner does that with a QR code
   ([host/README.md](../../host/README.md), "The game client"):

   ```bash
   host/bin/game-client restart
   host/bin/game-client steam -applaunch 1874880 -window -noSplash -logStats 1000
   ```

   In the game open Multiplayer, Direct Join, and enter the code. Let it download
   Stavka. Take a side and deploy.

   If the client finds the server but cannot connect, the router may not send traffic
   for its own public address back inside. For this test only, set `publicAddress` to
   `127.0.0.1` and restart both. The December test ran that way.

**Pass:**

- `JSON is Valid`, the Stavka GUID loaded from `/profile/addons`,
  `BattlEye Server: 'Initialized`, a registered address and a Direct Join code. No
  script errors.
- The bridge says `Commander connected`, and there is no `Profile refused` line.
- `Authenticated player` and `authentication passed` with an identity that is not
  `0x00000000`.
- `BattlEye Server: 'Connected to BE Master'` once the player is in. The player stays 15
  minutes with no kick, and no BattlEye line says `update`: the library cannot replace
  itself in the read-only volume ([host/README.md](../../host/README.md), "BattlEye").
- The Host page shows one player. Stop, start and restart from the page work.
- The session page shows Arland's eight bases, as the server with the local addon
  does. A base outside the commander's radio range reads `neutral` until one of its
  squads is there. That is on purpose.

## B. From the internet

The owner joins from another connection, for example a phone hotspot, with the
Direct Join code and the password. Then set `visible` to `true`, restart, and find
the server by name in the browser.

**Pass:** both ways work, and a player with a wrong password is refused.

## C. Several clients

1. Grant AI: `pnpm stavka session grant <session> OPFOR --budget 500 --minutes 60`.
   The session page has the same control. `pnpm stavka whoami` must work first.
2. Four or more players join within five minutes. Two on each side. Play 30 minutes.
3. One player on the commander's side recruits a soldier from one of its squads,
   keeps them two minutes, then lets them go.
4. Run `server-stats.sh` for the 30 minutes.

**Pass:** the server limits hold with `players_min` of 4 or more; nobody is kicked
or dropped; the bridge stays connected; the squad keeps its orders with one
soldier fewer, and is whole again after the soldier is let go.

Record each player's own FPS and ping, and anything that looked wrong.

## D. Disconnect and reconnect

| Step                             | How                                                                                                     | Pass                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Normal leave                     | Leave by the menu, rejoin                                                                               | Back in the match within 2 minutes                                                                |
| Game killed                      | End the game process, start it, rejoin                                                                  | The same. The server drops the old connection                                                     |
| Network lost                     | On the host's client: `podman pause stavka-game-client`, wait 60 s, `podman unpause stavka-game-client` | The server logs a timeout and keeps running. The player can rejoin                                |
| Player with a recruited soldier  | Recruit, then end the game process                                                                      | The soldier is back in the squad within 2 minutes                                                 |
| Server restarted with players on | Restart from the Host page                                                                              | The server is back within 3 minutes with a new epoch. Players can rejoin. No old match is resumed |

After each step check that the bridge is connected and that `Player:` in the log
matches the number of people.

## E. Match end and the next match

1. Let a match end by victory, with AI granted and one client in the match.
2. Leave the client connected and wait. The next match should load after 75 to 95
   seconds, in the same process.
3. Grant AI again. A grant without `--later-missions` does not cover the second match.
   With it, do not grant: the model commands the second match by itself, and the session
   page lists both matches under the grant.

**Pass:** the session page shows a debrief; the log shows `Mission epoch` with a
higher number and `Starting new playthrough`; the bridge connects; the commander
gives orders in the second match. On Everon the session page also shows who won. On
Arland it does not: the service does not ask for the result there. Then restart the
host's unit once and check that no old match comes back.

**Pass for the player:** the client is in the second match without joining again. The
Host page counts no restart by Podman. If the client is dropped, note how: the rest of
the test still counts, and the texts for players have to say it ([guides.md](guides.md),
[workshop-page.md](workshop-page.md)).

Until now the next match was shown on a test server without a player and without the
deployed services ([server.md](server.md), "After a match").

## F. Eight groups per side

Only the Everon scenario has a commander on both sides, with `hq_mode`, `hq_dual`
and `hq_squads` on. Turn `hq_construction` on too. Without it a side cannot build at
new bases or bring supplies, and stays near its first two teams.

**It cannot work with full squads.** 24 squads of six are 144 soldiers, and the
server stops at 128. Twelve teams of four a side would fit, but a seat has at most
eight: 32 soldiers, a quarter of the limit (`mods/Stavka/README.md`, "A seat's
share"). Supplies limit it
too. A team costs 300 and a headquarters holds at most 1,000, so each side starts
with one team and the crew of its first build, as it keeps supplies for the players
and the build, and gets more only by taking bases.

1. Two or more clients join. Within 5 minutes of the start of the match, grant AI to
   both sides with `pnpm stavka session grant <session> BLUFOR` and the same for
   `OPFOR`. With squads on, the command asks for a confirmation; `--yes` skips it.
2. Play until the number of teams stops rising for 10 minutes, or 60 minutes pass.
3. Read the counts:

   ```bash
   for side in US USSR; do podman logs reforger-server 2>&1 | grep "Capacity v1 f=$side " | tail -1; done
   ```

   `live` is the number of teams, `refused_res` counts refusals for supplies,
   `refused_cap` those at the AI limit.

**Pass:** eight on each side, a seat's most, for 10 minutes within the server limits, with at
most 10% `stuck`. **If the game's supplies stop it earlier,** the result is "N per
side, limited by supplies". That is an answer, not a failure of the server.

This test spends model budget. One recorded Everon decision cost 0.2 US cents, on
the model used before 2026-12-22. Today's model has not been measured there. The
daily cap on the Models page is the upper limit.

## G. The live group ceiling (question S8)

Known: without players or fighting, the server ran 128 AI soldiers at about 1 ms a
frame. In a fight the processor is the limit: on Boat, without players, a frame took
9 ms of its 16.7 with 64 soldiers, and 96 never kept 60 FPS. Open: the same with
players.

Run it on Arland with the rule commander, so it costs nothing. Do not grant AI.

1. For each step set `max_groups` in `stavka.json` to 8 and then 12. Set `manpower` to
   six times that plus 12: 60 and 84. The commander always keeps 12 in reserve, so the
   default of 48 pays for only six squads at the start. Restart after each change.
   More steps show nothing new: the addon never has more than ten whole squads of six,
   half of the 128, so that players can hire soldiers.
2. Four players join and stay near the fighting.
3. Wait until the session page shows no more new squads. Let 3 minutes pass, then
   measure 10 minutes. Note the lowest number of squads alive in that time.
4. Stop at the first step that fails. Repeat the last step that passed on a fresh
   start.

**A step passes** when the server limits hold, nobody is dropped, and at most one
squad in ten is stuck.

**The ceiling** is the largest number that passed twice. Write it on the
[Workshop page](workshop-page.md) as "N squads of six, with P players connected", and
in S8 in PRODUCT.md. If 12 passes, write "ten whole squads, the addon's maximum".

The FIA counts toward the 128 too, and its patrols appear until the limit is full. On
Everon, players at two places were enough for that ([server.md](server.md), "The 128
AI soldiers"). So the addon may find no room for all the squads of a step. Record
`ai_max` with every step.

## After the tests

Put the server back to `-logStats 10000` and the normal `max_groups` and `manpower`.
Fill in the page, publish 0.1.1, and update S8 and milestone M4 (section 11) in
PRODUCT.md.
