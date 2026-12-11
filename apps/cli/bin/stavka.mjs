#!/usr/bin/env node
// `stavka`, the operator's command line (README.md). The repository root
// depends on this package, so pnpm links this file as `node_modules/.bin/stavka`
// and `pnpm stavka <command>` runs it as a command (pnpm's fallback when no
// script has that name), which prints nothing of pnpm's own. The command is
// TypeScript: it runs under tsx in a child Node process with the same
// arguments, working directory, terminal and exit code.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

const child = spawn(
  process.execPath,
  [
    // tsx 4.20 registers its loader with `module.register()`, which Node 26
    // deprecates (DEP0205). The warning is about tsx, not about the command.
    "--disable-warning=DEP0205",
    "--import",
    import.meta.resolve("tsx"),
    main,
    ...process.argv.slice(2),
  ],
  { stdio: "inherit" },
);

// Ctrl-C reaches both processes from the terminal; the command decides what it means.
process.on("SIGINT", () => {});
for (const signal of ["SIGTERM", "SIGHUP"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("error", (error) => {
  console.error(`stavka: could not start Node: ${error.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal === null) process.exit(code ?? 1);
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
});
