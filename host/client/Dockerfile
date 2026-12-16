# The Stavka game client: Arma Reforger (Steam app 1874880, a Windows program)
# under Steam for Linux and Proton, on a virtual display that renders on the
# host's GPU. An operator-only test tool (host/README.md); never part of CI.
#
# The image holds Steam's bootstrap, Mesa, the display and the tools to drive
# it. No game files, no Steam account and no credentials: Steam's own state and
# library live in ~/stavka/client/home on the host, mounted at /home/player.
ARG FEDORA=45
FROM registry.fedoraproject.org/fedora:${FEDORA}

# Steam is in RPM Fusion's nonfree repository; it pulls the 32-bit libraries
# the Steam bootstrap needs. Mesa in both architectures for RADV and radeonsi.
RUN dnf -y install \
      "https://mirrors.rpmfusion.org/free/fedora/rpmfusion-free-release-$(rpm -E %fedora).noarch.rpm" \
      "https://mirrors.rpmfusion.org/nonfree/fedora/rpmfusion-nonfree-release-$(rpm -E %fedora).noarch.rpm" \
 && dnf -y install --allowerasing --setopt=install_weak_deps=False \
      steam \
      mesa-vulkan-drivers mesa-vulkan-drivers.i686 mesa-dri-drivers mesa-dri-drivers.i686 \
      mesa-libGL mesa-libGL.i686 vulkan-loader vulkan-loader.i686 vulkan-tools glx-utils \
      tigervnc-server-minimal novnc python3-websockify \
      openbox xdotool xwd xprop xrandr xset xterm ImageMagick \
      pipewire pipewire-pulseaudio wireplumber dbus-daemon dbus-x11 \
      pulseaudio-utils ffmpeg mesa-va-drivers-freeworld libva-utils \
      bubblewrap procps-ng iproute psmisc tini which file xz tar bc \
      util-linux zenity xdg-utils xdg-user-dirs pciutils hostname findutils diffutils \
      glibc-langpack-en dejavu-sans-fonts dejavu-sans-mono-fonts liberation-fonts \
 && dnf clean all

# Xvnc has no monitor: with no viewer connected its frame clock ticks about
# once a second, and a client that waits for vertical sync (Vulkan FIFO, GL
# swap interval 1) renders one frame a second. vkcube: 60 frames in 57 s with
# FIFO, 600 in 0.2 s without. So presentation never waits for the display.
ENV MESA_VK_WSI_PRESENT_MODE=immediate \
    vblank_mode=0

# Steam runs the game in its own container (pressure-vessel), which sees the
# home directory and little else: the addon mount has to be named, or the game
# stops at "Can't find '6A4B4D6187F605E0' addon".
ENV PRESSURE_VESSEL_FILESYSTEMS_RO=/addons

ENV LANG=en_US.UTF-8 \
    HOME=/home/player \
    DISPLAY=:1 \
    XDG_RUNTIME_DIR=/tmp/xdg-runtime

COPY session.sh /usr/local/bin/client-session
COPY view.sh /usr/local/bin/client-view
COPY shot.sh /usr/local/bin/client-shot
COPY gpu-check.sh /usr/local/bin/client-gpu-check
COPY capture.sh /usr/local/bin/client-capture
COPY audio-route.sh /usr/local/bin/client-audio-route
RUN chmod 0755 /usr/local/bin/client-session /usr/local/bin/client-view \
      /usr/local/bin/client-shot /usr/local/bin/client-gpu-check /usr/local/bin/client-capture \
      /usr/local/bin/client-audio-route \
 && mkdir -p /home/player /run/stavka-client /evidence /addons

WORKDIR /home/player
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/local/bin/client-session"]
