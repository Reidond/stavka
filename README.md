# Stavka

Stavka connects Arma Reforger to an AI commander. The game addon reports what a faction can see.
The Commander records decisions, intent and outcomes. The operator can follow a session in the
war room, control model use and read a debrief when the mission ends.

## Release 0.1

The rebuild includes the game bridge, host agent, Commander, inference service, operator dashboard
and CLI. The [release plan](PRODUCT.md#11-release-plan) defines completion by evidence from the
running system. A successful build alone cannot establish release readiness.

- [Host and game](host/README.md) records the server build, loose addon checks, captures and a
  real client joining and releasing a squad. Confirm the [game pin](host/reforger/game.lock)
  against the public build before repeating those checks.
- [Model evidence](PRODUCT.md#13-open-questions) includes a granted session and provider timings.
  Check the end-to-end sergeant deadline and hourly cost on the release build. Verify a complete
  session through to the debrief and record the deployed revisions and game version.
- Public release requires a packed Workshop install, a public server with BattlEye, simultaneous
  players, Host controls through the tunnel and a measured live group limit for the Workshop page.
  An idle server measurement cannot establish that limit.

The reset on 2026-12-10 is historical. The earlier implementation is preserved at `f4efa4d`.

## Operator workflow

The [dashboard](apps/stavka/README.md) and [CLI](apps/cli/README.md) use the same
[operator API](packages/operator-api/README.md). Run `pnpm stavka --help` for the commands by
page. Help works offline. Live commands require the owner's Cloudflare Access login.

After signing in, these read-only commands identify the deployment and its current state.

```sh
pnpm stavka revision --json
pnpm stavka host status --json
pnpm stavka sessions list --json
pnpm stavka sessions list --search arland --json
```

Use the session ID and faction from that list with `pnpm stavka session show <session> <faction>`.
The CLI returns structured errors on stderr and stable exit codes for automation. Changing a live
session, probing a model or deploying is a separate operator action.

## Repository checks

Use the pinned pnpm and Node versions and put Bun on PATH. Install with
`pnpm install --frozen-lockfile`.

- `pnpm --filter @stavka/tasks run parity` checks the operator contract, command table, command
  tree and web source references. It does not exercise rendered controls.
- [Tear](tear/) generates action sequences against built artifacts. Its models cover the app,
  Commander, inference, host agent and CLI. The [task plan](tools/tasks/src/task-plan.ts) sets
  the shared seed and run count.
- `pnpm eval -- --replay` runs recorded cases without live provider calls. A miss fails.
- [CI](.github/workflows/ci.yml) runs `pnpm verify` and replay. `verify` and `test:tear` bundle the
  three Workers with esbuild from their `wrangler.jsonc` (`pnpm --filter @stavka/tasks
bundle-workers`); no Cloudflare tool runs. See [AGENTS.md](AGENTS.md) for tooling and operator
  constraints.

Native game checks and the manual production workflow are separate from repository verification.
The production task uploads the same bundles with `cf deploy --prebuilt`;
`pnpm run deploy:production -- --dry-run` has `cf` validate them and uploads nothing.
