#!/bin/bash
# Workbench packs one addon, inside a throwaway container of the game client's
# image that pack-run.sh starts. No Steam, no network, nobody at the screen.
#
# /work/src/Stavka  the addon, writable: Workbench writes its index beside it
# /work/out/Stavka  what it packs
# /library          the game, the Tools and Proton of the client's Steam library,
#                   and steam/steamclient.so
set -u
run=/work/run
mkdir -p "$run/home/.steam" "$run/compat" "$run/tmp" && mkdir -p -m 700 "$XDG_RUNTIME_DIR"
export HOME="$run/home" TMPDIR="$run/tmp"
# Proton aborts when it cannot load Steam's client library from here. Steam
# itself does not have to run, and does not.
ln -sfn /library/steam "$HOME/.steam/sdk64"

# Workbench is a window program, so it gets the display of client-session: sway
# with no screen, whose Xwayland is :0.
WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDER_DRM_DEVICE=/dev/dri/renderD128 \
  env -u WAYLAND_DISPLAY -u DISPLAY sway -c /etc/stavka/sway.conf >"$run/sway.log" 2>&1 &
for _ in $(seq 50); do xprop -root >/dev/null 2>&1 && break; sleep 0.2; done
xprop -root >/dev/null 2>&1 || { echo "pack: the display did not start" >&2; tail -n 20 "$run/sway.log" >&2; exit 70; }

# Workbench ends with 0 whatever happened: its log says whether it packed.
cd "/library/Arma Reforger Tools/Workbench" || exit 66
STEAM_COMPAT_DATA_PATH="$run/compat" STEAM_COMPAT_CLIENT_INSTALL_PATH="$HOME/.steam" \
  SteamAppId=1874910 SteamGameId=1874910 WINEDEBUG=-all \
  env -u WAYLAND_DISPLAY "/library/Proton - Experimental/proton" waitforexitandrun \
  ./ArmaReforgerWorkbenchSteamDiag.exe -wbModule=ResourceManager \
  -gproj 'Z:\work\src\Stavka\addon.gproj' -addonsDir 'Z:\library\Arma Reforger\addons' \
  -packAddon -packAddonDir 'Z:\work\out\Stavka' >"$run/proton.log" 2>&1
code=$?
cat "$run"/compat/pfx/drive_c/users/steamuser/Documents/My\ Games/ArmaReforgerWorkbench/logs/*/console.log \
  >/work/out/workbench.log 2>/dev/null \
  || { echo "pack: Workbench wrote no log (exit $code)" >&2; tail -n 20 "$run/proton.log" >&2; exit 70; }
