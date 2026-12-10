#!/bin/sh
# reforger <install|version|server|check|report|capture-selftest|shell> [args...]
set -eu

APP_ID=1874900
GAME_DIR=/reforger
MANIFEST="$GAME_DIR/steamapps/appmanifest_${APP_ID}.acf"

build_id() {
  [ -f "$MANIFEST" ] || { echo "not-installed"; return 0; }
  sed -n 's/^[[:space:]]*"buildid"[[:space:]]*"\([0-9]*\)".*/\1/p' "$MANIFEST" | head -n 1
}

# Check-only capture mode (STAVKA_CAPTURE=1, set by run-check and never by the
# long-running server unit). The addon pins its origin to stavka.sands.red; in
# this one throwaway container that name is pointed at a loopback capture
# endpoint whose certificate only this container trusts. The addon is not
# modified, its origin pin stays, and its requests never leave the container.
start_capture() {
  out=/run/stavka/out
  tls=/tmp/stavka-capture-tls
  mkdir -p "$out/captures" "$tls"
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
    -keyout "$tls/key.pem" -out "$tls/cert.pem" \
    -subj "/CN=stavka.sands.red" \
    -addext "subjectAltName=DNS:stavka.sands.red" \
    -addext "basicConstraints=critical,CA:TRUE" >/dev/null 2>&1
  cat "$tls/cert.pem" >> /etc/ssl/certs/ca-certificates.crt
  cp "$tls/cert.pem" /usr/local/share/ca-certificates/stavka-capture.crt
  update-ca-certificates >/dev/null 2>&1 || true
  echo "127.0.0.1 stavka.sands.red" >> /etc/hosts
  # Refuse to continue unless the pinned origin resolves to loopback and
  # nothing else, through the same resolver path the engine uses.
  resolved="$(getent ahosts stavka.sands.red | awk '{print $1}' | sort -u | tr '\n' ' ')"
  [ "$resolved" = "127.0.0.1 " ] || {
    echo "reforger: stavka.sands.red resolves to '$resolved', not loopback; refusing to start" >&2
    exit 78
  }
  uv run --script /opt/stavka/capture.py \
    --out "$out/captures" --cert "$tls/cert.pem" --key "$tls/key.pem" \
    --plan "${STAVKA_CAPTURE_PLAN:-tour}" --ticks "${STAVKA_CAPTURE_TICKS:-40}" \
    --groups "${STAVKA_CAPTURE_GROUPS:-4}" >"$out/capture.log" 2>&1 &
  i=0
  while [ ! -f "$out/capture-ready" ] && [ "$i" -lt 50 ]; do i=$((i + 1)); sleep 0.1; done
  [ -f "$out/capture-ready" ] || { echo "reforger: capture endpoint did not start" >&2; cat "$out/capture.log" >&2; exit 70; }
  # Placeholder identity for the bridge. These are not credentials: the only
  # listener is the loopback capture endpoint above.
  # With `-profile <dir>` the engine's \$profile: is <dir>/profile.
  profile="${STAVKA_PROFILE_DIR:-/profile}/profile"
  mkdir -p "$profile"
  cat > "$profile/stavka.json" <<JSON
{
  "enabled": true,
  "session_id": "check-capture",
  "mission_id": "check-arland",
  "mission_epoch": 1,
  "api_key": "check-only-placeholder",
  "access_client_id": "check-only-placeholder.access",
  "access_client_secret": "check-only-placeholder",
  "map_name": "Arland",
  "engine_faction": "USSR",
  "faction": "OPFOR",
  "max_groups": ${STAVKA_CAPTURE_MAX_GROUPS:-12},
  "manpower": ${STAVKA_CAPTURE_MANPOWER:-48}
}
JSON
}

# The long-running server talks to the real backend, so it starts only on a
# profile the operator has filled in: <profile dir>/profile/stavka.json with
# the game bearer and the Access service token. Without one it says so and
# exits 0, which Podman's restart policy does not treat as a failure, so the
# container stays stopped instead of looping. Two starts need no profile
# because they cannot reach the backend at all: `-noBackend` (the engine then
# has no REST API) and the check-only capture mode above.
require_profile() {
  dir=/profile; previous=""
  for arg in "$@"; do
    [ "$arg" = "-noBackend" ] && return 0
    [ "$previous" = "-profile" ] && dir="$arg"
    previous="$arg"
  done
  file="$dir/profile/stavka.json"
  [ -f "$file" ] || {
    echo "reforger: $file does not exist; not starting the server (see host/README.md)" >&2
    exit 0
  }
  for key in api_key access_client_id access_client_secret; do
    grep -Eq "\"$key\"[[:space:]]*:[[:space:]]*\"[^\"]+\"" "$file" || {
      echo "reforger: $key is empty in $file; not starting the server (see host/README.md)" >&2
      exit 0
    }
  done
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
    if [ "${STAVKA_CAPTURE:-0}" = "1" ]; then start_capture; else require_profile "$@"; fi
    cd "$GAME_DIR"
    exec ./ArmaReforgerServer "$@"
    ;;
  capture-selftest)
    # Proves the capture path without the game: pinned origin, system trust
    # store, loopback only. Prints the endpoint's connect reply.
    mkdir -p /profile /run/stavka/out
    start_capture
    curl -fsS --max-time 5 -X POST -H 'Content-Type: application/x-www-form-urlencoded' \
      --data '{"protocol_version":1,"session_id":"selftest","faction":"OPFOR","mission_epoch":1}' \
      https://stavka.sands.red/api/connect
    echo
    ;;
  check)
    # check <compile|smoke|capture|stats>: one throwaway run, one result document.
    exec /bin/bash /opt/stavka/check.sh "$@"
    ;;
  report)
    exec uv run --script /opt/stavka/report.py "$@"
    ;;
  shell)
    exec /bin/sh "$@"
    ;;
  *)
    echo "usage: reforger <install|version|server|check|report|capture-selftest|shell> [args...]" >&2
    exit 64
    ;;
esac
