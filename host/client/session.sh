#!/bin/bash
# client-session: the display of the game client container.
#
# Xvnc is the X server and the VNC server in one process. It renders nothing
# itself: clients render on the GPU through DRI3 (-rendernode) and Xvnc copies
# their frames into the framebuffer that screenshots and VNC read. It listens
# on a Unix socket only, in a directory only the owner can enter; the container
# shares the game server's network namespace, where it must open no port.
set -eu
run=/run/stavka-client
geometry="${STAVKA_CLIENT_GEOMETRY:-1920x1080}"
node="${STAVKA_CLIENT_RENDER_NODE:-/dev/dri/renderD128}"
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
[ -c "$node" ] || { echo "client-session: $node is not in the container; start it with --device /dev/dri" >&2; exit 78; }
rm -f "$run/vnc.sock" /tmp/.X1-lock /tmp/.X11-unix/X1

Xvnc "$DISPLAY" -geometry "$geometry" -depth 24 -rendernode "$node" \
  -rfbunixpath "$run/vnc.sock" -rfbunixmode 0600 -rfbport -1 \
  -SecurityTypes None -AlwaysShared -AcceptSetDesktopSize=0 \
  -nolisten tcp -desktop "Stavka game client" >"$run/xvnc.log" 2>&1 &
xvnc=$!
for _ in $(seq 1 50); do
  xset q >/dev/null 2>&1 && break
  kill -0 "$xvnc" 2>/dev/null || { echo "client-session: Xvnc did not start" >&2; cat "$run/xvnc.log" >&2; exit 70; }
  sleep 0.2
done
xset s off -dpms >/dev/null 2>&1 || true

# A session bus and a sound server with no device: Steam and the game expect
# both, and nothing is played anywhere.
eval "$(dbus-launch --sh-syntax 2>/dev/null || true)"
printf 'export DBUS_SESSION_BUS_ADDRESS=%q\n' "${DBUS_SESSION_BUS_ADDRESS:-}" > "$run/session.env"
(pipewire >"$run/pipewire.log" 2>&1 &)
sleep 0.3
(wireplumber >>"$run/pipewire.log" 2>&1 &)
(pipewire-pulse >>"$run/pipewire.log" 2>&1 &)

openbox >"$run/openbox.log" 2>&1 &
echo "client-session: display $DISPLAY ($geometry) on $node; VNC on $run/vnc.sock"
wait "$xvnc"
