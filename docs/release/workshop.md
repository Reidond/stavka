# Publishing to the Workshop

## How it works

- Publishing is a dialog in Workbench, the editor in Arma Reforger Tools:
  **Workbench > Publish Project**. The account needs a Bohemia Account linked to
  the Steam account, once, under **Workbench > Link**.
- The first upload must use the dialog. Later versions can use the command line:
  `-publishAddon`, `-publishAddonVersion`, `-publishAddonChangeNote` and others.
  They reuse the data of the last upload. A
  [public toolkit](https://github.com/goxy701/arma-reforger-ai-toolkit) reports
  that Workbench always exits with code 0, so a script has to read the log.
- Any change, also of the text or the visibility, needs a new version number.
- Removing an item cannot be undone.

| Field                | Rule                                                                         |
| -------------------- | ---------------------------------------------------------------------------- |
| Project name         | At most 30 characters                                                        |
| Preview, screenshots | JPG or PNG, at most 2 MB each. The dialog asks for a preview image           |
| Category             | At least one                                                                 |
| Summary              | At most 1,024 characters                                                     |
| Description          | At most 5,000 characters                                                     |
| Change notes         | At most 30,000 characters                                                    |
| Version              | `major.minor.patch`, each up to 32,000, higher than the last upload          |
| Licence              | APL, APL-SA, APL-ND, or a custom one in `license.txt` in the addon root      |
| Working directory    | Never the addon's own folder                                                 |
| Upload size          | A limit exists. No published number was found. Stavka's pack is under 0.2 MB |

| Visibility | Who sees it                                                                    |
| ---------- | ------------------------------------------------------------------------------ |
| Public     | Everyone                                                                       |
| Unlisted   | Not in search. Players can still download it and a dedicated server can use it |
| Test       | Only under the "Test mods" filter                                              |
| Private    | Only the uploader, so a server cannot use it for other players                 |

Bohemia advises Unlisted for an addon made for one server, which is what 0.1 is.
Start Unlisted. Going Public later is one new version.

Sources: [Mod Publishing Process](https://community.bistudio.com/wiki/Arma_Reforger:Mod_Publishing_Process)
and [Startup Parameters](https://community.bistudio.com/wiki/Arma_Reforger:Startup_Parameters)
(archived copies; the first was last edited in May 2024), the message texts of the
installed Workbench (build 26634956), and Bohemia's
[licence and IP FAQ](https://reforger.armaplatform.com/news/workshop-licenses-and-ip-faq).
The field limits come from the 2024 page. The dialog shows the current ones.

## Question S1: what is solved

**Packing is solved.** `pnpm mod:pack` packs `mods/Stavka` of a commit with
Workbench under Proton in the game client's container, checks the pack against the
commit and publishes nothing. Nobody has to be at the screen, but Steam in that
container has to be signed in, so it does not run in CI
([host/README.md](../../host/README.md), "Packing for the Workshop").

**Not solved:**

- The publish dialog in that container was never opened. If it does not work
  there, use a Windows PC with Arma Reforger Tools.
- The release commit itself is not packed yet. The newest pack is `f48a2eb` of
  23 December: 17 files, no test code, and it passes the compile check on an offline
  server. The smokes passed with the pack before it, `bad9559`, which still had the
  prefab that #289 removed. A real client and a test server loaded `f48a2eb` the same
  day. Of the `pnpm player` scenarios `arrive` and `role` passed; `escort` failed,
  because a squad got stuck at its start ([host/README.md](../../host/README.md)).

## What ships

Only `mods/Stavka`. Workbench writes three files: `addon.gproj`, `data.pak` and
`resourceDatabase.rdb`, its index. `data.pak` holds the other 23 files below. The
`README.md` and the `.meta` files stay out of it; `pnpm mod:pack` checks that, and
its `manifest.json` lists every file with its SHA-256.

| File in `mods/Stavka`                                                                                                                                                                                          | Why it ships                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `addon.gproj`                                                                                                                                                                                                  | The addon's name, id and its one dependency, the base game                                                                                                                                                                                              |
| `scripts/Game/Stavka/`: `StavkaRuntime.c`, `StavkaConfig.c`, `StavkaWire.c`, `StavkaSnapshot.c`                                                                                                                | The connection to the commander: start and stop, the profile, the messages, the report of the battlefield                                                                                                                                               |
| `StavkaGroups.c`, `StavkaFootWay.c`, `StavkaSeizing.c`, `StavkaOpposition.c`, `StavkaPatrols.c`, `StavkaTerrain.c`                                                                                             | Direct squads (Arland): squads and orders, capture without a player, the FIA patrols (their number on Everon too), the map                                                                                                                              |
| `StavkaHq.c`, `StavkaHqSeat.c`, `StavkaHqSquads.c`, `StavkaHqStockHeader.c`, `StavkaHqConstruction.c`, `StavkaHqLogistics.c`, `StavkaHqTruckRoute.c`, `StavkaPlayers.c`, `StavkaHqReport.c`, `StavkaHqRoads.c` | HQ Commander (Everon): the commander's seat, its squads, building and supply trucks, the side players may join. Off unless the profile turns it on. Needed even for Arland, because `StavkaRuntime.c` uses these classes and the scripts compile as one |
| `StavkaHqAfterEnd.c`                                                                                                                                                                                           | The game's end screen says what the AI in the seat wanted, to both sides, once the match is over                                                                                                                                                        |
| `Worlds/StavkaConflict_Arland.ent`, `Worlds/StavkaConflict_Arland_Layers/default.layer`                                                                                                                        | The world the live server starts by path. The public server does not need it. The layer is an empty file that belongs to the world                                                                                                                      |

The `.meta` files stay in the repository: Workbench and a server with loose files
read the resource ids from them.

In `mods/StavkaTools`, and never packed: all test code, the Game Master world
`Worlds/StavkaGM_Arland.ent`, which only its Workbench plugin opens, and
`Missions/Stavka_Conflict.conf`, which nothing uses.

## What had to change in `mods/Stavka`

| #   | Finding                                                                                                                                                                                                                                                                                                        | Change                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **No licence that the Workshop accepts.**                                                                                                                                                                                                                                                                      | Choose one, below                                                                                                                                  |
| 2   | **Test code shipped in the addon** at `248d24d`: the smokes, trials, fixture transport and construction checks                                                                                                                                                                                                 | Done (#175): it is in `mods/StavkaTools`. Pack only `mods/Stavka`                                                                                  |
| 3   | **`Missions/Stavka_Conflict.conf` should not ship.** It would list "Stavka - Conflict Arland" for anyone to host, but elsewhere it is plain Conflict. Its description is a note to developers. Its images belong to the base game, and Bohemia's page lists a failed bundle for a mission image it cannot load | Done: it is in `mods/StavkaTools`. The server uses the stock Arland mission                                                                        |
| 4   | `Worlds/StavkaGM_Arland.ent` is a development world                                                                                                                                                                                                                                                            | Done: it is in `mods/StavkaTools`, whose smoke plugin opens it. `Worlds/StavkaConflict_Arland.ent` stays: the live server and the checks run on it |
| 5   | No preview image and no screenshots                                                                                                                                                                                                                                                                            | The owner picks them. They stay out of Git                                                                                                         |

**Fine as they are:**

- `addon.gproj`: id, title and GUID `6A4B4D6187F605E0`, with the base game as the
  only dependency. No other project setting is required. The Workshop has no
  public page for the GUID.
- Resource names carry GUIDs and `.meta` files for every platform.
- Content: scripts, small text resources and links to base-game assets. No copied
  models, sounds or textures, and no other person's addon.
- Secrets: none. The server's credentials are read from its profile.
- With no profile the addon leaves Conflict as it is. Bohemia requires that of an
  addon that works only on certain servers.

### Licence

The Workshop terms, section 3, allow APL, APL-SA, APL-ND, ADPL-SA, or a custom
licence that forbids commercial use, monetisation and use outside Bohemia's
products. The repository's GPLv3 forbids none of these, so it cannot be the
Workshop licence. Git shows no author of `mods/` other than the owner, who can
therefore publish the addon under a second licence and keep GPLv3 for the
repository.

| Licence                  | Others may                                     | Fits when                                      |
| ------------------------ | ---------------------------------------------- | ---------------------------------------------- |
| **APL-SA (recommended)** | Change and share it, under the same licence    | Closest to GPLv3 in spirit                     |
| APL                      | Change and share it, non-commercial, Arma only | Sharing matters more than getting changes back |
| APL-ND                   | Share it unchanged                             | No changed copies are wanted                   |

This cannot be taken back: a version published under one of these stays available
under it.

## Before the upload

1. Pack the release commit with `pnpm mod:pack` and run the packed checks from
   [host/README.md](../../host/README.md), "Packing for the Workshop". An agent
   can do this. The pack is for these checks and for a server that loads it from a
   directory; **Publish Project** packs once more by itself.
2. **Owner:** `StavkaTest` (`68B1A0F0C0DE0001`) is public, version 1.0.2 for game
   1.6, and describes the old design. Open
   `mods/StavkaTest` in Workbench as in "First upload", with the same Bohemia
   Account. Then either:
   - in the Resource Manager's top bar choose Workbench, Remove from Workshop.
     Bohemia: this is
     [irreversible and permanent](https://community.bistudio.com/wiki/Arma_Reforger:Publishing_Process).
   - or publish version 1.0.3 as Unlisted, with a description that says "old test,
     not Stavka".

## First upload

1. Open the display: `host/bin/game-client start`. Look at it with
   `host/bin/game-client shot <name> <file>` and work in it with
   `host/bin/game-client act` (`host/README.md`, "Driving the game").
2. Put a writable copy of `mods/Stavka` at the release commit, without its
   `README.md`, in `~/stavka/client/home/stavka-publish/Stavka`. Workbench writes
   into it. In a checkout on the game host:

   ```bash
   mkdir -p ~/stavka/client/home/stavka-publish
   rsync -a --exclude README.md mods/Stavka ~/stavka/client/home/stavka-publish/
   ```

   Never copy `mods/StavkaTools`. Put the images beside the `Stavka` folder, not
   inside it.

3. Start Workbench without the pack options:

   ```bash
   host/bin/game-client steam -applaunch 1874910 -wbModule=ResourceManager \
     -gproj 'Z:\home\player\stavka-publish\Stavka\addon.gproj' \
     -addonsDir 'Z:\home\player\.local\share\Steam\steamapps\common\Arma Reforger\addons'
   ```

4. **Workbench > Link**: sign in to the Bohemia Account that owns the Workshop
   items. Where it asks for an email and a password, only the owner types
   them: click into the field with `act`, then the owner runs
   `host/bin/game-client type` in their own terminal, once for each field. It
   shows, stores and logs nothing of what they type. Never record or take a
   picture while the window shows the email.
5. **Workbench > Publish Project**. Take the texts from
   [workshop-page.md](workshop-page.md). Version `0.1.0`, visibility **Unlisted**,
   licence as chosen, working directory left at its default.
6. **Publish**, then confirm the upload size.
7. Check that `https://reforger.armaplatform.com/workshop/6A4B4D6187F605E0` opens
   and shows version 0.1.0.
8. `host/bin/game-client stop`. While that container exists, the game server's unit
   cannot restart. Then [server.md](server.md), "Install it".

## Terms that concern this addon

Not legal advice.

| Topic                  | What the rules say                                                                                                                                                                                                                                                                                                                                                     | For Stavka                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| AI services            | No rule found in the [Workshop terms](https://reforger.armaplatform.com/workshop-terms), the [game](https://reforger.armaplatform.com/eula), [tools](https://store.steampowered.com/eula/1874910_eula_1) and [server](https://store.steampowered.com/eula/1874900_eula_1) licences, or the [content rules](https://www.bohemia.net/community/game-content-usage-rules) | Similar addons are public: AI Commander (`95E68FFA09434C15`), AI War – Core (`68EB7BF2F5940DD9`)                                          |
| External network calls | No rule found about calls from an addon. The server licence does say: "Do not use the software or the content in connection with software which is not developed by Us"                                                                                                                                                                                                | Read literally, that could cover any outside service. The public addons suggest Bohemia does not read it so. **Only Bohemia can confirm** |
| Interference           | Content must not disturb the game or its services                                                                                                                                                                                                                                                                                                                      | The addon calls only its own service                                                                                                      |
| Purpose                | Entertainment only, non-commercial                                                                                                                                                                                                                                                                                                                                     | Present it as a game, not as research or training                                                                                         |
| Donations              | Allowed without approval if donors get nothing in return                                                                                                                                                                                                                                                                                                               | Fine                                                                                                                                      |
| Any other income       | Perks, paid access and in-game adverts need [Bohemia's approval](https://www.bohemia.net/monetization) first                                                                                                                                                                                                                                                           | Leave 0.1 free                                                                                                                            |
| Removal                | Bohemia may remove any item at its own discretion                                                                                                                                                                                                                                                                                                                      | Accept                                                                                                                                    |
| Names and logos        | The page must not look official                                                                                                                                                                                                                                                                                                                                        | The text says so                                                                                                                          |

Optional: ask Bohemia one question before going Public. "May a Workshop addon on
our own dedicated server send game state to our own web service, which uses an AI
model, and act on the answer?"
