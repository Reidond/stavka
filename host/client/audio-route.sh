#!/bin/bash
# client-audio-route: keep the "game" sink for the game's own sound.
#
# client-session makes a null sink "discard" the default, so every new stream
# (Steam, its notifications, a browser, anything) plays into nothing. Once a
# second this moves each stream whose application name or binary, lower-cased
# and without spaces, starts with STAVKA_CLIENT_GAME_AUDIO (default
# armareforger) to the "game" sink, whose monitor client-capture records, and
# every other stream to "discard", even one moved there by hand. Under Proton
# the game's stream is "Arma Reforger" from wine64-preloader; outside it the
# binary is ArmaReforgerSteam.exe: both match, Steam's and Wine's own do not.
# Each move is logged with its UTC time, stream index, application and binary
# to /run/stavka-client/audio-route.log.
set -u
pattern="${STAVKA_CLIENT_GAME_AUDIO:-armareforger}"
[[ "$pattern" =~ ^[a-z0-9._-]+$ ]] || { echo "client-audio-route: STAVKA_CLIENT_GAME_AUDIO holds lower-case letters, digits, dot, dash and underscore only" >&2; exit 64; }
# Lower-case and without spaces: "Arma Reforger" -> armareforger.
norm() { local s="${1,,}"; printf '%s' "${s// /}"; }
game_stream() { [[ "$(norm "$1")" == "$pattern"* || "$(norm "$2")" == "$pattern"* ]]; }
log=/run/stavka-client/audio-route.log
while :; do
  game=$(pactl list short sinks 2>/dev/null | awk -F'\t' '$2 == "game" {print $1}')
  discard=$(pactl list short sinks 2>/dev/null | awk -F'\t' '$2 == "discard" {print $1}')
  if [ -n "$game" ] && [ -n "$discard" ]; then
    # One line per stream: index, sink id, application name | binary.
    pactl list sink-inputs 2>/dev/null | awk '
      function flush() { if (idx != "") print idx "\t" sink "\t" app "|" bin; idx = ""; sink = ""; app = ""; bin = "" }
      /^Sink Input #/ { flush(); idx = substr($3, 2) }
      /^\tSink: / { sink = $2 }
      /application\.name = / { sub(/.*application\.name = "/, ""); sub(/"$/, ""); app = $0 }
      /application\.process\.binary = / { sub(/.*application\.process\.binary = "/, ""); sub(/"$/, ""); bin = $0 }
      END { flush() }' |
    while IFS=$'\t' read -r idx sink who; do
      if game_stream "${who%%|*}" "${who#*|}"; then want=$game; name=game; else want=$discard; name=discard; fi
      if [ "$sink" != "$want" ] && pactl move-sink-input "$idx" "$want" >/dev/null 2>&1; then
        printf '%s stream %s (%s) -> %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$idx" "$who" "$name" >> "$log"
      fi
    done
  fi
  sleep 1
done
