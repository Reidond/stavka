// The pack task as a Tear host: `pnpm --filter @stavka/tasks mod:pack` as a
// process, in a repository of its own per trial that is also the game host
// (`STAVKA_HOST=local`), with stand-ins for `podman`, `rsync`, `steam` and
// `pgrep`.
//
// `podman` stands for the game client's container and runs what it is told in
// the client's home. `steam` stands for Workbench: it packs the addon it is
// given the way Workbench does, into the same three files, or gets it wrong as
// the trial asks.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { host } from "@anomaly/tear/mbt";

import { git, GIT_ENV, REPOSITORY, taskPackage, write } from "./repository.ts";

/** The game client's container: what runs in it finds its home where the container has it. */
const PODMAN = `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const [command, container, ...rest] = process.argv.slice(2);
if (container !== "stavka-game-client") process.exit(125);
const runs = process.env.PACK_FAULT !== "no-client";
if (command === "inspect") {
  if (!runs) process.exit(125);
  console.log("true");
  process.exit(0);
}
if (command !== "exec" || !runs) process.exit(125);
const HOME = join(process.env.HOME, "stavka/client/home");
const [program, ...words] = rest.map((word) => word.replace(/^\\/home\\/player\\//, HOME + "/"));
process.exit(spawnSync(program, words, { stdio: "inherit", env: { ...process.env, HOME } }).status ?? 1);
`;

/** The processes in that container: Steam, the game when the trial says so, and those of the run. */
const PGREP = `#!/bin/bash
case "$*" in
  "-x steam") [ "$PACK_FAULT" != no-steam ] ;;
  "-f ArmaReforger"*) [ "$PACK_FAULT" = busy ] ;;
  *) exec /usr/bin/pgrep "$@" ;;
esac
`;

/**
 * Workbench, started by Steam. A `data.pak` is `FORM`, `PAC1` and the chunks
 * `HEAD`, `DATA` and `FILE`; scripts are packed with zlib, the rest is not;
 * the guide and the `.meta` files stay out. It ends with 0 whatever happened,
 * and its log, in Workbench's own directory, says whether it packed.
 * `PACK_FAULT` names a `Fault`.
 */
const STEAM = `#!/usr/bin/env node
const { appendFileSync, cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { deflateSync } = require("node:zlib");
const args = process.argv.slice(2);
appendFileSync(process.env.PACK_STARTS, JSON.stringify(args) + "\\n");
const fault = process.env.PACK_FAULT;
const given = (name) => args[args.indexOf(name) + 1].replace(/^Z:/, "").replaceAll("\\\\", "/");
const from = dirname(given("-gproj"));
const to = given("-packAddonDir");
const logs = join(process.env.HOME, ".local/share/Steam/steamapps/compatdata/1874910/pfx/drive_c/users/steamuser/Documents/My Games/ArmaReforgerWorkbench/logs", "logs_" + process.pid);
mkdirSync(logs, { recursive: true });
const log = (line) => appendFileSync(join(logs, "console.log"), line + "\\n");
log("Initializing engine, version 193598");
log("CLI Params: " + args.slice(2).join(" "));
if (fault === "dies") process.exit(5);
if (fault === "refuses") {
  log("Packaging project failed");
  process.exit(0);
}
const u32 = (value) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
const chunk = (tag, bytes) => { const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); return Buffer.concat([Buffer.from(tag), size, bytes]); };
const named = (kind, name) => Buffer.concat([Buffer.from([kind, name.length]), Buffer.from(name)]);
const data = [];
let at = 12 + 8 + 28 + 8;
const listed = [];
const file = (name, bytes) => {
  const zipped = name.endsWith(".c");
  const stored = zipped ? deflateSync(bytes) : bytes;
  const entry = Buffer.concat([named(1, name), u32(at), u32(stored.length), u32(bytes.length), u32(0), Buffer.from([0, 0, zipped ? 1 : 0, zipped ? 6 : 0]), u32(1797000000)]);
  data.push(stored);
  at += stored.length;
  return entry;
};
const directory = (path, name) => {
  const entries = readdirSync(join(from, path)).sort().flatMap((child) => {
    const inner = path === "" ? child : path + "/" + child;
    listed.push(inner);
    if (statSync(join(from, inner)).isDirectory()) return [directory(inner, child)];
    if (/\\.(meta|md|gproj|rdb)$/.test(child) || (fault === "drops" && child === "Seat.et")) return [];
    const bytes = readFileSync(join(from, inner));
    return [file(child, fault === "changes" && child === "Seat.et" ? Buffer.concat([bytes, bytes]) : bytes)];
  });
  if (path === "" && fault === "adds") {
    listed.push("Extra.conf");
    entries.push(file("Extra.conf", Buffer.from("extra")));
  }
  return Buffer.concat([named(0, name), u32(entries.length), ...entries]);
};
const tree = directory("", "");
const body = Buffer.concat([Buffer.from("PAC1"), chunk("HEAD", Buffer.alloc(28)), chunk("DATA", Buffer.concat(data)), chunk("FILE", tree)]);
mkdirSync(to, { recursive: true });
writeFileSync(join(to, "data.pak"), chunk("FORM", body));
writeFileSync(join(to, "resourceDatabase.rdb"), fault === "loses-index" ? "" : listed.join("\\0"));
cpSync(join(from, "addon.gproj"), join(to, "addon.gproj"));
log("Packaging project successful");
`;

/** Copies to or from \`local:\`, a path in the operator's home, as rsync does with \`--archive\`. */
const RSYNC = `#!/usr/bin/env node
const { cpSync } = require("node:fs");
const { basename, join } = require("node:path");
const [from, to] = process.argv.slice(-2).map((path) => path.replace(/^local:/, process.env.HOME + "/"));
cpSync(from, from.endsWith("/") ? to : join(to, basename(from)), { recursive: true });
`;

/** What goes wrong in Workbench. */
const WORKBENCH_FAULTS = ["dies", "refuses", "adds", "drops", "changes", "loses-index"] as const;
/** Why Workbench cannot be started: no container, no Steam in it, or the game or Workbench runs. */
export const HINDRANCES = ["no-client", "no-steam", "busy"] as const;
export const FAULTS = [...WORKBENCH_FAULTS, ...HINDRANCES] as const;
export type Fault = (typeof FAULTS)[number];

/** What a commit puts into the playable addon that belongs to the development one. */
export const LEAKS = ["file", "parameter", "new-parameter", "dependency"] as const;
export type Leak = (typeof LEAKS)[number];

/** Where the pack goes: the task's own choice, a new directory, one that is there, one that Git tracks. */
export const PLACES = ["default", "new", "taken", "in-git"] as const;
export type Place = (typeof PLACES)[number];

export type Call =
  /** A commit after which the addon has this of the development addon, or nothing of it. */
  | { readonly as: "commit"; readonly leak: Leak | null }
  /** A change without a commit: of a file Git knows, or a new one. */
  | { readonly as: "edit"; readonly file: "known" | "new" }
  /** The index Workbench writes beside the sources; Git ignores it. */
  | { readonly as: "open in Workbench" }
  | { readonly as: "pack"; readonly fault: Fault | null; readonly place: Place };

export interface Described {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

export interface Outcome {
  readonly exit: number | null;
  readonly printed: string;
  /** The one document on standard output; `null` when there is not exactly one. */
  readonly manifest: {
    readonly commit: string;
    readonly files: ReadonlyArray<Described>;
    readonly contents: ReadonlyArray<Described>;
  } | null;
  /** What Steam was given to start Workbench with. */
  readonly starts: ReadonlyArray<ReadonlyArray<string>>;
  /** The output directory before and after the run; `null` where there is none. */
  readonly before: ReadonlyArray<Described> | null;
  readonly after: ReadonlyArray<Described> | null;
  /** What the run left beside the output directory, and on the game host. */
  readonly litter: ReadonlyArray<string>;
  readonly head: string;
  /** The addon's files in the commit. */
  readonly committed: ReadonlyArray<Described>;
}

export interface Trial {
  readonly root: string;
  commits: number;
  packs: number;
}

const ADDON = "mods/Stavka";
const HOST_RUNS = "home/stavka/client/home/mod-pack";

const PROJECT = (dependency: string): string =>
  `GameProject {\n ID "Stavka"\n GUID "6A4B4D6187F605E0"\n Dependencies {\n  "${dependency}"\n }\n}`;
const GAME = "58D0FB3206B6F859";
const TOOLS = "FC679038AE413B23";

const describe = (path: string, bytes: Buffer): Described => ({
  path,
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

const treeOf = (directory: string): ReadonlyArray<Described> | null =>
  existsSync(directory)
    ? readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
        .map((path) => describe(path.slice(directory.length + 1), readFileSync(path)))
    : null;

/** The addon with this of the development addon in it, or with nothing of it. */
const putAddon = (root: string, leak: Leak | null, commits: number): void => {
  rmSync(join(root, ADDON), { recursive: true, force: true });
  const put = (file: string, text: string): void => write(root, `${ADDON}/${file}`, text);
  put("addon.gproj", PROJECT(leak === "dependency" ? TOOLS : GAME));
  put("README.md", "# The addon\n\nRun the smoke with `-stavkaSmoke 1`.\n");
  put("Prefabs/Seat.et", "GenericEntity {\n}\n");
  put("Prefabs/Seat.et.meta", 'MetaFileClass {\n Name "{5A7D3C9E1B2F4086}Prefabs/Seat.et"\n}\n');
  put("Worlds/Arland_Layers/default.layer", "\n");
  const reads =
    leak === "parameter"
      ? "stavkaTrialDelay"
      : leak === "new-parameter"
        ? "stavkaSmokeNew"
        : "stavkaEpoch";
  put(
    "scripts/Game/Runtime.c",
    `// commit ${commits}\nstring m_s = GetCLIParam("${reads}", value);\n`,
  );
  if (leak === "file") put("scripts/Game/Trials.c", "// moved here\n");
};

const open = (): Trial => {
  const root = mkdtempSync(join(tmpdir(), "tear-pack-"));
  taskPackage(root);
  for (const file of ["bin/game-host", "bin/host-ssh", "client/pack.sh"]) {
    mkdirSync(dirname(join(root, "host", file)), { recursive: true });
    cpSync(join(REPOSITORY, "host", file), join(root, "host", file));
  }
  const programs = { podman: PODMAN, rsync: RSYNC, steam: STEAM, pgrep: PGREP };
  for (const [name, text] of Object.entries(programs)) {
    write(root, `bin/${name}`, text);
    chmodSync(join(root, "bin", name), 0o755);
  }
  mkdirSync(join(root, "home"));
  write(root, ".gitignore", "*.rdb\n/out/\n/bin/\n/home/\n/starts\nnode_modules\n/packages\n");
  write(root, "mods/StavkaTools/addon.gproj", `GameProject {\n GUID "${TOOLS}"\n}`);
  write(root, "mods/StavkaTools/README.md", "# Tests\n");
  write(root, "mods/StavkaTools/Worlds/Test_Layers/default.layer", "\n");
  write(root, "mods/StavkaTools/scripts/Trials.c", 'GetCLIParam("stavkaTrialDelay", value);\n');
  putAddon(root, null, 0);
  git(root, "init", "--quiet", "--initial-branch=main");
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "first");
  return { root, commits: 0, packs: 0 };
};

const pack = (
  trial: Trial,
  { fault, place }: Extract<Call, { readonly as: "pack" }>,
): Promise<Outcome> =>
  new Promise((done, failed) => {
    const { root } = trial;
    trial.packs += 1;
    const head = git(root, "rev-parse", "HEAD");
    const output = {
      default: `out/pack/${head.slice(0, 12)}`,
      new: `out/new-${trial.packs}`,
      taken: "out/taken",
      "in-git": "mods/packed",
    }[place];
    if (place === "taken") write(root, `${output}/keep`, "keep");
    writeFileSync(join(root, "starts"), "");
    const before = treeOf(join(root, output));
    const child = spawn(
      "pnpm",
      [
        "--silent",
        "--filter",
        "@stavka/tasks",
        "mod:pack",
        ...(place === "default" ? [] : ["--out", output]),
      ],
      {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...GIT_ENV,
          HOME: join(root, "home"),
          PATH: `${join(root, "bin")}:${process.env["PATH"] ?? ""}`,
          STAVKA_HOST: "local",
          PACK_FAULT: fault ?? "",
          PACK_STARTS: join(root, "starts"),
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("error", failed);
    child.once("close", (exit) => {
      let manifest: Outcome["manifest"] = null;
      try {
        manifest = JSON.parse(stdout) as Outcome["manifest"];
      } catch {
        // Not one JSON document.
      }
      const beside = dirname(join(root, output));
      const runs = join(root, HOST_RUNS);
      done({
        exit,
        printed: (stdout + stderr).replaceAll(root, ""),
        manifest,
        starts: readFileSync(join(root, "starts"), "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line) as ReadonlyArray<string>),
        before,
        after: treeOf(join(root, output)),
        litter: [
          ...(existsSync(beside) ? readdirSync(beside).filter((name) => name.startsWith(".")) : []),
          ...(existsSync(runs) ? readdirSync(runs) : []),
        ],
        head,
        committed: git(root, "ls-tree", "-r", "--name-only", "HEAD", ADDON)
          .split("\n")
          .map((file) =>
            describe(
              file.slice(ADDON.length + 1),
              execFileSync("git", ["cat-file", "blob", `HEAD:${file}`], {
                cwd: root,
                env: GIT_ENV,
              }),
            ),
          ),
      });
    });
  });

export const packing = () =>
  host<Trial, Call, Outcome | null, { readonly head: string }>({
    open,
    async act(trial, call) {
      const { root } = trial;
      if (call.as === "pack") return pack(trial, call);
      if (call.as === "commit") {
        trial.commits += 1;
        putAddon(root, call.leak, trial.commits);
        git(root, "add", "--all");
        git(root, "commit", "--quiet", "--message", `commit ${trial.commits}`);
      }
      if (call.as === "edit") {
        write(
          root,
          `${ADDON}/${call.file === "known" ? "Prefabs/Seat.et" : "Prefabs/New.et"}`,
          "edited\n",
        );
      }
      if (call.as === "open in Workbench") write(root, `${ADDON}/resourceDatabase.rdb`, "stale");
      return null;
    },
    observe: (trial) => ({ head: git(trial.root, "rev-parse", "HEAD") }),
    close: (trial) => rmSync(trial.root, { recursive: true, force: true }),
  });
