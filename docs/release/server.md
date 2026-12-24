# The public server

For the author's own server. Another server gets no commander from this addon
([README.md](README.md), "Can I run Stavka on my own server?").

[server-config.example.json](server-config.example.json) is the configuration.
The real file lives on the host, because it holds two passwords.

## What is proven

On 2026-12-16 a throwaway server on the game host started from a configuration
file with the stock Everon scenario, BattlEye on, hidden, with a password.

- The game accepted the file, loaded BattlEye 1.220 from the read-only game
  volume, registered with Bohemia and printed a Direct Join code.
- One real client joined by that code, with a verified identity and BattlEye
  running.
- The same file with Stavka in `mods` did not start: `Addon was not found on
  workshop`. Adding a local copy did not help, and `-config` refuses `-addons`.

So the configuration path works, and Stavka on it needs the Workshop upload
first.

On 2026-12-23 the game read the example file of this directory, offline: `JSON is
Valid`, and BattlEye started. It then stopped, because a `-config` server needs
Bohemia's services. So the settings are accepted, and the rest waits for the upload.

## The settings

| Setting                          | Value                    | Why                                                                                                                                                                            |
| -------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mods[].version`                 | A fixed version          | Without it every start takes the newest upload. Bohemia keeps old versions, so going back is an edit                                                                           |
| `scenarioId`                     | The stock Arland mission | The addon brings no mission of its own. Its world is a child of this mission's world, so the bases are the same. The base smoke passed on that world too (2026-12-23, offline) |
| `maxPlayers`                     | 16                       | A cautious start, not a measurement. The game allows 1 to 128                                                                                                                  |
| `visible`                        | `false`                  | Players join by Direct Join code until the tests pass. Then `true`                                                                                                             |
| `password`                       | Set on the host          | Empty means anyone can join                                                                                                                                                    |
| `passwordAdmin`, `admins`        | Set on the host          | An admin types `#login <password>` in chat. Identity IDs in `admins` can log in without the password. At most 20, and they are personal data, so never commit them             |
| `crossPlatform`                  | `false`                  | Console players were never tested. On a modded server `true` adds Xbox but not PlayStation                                                                                     |
| `battlEye`                       | `true`                   | Required by M4                                                                                                                                                                 |
| `fastValidation`                 | `true`                   | Bohemia: always on for a public server                                                                                                                                         |
| `persistence`, `m_eSaveTypes: 0` | Saving off               | Otherwise the server saves on stop and resumes that match on start                                                                                                             |
| `publicAddress`                  | Left out                 | Bohemia detects it. If the log's `Server registered with address` is wrong, set it in the host's copy                                                                          |

RCON stays off. The Host page already covers start, stop and logs.

`mods` lists the Stavka addon and nothing else. The server scripts of every mod
run inside the game process and can read `stavka.json` there, the game's bearer and
the Access service token with it. Add another mod only if you would hand its
author both, and replace both when a mod you no longer trust has run on the
server.

Sources: Bohemia's
[Server Config](https://community.bistudio.com/wiki/Arma_Reforger:Server_Config)
(read from an archived copy of February 2025, as the site refuses automated
readers), the game's own 1.9.0.42 scripts for `m_eSaveTypes` and match end, and a
[hosting guide](https://loafhosts.com/guides/arma-reforger-persistence-and-save-games)
for the `persistence` defaults.

### The 128 AI soldiers

The game runs at most 128 AI soldiers. A seat's squads take at most 32 of them (eight
squads of four), with one seat or two. Keep both numbers. Measured on 2026-12-24 on a
Boat machine, offline, with observers in the place of players. The game host needs
about 1.5 times as long for the same work, so its numbers here are estimates.

- **64 soldiers in one fight fit, 96 do not.** While nothing else slowed the machine, the
  two seats' full share kept 60 FPS: a frame took about 9 ms of its 16.7, so about 14 on
  the game host. 96 soldiers on the march took about 12, so about 18 there. Over whole
  one-minute fights, 64 soldiers kept 60 FPS in three of six and 96 in none of five (27
  to 50 FPS). What connected players add was not measured.
- **The game's own FIA patrols would take the rest.** They come where players are: 93
  soldiers with players at one place, all 128 with players at two, within half a minute.
- **At the limit nobody gets new soldiers.** A barracks sells players no AI soldier, base
  defenders cannot be switched on, and a seat recruits no squad and replaces none. With
  players at two places before the seats had recruited, neither seat had a squad after
  200 s. No server setting prevents this.
- **So Stavka holds the patrols to 48 soldiers.** Further patrols wait until others are
  dead or gone. With two full seats 16 of the 128 stay for players' soldiers. It is on
  unless the profile says `"opposition": false`; then the patrols fill the server again.

## Compared with today

|                | Today (`host/reforger/reforger-server.container`)  | Public server                         |
| -------------- | -------------------------------------------------- | ------------------------------------- |
| Start          | `-server <world>` with a local addon               | `-config` with the Workshop addon     |
| Addon source   | `~/stavka/agent/addons`, copied by the host agent  | Downloaded by the game to the profile |
| BattlEye       | Not running                                        | On                                    |
| Server browser | Not registered with Bohemia, so nobody can find it | Registered. Hidden first, then listed |
| Ports          | None published                                     | UDP 2001 (game) and UDP 17777 (query) |
| World          | `Worlds/StavkaConflict_Arland.ent` from the addon  | The stock mission's own world         |
| After a match  | World reloads in the same process                  | The same                              |
| Bridge profile | `stavka.json`                                      | The same file, unchanged              |

The unit changes in these lines only:

```ini
Volume=stavka-reforger-server:/reforger:ro
Volume=%h/stavka/server/config:/config:ro,Z
Volume=%h/stavka/server/profile:/profile:Z
PublishPort=2001:2001/udp
PublishPort=17777:17777/udp
Exec=server -config /config/server.json -profile /profile -maxFPS 60 -logStats 10000
```

- The `/addons` volume line is not needed any more. The `/config` volume and the two
  `PublishPort` lines are new.
- `PodmanArgs` stays as it is, with `--restart=on-failure:5`: Podman starts the server
  again only after a crash.
- Without a bridge profile the image exits 0 and the server stays `stopped`. Check the
  profile before the switch.

### After a match

The game loads its world again in the same process, about 75 seconds after a
Conflict match ends, and players should stay connected. Each world takes the next
mission epoch and connects as a new match, so a grant for later missions goes on
into it. Podman does not see any of this: a restart it counts is a crash.

**Shown on 24 December 2026,** on a test server without players, with the addon and
the three services as built, but not deployed, and a stand-in for the AI models:

- **Everon, both sides:** eight matches in one process, seven of them played to the
  end. Each connected once per side, in the next epoch. One grant for later missions
  covered them all, and orders were carried out in every match.
- **Arland, one side:** four matches in one process, three of them played to the end,
  under one grant. Each connected in the next epoch, and orders were carried out in
  every match.
- The next world began to load 75 to 79 seconds after the end, once 95. The addon needs
  less than that to deliver the result.
- When the services were away as the next match began, it connected at its next try
  after they came back.

**Not shown:** a player who stays connected into the next match, the deployed services,
real models, and a server started with `-config`. Test E in
[test-plan.md](test-plan.md) covers them.

**Do not add `-autoreload 60 -autoshutdown 1` with `--restart=always`.** That ends
the process after every match, so every player is dropped. Podman also counts that
restart, although the exit code is 0, so the Host page, the CLI and the alarm would
call the end of every match a crash.

### Restart the server every few days

The process grows with every new world: by 41 to 104 MiB a match on Everon and 7 to 20
on Arland, in six hours each without a player. On Everon the game without Stavka grows
as much. With twelve matches a day that would be about 0.5 GB a day on Everon and 0.1 GB
on Arland.
Restart the server from the Host page every few days, when nobody is playing. That also
sets Podman's count of crashes back to 0.

## The live server and the next deploy

The live server needs **no configuration change** for the addon of this release.
Checked on 2026-12-23, read only:

- The installed unit is the one in this repository. It starts
  `-server Worlds/StavkaConflict_Arland.ent` with the playable addon alone. That
  world is still in the playable addon.
- `Missions/Stavka_Conflict.conf` and `Worlds/StavkaGM_Arland.ent` moved to
  `mods/StavkaTools`. Neither the unit, the profile nor the last log names them.
  The profile's `mission_id` is `stavka-gm-arland`. That is only a label on the
  Sessions page, not a world.

`Worlds/StavkaConflict_Arland.ent` has to stay in the playable addon for as long
as the server starts it by path. The public server above does not use it.

## Which scenario

|                  | Arland, direct squads                                | HQ Commander Everon                                                                                        |
| ---------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `scenarioId`     | `{C41618FD18E9D714}Missions/23_Campaign_Arland.conf` | `{0220741028718E7F}Missions/23_Campaign_HQC_Everon.conf`                                                   |
| `stavka.json`    | As today                                             | `hq_mode` and `hq_squads` on, `hq_construction` for building, `hq_dual` for both sides, `map_name` changed |
| Commander        | One side                                             | One side or both                                                                                           |
| A squad          | Six soldiers from an abstract reserve                | A team of four, bought with the base's supplies                                                            |
| Squad reactions  | A second, fast model                                 | The game's own AI. No second model                                                                         |
| Without a grant  | The rule commander plays                             | After 300 s the game's own AI acts in the seat until a grant comes                                         |
| Service is down  | Squads get no new orders until it answers            | The game's own AI commands until it answers                                                                |
| Who won          | Not sent to the service, not on the session page     | On the session page                                                                                        |
| Real client seen | Yes, on the live server                              | Yes, on test servers                                                                                       |
| Not shown        | A match the model won                                | A match with the real Commander, squads and building                                                       |

### Proposal: say what the server is (HQ Commander Everon)

**A proposal. The owner accepts, changes or drops it.** None of it is in
[server-config.example.json](server-config.example.json), and none of it was tried.
Of 41 Steam reviews that say why the writer left a server, 14 name its mods (download
time, size, breakage), more than any other reason (counted on 2026-12-23). The name
"Stavka 0.1 test" does not say that this server has one small mod.

- **Server browser**, `game.name`:
  `Stavka | AI commander | PvE-friendly | <size> mod`.
- **Loading screen**, `game.gameProperties.missionHeader.m_sDetails`:
  `An AI commander leads one side. Its soldiers are the game's own.` With `hq_dual`:
  `An AI commander leads each side.`

Before the owner decides:

- `<size>` is the size of the pack of the release commit, which nobody has measured.
  The pack of `f48a2eb` was 161 KB ([host/README.md](../../host/README.md), "Packing
  for the Workshop").
- "PvE-friendly" is only true with `player_faction` (next section). Without it
  nothing closes a side to players.
- The loading screen shows the mission's `m_sDetails`, and `m_sDescription` only when
  the details are empty (`SCR_LoadingScreenComponent.c`, game 1.9.0.42). The stock
  mission sets both, so the sentence has to replace the details. The game's own text
  about the mode is then no longer shown there.
- Not shown: that a `missionHeader` text from the server's configuration reaches the
  loading screen of a client. One join shows it. Keep a picture of the browser row and
  one of the loading screen.

### Players on one side, against Stavka

`"player_faction": "US"` (or `"USSR"`) in `stavka.json` lets players join that
side only. It works only with `hq_mode`, so on HQ Commander Everon; use it with
`hq_dual` and `hq_squads`. Without the key players join any side, as today.
Whether the public server uses it is the owner's decision.

- The server refuses a request to join another side. The deploy screen should not
  offer one: that is read in the game's code, and nobody has seen it on a real client.
- Without a grant there is almost no enemy: the closed side then has the game's
  own AI commander and no squads. The sides open again only when the bridge
  stops for good.
- Expect "too easy". Stavka has not been shown to beat or hold a team of players
  (`PRODUCT.md`, section 8, "Players on one side"). Say in the server's name or
  description that it is players against AI: the server browser does not show it.
- `-playerLimits "USSR:0,FIA:0"` is the game's own start parameter for the same
  limit. The key is checked at start, says in the log what it did, and lets the
  sides go when Stavka stops.

## Install it

After the addon is on the Workshop. All commands run in a checkout on the game
host, as the user whose Podman runs the server.

The game and the bridge profile (`~/stavka/server/profile/profile/stavka.json`)
are already on the host. On a new host, first follow "Setup" in
[host/README.md](../../host/README.md) and
[the profile template](../../host/reforger/profile.example/README.md).

1. Copy the example to its place:

   ```bash
   mkdir -p ~/stavka/server/config && chmod 700 ~/stavka/server/config
   install -m 600 docs/release/server-config.example.json ~/stavka/server/config/server.json
   ```

   In the copy, `mods[].version` must be a version that is on the Workshop.

2. **Owner:** open that copy and replace both `SET-ON-THE-HOST` values,
   `password` (players) and `passwordAdmin`. No spaces in the admin password. This
   must then print 0:

   ```bash
   grep -c SET-ON ~/stavka/server/config/server.json
   ```

3. **Owner:** forward UDP 2001 and UDP 17777 on the router to the game host. The
   host's firewall already allows UDP 1025 to 65535. If the router's own WAN
   address differs from the address a "what is my IP" page shows, the provider
   shares the address and forwarding cannot work.
4. Change the unit as above in `host/reforger/reforger-server.container` through a
   pull request and merge it.
5. Nobody should be playing. Stop the game client first, or the server's unit
   cannot restart, then install the unit. This rebuilds the image and restarts the
   server:

   ```bash
   host/bin/game-client stop
   host/bin/host-setup --server
   ```

6. Check it with test A in [test-plan.md](test-plan.md). Published UDP ports of a
   rootless container have never been tried on this host, so test B can fail for
   that reason alone.

7. **Owner, once:** have Cloudflare send an e-mail when a granted session has no
   model at work, so that nobody has to watch the page
   ([apps/stavka/README.md](../../apps/stavka/README.md), "An e-mail when nobody looks").

**To go back:** revert the pull request, then repeat step 5. The server then plays
the installed build again.

## What the host agent needs

**Works as it is:** status, start, stop, restart, logs, player count, bridge state
and doctor. They act on the container by name and read its log.

**Install is refused** (agent 0.5.0). A server started with `-config` never loads
the directory installs go to, so the agent changes nothing and says why; the Host
page and `stavka host install` say the same. Status has `addon_source`: `workshop`
there, `build` on a server that runs installed builds.

**Still open: changing the version.** A proposal, small and for the agent's owner to
accept or change:

1. One operation, `POST /v1/server/workshop` with `{"version": "0.1.1"}`. Only
   three numbers separated by dots pass. No addon id, no path, no free text.
2. The agent writes the version to one file in its own data directory. The image's
   start command puts it into the configuration. The agent never reads
   `server.json`, so it never sees the passwords.
3. It then does what Install does now: take the lock, restart, wait for the
   bridge, record the result. Going back is the same call with the old version.
4. Status names the version beside `addon_source`.
5. By the parity rule in AGENTS.md it also needs an operator endpoint, a Host page
   control and a CLI command.

Until then an update is manual: edit `version` in `server.json`, then restart from
the Host page.

## Question S13

**Can a Worker reach a service behind a tunnel with no public hostname? Yes, and
Stavka already does.** Recommendation: keep it.

- **How.** A Workers VPC service points at one address and port behind the tunnel.
  The app binds it as `HOST_AGENT` in `apps/stavka/wrangler.jsonc`. Only Workers in
  the account with that binding can reach it. The setup is in
  [host/cloudflared/README.md](../../host/cloudflared/README.md).
- **Change for the host agent.** None. Its own bearer check stays.
- **Cost.** Free on every Workers plan during the beta. No later price is published.
- **Limits.** 1,000 VPC services per account; normal Workers limits for time and
  size. `cloudflared` 2025.7.0 or later, over QUIC (UDP 7844 outbound). Creating a
  service needs the Connectivity Directory Admin role, binding it needs Bind.
- **Risk.** It is a beta, so the interface and price can change. The fallback is a
  hostname protected by Access, which needs an exception to the single-origin rule.

Sources, read 2026-12-22:
[Workers VPC](https://developers.cloudflare.com/workers-vpc/),
[VPC services](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/),
[limits](https://developers.cloudflare.com/workers-vpc/platform/limits/),
[tunnel requirements](https://developers.cloudflare.com/workers-vpc/configuration/tunnel/).
