# Server profile template

The long-running `reforger-server` container mounts `~/stavka/server/profile`
on the host at `/profile`. The engine keeps its logs in `/profile/logs` and
reads `$profile:` files from `/profile/profile`, so the bridge's settings are
`~/stavka/server/profile/profile/stavka.json`.

This directory holds no credentials. Copy the template to its place on the host
and fill it in there; the filled-in file never enters the repository or an image.
On the host the file is for its owner only (mode 600 below), and inside the
container the game process reads it, with the server scripts of every mod that
server loads (`docs/release/server.md`, "The settings").
In a checkout on the host:

```bash
mkdir -p ~/stavka/server/profile/profile && chmod 700 ~/stavka/server/profile
install -m 600 host/reforger/profile.example/profile/stavka.example.json \
    ~/stavka/server/profile/profile/stavka.json
# then edit it
```

| Field | Value |
|---|---|
| `enabled` | `true`; the bridge stays off otherwise |
| `session_id`, `mission_id` | The session this server plays, as the app knows it |
| `mission_epoch` | Required, and replaced: the image gives every game process its own epoch (`-stavkaEpoch`, `host/README.md`). Leave it at 1 |
| `api_key` | The game's machine bearer (`PRODUCT.md` section 10) |
| `access_client_id`, `access_client_secret` | The Cloudflare Access service token for `stavka.sands.red` |
| `map_name`, `engine_faction`, `faction`, `doctrine` | `Arland`; `USSR` or `US`; the commander's side; `balanced`, `aggressive` or `defensive` |
| `opposition` | Optional, `true` when absent: the engine's FIA ambient patrols appear near the commander's squads and fight, at most 48 soldiers of them at a time (`mods/Stavka/README.md`). `false` leaves every base undefended, as before 2026-12-11; in the HQ seat, where the game wakes them itself, it lets them come without a number |
| `max_groups`, `manpower` | Group cap (1–20; a profile asking for more is refused and the log says so) and the abstract reserve, which gets a failed spawn's six back |

The origin is pinned to `https://stavka.sands.red` in the addon and is not a
setting. Optional fields and their limits are in
`mods/Stavka/scripts/Game/Stavka/StavkaConfig.c`.

Until `api_key`, `access_client_id` and `access_client_secret` are all
non-empty, the image's `server` command prints why and exits 0 without
starting the game, so the container stays `stopped`.
