# Stavka

Stavka is an AI command-and-control stack for Arma Reforger: a versioned
battlefield protocol feeds a durable Commander, deterministic Sergeants, and
bounded LLM seats.

The workspace was reset on 2026-12-10 to start the implementation from
scratch. The applications, services, packages, tooling, CI, and deployment
workflows were removed. The previous implementation is preserved in git history
at commit `f4efa4d`.

## What remains

| Path                   | Contents                                                                    |
| ---------------------- | --------------------------------------------------------------------------- |
| `AGENTS.md`            | Engineering contract for the rebuild (`CLAUDE.md` imports it)               |
| `PRODUCT.md`           | Product specification and original phased plan                              |
| `docs/EFFECT_V4.md`    | Effect v4 engineering guide                                                 |
| `docs/arma/`           | Native addon setup, configuration, tooling notes, and acceptance evidence   |
| `docs/decisions/`      | Architecture decision records                                               |
| `docs/results/`        | Warbench study preregistration and recorded results                         |
| `.agents/skills/`      | Agent skills for Arma Reforger, server hosting/config, Effect v4, and tests |
| `mods/Stavka`          | Native Arma Reforger protocol-v1 bridge addon                               |
| `mods/StavkaTools`     | Development-only Workbench plugins for the Stavka addon                     |
| `mods/StavkaTest`      | Historical Workbench research harness                                       |

## Stale references

The kept documents were written against the previous implementation. Commands
such as `pnpm mod:validate`, `pnpm mod:pack`, and `pnpm verify`, the Enfusion
MCP server, and links to removed files (for example `docs/REMAINING_WORK.md`,
`docs/runbooks/deployment.md`, and `.codex/config.toml`) no longer resolve in
this tree. Read them at `f4efa4d`:

```bash
git show f4efa4d:docs/REMAINING_WORK.md
```

The addons in `mods/` open directly in matching Arma Reforger Tools (1.8.0.13
at the time of the reset) through each `addon.gproj`.
