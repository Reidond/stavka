# Cloudflare Tunnel connector

`cloudflared` for the tunnel `stavka-silverblue`, as a rootless Podman unit.
It is the only way the deployment reaches the game host: it dials out to
Cloudflare over QUIC (UDP 7844), opens no inbound port, and reaches the host
agent on the private Podman network `stavka` (`host/agent/stavka.network`).

## How the app reaches the agent (spike S13)

A Worker reaches a tunnel-published service privately through a **Workers VPC
service** and its binding. No public hostname, no DNS record and no tunnel
ingress rule exist: routing is the VPC service's own configuration (tunnel,
address, port), and only Workers in the account that bind the service can
reach it.

- Tunnel: `stavka-silverblue`, id `9a93114c-9893-4cb3-a6d8-284d29bb45af`.
- VPC service: `stavka-host-agent`, id `01a260b2-73ad-7151-99e2-b0453aa1e1db`,
  type `http`, target `10.89.87.2`, HTTP port `8787`. Created with:

  ```
  wrangler vpc service create stavka-host-agent --type http \
    --tunnel-id 9a93114c-9893-4cb3-a6d8-284d29bb45af --ipv4 10.89.87.2 --http-port 8787
  ```

- The binding the app needs in `apps/stavka/wrangler.jsonc`:

  ```jsonc
  "vpc_services": [
    {
      "binding": "HOST_AGENT",
      "service_id": "01a260b2-73ad-7151-99e2-b0453aa1e1db",
      "remote": true
    }
  ]
  ```

- The call: `env.HOST_AGENT.fetch("http://host-agent/v1/server", { headers })`
  with `authorization: Bearer <HOST_AGENT_BEARER>`. The URL must be absolute;
  its host only sets the `Host` header and its port is ignored, because the
  VPC service decides where the request goes. `fetch` throws when the tunnel
  or the agent is down.
- Requirements from Cloudflare's Workers VPC documentation (read 2026-12-10):
  `cloudflared` 2025.7.0 or later, QUIC transport, a remotely managed tunnel
  run with its token. Deploying a Worker with the binding needs the
  "Connectivity Directory Bind" permission; creating or changing the service
  needs "Connectivity Directory Admin". Workers VPC is in beta and free during
  it.
- Traffic from the tunnel to the agent is plain HTTP on a network that exists
  only inside the host. The agent's own bearer is the second control
  (`PRODUCT.md` section 10).

If a private binding ever stops being available, the fallback is an
Access-protected hostname for the agent and an exception to the single-origin
rule; nothing here publishes one.

## Install on the host

```
podman build -t localhost/stavka/cloudflared:latest host/cloudflared
# the tunnel token goes straight from the Cloudflare API or dashboard into the
# secret; never into a file in the repository, a unit, or a terminal
podman secret create stavka-tunnel-token -     # paste, then Ctrl-D
cp host/cloudflared/stavka-cloudflared.container ~/.config/containers/systemd/
systemctl --user daemon-reload
systemctl --user start stavka-cloudflared.service
```

The token is mounted as a file at `/run/secrets/stavka-tunnel-token` and read
with `--token-file`, so it is not in the environment, the process list or
`podman inspect`. `stavka.network` from `host/agent` must be installed too.

Rotate the token by recreating the secret with `--replace` and restarting the
unit. Remove the tunnel with `wrangler vpc service delete <service id>` and
`wrangler tunnel delete stavka-silverblue` after stopping the unit.
