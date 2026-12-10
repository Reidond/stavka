# Arma Reforger dedicated server (Steam app 1874900) with SteamCMD.
#
# The image holds SteamCMD, runtime libraries and the check helpers only. The
# game lives in a named volume mounted at /reforger and is installed or updated
# only by the explicit `install` command; `server` and `check` never touch Steam.
FROM ghcr.io/astral-sh/uv:0.5.11 AS uv

FROM docker.io/library/debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    HOME=/home/steam \
    UV_PYTHON_INSTALL_DIR=/opt/python \
    UV_CACHE_DIR=/tmp/uv-cache \
    UV_NO_PROJECT=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_OFFLINE=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl lib32gcc-s1 lib32stdc++6 libcurl4 libssl3 \
      net-tools openssl tini \
 && rm -rf /var/lib/apt/lists/*

# Helper scripts run through uv with a uv-managed interpreter (AGENTS.md:
# Python only through uv). No packages are installed; standard library only.
COPY --from=uv /uv /usr/local/bin/uv
RUN UV_PYTHON_DOWNLOADS=manual UV_OFFLINE=0 uv python install 3.12 \
 && chmod -R a+rX /opt/python

RUN mkdir -p /opt/steamcmd /reforger /profile /addons /home/steam \
 && curl -fsSL https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz \
      | tar -xz -C /opt/steamcmd \
 && chmod -R a+rwX /opt/steamcmd /home/steam /profile

COPY entrypoint.sh /usr/local/bin/reforger
COPY report.py capture.py check.sh game.lock /opt/stavka/
RUN chmod 0755 /usr/local/bin/reforger

# The game version the image is built for, from game.lock; host/bin/host-setup
# passes it. The host agent reads this label from the server container.
ARG GAME_VERSION=unknown
LABEL stavka.game-version=$GAME_VERSION

VOLUME ["/reforger"]
WORKDIR /reforger
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/reforger"]
CMD ["server"]
