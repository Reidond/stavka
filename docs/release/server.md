# The public server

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
first. The example file itself has not been started. It adds saving, player
query and platform settings that the tested file did not have.

## The settings

| Setting                          | Value                    | Why                                                                                                                                                                |
| -------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mods[].version`                 | A fixed version          | Without it every start takes the newest upload. Bohemia keeps old versions, so going back is an edit                                                               |
| `scenarioId`                     | The stock Arland mission | Same world as today. The addon's own mission header adds only a name ([workshop.md](workshop.md))                                                                  |
| `maxPlayers`                     | 16                       | A cautious start, not a measurement. The game allows 1 to 128                                                                                                      |
| `visible`                        | `false`                  | Players join by Direct Join code until the tests pass. Then `true`                                                                                                 |
| `password`                       | Set on the host          | Empty means anyone can join                                                                                                                                        |
| `passwordAdmin`, `admins`        | Set on the host          | An admin types `#login <password>` in chat. Identity IDs in `admins` can log in without the password. At most 20, and they are personal data, so never commit them |
| `crossPlatform`                  | `false`                  | Console players were never tested. On a modded server `true` adds Xbox but not PlayStation                                                                         |
| `battlEye`                       | `true`                   | Required by M4                                                                                                                                                     |
| `fastValidation`                 | `true`                   | Bohemia: always on for a public server                                                                                                                             |
| `persistence`, `m_eSaveTypes: 0` | Saving off               | Otherwise the server saves on stop and resumes that match on start                                                                                                 |
| `publicAddress`                  | Left out                 | Bohemia detects it. If the log's `Server registered with address` is wrong, set it in the host's copy                                                              |

RCON stays off. The Host page already covers start, stop and logs.

Sources: Bohemia's
[Server Config](https://community.bistudio.com/wiki/Arma_Reforger:Server_Config)
(read from an archived copy of February 2025, as the site refuses automated
readers), the game's own 1.9.0.42 scripts for `m_eSaveTypes` and match end, and a
[hosting guide](https://loafhosts.com/guides/arma-reforger-persistence-and-save-games)
for the `persistence` defaults.

## Compared with today

|                | Today (`host/reforger/reforger-server.container`)  | Public server                         |
| -------------- | -------------------------------------------------- | ------------------------------------- |
| Start          | `-server <world>` with a local addon               | `-config` with the Workshop addon     |
| Addon source   | `~/stavka/agent/addons`, copied by the host agent  | Downloaded by the game to the profile |
| BattlEye       | Not running                                        | On                                    |
| Server browser | Not registered with Bohemia, so nobody can find it | Registered. Hidden first, then listed |
| Ports          | None published                                     | UDP 2001 (game) and UDP 17777 (query) |
| After a match  | World reloads in the same process                  | Process ends, Podman starts a new one |
| Bridge profile | `stavka.json`                                      | The same file, unchanged              |

The unit changes in these lines only:

```ini
Volume=stavka-reforger-server:/reforger:ro
Volume=%h/stavka/server/config:/config:ro,Z
Volume=%h/stavka/server/profile:/profile:Z
PublishPort=2001:2001/udp
PublishPort=17777:17777/udp
Exec=server -config /config/server.json -profile /profile -maxFPS 60 -logStats 10000 -autoreload 60 -autoshutdown 1
PodmanArgs=--rm=false --restart=always --stop-timeout 30 -d
```

- `-autoreload 60 -autoshutdown 1`: 60 seconds after a match the game exits
  instead of reloading. The addon needs up to 30 of them to deliver the result.
- `--restart=always`: a normal exit has code 0, and today's `on-failure` would
  leave the server stopped. A stop from the Host page still holds.
- With `always`, a missing bridge profile makes the container restart in a loop,
  because the image exits 0 in that case. Check the profile before the switch.

## Which scenario

|                  | Arland, direct squads                                | HQ Commander Everon                                                        |
| ---------------- | ---------------------------------------------------- | -------------------------------------------------------------------------- |
| `scenarioId`     | `{C41618FD18E9D714}Missions/23_Campaign_Arland.conf` | `{0220741028718E7F}Missions/23_Campaign_HQC_Everon.conf`                   |
| `stavka.json`    | As today                                             | `hq_mode` and `hq_squads` on, `hq_dual` for both sides, `map_name` changed |
| Commander        | One side                                             | One side or both                                                           |
| Without a grant  | The rule commander plays                             | The game's own AI gets the seat back after 300 s                           |
| Real client seen | Yes, on the live server                              | Yes, on test servers                                                       |

## Install it

The owner's steps, after the addon is on the Workshop.

1. Copy the example and set both passwords. No spaces in the admin password.

   ```bash
   mkdir -p ~/stavka/server/config && chmod 700 ~/stavka/server/config
   cp docs/release/server-config.example.json ~/stavka/server/config/server.json
   chmod 600 ~/stavka/server/config/server.json
   ```

2. Forward UDP 2001 and UDP 17777 on the router to the game host. The host's
   firewall already allows UDP 1025 to 65535. If the router's own WAN address
   differs from the address a "what is my IP" page shows, the provider shares the
   address and forwarding cannot work.
3. Change the unit as above in `host/reforger/reforger-server.container` through a
   pull request. Then run `host/bin/host-setup --server` from a developer machine.
   It installs the unit and restarts the server on it.
4. Check it with test A in [test-plan.md](test-plan.md).

## What the host agent needs

**Works as it is:** status, start, stop, restart, logs, player count, bridge state
and doctor. They act on the container by name and read its log.

**Wrong on a Workshop server:** the build list and Install. Install copies a build
to a directory the Workshop server does not load, restarts, sees the bridge
connect and reports success (`host/agent/src/host.ts:350`). Status then names that
build (`host.ts:265`), while the Workshop version is what runs.

**Proposal**, small and for the agent's owner to accept or change:

1. One operation, `POST /v1/server/workshop` with `{"version": "0.1.1"}`. Only
   three numbers separated by dots pass. No addon id, no path, no free text.
2. The agent writes the version to one file in its own data directory. The image's
   start command puts it into the configuration. The agent never reads
   `server.json`, so it never sees the passwords.
3. It then does what Install does now: take the lock, restart, wait for the
   bridge, record the result. Going back is the same call with the old version.
4. Status gains `addon_source`: `build` or `workshop`, with the version. While it
   is `workshop`, Install is refused with a clear message.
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
