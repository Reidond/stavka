# Workshop page text

Gaps in `[brackets]` wait for a test in [test-plan.md](test-plan.md). For 0.1.0,
while the item is Unlisted, write "not measured yet" in them. The text assumes the
Arland scenario.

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
Stavka puts an AI language model in command of one side in Conflict on Arland. You and your friends play against it.

This addon is made for one server, run by the author. You can install it anywhere, but on another server you get normal Conflict, because the commander is a service only the author's server can use.

WHAT YOU SEE
- Squads of AI soldiers that attack, take and defend bases on foot.
- Smaller patrols of the game's own FIA around bases nobody holds yet.
- If you join the commander's side, you can recruit its soldiers. A squad you take over stops getting its orders until you let it go.

HOW THE COMMANDER WORKS
- Every few seconds the server reports what the commander's own squads notice.
- A language model chooses what to attack, hold or give up. This takes several seconds, so it plans; it does not aim or shoot.
- A second, faster model picks how each squad reacts.
- Ordinary code checks every order before it reaches the game.
- The commander does not see the whole map. It knows about you only when one of its squads notices you, and it forgets after a while.
- The operator switches the model on for each match. When it is off or cannot be reached, a simple rule-based commander plays instead.

WHAT IT DOES NOT DO
- It does not change how the game's AI moves, aims or fights.
- It does not use vehicles.
- It does not talk to players or read chat or voice.
- It does not run on other people's servers.

REQUIREMENTS
- Arma Reforger [game version] on PC. Consoles are not tested.
- No other addon. The server downloads this one for you when you join.

KNOWN LIMITS
- Tested with up to [number] players at once.
- Up to [number] AI squads of six alive at the same time, with [number] players connected. The game server stops at 128 AI soldiers in total.
- AI squads sometimes get stuck.
- The longest match tested was [time].

PRIVACY
While the commander runs, the server sends this to the author's service, hosted on Cloudflare:
- the bases and who holds them;
- the commander's squads: position, strength and orders;
- enemy soldiers and vehicles its squads notice: kind, position and time. One of them can be you, but nothing says who you are;
- how many players each side has;
- that a player took over a squad, but not which player;
- the shape of the terrain, and who won.
The service passes a summary to AI providers to get decisions. Today these are Anthropic and TypeSafe.
The addon does not send names, Steam or platform IDs, IP addresses, chat or voice.
Match records have no automatic deletion yet.
Like every Arma Reforger server, this one also writes a log with player names and IDs. Only the operator can read it, on the server or through a private web page. Bohemia Interactive and BattlEye handle your data under their own policies.

This is a free, unofficial fan project. It is not made or approved by Bohemia Interactive.
```

## Change notes for 0.1.0

```text
First release. An AI commander for one side in Conflict on Arland, on the author's server only.
```

## If the scenario is HQ Commander Everon

Replace these parts:

- "Conflict on Arland" becomes "Conflict: HQ Commander on Everon".
- "When it is off or cannot be reached, a simple rule-based commander plays
  instead" becomes "When it is off or cannot be reached, the game's own AI commander
  takes over. A player can also take the commander role at any time."
- "It does not use vehicles" becomes "It uses trucks only to carry supplies and
  build bases", if construction is on.
- "squads of six" becomes "teams of four".

## Where the statements come from

- What the addon sends: `mods/Stavka/scripts/Game/Stavka/StavkaSnapshot.c` and the
  schemas in `packages/protocol/src`. The player manager is read only to count
  players per side.
- The server log on the Host page: `host/agent/src/log-lines.ts` filters lines by
  level and text. It does not remove names.
- No automatic deletion: `services/commander/src/session/session-repository.ts`
  deletes only old tick replies and unmatched receipts.
