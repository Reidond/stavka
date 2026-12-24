// A small repository of its own for a trial of one of `@stavka/tasks`: the
// task package's own files, with the packages this repository has installed.
import { type ChildProcessByStdio, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

export const REPOSITORY = fileURLToPath(new URL("../../..", import.meta.url));

export const write = (root: string, file: string, text: string): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

/** Git without this machine's settings and clock, so the same steps give the same commits. */
export const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "tear",
  GIT_AUTHOR_EMAIL: "tear@tear.test",
  GIT_COMMITTER_NAME: "tear",
  GIT_COMMITTER_EMAIL: "tear@tear.test",
  GIT_AUTHOR_DATE: "2026-12-22T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-12-22T00:00:00Z",
};

export const git = (root: string, ...args: ReadonlyArray<string>): string => {
  const run = spawnSync("git", args, { cwd: root, env: GIT_ENV, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
};

/** A directory whose entries are links to those of the real one, such as installed packages; all but `cf`. */
export const linkModules = (from: string, to: string): void => {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (!name.startsWith(".") && name !== "cf") symlinkSync(join(from, name), join(to, name));
  }
};

/**
 * `pnpm --filter @stavka/tasks <name> <words>` in `root`: the script of the
 * package as pnpm runs it, without pnpm, which costs more than most tasks do.
 */
export const taskProcess = (
  root: string,
  name: string,
  words: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env,
): ChildProcessByStdio<null, Readable, Readable> => {
  const directory = join(root, "tools/tasks");
  const { scripts } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
    readonly scripts: Readonly<Record<string, string>>;
  };
  return spawn("sh", ["-c", `${scripts[name]} "$@"`, "sh", ...words], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...env, INIT_CWD: root },
  });
};

/** Puts the task package, and the packages it reads by path or by name, into `root`. */
export const taskPackage = (root: string): void => {
  for (const part of ["package.json", "src"]) {
    cpSync(join(REPOSITORY, "tools/tasks", part), join(root, "tools/tasks", part), {
      recursive: true,
    });
  }
  linkModules(join(REPOSITORY, "tools/tasks/node_modules"), join(root, "tools/tasks/node_modules"));
  // `tsx`, which the task's script names, is the root's.
  linkModules(join(REPOSITORY, "node_modules"), join(root, "node_modules"));
  linkModules(join(REPOSITORY, "packages"), join(root, "packages"));
  write(root, "package.json", '{ "name": "trial", "private": true }\n');
  write(
    root,
    "pnpm-workspace.yaml",
    'packages: ["apps/*", "services/*", "tools/*"]\nverifyDepsBeforeRun: false\n',
  );
};
