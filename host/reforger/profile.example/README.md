# Server profile template

The long-running `reforger-server` container mounts `~/stavka/server/profile`
on the host at `/profile`. The engine keeps its logs in `/profile/logs` and
reads `$profile:` files from `/profile/profile`, so the bridge's settings are
`~/stavka/server/profile/profile/stavka.json`.

This directory holds no credentials. Copy the template to the host and fill it
in there; the filled-in file never enters the repository or an image.

```bash
ssh silverblue 'mkdir -p ~/stavka/server/profile/profile && chmod 700 ~/stavka/server/profile'
scp host/reforger/profile.example/profile/stavka.example.json \
    silverblue:stavka/server/profile/profile/stavka.json
ssh silverblue 'chmod 600 ~/stavka/server/profile/profile/stavka.json'
# then edit it on the host
```

| Field | Value |
|---|---|
| `enabled` | `true`; the bridge stays off otherwise |
| `session_id`, `mission_id`, `mission_epoch` | The session this server plays, as the app knows it |
| `api_key` | The game's machine bearer (`PRODUCT.md` section 10) |
| `access_client_id`, `access_client_secret` | The Cloudflare Access service token for `stavka.sands.red` |
| `map_name`, `engine_faction`, `faction`, `doctrine` | `Arland`; `USSR` or `US`; the commander's side; `balanced`, `aggressive` or `defensive` |
| `max_groups`, `manpower` | Group cap (1–50) and the abstract reserve |

The origin is pinned to `https://stavka.sands.red` in the addon and is not a
setting. Optional fields and their limits are in
`mods/Stavka/scripts/Game/Stavka/StavkaConfig.c`.

Until `api_key`, `access_client_id` and `access_client_secret` are all
non-empty, the image's `server` command prints why and exits 0 without
starting the game, so the container stays `stopped`.
