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

**Packing is solved.** Workbench packs the addon under Proton in the game client's
container, with no input. Five packs were made between 15 and 18 December, and
packed builds load on the Linux server and compile. The command is in
[host/README.md](../../host/README.md), "Packing for the Workshop".

**Not solved:**

- The publish dialog in that container was never opened. If it does not work
  there, use a Windows PC with Arma Reforger Tools.
- `main` at `248d24d` has not been packed. The newest pack is `36d5b0b`. Its
  compile check passed; its Everon squad check was inconclusive.

## What must change in `mods/Stavka`

Checked at `248d24d`. Nothing in `mods/` was edited here.

| #   | Finding                                                                                                                                                                                                                                                                                                        | Change                                                                                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **No licence that the Workshop accepts.**                                                                                                                                                                                                                                                                      | Choose one, below                                                                                                                       |
| 2   | **Test code shipped in the addon** at `248d24d`: the smokes, trials, fixture transport and construction checks                                                                                                                                                                                                 | Done: it is in `mods/StavkaTools`. Pack only `mods/Stavka`                                                                              |
| 3   | **`Missions/Stavka_Conflict.conf` should not ship.** It would list "Stavka - Conflict Arland" for anyone to host, but elsewhere it is plain Conflict. Its description is a note to developers. Its images belong to the base game, and Bohemia's page lists a failed bundle for a mission image it cannot load | Remove it. The server uses the stock Arland mission                                                                                     |
| 4   | `Worlds/StavkaGM_Arland.ent` is a development world                                                                                                                                                                                                                                                            | Move it to `mods/StavkaTools`, whose smoke plugin opens it, or accept it. Keep `Worlds/StavkaConflict_Arland.ent`: the checks run on it |
| 5   | No preview image and no screenshots                                                                                                                                                                                                                                                                            | The owner picks them. They stay out of Git                                                                                              |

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

1. Merge the changes above, then pack the release commit and run the packed checks
   from [host/README.md](../../host/README.md).
2. `StavkaTest` (`68B1A0F0C0DE0001`) is public, version 1.0.2 for game 1.6, and
   describes the old design. Publish a version that is Unlisted or says "old test,
   not Stavka". Or remove it, which is final.

## First upload

1. Open the display: `host/bin/game-client start`, then
   `ssh -N -L 6080:127.0.0.1:6080 silverblue` and
   `http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale`.
2. Put a writable copy of `mods/Stavka` at the release commit in
   `~/stavka/client/home/stavka-publish/Stavka`. Workbench writes into it. Put the
   images beside it, not inside it.
3. Start Workbench without the pack options:

   ```bash
   host/bin/game-client exec sh -c '. /run/stavka-client/session.env
     nohup steam -applaunch 1874910 -wbModule=ResourceManager \
       -gproj "Z:\\home\\player\\stavka-publish\\Stavka\\addon.gproj" \
       -addonsDir "Z:\\home\\player\\.local\\share\\Steam\\steamapps\\common\\Arma Reforger\\addons" \
       >>/run/stavka-client/steam.log 2>&1 &'
   ```

4. **Workbench > Link**: sign in to the Bohemia Account that owns the Workshop
   items.
5. **Workbench > Publish Project**. Take the texts from
   [workshop-page.md](workshop-page.md). Version `0.1.0`, visibility **Unlisted**,
   licence as chosen, working directory left at its default.
6. **Publish**, then confirm the upload size.
7. Check that `https://reforger.armaplatform.com/workshop/6A4B4D6187F605E0` opens
   and shows version 0.1.0. Then run test A in [test-plan.md](test-plan.md).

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
