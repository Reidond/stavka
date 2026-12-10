# @stavka/app

The Worker `stavka-app`, the only public origin (`stavka.sands.red`, behind Cloudflare Access).
It serves the game ingress, the operator API and the operator UI.

## Layout

- `src/api`: the contract (`HttpApi`) for the game ingress and the operator API.
- `src/worker`: the Worker. Access verification, machine bearer, handlers, static assets.
- `src/ui`: the operator SPA (React, Kumo), built into `dist/client` and served as Worker assets.
- `tests`: in-process tests of the whole Worker handler with fake Commander and inference services.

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
| `COMMANDER`          | binding | Service binding to `stavka-commander-v2`.                            |
| `INFERENCE`          | binding | Service binding to `stavka-inference-v2`.                            |
| `ASSETS`             | binding | The built UI.                                                        |

`HOST_AGENT` is not bound yet; the Host page and `/api/operator/host/*` are placeholders.
