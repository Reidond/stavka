# Stavka

Stavka is an AI command-and-control stack for Arma Reforger: a versioned
battlefield protocol feeds a durable Commander, deterministic Sergeants, and
bounded LLM seats.

The workspace was reset on 2026-12-10 to start the implementation from
scratch. The applications, services, packages, tooling, documentation, CI, and
deployment workflows were removed. The previous implementation is preserved in
git history at commit `f4efa4d`.

## What remains

| Path                     | Contents                                                           |
| ------------------------ | ------------------------------------------------------------------ |
| `AGENTS.md`              | Engineering contract for the rebuild (`CLAUDE.md` imports it)      |
| `PRODUCT.md`             | Product specification for the rebuild, service by service          |
| `ENGINE_RESEARCH.md`     | Enfusion research and the Workbench validation log (historical)    |
| `.agents/skills/`        | Agent skills for Arma Reforger modding, server hosting, and config |
| `mods/Stavka`            | Native Arma Reforger protocol-v1 bridge addon                      |
| `mods/StavkaTools`       | Development-only Workbench plugins for the Stavka addon            |
| `mods/StavkaTest`        | Historical Workbench research harness                              |
| `packages/protocol`      | `@stavka/protocol`: Effect Schemas for game protocol v1            |
| `packages/inference-api` | `@stavka/inference-api`: inference service contract (`HttpApi`)    |
| `packages/commander-api` | `@stavka/commander-api`: Commander service contract (`HttpApi`)    |
| `tools/tasks`            | `@stavka/tasks`: `pnpm verify` and `pnpm eval -- --replay`         |
| `.github/workflows`      | Verification-only CI                                               |

## Removed material

The `pnpm mod:*` Workbench commands, the Enfusion MCP server, and everything
under `docs/` (addon setup and acceptance reports, the Effect v4 guide,
decision records, Warbench results) no longer exist in this tree. Read them at
`f4efa4d`:

```bash
git show f4efa4d:docs/arma/README.md
```

The addons in `mods/` open directly in matching Arma Reforger Tools (1.8.0.13
at the time of the reset) through each `addon.gproj`.
