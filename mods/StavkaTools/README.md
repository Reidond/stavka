# Stavka development tooling

Development-only addon `FC679038AE413B23`, depending on the playable Stavka addon.
It is not a dependency of Stavka and is excluded from `pnpm mod:pack`.

`StavkaSmokePlugin` loads the fixed Arland child world and starts native play.
It excludes the unrelated arsenal component from the in-memory test world;
it never saves that change. `StavkaResourcesPlugin` queries Workbench's resource
database and emits bounded GUID/path results. Neither exposes arbitrary code
execution or networking.

The repository's `mod:smoke` and `mod:resources` commands drove these plugins.
They provided unique native profiles and logs, validated completion identity and
owned process cleanup. Both were removed in the 2026-12-10 workspace reset; read
their guide with `git show f4efa4d:docs/arma/cli-tooling.md`.
