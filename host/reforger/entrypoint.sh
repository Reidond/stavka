#!/bin/sh
# reforger <install|version|server|shell> [args...]
set -eu

APP_ID=1874900
GAME_DIR=/reforger
MANIFEST="$GAME_DIR/steamapps/appmanifest_${APP_ID}.acf"

build_id() {
  [ -f "$MANIFEST" ] || { echo "not-installed"; return 0; }
  sed -n 's/^[[:space:]]*"buildid"[[:space:]]*"\([0-9]*\)".*/\1/p' "$MANIFEST" | head -n 1
}

cmd="${1:-server}"
[ "$#" -gt 0 ] && shift

case "$cmd" in
  install)
    # Explicit operator action. Anonymous login only. Optional: -beta <branch>.
    /opt/steamcmd/steamcmd.sh \
      +force_install_dir "$GAME_DIR" \
      +login anonymous \
      +app_update "$APP_ID" "$@" validate \
      +quit
    echo "buildid=$(build_id)"
    ;;
  version)
    echo "buildid=$(build_id)"
    ;;
  server)
    [ -x "$GAME_DIR/ArmaReforgerServer" ] || {
      echo "reforger: game is not installed in $GAME_DIR; run the install command first" >&2
      exit 78
    }
    cd "$GAME_DIR"
    exec ./ArmaReforgerServer "$@"
    ;;
  shell)
    exec /bin/sh "$@"
    ;;
  *)
    echo "usage: reforger <install|version|server|shell> [args...]" >&2
    exit 64
    ;;
esac
