# The Cloudflare Tunnel connector for the game host.
#
#   podman build -t localhost/stavka/cloudflared:latest host/cloudflared
#
# Workers VPC needs cloudflared 2025.7.0 or later and QUIC (outbound UDP 7844).
# The tunnel token is read from a Podman secret mounted as a file; it is never
# an argument or an environment variable, so it does not show in the process
# list, the unit or `podman inspect`.
FROM docker.io/cloudflare/cloudflared:2026.12.0
ENTRYPOINT ["cloudflared", "--no-autoupdate"]
CMD ["tunnel", "--protocol", "quic", "run", "--token-file", "/run/secrets/stavka-tunnel-token"]
