# @stavka/app

The Worker `stavka-app`, the only public origin (`stavka.sands.red`, behind Cloudflare Access).
It serves the game ingress, the operator API and the operator UI.

## Layout

- `src/api`: the contract (`HttpApi`) for the game ingress and the operator API.
- `src/worker`: the Worker. Access verification, machine bearer, handlers, static assets.
- `src/ui`: the operator SPA (React, Kumo), built into `dist/client` and served as Worker assets.
- `tests`: in-process tests of the whole Worker handler with fake Commander, inference and host
  agent services, and the engine's captured bodies from `host/captures`.

## Scripts

- `pnpm build`: build the UI into `dist/client`.
- `pnpm bundle`: `wrangler deploy --dry-run`; needs `pnpm build` first.
- `pnpm deploy`: an explicit operator action, run only by the production task.
- `pnpm lint:tailwind`: `better-tailwindcss` checks against `src/ui/styles.css`.

## Configuration

| Name                 | Kind    | Meaning                                                              |
| -------------------- | ------- | -------------------------------------------------------------------- |
| `ACCESS_TEAM_DOMAIN` | var     | Access team domain; issuer of the JWT and origin of the JWKS.        |
| `ACCESS_AUD`         | secret  | Audience tag of the Access application. Unset: every request is 503. |
| `OWNER_EMAILS`       | secret  | Comma-separated owner allow-list for operator routes.                |
| `GAME_BEARER`        | secret  | Machine bearer the addon sends. Unset: the game ingress is 503.      |
| `HOST_AGENT_BEARER`  | secret  | Bearer the host agent expects. Unset: the Host page says so.         |
| `COMMANDER`          | binding | Service binding to `stavka-commander-v2`.                            |
| `INFERENCE`          | binding | Service binding to `stavka-inference-v2`.                            |
| `ASSETS`             | binding | The built UI.                                                        |
| `HOST_AGENT`         | binding | Workers VPC service in front of the host agent, through the tunnel.  |

## Host

`/api/operator/host/*` is one endpoint per operation of `@stavka/host-api`, owner-only, called with
an `HttpApiClient` over `HOST_AGENT` as `fetch("http://host-agent/v1/...", init)` with
`Authorization: Bearer <HOST_AGENT_BEARER>`. The agent's own errors keep their status and code.
When there is no usable answer the Host page shows a state instead of failing:

| Code                  | Status | Meaning                                                       |
| --------------------- | ------ | ------------------------------------------------------------- |
| `HOST_NOT_CONFIGURED` | 503    | The binding or the `HOST_AGENT_BEARER` secret is absent.      |
| `HOST_UNREACHABLE`    | 502    | `fetch` threw or timed out, or a 5xx that is not the agent's. |
| `HOST_REFUSED`        | 502    | The agent answered 401: the two bearers differ.               |
| `HOST_BAD_REPLY`      | 502    | An answer outside the contract.                               |

`GET /api/operator/host/status` answers 200 with `{ reachable: false, reason, message }` for these,
because the page polls it. The app waits 15 s for a read, 120 s for start, stop and restart, and the
install's `wait_seconds` plus 60 s for an install.

## Revision

`GET /api/operator/revision` (owner-only) answers `{ app, commander, inference, state }`: the commit
each service was deployed from. The app reads its own from the variables the production task sets
(`STAVKA_COMMIT`, `STAVKA_COMMIT_SHORT`, `STAVKA_COMMIT_DIRTY`, `STAVKA_DEPLOYED_AT`; see
`@stavka/inference-api`) and the other two from `GET /v1/revision` over `COMMANDER` and `INFERENCE`,
5 s each. A service that does not answer is `null`. `state` is `match`, `mismatch` (two services
name different commits) or `unknown` (a service did not answer or has no stamp). The shell shows
the app's short commit at the foot of the navigation rail; hovering or clicking lists all three,
and a mismatch or a dirty build is drawn as a warning.
