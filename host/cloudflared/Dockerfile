# The Cloudflare Tunnel connector for the game host.
#
#   podman build -t localhost/stavka/cloudflared:latest host/cloudflared
#
# Workers VPC needs cloudflared 2025.7.0 or later and QUIC (outbound UDP 7844).
# The tunnel token arrives in TUNNEL_TOKEN from a Podman secret; it is never an
# argument, so it does not show in the process list or the unit.
FROM docker.io/cloudflare/cloudflared:2026.12.0
ENTRYPOINT ["cloudflared", "--no-autoupdate"]
CMD ["tunnel", "--protocol", "quic", "run"]
