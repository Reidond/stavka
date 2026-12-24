# Guides

## For players

**What it is.** Conflict on Arland. An AI language model commands one side. You can
play against it, or on its side.

**Join**

1. You need Arma Reforger on PC, in the current public version.
2. Open **Multiplayer**. Use **Direct Join** with the code you were given, or search
   for the server's name once it is listed.
3. Enter the password if there is one. The game downloads the Stavka addon by itself.
4. Choose a side and deploy as in any Conflict match.

**What to expect**

- The commander plans in seconds, not instantly. Its soldiers are the game's own AI.
- It knows only what its squads notice. If nobody notices you, it does not know you
  are there.
- On its side you can recruit its soldiers. The rest of that squad keeps its
  orders, and a soldier you let go returns to it.
- Sometimes a simpler, rule-based commander plays. That is normal. A message on your
  screen says which one commands your side.
- When a match ends, the next one loads by itself after about a minute and a half.
  You should stay on the server. If you do not, rejoin.

**If something goes wrong**

| You see                         | Do                                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------- |
| The server is not found         | Check the code. It can change when the server restarts                                        |
| "Unable to initialize the game" | Your game and the server have different versions. Update, or wait until the server is updated |
| A BattlEye kick                 | Restart the game through Steam, then rejoin                                                   |
| You were dropped                | Rejoin and report it. Say whether a match had just ended                                      |

**Report a problem** at `https://github.com/Reidond/stavka/issues`. The Workshop page
says what to write. The page is public: no log files, no names or IDs of other
players.

**Privacy.** The addon sends the author's service the state of the match, not your
name or ID. The full list is on the Workshop page.

## For the operator

This is for the owner's own server. Nobody else can run the commander with this addon.

The pages and `pnpm stavka` need the owner's sign-in ([README.md](README.md), "Needs the
owner", step 8). Without it, on the game host,
`podman exec stavka-host-agent host-agent status` shows the server and the bridge, and
`host-agent` alone lists the other commands ([host/agent](../../host/agent/README.md)).

**Before a session**

1. Host page: the server runs and the bridge is connected. Same from a terminal:
   `pnpm stavka host status`.
2. Check that the game version is still the public one, on the game host:
   `podman run --rm localhost/stavka/reforger-server:latest public`.
   `status=moved` means players on the new version cannot join. Follow "Which build"
   in [host/README.md](../../host/README.md).
3. Models page: the caps are what you want to spend today.

**Each match**

1. Session page, **Grant AI**: a request budget and a time limit. A grant covers one
   match only, unless you choose **Later missions too**: then its budget and its time
   are for all matches of the evening, and you do this step once. Without a grant the
   rule commander plays. On HQ Commander Everon the game's own AI acts from 5 minutes
   after the start of the match until you grant.
2. Watch the decisions, their reasons and the results on the same page.
3. After the end, read or export the debrief. The Matches tab has that of every match of the evening.

**Stop the model at once:** **Revoke AI** on the session page. The rule commander
takes over, or on Everon the game's own AI. For both sides and every session at once:
**Stop all AI** on the Sessions page, in the top bar of the other pages, or
`pnpm stavka sessions stop-ai`. It names a session that did not stop. The match goes
on in both cases. To stop the game too, use **Stop** on the Host page.

**Every few days,** when nobody is playing: restart the server from the Host page. Its
memory grows with every match ([server.md](server.md), "Restart the server every few
days").

**Publish and install a new version**

1. Merge, and pack the release commit with `pnpm mod:pack`. Run the packed checks
   (`host/README.md`, "Packing for the Workshop").
2. Publish it with a higher version number ([workshop.md](workshop.md)).
3. When nobody is playing, change `version` in `~/stavka/server/config/server.json`
   on the host.
4. Restart from the Host page. Players get the new version when they join.
5. To go back, set the old version and restart.

**Install** on the Host page is not for a Workshop server: the host refuses it and
says why ([server.md](server.md), "What the host agent needs").

**Admin commands in the game chat:** `#login <password>`, then `#players`,
`#kick <id>`, `#ban create <id> <seconds>`, `#shutdown`. To restart, use the Host page.
`#restart` reloads the match in the same process. Since #173 the commander should come
back after it, as a new match (which needs a new grant unless the last one covers later
missions). That was shown offline only. The next match after a played one was shown on a
test server without players ([server.md](server.md), "After a match").

**Problems**

| You see                              | Likely cause                                                             |
| ------------------------------------ | ------------------------------------------------------------------------ |
| `Addon was not found on workshop`    | Wrong version, a Private item, or the Workshop is down                   |
| `There are errors in server config!` | A mistake in `server.json`. The log names the setting                    |
| The bridge is `stopped`              | The log line after `[Stavka]` gives the reason. Restart the server once  |
| `Profile refused: <field> …`         | That field in `stavka.json` is missing or wrong. A restart does not help |
| `Waiting: …`                         | The service does not answer or refuses the keys. The bridge keeps asking |
| No model in the next match           | The grant was for one match, or ended. The session page says which       |
| No orders at all in the next match   | Look for a new `Mission epoch` line in the log. If none, restart         |
| Players cannot find the server       | `visible` is `false`, or the router does not forward the ports           |

**Logs hold personal data.** The server log has player names and IDs. The Host page
can show it. Do not post raw logs. The game's log files go after 30 days, at the next
start of the server ([host/README.md](../../host/README.md), "What grows on the host").
