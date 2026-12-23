import { createHash } from "node:crypto";

import { Clock, Config, Console, Data, Effect, FileSystem, Path } from "effect";

import {
  ADDON_SOURCES,
  findHost,
  forwarded,
  HOST_SSH,
  ModUsageError,
  shellQuote,
  SSH_OPTIONS,
} from "./mod";
import { type PakFile, readPak } from "./pak";
import { captureOutput, runCommand, runSequentially } from "./run";

/** The development-only addon: nothing of it may be in a pack. */
const TOOLS_SOURCES = "mods/StavkaTools/";
/** The container that has Workbench, started by Steam (`host/bin/game-client`). */
const CLIENT = "stavka-game-client";
/** Its home on the host, relative to the operator's, and in the container. */
const CLIENT_HOME = { host: "stavka/client/home", container: "/home/player" } as const;
/** The runs of this task in that home; each removes its own. */
const PACKS = "mod-pack";
/** What runs in the container, copied beside the addon. */
const PACK_SCRIPT = "host/client/pack.sh";
/** The three files of a packed addon: what the Workshop, a server and a client take. */
const PACK_FILES = ["addon.gproj", "data.pak", "resourceDatabase.rdb"] as const;

const USAGE = "usage: pnpm mod:pack [-- --out <new directory>]";

/** The addon at this commit may not be packed. */
export class PackRefused extends Data.TaggedError("PackRefused")<{
  readonly message: string;
}> {}

/** Workbench did not pack, or its pack is not the addon of the commit. */
export class PackFailed extends Data.TaggedError("PackFailed")<{
  readonly message: string;
}> {}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** A file as the manifest names it. */
const described = ({ path, bytes }: PakFile) => ({
  path,
  size: bytes.length,
  sha256: sha256(bytes),
});

/** Every file under a directory, by its path in it, in the order of the paths. */
const filesUnder = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files: Array<PakFile> = [];
    for (const name of (yield* fs.readDirectory(directory, { recursive: true })).sort()) {
      const file = path.join(directory, name);
      if ((yield* fs.stat(file)).type === "File") {
        files.push({ path: name, bytes: yield* fs.readFile(file) });
      }
    }
    return files;
  });

const text = (file: PakFile): string => Buffer.from(file.bytes).toString("utf8");
const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const matches = (files: ReadonlyArray<PakFile>, pattern: RegExp): ReadonlySet<string> =>
  new Set(
    files.flatMap((file) => [...text(file).matchAll(pattern)].map((match) => match[1] ?? "")),
  );

/** File names that every addon has; the same one in both addons says nothing. */
const COMMON_NAMES: ReadonlySet<string> = new Set(["addon.gproj", "README.md", "default.layer"]);

/**
 * What of the development addon is in the playable one: a file of the same
 * name, its project as a dependency, or a start parameter that it reads. The
 * lists come from the development addon itself, so they cannot go stale;
 * `stavkaSmoke` is the name every such parameter begins with (`AGENTS.md`).
 */
export const testCode = (
  addon: ReadonlyArray<PakFile>,
  tools: ReadonlyArray<PakFile>,
): ReadonlyArray<string> => {
  const toolNames = new Set(tools.map((file) => baseName(file.path)));
  const toolIds = matches(
    tools.filter((file) => file.path === "addon.gproj"),
    /\bGUID "([0-9A-F]{16})"/g,
  );
  const parameters = [...matches(tools, /GetCLIParam\("(\w+)"/g)].map((name) => `"${name}"`);
  return addon.flatMap((file) => {
    const name = baseName(file.path);
    const content = text(file);
    return [
      ...(toolNames.has(name) && !COMMON_NAMES.has(name)
        ? [`${file.path} is a file of ${TOOLS_SOURCES}`]
        : []),
      ...[...toolIds]
        .filter((id) => content.includes(id))
        .map((id) => `${file.path} names the development addon ${id}`),
      ...[...parameters, "stavkaSmoke"]
        .filter((parameter) => content.includes(parameter))
        .map((parameter) => `${file.path} has the test parameter ${parameter}`),
    ];
  });
};

/** How the files in the pack differ from those of the commit; nothing when they are the same. */
export const differences = (
  packed: ReadonlyArray<PakFile>,
  source: ReadonlyArray<PakFile>,
): ReadonlyArray<string> => {
  const inPack = new Map(packed.map((file) => [file.path, sha256(file.bytes)]));
  const inSource = new Map(source.map((file) => [file.path, sha256(file.bytes)]));
  return [
    ...[...inPack.keys()]
      .filter((path) => !inSource.has(path))
      .map((path) => `${path} is not in the commit`),
    ...[...inSource].flatMap(([path, hash]) =>
      inPack.has(path)
        ? inPack.get(path) === hash
          ? []
          : [`${path} is not as it is in the commit`]
        : [`${path} is missing`],
    ),
  ];
};

/**
 * The directory the pack goes to: new, and not one that Git would take in.
 * `pnpm` runs the task in the package's directory and keeps the caller's in
 * `INIT_CWD`.
 */
const outputDirectory = (repositoryRoot: string, commit: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (args.length !== 0 && (args.length !== 2 || args[0] !== "--out" || !args[1])) {
      return yield* new ModUsageError({ message: USAGE });
    }
    const caller = yield* Config.string("INIT_CWD").pipe(Config.withDefault(process.cwd()));
    const directory =
      args[1] === undefined
        ? path.join(repositoryRoot, "out/pack", commit.slice(0, 12))
        : path.resolve(caller, args[1]);
    if (yield* fs.exists(directory)) {
      return yield* new ModUsageError({ message: `${directory} exists; a pack goes to a new one` });
    }
    const inside = path.relative(repositoryRoot, directory);
    if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
      yield* captureOutput(repositoryRoot, {
        label: "Is the output directory ignored by Git",
        executable: "git",
        arguments: ["check-ignore", "--quiet", inside],
      }).pipe(
        Effect.catchTag("TaskCommandFailed", () =>
          Effect.fail(new ModUsageError({ message: `${directory} is not outside Git` })),
        ),
      );
    }
    return directory;
  });

/** Copy to and from the game host, as `pnpm mod:deploy` does. */
const copy = (label: string, ...paths: ReadonlyArray<string>) => ({
  label,
  executable: "rsync",
  arguments: ["--archive", "--rsh", `${HOST_SSH} ${SSH_OPTIONS.join(" ")}`, ...paths],
});

/**
 * Pack the addon in `stage` on the game host and bring the result back to it
 * as `out`. The directory on the host is this run's own and goes with it.
 */
const packOnHost = (repositoryRoot: string, stage: string, run: string) =>
  Effect.gen(function* () {
    const host = yield* findHost(repositoryRoot);
    const directory = `${CLIENT_HOME.host}/${PACKS}/${run}`;
    const onHost = (label: string, command: string) => ({
      label,
      executable: HOST_SSH,
      arguments: [...SSH_OPTIONS, host, command],
    });
    yield* Effect.acquireUseRelease(
      runCommand(repositoryRoot)(
        onHost(
          `Prepare the pack on ${host}`,
          `[ "$(podman inspect ${CLIENT} --format '{{.State.Running}}' 2>/dev/null)" = true ] \
            || { echo 'mod:pack needs the game client with Steam signed in: host/bin/game-client start, then steam (host/README.md)' >&2; exit 69; }
          mkdir -p ${shellQuote(`${CLIENT_HOME.host}/${PACKS}`)} && mkdir ${shellQuote(directory)}`,
        ),
      ),
      () =>
        runSequentially(repositoryRoot, [
          copy(`Copy the addon to ${host}`, `${stage}/`, `${host}:${directory}/`),
          onHost(
            "Pack it with Workbench",
            `podman exec ${CLIENT} bash ${shellQuote(`${CLIENT_HOME.container}/${PACKS}/${run}/pack.sh`)}`,
          ),
          copy(`Fetch the pack from ${host}`, `${host}:${directory}/out`, `${stage}/`),
        ]),
      () =>
        runCommand(repositoryRoot)(
          onHost(`Remove the run from ${host}`, `rm -rf ${shellQuote(directory)}`),
        ).pipe(Effect.ignore),
    );
  });

/**
 * `pnpm mod:pack [-- --out <new directory>]`: pack `mods/Stavka` of `HEAD` into
 * `<out>/Stavka`, with `<out>/manifest.json` and Workbench's log beside it, and
 * print the manifest. The addon comes from Git, not from the working tree, and
 * what Workbench packed is unpacked and compared with it. The output directory
 * exists only when the pack is good. Nothing is published.
 */
export const modPack = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = (label: string, ...words: ReadonlyArray<string>) =>
      captureOutput(repositoryRoot, { label, executable: "git", arguments: words });

    const commit = yield* git("Read the commit", "rev-parse", "HEAD");
    const output = yield* outputDirectory(repositoryRoot, commit, forwarded(args));
    const changes = yield* git(
      "Read the state of the addon",
      "status",
      "--porcelain",
      "--",
      ADDON_SOURCES,
    );
    if (changes !== "") {
      return yield* new PackRefused({
        message: `${ADDON_SOURCES} has changes that are not in a commit:\n${changes}`,
      });
    }

    // Beside the output, so that the finished pack takes its place in one step.
    yield* fs.makeDirectory(path.dirname(output), { recursive: true });
    const work = yield* fs.makeTempDirectoryScoped({
      directory: path.dirname(output),
      prefix: ".pack-",
    });
    const archive = path.join(work, "mods.tar");
    yield* git(
      "Take the addons from the commit",
      "archive",
      `--output=${archive}`,
      "HEAD",
      ADDON_SOURCES,
      TOOLS_SOURCES,
    );
    yield* captureOutput(work, {
      label: "Unpack them",
      executable: "tar",
      arguments: ["-xf", archive],
    });

    // The guide is for this repository. Beside the addon, Workbench would list it in its index.
    yield* fs.remove(path.join(work, ADDON_SOURCES, "README.md"), { force: true });
    const source = yield* filesUnder(path.join(work, ADDON_SOURCES));
    const found = testCode(source, yield* filesUnder(path.join(work, TOOLS_SOURCES)));
    if (found.length > 0) {
      return yield* new PackRefused({
        message: `test code in ${ADDON_SOURCES}:\n${found.join("\n")}`,
      });
    }

    const stage = path.join(work, "stage");
    yield* fs.makeDirectory(path.join(stage, "src"), { recursive: true });
    yield* fs.rename(path.join(work, ADDON_SOURCES), path.join(stage, "src/Stavka"));
    yield* fs.copyFile(path.join(repositoryRoot, PACK_SCRIPT), path.join(stage, "pack.sh"));
    yield* packOnHost(repositoryRoot, stage, `${commit.slice(0, 12)}${path.basename(work)}`);

    const log = yield* fs.readFileString(path.join(stage, "out/workbench.log"));
    if (!log.includes("Packaging project successful")) {
      yield* Console.error(log.split("\n").slice(-40).join("\n"));
      return yield* new PackFailed({
        message: "Workbench did not pack the addon; its last lines are above",
      });
    }
    const pack = yield* filesUnder(path.join(stage, "out/Stavka"));
    const file = (name: string) =>
      pack.find((packed) => packed.path === name)?.bytes ?? new Uint8Array();
    const contents = yield* Effect.try({
      try: () => readPak(Buffer.from(file("data.pak"))),
      catch: (error) => new PackFailed({ message: `data.pak cannot be read: ${String(error)}` }),
    });
    const isProject = (entry: PakFile): boolean => entry.path === "addon.gproj";
    const wrong = [
      ...(pack.map((packed) => packed.path).join() === PACK_FILES.join()
        ? []
        : [`it has the files ${pack.map((packed) => packed.path).join(", ")}`]),
      ...differences(pack.filter(isProject), source.filter(isProject)),
      // Workbench keeps the project file beside the pack, and the `.meta` files only in its index.
      ...differences(
        contents,
        source.filter((entry) => !isProject(entry) && !entry.path.endsWith(".meta")),
      ),
      ...contents
        .filter((entry) => !Buffer.from(file("resourceDatabase.rdb")).includes(entry.path))
        .map((entry) => `resourceDatabase.rdb does not list ${entry.path}`),
    ];
    if (wrong.length > 0) {
      return yield* new PackFailed({
        message: `the pack is not the addon of ${commit}:\n${wrong.join("\n")}`,
      });
    }

    const manifest = {
      schema_version: 1,
      commit,
      packed_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      engine: /Initializing engine, version (\d+)/.exec(log)?.[1] ?? null,
      files: pack.map(described),
      contents: contents.map(described),
    };
    yield* fs.writeFileString(
      path.join(stage, "out/manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    yield* fs.rename(path.join(stage, "out"), output);
    yield* Console.error(
      `\nPacked ${ADDON_SOURCES} of ${commit} into ${output}. Nothing was published.`,
    );
    yield* Console.log(JSON.stringify({ directory: output, ...manifest }));
  }).pipe(Effect.scoped);
