# Stavka engineering contract

## Repository state

- The workspace was reset on 2026-12-10 and rebuilt since. The implementation from before the reset is preserved in git history at `f4efa4d`. `PRODUCT.md` states what is built and what is not.
- The rules below are the contract. A rule that names a package, script, workflow, or deployed service that does not exist yet describes the target and applies from the moment that piece is created. On 2026-12-22 these do not exist: Warbench (`@stavka/warbench-core`, `pnpm warbench`), a `@stavka/tasks` command that runs the HQ seat's acceptance runs, and the inference Container for subscription accounts. Do not claim a check passed when its command does not exist.

## Python

- Use `uv` for every Python command, environment, dependency, and tool. Never invoke `python`, `python3`, `pip`, `pip3`, `venv`, or `.venv/bin/*` directly.

## Backend architecture

- Use Effect v4 for application, domain, service, orchestration, validation, configuration, concurrency, and infrastructure code.
- Define every HTTP API contract-first with Effect v4 `HttpApi`, `HttpApiGroup`, and `HttpApiEndpoint`, implement it with `HttpApiBuilder`, and run it through the appropriate Node or web-standard Effect adapter. Do not add Hono, `effect-http`, or hand-written URL pathname dispatch.
- Keep Promise- and callback-based code at unavoidable framework boundaries only (React rendering, Cloudflare/SDK inheritance hooks, and tiny runtime adapters); enter Effect immediately at the boundary.
- Model dependencies as Effect services and Layers, expected failures as typed errors, configuration with Effect Config, and wire/persistence validation with Effect Schema. Avoid `Effect.runPromise` below an application entrypoint or framework adapter.
- Keep raw SQL and schema details inside repository modules whose filenames end in `repository.ts`. Repositories expose Effect operations; agents, use cases, route handlers, and domain services call those operations and never contain SQL.
- Keep wire validation at boundaries with `@stavka/protocol` Effect Schemas. Preserve protocol versions, fields, status codes, auth gates, and full/delta semantics.

## Frontend architecture

- Build interactive behaviour (buttons, dialogs, selects, tabs, popovers, fields) on `@ui-sdk/react` with direct granular subpath imports such as `@ui-sdk/react/dialog`. The package is headless and in beta: pin `@ui-sdk/react` and `@ui-sdk/core` to the same exact version.
- Style with Stavka's own design tokens, defined once in the app's `src/ui/styles.css` `@theme` block, which replaces Tailwind's default palette, type scale, radii and shadows. Use only those tokens in Tailwind classes; do not add `@cloudflare/kumo` or another styled component library.
- Keep the app's styled components in its `src/ui/kit`, each a thin wrapper that gives one ui-sdk behaviour Stavka's look, and compose feature-specific UI from them in the app.
- Import TanStack Table/Form/Virtual headless libraries directly only in the applications that need them; do not add a shared UI package across applications or a generic compatibility facade.
- Run `pnpm lint:tailwind` for the same `better-tailwindcss` checks used by CI. The tracked VS Code settings and extension recommendations are also consumed by Cursor.
- Make every web application feel like a desktop shell: use `100vh` as a fallback immediately followed by `100dvh`, keep the document viewport bounded, and put overflow scrolling on explicit content panes with `min-height: 0`.
- Human surfaces must retain Cloudflare Access verification for HTTP and WebSocket upgrades.

## Operator surfaces

- Every operator feature is an endpoint of the operator API, defined contract-first in `@stavka/operator-api`. Nothing the owner can see or do exists only in the web UI or only in the CLI.
- The web UI (`apps/stavka`) and the `stavka` CLI (`@stavka/cli`, run as `pnpm stavka <command>`) both cover every endpoint, and both derive their client from that contract with `HttpApiClient`. An operator feature is added in one change: the endpoint, its Worker handler, its control in the web UI, and its command in `apps/cli/src/table.ts`.
- `pnpm verify` runs the operator parity check of `@stavka/tasks` (`tools/tasks/src/parity.ts`). It fails when an endpoint has no CLI command, when a CLI command names an endpoint that no longer exists, when a command is outside the command table, or when the web UI's sources do not reach an endpoint. An endpoint the web UI has no control for is an exception declared, with its reason, in that file; do not add one to make the check pass.
- The CLI's command table is keyed by a type derived from the contract, and its command tree and help are built from the table. Keep it that way: no command defined outside the table, no hand-written list of endpoints.
- Text the web UI shows in a dialog or a state (what a grant authorizes, whether a debrief will use a model, what a restart drops) lives in the app's view modules (`apps/stavka/src/ui/*-view.ts`, exported as `@stavka/app/view/*`); the CLI imports it instead of repeating it.
- The CLI acts as the owner through Cloudflare Access: it sends the application token that `cloudflared access token -app=<origin>` prints, never a service token, and never prints, logs, or stores it. Destructive commands ask for confirmation unless `--yes` is given.
- A `stavka` command against the deployment is a live operator action, like a click in the web UI. It is never part of `pnpm verify` or CI.

## Tooling architecture

- Keep every root `package.json` script as a short single-command alias. Do not embed file lists, configuration matrices, or shell control operators such as `&&` and `||` in package scripts.
- Put multi-step repository orchestration in the Effect-first `@stavka/tasks` package. Execute child processes with Effect's scoped process APIs, inherited stdio, and typed nonzero-exit failures.
- `--help` never acts. Every task of `@stavka/tasks` and every script in `host/bin` answers it before anything else, wherever it stands among the command's own words, with its purpose, its options and, for a task, whether it changes anything live, and exits 0; a flag the command does not have is refused. A task's help and the options it accepts are its entry in `tools/tasks/src/help.ts`; a script's help is its header comment.

## Production deployment

- `.github/workflows/ci.yml` is verification-only. Production is the separate manual `.github/workflows/deploy.yml` workflow, restricted to `main` and the GitHub `production` environment.
- The production task deploys exactly three Cloudflare services sequentially: private inference, private Commander, then the unified Stavka app.
- `stavka.sands.red` is the only public application origin and must stay behind Cloudflare Access. Commander and inference keep `workers_dev: false` and `preview_urls: false` and are reached through service bindings.
- Local, manual, and live deployment commands remain explicit operator actions. Never run `pnpm run deploy:production` during repository-only verification.
- Configure the GitHub `production` environment with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The account-scoped token needs Workers Scripts Edit and Containers Edit; add KV, R2, or route permissions only if a future CI task provisions or manages those resources.
- A successful deployment proves upload and Worker configuration only (`cf deploy --prebuilt`, from each service's `wrangler.jsonc`). Do not claim post-deploy health until the Access-protected custom domain and private service path are probed. Worker secrets and provider credentials stay out of band.
- The production task refuses a commit that is not on `origin/main` unless `DEPLOY_ALLOW_UNMERGED=true`, and deployed sources with uncommitted changes unless `DEPLOY_ALLOW_DIRTY=true`. Both are the operator's own decision. It also refuses, with no override, when `cf` cannot show that the account it would upload to serves `stavka.sands.red`. `--dry-run` works on any branch and makes the same account check, so it needs a login as well.
- Roll back per service in reverse dependency order (unified app, Commander, inference) with the pinned `cf`, from the repository root: `pnpm --filter @stavka/tasks exec cf workers versions list --worker <service>` shows the versions, tagged with their commit, and `cf workers deployments create --worker <service> --strategy percentage --versions '[{"version_id":"<id>","percentage":100}]'` makes one live; for the Commander add `--durable-objects-code-update-mode immediate`, as the production task does. Cloudflare refuses a version from before a Durable Object class was added, renamed or deleted; deploy a fix instead. The repository no longer has Wrangler.
- With a game running, or before any rollback, read `docs/release/rollback.md`: what a deployment and a rollback cost a running match, and what each part loses.
- Roll the app back only between matches while the game server runs a newer addon.

## Warbench studies

- Warbench is not rebuilt before the post-release comparison sessions in `PRODUCT.md`; the rules below apply from then.
- Warbench is an operator-local CLI and must remain independent of Commander, protocol, Cloudflare, and provider implementations through the `@stavka/warbench-core` firewall.
- Use an owner-only data directory outside the repository. Never print or commit Codex access tokens, refresh tokens, account IDs, cookies, passwords, or MFA data.
- Full and smoke studies require an explicit exact model. Probe that exact model before candidate execution; never select the first provider model implicitly.
- Results are one-attempt immutable slots. Resume by skipping recorded slots; never delete, overwrite, selectively retry, or inspect partial held-out tactical outcomes.
- Run `pnpm warbench calibrate` before any live study. Calibration seeds and held-out seeds must remain disjoint.
- A final export requires a completed, digest-verified study. JSON, PDF, CSV, and Markdown must derive from the same canonical evidence object.

## Development and verification

- Run the app, live models, and integration/visual acceptance on Cloudflare at `https://stavka.sands.red`, behind the existing Cloudflare Access policy. Do not start local app servers, a local model gateway, local account profiles, or a local browser acceptance stack; the one exception is the stack the Tear models start for themselves (below), which is a test fixture and never a place to try the app by hand.
- Keep CI simple: lint, formatting, Tailwind, typechecks, builds, the Tear models, and replay tests. CI never deploys or calls live providers. Do not reintroduce Playwright local-server suites or standalone local performance/acceptance harnesses.
- Tests are Tear property and model tests (`@anomaly/tear`, files named `*.tear.ts`) that treat the repository as a black box. They live in the `tear/` workspace package, one directory per surface (`tear/commander`, `tear/inference`, `tear/app`, `tear/host`, `tear/host-agent`, `tear/cli`, `tear/player`, `tear/tasks`), with shared hosts and wire builders in `tear/support`. Do not add `*.test.ts` unit tests, vitest configuration, or test helpers under `apps/`, `packages/`, `services/`, `tools/`, or `host/agent`.
- A Tear test never imports repository code: no relative import that leaves `tear/`, and no `@stavka/*` package. It drives built artifacts through their public interface only (HTTP to the built Workers running in workerd, a process, a CLI) and writes the wire shapes it sends from the documentation. `tear/support/stack-process.mjs` runs the three built Workers from their `wrangler.jsonc`; Cloudflare Access (the JWKS behind `ACCESS_TEAM_DOMAIN`), the Workers AI binding's upstream, and the host agent are stood in for at the network or binding boundary. A model may load the built web client (`apps/stavka/dist/client`) in happy-dom under Node, reading the built app Worker through an edge the test owns that adds the Access assertion and injects network faults (`tear/support/war-room.ts`); that is a fixture like the stack, not a local browser acceptance stack. Do not add a test-only code path to product code; when a surface cannot be reached without one, record a finding instead.
- Write quick models first: 2-4 actions, one or two named invariants over facts the system itself shows, `maxSteps` about 10, state in the model only where the system cannot tell you. Raise a model to the next pass only after a pass finds nothing. Prove each model can fail by planting a bug in a scratch copy, never in a commit. Mark a confirmed product bug with `knownBug("name", { issue })` so the suite stays green, and do not fix it in the same change.
- `pnpm test:tear` builds the Workers and runs every model with the fixed seed and run count in `tools/tasks/src/task-plan.ts`; `pnpm verify` and CI run the same models with the same seed. The Tear CLI needs Bun on `PATH`. A failure prints a replay token and saves it under `.tear-failures/` (ignored by git): replay it from `tear/` with `pnpm exec tear test <file> --test <id> --replay <token>`, and add `--twice` to confirm it fails the same way both times before reporting it.
- Build and inspect source locally as needed; verify app behavior against the deployed revision on Cloudflare. Record the commit/version being tested. A source change needs an explicit deployment before it can be verified in the deployed app.
- Code requests only `stavka/commander`, `stavka/sergeant`, or `stavka/heavy`; the inference service owns concrete model resolution and pins exact model versions. Reach models through the Cloudflare Workers AI binding and AI Gateway; for subscription accounts, added after release 0.1, use only the official runtimes (the Claude Agent SDK and the Codex CLI) in a Container. Do not add provider HTTP clients or implement a provider's OAuth. One exception: the developer tool `pnpm player` asks one small vision model closed questions about its own game's pictures over Cloudflare's `ai/run` address (`tools/player/src/eye.ts`), with a key from the operator's keyring that can only run models; it is never deployed and never part of `pnpm verify` or CI.
- Use the deployed Models page for live model probes. The Anthropic API key is set out of band, in AI Gateway's key store or as a Worker secret; later subscription credentials are created by runtime logins inside the inference Container and persist only as an encrypted snapshot in its Durable Object storage. No browser token entry or local `.dev.vars` provisioning. Service tokens do not authorize provider execution.
- Run native Arma checks (compile, pack, smoke, dedicated-server sessions) on the game host through `@stavka/tasks`. On that machine the commands run in place; from another one `STAVKA_HOST` names it (`host/README.md`). They are explicit operator actions and stay out of CI and `pnpm verify`. Throwaway offline runs of `mods/StavkaTools` may also run on Boat, through `host/bin/boat-arena`.
- Acceptance code for the mod (smokes, trials, fixtures) lives only in `mods/StavkaTools`, the development-only addon that is never deployed. The playable addon `mods/Stavka` holds none and reads no `-stavkaSmoke*` parameter; reach into it with `modded class` and `override`.
- Everything Stavka runs on the game host runs in a container built from a Dockerfile in this repository; install nothing on the host itself. The deployment reaches the host only through the Cloudflare Tunnel and the host agent's fixed operations; SSH is a developer path, not part of the product.
- `pnpm session:replay` plays a captured engine session against the deployment with the game server's Access service token and machine bearer, read only from the environment or from files it names (`host/README.md`). It is an explicit operator action and stays out of CI and `pnpm verify`.
- Run `pnpm verify` and `pnpm eval -- --replay` before commit. Replay misses fail without invoking a provider. Live provider calls, record mode, Warbench candidate studies, and deployment remain explicit operator actions.
