import { buildRoot, commandPaths, invocation, operatorCommands } from "@stavka/cli";
import { type OperatorEndpointKey, operatorEndpoints } from "@stavka/operator-api";
import { Console, Data, Effect, FileSystem, Path } from "effect";

export class ParityFailed extends Data.TaggedError("ParityFailed")<{
  readonly problems: ReadonlyArray<string>;
}> {}

/** Where the operator UI's sources are, from the repository root. */
const UI_SOURCES = "apps/stavka/src/ui";

/**
 * How the web UI reaches an endpoint when it is not the plain call
 * `api.<group>.<endpoint>(`, which the check finds by itself.
 *
 * - `witness`: every one of these texts is in the UI's sources.
 * - `none`: the UI has no control of its own for the endpoint, and why. This
 *   is an exception to "the web UI covers every endpoint" and is printed by
 *   every run of the check.
 */
type UiReach = { readonly witness: ReadonlyArray<string> } | { readonly none: string };

const UI_REACH: Partial<Record<OperatorEndpointKey, UiReach>> = {
  // Start, Restart and Stop share one action: `api.host[action]()`.
  "host.start": { witness: ["api.host[action]()", 'run("start")'] },
  "host.restart": { witness: ["api.host[action]()", 'run("restart")'] },
  "host.stop": { witness: ["api.host[action]()", 'run("stop")'] },
  // "Export Markdown" is a download link to the endpoint, not a client call.
  "sessions.exportDebrief": { witness: ["/debrief/export", "Export Markdown"] },
  "host.installAddon": {
    none: "the Host page installs with startInstall and installState; this endpoint waits inside one request and stays for callers that still use it",
  },
  "host.getCheck": {
    none: "the Checks panel shows a run from the rows listChecks returns; reading one run by id is for callers that have only the id",
  },
};

const readSources = (root: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(root, UI_SOURCES);
    const names = yield* files.readDirectory(directory, { recursive: true });
    const sources = yield* Effect.forEach(
      names.filter((name) => name.endsWith(".ts") || name.endsWith(".tsx")),
      (name) => files.readFileString(path.join(directory, name)),
    );
    return sources.join("\n");
  });

/** The plain call of an endpoint through the typed client, across line breaks. */
const callPattern = (group: string, name: string): RegExp =>
  new RegExp(`\\bapi\\s*\\.\\s*${group}\\s*\\.\\s*${name}\\s*\\(`);

/**
 * `pnpm verify`'s parity check of the operator surfaces. It fails when
 *
 * - an endpoint of the operator API has no command in the CLI's table, or the
 *   table names an endpoint the contract no longer has;
 * - a command of the table is missing from the command tree `stavka --help`
 *   prints, the tree has a command the table does not, or two commands share
 *   a name;
 * - the web UI's sources do not call an endpoint, and `UI_REACH` neither shows
 *   how the UI reaches it nor declares that it has no control;
 * - `UI_REACH` names an endpoint that no longer exists, or excuses one the UI
 *   does call.
 */
export const operatorParity = (repositoryRoot: string) =>
  Effect.gen(function* () {
    const problems: Array<string> = [];
    const endpoints = operatorEndpoints();
    const contract = new Set<string>(endpoints.map((endpoint) => endpoint.key));
    const table = new Map<string, ReadonlyArray<{ readonly path: ReadonlyArray<string> }>>(
      Object.entries(operatorCommands),
    );

    // The contract and the CLI's table.
    for (const endpoint of endpoints) {
      const commands = table.get(endpoint.key);
      if (commands === undefined || commands.length === 0) {
        problems.push(
          `${endpoint.key} (${endpoint.method} ${endpoint.path}) has no CLI command: add one to apps/cli/src/table.ts`,
        );
      }
    }
    for (const key of table.keys()) {
      if (!contract.has(key)) {
        problems.push(
          `apps/cli/src/table.ts lists commands for ${key}, which is not an endpoint of the operator API`,
        );
      }
    }

    // The table and the command tree.
    const owners = new Map<string, unknown>();
    for (const commands of table.values()) {
      for (const command of commands) {
        const name = invocation({ path: command.path as [string] });
        const owner = owners.get(name);
        if (owner !== undefined && owner !== command) {
          problems.push(`two different commands are named \`${name}\``);
        }
        owners.set(name, command);
      }
    }
    const tree = new Set(commandPaths(buildRoot()).map((path) => `stavka ${path.join(" ")}`));
    for (const name of owners.keys()) {
      if (!tree.has(name)) problems.push(`\`${name}\` is in the table but not in the command tree`);
    }
    for (const name of tree) {
      if (!owners.has(name)) {
        problems.push(`\`${name}\` is in the command tree but stands for no endpoint in the table`);
      }
    }

    // The contract and the web UI.
    const sources = yield* readSources(repositoryRoot);
    const withoutControl: Array<string> = [];
    for (const endpoint of endpoints) {
      const called = callPattern(endpoint.group, endpoint.name).test(sources);
      const reach = UI_REACH[endpoint.key];
      if (reach === undefined) {
        if (!called) {
          problems.push(
            `the web UI does not call ${endpoint.key}: no \`api.${endpoint.group}.${endpoint.name}(\` under ${UI_SOURCES}. Add the control, or say how the UI reaches it in tools/tasks/src/parity.ts`,
          );
        }
        continue;
      }
      if (called) {
        problems.push(
          `the web UI calls ${endpoint.key} directly, so its entry in UI_REACH (tools/tasks/src/parity.ts) is stale: remove it`,
        );
        continue;
      }
      if ("none" in reach) {
        withoutControl.push(`${endpoint.key}: ${reach.none}`);
        continue;
      }
      for (const text of reach.witness) {
        if (!sources.includes(text)) {
          problems.push(
            `the web UI no longer reaches ${endpoint.key} the way UI_REACH says: \`${text}\` is not under ${UI_SOURCES}`,
          );
        }
      }
    }
    for (const key of Object.keys(UI_REACH)) {
      if (!contract.has(key)) {
        problems.push(
          `UI_REACH (tools/tasks/src/parity.ts) names ${key}, which is not an endpoint`,
        );
      }
    }

    if (problems.length > 0) {
      yield* Console.error(
        ["operator parity: the operator API, the web UI and the CLI do not match.", ...problems]
          .map((line, index) => (index === 0 ? line : `  - ${line}`))
          .join("\n"),
      );
      return yield* new ParityFailed({ problems });
    }
    yield* Console.log(
      [
        `operator parity: ${endpoints.length} endpoints, ${owners.size} CLI commands, every endpoint has a command and every command an endpoint.`,
        `web UI: ${endpoints.length - withoutControl.length} endpoints reached; ${withoutControl.length} declared without a control of their own:`,
        ...withoutControl.map((line) => `  - ${line}`),
      ].join("\n"),
    );
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(
        new ParityFailed({
          problems: [`the web UI's sources could not be read: ${error.message}`],
        }),
      ),
    ),
  );
