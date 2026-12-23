#!/bin/bash
# Workbench packs one addon: the part of `pnpm mod:pack` that runs inside the
# game client's container. The task puts this script and the addon into a
# directory of their own under /home/player/mod-pack, fetches the result and
# removes the directory.
#
#   src/Stavka         the addon, a copy: Workbench writes its index beside it
#   out/Stavka         the pack
#   out/workbench.log  what Workbench said; the task reads there whether it packed
#
# Steam has to start Workbench. Started without a Steam that is signed in, it
# reads and compiles the addon and then ends with "Could not initialize Steam
# platform". Nothing here signs in, and no parameter that publishes is given.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
mine="$(basename "$here").*-packAddon" # Workbench of this run, and what Steam starts it with
steamapps="$HOME/.local/share/Steam/steamapps"
logs="$steamapps/compatdata/1874910/pfx/drive_c/users/steamuser/Documents/My Games/ArmaReforgerWorkbench/logs"
limit_s=180 # a pack takes about 10 s; Steam may first update Workbench's prefix
windows() { local path="Z:$1"; printf '%s' "${path//\//\\}"; }

pgrep -x steam >/dev/null \
  || { echo "pack: Steam does not run in the game client; host/bin/game-client steam" >&2; exit 69; }
# A second window would get into somebody's match, recording or publishing.
! pgrep -f 'ArmaReforger[A-Za-z]*\.exe' >/dev/null \
  || { echo "pack: the game or Workbench runs in the game client; pack when it has ended" >&2; exit 75; }

mkdir -p "$here/out"
[ ! -f /run/stavka-client/session.env ] || . /run/stavka-client/session.env
# This hands the start to the running Steam and returns.
nohup env -u WAYLAND_DISPLAY steam -applaunch 1874910 -wbModule=ResourceManager \
  -gproj "$(windows "$here/src/Stavka/addon.gproj")" \
  -addonsDir "$(windows "$steamapps/common/Arma Reforger/addons")" \
  -packAddon -packAddonDir "$(windows "$here/out/Stavka")" >"$here/steam.log" 2>&1 </dev/null &

# Workbench packs and ends by itself, and Steam hands on no exit code. Its log
# names the directory of this run in the line with its parameters.
log=""
until [ -n "$log" ] && ! pgrep -f "$mine" >/dev/null; do
  if [ "$SECONDS" -ge "$limit_s" ]; then
    pkill -f "$mine"
    [ -z "$log" ] || cp "$log" "$here/out/workbench.log"
    if [ -n "$log" ]; then did="end"; else did="start"; fi
    echo "pack: Workbench did not $did within $limit_s s; is Steam signed in? (host/bin/game-client shot)" >&2
    exit 70
  fi
  sleep 1
  [ -n "$log" ] || log="$(grep -rlsF --include=console.log -- "$(basename "$here")" "$logs" | head -n 1)"
done
cp "$log" "$here/out/workbench.log"
