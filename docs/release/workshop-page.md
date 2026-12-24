# Workshop page text

Paste the two text blocks as they are. They are plain text, because nobody has seen
yet how the publish dialog shows formatting. The text assumes the Arland scenario.

For 0.1.0 nothing in it is a gap. After the tests in [test-plan.md](test-plan.md),
replace the lines under NOT PROVEN YET with the measured numbers, in 0.1.1.

Bohemia's limits: name 30 characters, summary 1,024, description 5,000.

## Fields

| Field      | Value                                |
| ---------- | ------------------------------------ |
| Name       | `Stavka`                             |
| Version    | `0.1.0`                              |
| Visibility | Unlisted                             |
| Category   | The closest to "AI" or "Game mode"   |
| Tags       | `AI Conflict commander LLM PvE coop` |

## Summary

```text
An AI language model commands the enemy side in Conflict on Arland. It decides which bases to attack and hold, and the game's own AI soldiers carry out the orders. Made for one public server run by the author. On any other server this addon does nothing.
```

## Description

```text
Stavka puts an AI language model in command of one side in Conflict on Arland. You can play against it, or on its side.

This is an early test. It is made for one server, run by the author. You can install it anywhere, but on another server you get normal Conflict, because the commander is a service only the author's server can use. There the addon writes one line in the server log that says it is off, and does nothing else.

WHAT YOU SEE
- Squads of six AI soldiers that attack, take and defend bases on foot.
- Small patrols of the game's own FIA, mostly around the bases they hold at the start.
- If you join the commander's side, you can recruit its soldiers. The rest of the squad keeps its orders, and a soldier you let go returns to it.

HOW THE COMMANDER WORKS
- Every second or two the server reports what the commander's own squads notice.
- A language model chooses what to attack, hold or give up. This takes about ten seconds, so it plans; it does not aim or shoot.
- A second, faster model picks how each squad reacts.
- Ordinary code checks every order before it reaches the game.
- The commander does not see the whole map. It knows about you only when one of its squads notices you, and it forgets after a while.
- The author switches the model on for each match. When it is off or does not answer, a simple rule-based commander plays instead. A message on your screen tells you which of the two commands your side. If you play against it, a message tells you once that your enemy has such a commander, but not which one is playing.
- If the author's whole service is down, the squads get no new orders until it is back.

WHAT IT DOES NOT DO
- It does not change how the game's AI moves, aims or fights.
- It does not use vehicles.
- It does not talk to players or read chat or voice.
- It does not run on other people's servers.

REQUIREMENTS
- Arma Reforger on PC, in the current public version. Consoles are not supported.
- No other addon. The game downloads this one for you when you join.

NOT PROVEN YET
- Only one real player at a time has been on a server with this addon. Several players at once are not tested.
- It has not been tested with BattlEye, or over the public internet.
- Nobody has measured how good the commander is against people.
- No match has been won by the model from start to end.

KNOWN LIMITS
- AI squads sometimes get stuck, or take a long time to reach a base.
- The game server allows 128 AI soldiers in total. The commander has far fewer.
- When a match ends, the next one loads by itself after about a minute and a half. If you are dropped, join again.
- The server is not always on.

PRIVACY
While the commander runs, the server sends this to the author's service, hosted on Cloudflare:
- the bases and who holds them;
- the commander's squads: position, strength and orders;
- enemy soldiers and vehicles its squads notice: kind, position and time. One of them can be you, but nothing says who you are;
- how many players are on the commander's own side;
- that a player took over a squad, but not which player;
- the shape of the terrain.
The service passes a summary to AI providers to get decisions. Today these are Anthropic, which keeps requests for 30 days, and TypeSafe.
The addon does not send names, Steam or platform IDs, IP addresses, chat or voice.
Decisions, orders, events, match results and debriefs older than 60 days are deleted when a new match starts.
Like every Arma Reforger server, this one also writes a log with player names and IDs. Only the operator can read it, on the server or through a private web page. Bohemia Interactive and BattlEye handle your data under their own policies.

REPORT A PROBLEM
Open an issue at https://github.com/Reidond/stavka/issues. It is public and needs a free GitHub account. Please write:
- the date and time, with your time zone;
- which side you played, and the base or place on the map;
- what you saw and what you expected;
- the addon version and the game version.
A screenshot or a short video helps. Do not post log files, names or IDs of other players, or the server's password.
Cheating and abuse: use the game's own report function.

The source code is at https://github.com/Reidond/stavka.

This is a free, unofficial fan project. It is not made or approved by Bohemia Interactive.
```

## Change notes for 0.1.0

```text
First release. An AI commander for one side in Conflict on Arland, on the author's server only.
```

## If the scenario is HQ Commander Everon

Replace these parts:

- "Conflict on Arland" becomes "Conflict: HQ Commander on Everon".
- "Squads of six AI soldiers" becomes "Teams of four AI soldiers".
- Remove "A second, faster model picks how each squad reacts", and TypeSafe under
  PRIVACY. This scenario has no second model.
- "This takes about ten seconds" becomes "This takes about three seconds".
- The two lines from "The author switches the model on" become "The author switches
  the model on for each match. When it is off or does not answer, the game's own AI
  commander plays. A player can also take the commander role at any time."
- "It does not talk to players or read chat or voice" becomes "It does not read
  chat or voice. It tells the players of its own side who commands (the AI, the
  game's own AI or a player) and, on the map, in one line what the AI wants.
  When the match is over, the end screen tells both sides in two or three lines
  what the AI wanted."
- "It does not use vehicles" becomes "It uses trucks only to carry supplies and
  build bases", if construction is on.
- Under PRIVACY, "the shape of the terrain" becomes "supplies, buildings and who
  won".

## Where the statements come from

- What the addon sends: `mods/Stavka/scripts/Game/Stavka/StavkaSnapshot.c` and the
  schemas in `packages/protocol/src`. The player manager is read only to count the
  players on the commander's own side. The other side's count is always sent as 0.
- "Who won" is not in the Arland text: the service asks only an HQ session for the
  result (`report_outcome` in `services/commander/src/session/engine.ts`).
- The times and the 30 days: PRODUCT.md, the table of the Opus 5.6 decision, and
  [services/inference](../../services/inference/README.md).
- NOT PROVEN YET: [README.md](README.md), "Blocked", and PRODUCT.md section 11, "M4.
  What is shown and what is missing".
- The server log on the Host page: `host/agent/src/log-lines.ts` filters lines by
  level and text. It does not remove names.
- Deletion: `services/commander/src/session/session-repository.ts` deletes old tick
  replies and unmatched receipts and, when a mission starts, decisions, commands,
  events and matches older than 60 days (`pruneLog`).
