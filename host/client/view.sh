#!/bin/bash
# client-view: noVNC for the client's display, in its own container.
#
# The client container shares the game server's network namespace and can
# publish nothing, so this second container (its own network, port 6080
# published on the host's 127.0.0.1 only) bridges a browser's WebSocket to the
# display's Unix socket, which both containers mount.
set -eu
exec websockify --web /usr/share/novnc 0.0.0.0:6080 --unix-target /run/stavka-client/vnc.sock
