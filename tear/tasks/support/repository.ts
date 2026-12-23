// A small repository of its own for a trial of one of `@stavka/tasks`: the
// task package's own files, with the packages this repository has installed.
import { cpSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPOSITORY = fileURLToPath(new URL("../../..", import.meta.url));

export const write = (root: string, file: string, text: string): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

/** A directory whose entries are links to the installed packages of the real one, all but `cf`. */
const linkModules = (from: string, to: string): void => {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (!name.startsWith(".") && name !== "cf") symlinkSync(join(from, name), join(to, name));
  }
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
  symlinkSync(join(REPOSITORY, "packages"), join(root, "packages"));
  write(root, "package.json", '{ "name": "trial", "private": true }\n');
  write(
    root,
    "pnpm-workspace.yaml",
    'packages: ["apps/*", "services/*", "tools/*"]\nverifyDepsBeforeRun: false\n',
  );
};
