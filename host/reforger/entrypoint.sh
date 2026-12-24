#!/bin/sh
# reforger <install|version|public|server|check|report|capture-selftest|shell> [args...]
set -eu

APP_ID=1874900
# The game client players run. Its build id differs from the server's, but a
# client joins only a server of the same game version.
CLIENT_APP_ID=1874880
GAME_DIR=/reforger
MANIFEST="$GAME_DIR/steamapps/appmanifest_${APP_ID}.acf"
LOCK=/opt/stavka/game.lock

build_id() {
  [ -f "$MANIFEST" ] || { echo "not-installed"; return 0; }
  sed -n 's/^[[:space:]]*"buildid"[[:space:]]*"\([0-9]*\)".*/\1/p' "$MANIFEST" | head -n 1
}

# The build Steam's public branch serves now, per app, from anonymous app info:
# "<app> <buildid> <timeupdated>" for the server and the client. Reads nothing
# from the volume and changes nothing.
public_builds() {
  /opt/steamcmd/steamcmd.sh +login anonymous +app_info_update 1 \
    +app_info_print "$APP_ID" +app_info_print "$CLIENT_APP_ID" +quit 2>&1 \
  | awk -v apps="$APP_ID $CLIENT_APP_ID" '
      /AppID : [0-9]+/ { match($0, /AppID : [0-9]+/); app = substr($0, RSTART + 8, RLENGTH - 8); branches = 0; pub = 0; next }
      /^[[:space:]]*"branches"[[:space:]]*$/ { branches = 1; next }
      branches && /^[[:space:]]*"public"[[:space:]]*$/ { pub = 1; next }
      pub && $1 == "\"buildid\"" { gsub(/"/, "", $2); build[app] = $2 }
      pub && $1 == "\"timeupdated\"" { gsub(/"/, "", $2); updated[app] = $2; branches = 0; pub = 0 }
      END { n = split(apps, list, " "); for (i = 1; i <= n; i++) print list[i], (list[i] in build ? build[list[i]] : "unknown"), (list[i] in updated ? updated[list[i]] : 0) }'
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
  # listener is the loopback capture endpoint above. The opposition (the
  # engine's ambient patrols, woken by commanded squads) is off for every
  # scenario but `combat`, so the others stay the runs they were.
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
  "manpower": ${STAVKA_CAPTURE_MANPOWER:-48},
  "opposition": ${STAVKA_CAPTURE_OPPOSITION:-false}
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
  has_arg -noBackend "$@" && return 0
  file="$(profile_dir "$@")/profile/stavka.json"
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

# Every game process gets its own mission epoch, so the Commander sees a
# restart as a new epoch and not as a replay of the old one's tick ids
# (HTTP 409 TICK_REPLAYED, after which the addon stops its bridge). The epoch
# is the clock in seconds, inside the addon's 32-bit integer. It is passed as
# `-stavkaEpoch`; the profile file is never read or rewritten for it.
#
# A clock that is behind the last epoch given out from this profile directory
# was set back, or is wrong now. The last process used one more epoch for each
# further match, so the next one starts 1000 above it, and at most a day ahead of
# the clock: the Commander refuses more. It has also refused a last epoch that is
# itself further ahead, given out by a clock that was wrong, so that one does not
# count; unless the clock is behind the date of this script, and so wrong now.
process_epoch() {
  dir="$(profile_dir "$@")"
  epoch="$(date +%s)"; last=""
  if [ -f "$dir/stavka-epoch" ]; then last="$(head -c 16 "$dir/stavka-epoch" | tr -cd '0-9')"; fi
  if [ -n "$last" ] && [ "$epoch" -le "$last" ]; then
    newest=$((epoch + 86400))
    if [ "$last" -le "$newest" ]; then
      epoch=$((last + 1000))
      [ "$epoch" -le "$newest" ] || epoch="$newest"
    elif [ "$epoch" -lt "$(date -r "$0" +%s)" ]; then
      epoch=$((last + 1000))
    fi
  fi
  if [ "$epoch" -le 0 ] || [ "$epoch" -gt 2147483647 ]; then
    echo "reforger: mission epoch $epoch does not fit the addon's integer; not starting the server" >&2
    return 1
  fi
  if ! { mkdir -p "$dir" && printf '%s\n' "$epoch" > "$dir/stavka-epoch"; } 2>/dev/null; then
    echo "reforger: cannot record the mission epoch in $dir/stavka-epoch; not starting the server" >&2
    return 1
  fi
  echo "$epoch"
}

# The game writes a directory of logs for every process and removes none. They
# hold the names and ids of players, so each start removes the ones in which
# nothing was written for this long.
LOG_DAYS=30
prune_logs() {
  for log in "$(profile_dir "$@")"/logs/logs_*/; do
    [ -d "$log" ] || continue
    recent="$(find "$log" -type f -mtime "-$LOG_DAYS" -print -quit)" || continue
    [ -n "$recent" ] || rm -rf "$log" || echo "reforger: cannot remove $log" >&2
  done
}

profile_dir() { # the server's arguments
  dir=/profile; previous=""
  for arg in "$@"; do
    [ "$previous" = "-profile" ] && dir="$arg"
    previous="$arg"
  done
  echo "$dir"
}

has_arg() { # name, args...
  name="$1"; shift
  for arg in "$@"; do [ "$arg" = "$name" ] && return 0; done
  return 1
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
  public)
    # Has Steam's public branch moved away from the pin? Anonymous app info
    # only, no volume needed. Exit 0 when the public server build is the
    # pinned one, 1 when it is another, 2 when Steam gave no answer.
    builds="$(public_builds)"
    printf '%s\n' "$builds" | while read -r app build updated; do
      echo "public app=$app buildid=$build updated=$(date -u -d "@$updated" +%FT%TZ)"
    done
    pinned="$(sed -n 's/^BUILD_ID=//p' "$LOCK" | head -n 1)"
    echo "pinned app=$APP_ID buildid=$pinned version=$(sed -n 's/^GAME_VERSION=//p' "$LOCK" | head -n 1)"
    echo "installed app=$APP_ID buildid=$(build_id)"
    public="$(printf '%s\n' "$builds" | awk -v app="$APP_ID" '$1 == app { print $2 }')"
    case "$public" in
      ''|unknown) echo "status=unknown"; exit 2 ;;
      "$pinned") echo "status=current" ;;
      *) echo "status=moved"; exit 1 ;;
    esac
    ;;
  server)
    [ -x "$GAME_DIR/ArmaReforgerServer" ] || {
      echo "reforger: game is not installed in $GAME_DIR; run the install command first" >&2
      exit 78
    }
    if [ "${STAVKA_CAPTURE:-0}" = "1" ]; then
      # The capture keeps the placeholder profile's epoch, so its bodies repeat.
      start_capture
    else
      require_profile "$@"
      prune_logs "$@"
      if ! has_arg -stavkaEpoch "$@"; then
        epoch="$(process_epoch "$@")" || exit 78
        echo "reforger: mission epoch $epoch for this game process"
        set -- "$@" -stavkaEpoch "$epoch"
      fi
    fi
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
    echo "usage: reforger <install|version|public|server|check|report|capture-selftest|shell> [args...]" >&2
    exit 64
    ;;
esac
