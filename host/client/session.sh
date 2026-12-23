#!/bin/bash
# client-session: the display of the game client container.
#
# sway on its headless backend: a compositor with one output that exists only
# in the GPU's memory and ticks at 60 Hz. Its Xwayland is the X server Steam
# and the game draw on, through DRI3 on the same GPU; grim takes pictures of
# the output, wf-recorder records it and client-hand is its keyboard and
# mouse. Nothing here listens on a network: the display is Unix sockets inside
# the container and client-hand's socket is in a directory only the owner can
# enter.
set -eu
run=/run/stavka-client
node="${STAVKA_CLIENT_RENDER_NODE:-/dev/dri/renderD128}"
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
[ -c "$node" ] || { echo "client-session: $node is not in the container; start it with --device /dev/dri" >&2; exit 78; }
rm -f "$run/hand.sock"

WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDER_DRM_DEVICE="$node" \
  env -u WAYLAND_DISPLAY -u DISPLAY sway -c /etc/stavka/sway.conf >"$run/sway.log" 2>&1 &
sway=$!
for _ in $(seq 1 50); do
  swaymsg -t get_outputs >/dev/null 2>&1 && xprop -root >/dev/null 2>&1 && break
  kill -0 "$sway" 2>/dev/null || { echo "client-session: sway did not start" >&2; cat "$run/sway.log" >&2; exit 70; }
  sleep 0.2
done

# A session bus and a sound server with no device: Steam and the game expect
# both, and nothing is played anywhere. Two null sinks: "discard", the
# default, where every stream starts, and "game", whose monitor client-capture
# records. client-audio-route moves the game's own streams to "game" and
# everything else (Steam, its notifications) to "discard", so a recording
# holds the game's sound only.
eval "$(dbus-launch --sh-syntax 2>/dev/null || true)"
printf 'export DBUS_SESSION_BUS_ADDRESS=%q\n' "${DBUS_SESSION_BUS_ADDRESS:-}" > "$run/session.env"
(pipewire >"$run/pipewire.log" 2>&1 &)
sleep 0.3
(wireplumber >>"$run/pipewire.log" 2>&1 &)
(pipewire-pulse >>"$run/pipewire.log" 2>&1 &)
export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
for _ in $(seq 1 50); do pactl info >/dev/null 2>&1 && break; sleep 0.2; done
# PipeWire answers `pactl info` before its null-sink module is ready, and a
# load can fail while it starts: retry until both sinks exist and "discard" is
# the default. A failed attempt is not an error (set -e) but a retry.
sinks=""
for _ in $(seq 1 25); do
  for s in discard game; do
    pactl list short sinks 2>/dev/null | awk -F'\t' '{print $2}' | grep -qx "$s" \
      || pactl load-module module-null-sink "sink_name=$s" "sink_properties=device.description=$s" >/dev/null 2>&1 \
      || true
  done
  if pactl set-default-sink discard >/dev/null 2>&1 \
    && [ "$(pactl get-default-sink 2>/dev/null || true)" = discard ] \
    && pactl list short sinks 2>/dev/null | awk -F'\t' '{print $2}' | grep -qx game; then
    sinks=ok; break
  fi
  sleep 0.2
done
if [ -n "$sinks" ]; then
  (client-audio-route >"$run/audio-route.err" 2>&1 &)
else
  echo "client-session: no game and discard sinks; client-capture will refuse to record" >&2
fi

client-hand serve "$run/hand.sock" >"$run/hand.log" 2>&1 &
hand=$!
echo "client-session: display $(swaymsg -t get_outputs | jq -r '.[0] | "\(.current_mode.width)x\(.current_mode.height) at \(.current_mode.refresh / 1000) Hz"') on $node"
# The display without its keyboard and mouse is of no use: end with either.
wait -n "$sway" "$hand"
