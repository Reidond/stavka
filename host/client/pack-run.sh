#!/usr/bin/env bash
# Host side of `pnpm mod:pack`: Workbench packs the addon that lies beside this
# script, in src/Stavka, into out/Stavka. The task copies the script, pack.sh
# and the addon into a directory of their own on the game host, fetches the
# result and removes the directory.
#
# The container is the game client's image under a name of its own. It joins no
# network, so nothing can be published from it, and it gets no Steam sign-in:
# only the three programs of the client's Steam library that Workbench needs and
# Steam's client library, none of which it can change.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
image="${STAVKA_CLIENT_IMAGE:-localhost/stavka/game-client:latest}"
steam="$HOME/stavka/client/home/.local/share/Steam"
library="$steam/steamapps/common"
name="stavka-pack-$(basename "$here")"
timeout_s=180 # a pack takes about 20 s

podman image exists "$image" || { echo "pack: no image $image; run host/bin/game-client build" >&2; exit 66; }
mounts=()
for program in "Arma Reforger" "Arma Reforger Tools" "Proton - Experimental"; do
  [ -d "$library/$program" ] || { echo "pack: $program is not in the game client's Steam library ($library)" >&2; exit 66; }
  # O: Proton and Workbench write beside themselves; what they write goes with the container.
  mounts+=(-v "$library/$program:/library/$program:O")
done
[ -f "$steam/linux64/steamclient.so" ] || { echo "pack: no Steam client library in $steam/linux64" >&2; exit 66; }
mounts+=(-v "$steam/linux64:/library/steam:ro")

mkdir -p "$here/out"
trap 'podman rm -f -t 0 "$name" >/dev/null 2>&1' EXIT
trap 'exit 130' INT TERM HUP
timeout -k 10 "$timeout_s" podman run --rm --name "$name" --pull never --network none \
  --device /dev/dri --memory 8g --shm-size 1g \
  --userns=keep-id --user "$(id -u):$(id -g)" \
  --passwd-entry "player:*:$(id -u):$(id -g):Stavka game client:/home/player:/bin/bash" \
  --security-opt label=disable --security-opt seccomp=unconfined \
  -v "$here:/work" "${mounts[@]}" --entrypoint /bin/bash "$image" /work/pack.sh >&2
