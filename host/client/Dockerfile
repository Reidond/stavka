# The Stavka game client: Arma Reforger (Steam app 1874880, a Windows program)
# under Steam for Linux and Proton, on a headless display that renders on the
# host's GPU. An operator-only test tool (host/README.md); never part of CI.
#
# The image holds Steam's bootstrap, Mesa, the display and the tools to drive
# it. No game files, no Steam account and no credentials: Steam's own state and
# library live in ~/stavka/client/home on the host, mounted at /home/player.
ARG FEDORA=45
FROM ghcr.io/astral-sh/uv:0.5.11 AS uv

FROM registry.fedoraproject.org/fedora:${FEDORA}

# Steam is in RPM Fusion's nonfree repository; it pulls the 32-bit libraries
# the Steam bootstrap needs. Mesa in both architectures for RADV and radeonsi.
# sway's file capability (cap_sys_nice) is taken off: the container's user has
# no such capability, and the kernel refuses to start the program with it.
RUN dnf -y install \
      "https://mirrors.rpmfusion.org/free/fedora/rpmfusion-free-release-$(rpm -E %fedora).noarch.rpm" \
      "https://mirrors.rpmfusion.org/nonfree/fedora/rpmfusion-nonfree-release-$(rpm -E %fedora).noarch.rpm" \
 && dnf -y install --allowerasing --setopt=install_weak_deps=False \
      steam \
      mesa-vulkan-drivers mesa-vulkan-drivers.i686 mesa-dri-drivers mesa-dri-drivers.i686 \
      mesa-libGL mesa-libGL.i686 vulkan-loader vulkan-loader.i686 vulkan-tools glx-utils \
      sway xorg-x11-server-Xwayland grim wf-recorder libxkbcommon-utils \
      xprop xrandr python3 jq \
      pipewire pipewire-pulseaudio wireplumber dbus-daemon dbus-x11 \
      pulseaudio-utils ffmpeg mesa-va-drivers-freeworld libva-utils \
      bubblewrap procps-ng iproute psmisc tini which file xz tar bc \
      util-linux zenity xdg-utils xdg-user-dirs pciutils hostname findutils diffutils \
      glibc-langpack-en dejavu-sans-fonts dejavu-sans-mono-fonts liberation-fonts \
 && dnf clean all \
 && setcap -r /usr/bin/sway \
 && xkbcli compile-keymap --layout us > /usr/local/share/stavka-us.xkb

# Steam runs the game in its own container (pressure-vessel), which sees the
# home directory and little else: the addon mount has to be named, or the game
# stops at "Can't find '6A4B4D6187F605E0' addon".
ENV PRESSURE_VESSEL_FILESYSTEMS_RO=/addons

# One display for every program in the container: sway's Wayland socket for the
# tools, its Xwayland for Steam and the game.
ENV LANG=en_US.UTF-8 \
    HOME=/home/player \
    UV_CACHE_DIR=/tmp/uv-cache \
    XDG_RUNTIME_DIR=/tmp/xdg-runtime \
    WAYLAND_DISPLAY=wayland-1 \
    SWAYSOCK=/tmp/xdg-runtime/sway.sock \
    DISPLAY=:0

# client-hand runs through uv (AGENTS.md: Python only through uv) with the
# image's own python3. It has no packages, and nothing is downloaded.
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_PYTHON=/usr/bin/python3 \
    UV_PYTHON_DOWNLOADS=never \
    UV_OFFLINE=1

COPY sway.conf /etc/stavka/sway.conf
COPY session.sh /usr/local/bin/client-session
COPY hand.py /usr/local/bin/client-hand
COPY shot.sh /usr/local/bin/client-shot
COPY gpu-check.sh /usr/local/bin/client-gpu-check
COPY capture.sh /usr/local/bin/client-capture
COPY audio-route.sh /usr/local/bin/client-audio-route
RUN chmod 0755 /usr/local/bin/client-* \
 && mkdir -p /home/player /run/stavka-client /evidence /addons

WORKDIR /home/player
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/local/bin/client-session"]
