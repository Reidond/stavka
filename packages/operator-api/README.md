# @stavka/operator-api

The contract of the operator API: everything the owner can do with a deployment, as one Effect
`HttpApi`. Schemas and endpoint definitions only.

```ts
import { OperatorApi, operatorEndpoints, type OperatorEndpointKey } from "@stavka/operator-api";
```

- `apps/stavka` implements it in the Worker (`HttpApiBuilder`) and its UI calls it
  (`HttpApiClient`).
- `apps/cli` calls it with the same derived client and maps every endpoint to a command.
- `tools/tasks` reads it for the parity check of `pnpm verify`.

| Group        | Endpoints under `/api/operator`                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `me`         | `get`                                                                                                                                                                                 |
| `sessions`   | `list`, `get`, `forget`, `decisions`, `commands`, `grant`, `revoke`, `stopAll`, `setMode`, `decision`, `matches`, `match`, `endMission`, `debrief`, `rewriteDebrief`, `exportDebrief` |
| `models`     | `tiers`, `putTiers`, `probe`, `usage`                                                                                                                                                 |
| `host`       | `status`, `start`, `stop`, `restart`, `installAddon`, `startInstall`, `installState`, `listBuilds`, `startCheck`, `listChecks`, `getCheck`, `logs`, `doctor`                          |
| `deployment` | `get` (`/revision`)                                                                                                                                                                   |
| `alarm`      | `get`                                                                                                                                                                                 |

Every group carries the `OwnerGate` middleware: the verified Access identity must be on the owner
allow-list, and a service token never passes. Every group also carries `RefusedRequest`: a request
whose path, query or body the contract's schemas refuse is answered 400
`{ error: { code: "BAD_REQUEST", message } }`, the message saying what does not match, and not the
empty 400 `HttpApi` answers by itself; an answer of the app's own that the contract refuses is 500
`INTERNAL`. The app provides both implementations.

`OperatorEndpointKey` is `group.endpoint` for every endpoint, as a type; `operatorEndpoints()` is
the same list at run time with each method and path, and `operatorErrorStatus(error)` is the HTTP
status the contract answers a declared error with. A table keyed by `OperatorEndpointKey` stops
compiling when an endpoint is added or removed, which is how the CLI is held to the contract.

`errors.ts` also holds the error envelope and the two gate errors the game ingress of the app
shares (`errorEnvelope`, `AccessRequired`, `AppUnavailable`).
