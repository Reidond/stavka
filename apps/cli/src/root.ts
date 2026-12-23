import {
  type OperatorEndpoint,
  type OperatorEndpointKey,
  operatorEndpoints,
} from "@stavka/operator-api";
import { Command } from "effect/cli";

import { invocation, type OperatorCommand, type Page, PAGE_TITLES, PAGES } from "./command";
import { EXIT_CODES } from "./failure";
import { Json, Yes } from "./output";
import { CLOUDFLARED_VARIABLE, DEFAULT_ORIGIN, ORIGIN_VARIABLE } from "./settings";
import { operatorCommands } from "./table";

/** A command with the endpoints of the table it is listed under. */
export interface ListedCommand {
  readonly command: OperatorCommand;
  readonly endpoints: ReadonlyArray<OperatorEndpointKey>;
}

/** Every command of the table once, by page in the web UI's order. */
export const listedCommands = (): ReadonlyArray<ListedCommand> => {
  const byPath = new Map<
    string,
    { command: OperatorCommand; endpoints: Array<OperatorEndpointKey> }
  >();
  for (const [key, commands] of Object.entries(operatorCommands)) {
    for (const command of commands) {
      const path = command.path.join(" ");
      const listed = byPath.get(path) ?? { command, endpoints: [] };
      // `Object.entries` widens the keys of the table to `string`.
      listed.endpoints.push(key as OperatorEndpointKey);
      byPath.set(path, listed);
    }
  }
  const all = [...byPath.values()];
  return PAGES.flatMap((page) => all.filter((listed) => listed.command.page === page));
};

const endpointLine = (endpoint: OperatorEndpoint | undefined, key: string): string =>
  endpoint === undefined ? key : `${endpoint.method} ${endpoint.path} (${key})`;

/** The help of one command: what it does, the page and control it matches, and its endpoint. */
const describe = (
  listed: ListedCommand,
  endpoints: ReadonlyMap<string, OperatorEndpoint>,
): string =>
  [
    `${listed.command.summary}.`,
    "",
    `Web UI: ${PAGE_TITLES[listed.command.page]}, ${listed.command.control}.`,
    ...listed.endpoints.map((key) => `Operator API: ${endpointLine(endpoints.get(key), key)}`),
    ...(listed.command.details.length === 0 ? [] : ["", ...listed.command.details]),
  ].join("\n");

const pageList = (page: Page, commands: ReadonlyArray<ListedCommand>): string => {
  const width = Math.max(...commands.map((listed) => invocation(listed.command).length));
  return [
    `${PAGE_TITLES[page]}`,
    ...commands.map(
      (listed) =>
        `  ${invocation(listed.command).padEnd(width)}  ${listed.command.summary} (${listed.command.control})`,
    ),
  ].join("\n");
};

/** The commands that ask before they act, as the table marks them. */
const confirmed = (commands: ReadonlyArray<ListedCommand>): string =>
  commands
    .flatMap(({ command: { path, confirms } }) =>
      confirms === false ? [] : [`${path.join(" ")}${confirms === true ? "" : ` (${confirms})`}`],
    )
    .join(", ");

const rootDescription = (commands: ReadonlyArray<ListedCommand>): string =>
  [
    "The operator's command line for Stavka: every view and action of the web UI, over the same operator API, as the signed-in owner.",
    "",
    ...PAGES.flatMap((page) => {
      const onPage = commands.filter((listed) => listed.command.page === page);
      return onPage.length === 0 ? [] : [pageList(page, onPage), ""];
    }),
    "`stavka <command> --help` says which page and control a command matches, which endpoint it calls, and what it confirms.",
    "",
    "Output: text on stdout; --json prints the operator API's answer instead. What a dialog of the web UI would say, and every failure, goes to stderr; with --json as one JSON document per line, { note } or { error }.",
    `These print their dialog and ask; --yes confirms: ${confirmed(commands)}. Without --yes they are refused when stdin or stdout is not a terminal.`,
    `Exit codes: 0 done; ${EXIT_CODES.failure} failed; ${EXIT_CODES.usage} wrong usage; ${EXIT_CODES.unauthorized} unauthorized (no Access token, or not the owner); ${EXIT_CODES.not_found} not found; ${EXIT_CODES.refused} refused (a conflict, a rejected probe, or not confirmed).`,
    "",
    `Origin: ${DEFAULT_ORIGIN}, or ${ORIGIN_VARIABLE}. Authentication: the owner's Cloudflare Access token from \`cloudflared access token -app=<origin>\`; sign in once with \`cloudflared access login <origin>\`. ${CLOUDFLARED_VARIABLE} names another cloudflared.`,
  ].join("\n");

const GROUP_DESCRIPTIONS: Record<string, string> = {
  sessions: "The Sessions page: every session with its mode, link and AI grant.",
  session:
    "The Session page, the war room of one session and faction: what it shows, and its controls.",
  models: "The Models page: tier mapping, probes, spend caps, usage and provider state.",
  host: "The Host page: the game server, builds, checks, logs and the doctor.",
};

/**
 * The command tree, built from the table: one parent per first word, grouped
 * in `--help` by the page they stand for.
 */
export const buildRoot = () => {
  const commands = listedCommands();
  const endpoints = new Map(
    operatorEndpoints().map((endpoint) => [endpoint.key as string, endpoint]),
  );
  const parents = new Map<string, { page: Page; children: Array<Command.Command.Any> }>();
  const groups = new Map<Page, Array<Command.Command.Any>>();
  const top = (page: Page, command: Command.Command.Any) =>
    groups.set(page, [...(groups.get(page) ?? []), command]);
  for (const listed of commands) {
    const built = listed.command.make(describe(listed, endpoints));
    const [first, second] = listed.command.path;
    if (second === undefined) {
      top(listed.command.page, built);
      continue;
    }
    const parent = parents.get(first) ?? { page: listed.command.page, children: [] };
    parent.children.push(built);
    parents.set(first, parent);
  }
  for (const [name, parent] of parents) {
    top(
      parent.page,
      Command.make(name).pipe(
        Command.withDescription(GROUP_DESCRIPTIONS[name] ?? `${name} commands.`),
        Command.withSubcommands(parent.children),
      ),
    );
  }
  return Command.make("stavka").pipe(
    Command.withDescription(rootDescription(commands)),
    Command.withSubcommands(
      PAGES.flatMap((page) => {
        const onPage = groups.get(page);
        return onPage === undefined ? [] : [{ group: PAGE_TITLES[page], commands: onPage }];
      }),
    ),
    Command.withGlobalFlags([Json, Yes]),
  );
};

/** Every leaf of a command tree as its words: `["session", "grant"]`. */
export const commandPaths = (
  command: Command.Command.Any,
  prefix: ReadonlyArray<string> = [],
): ReadonlyArray<ReadonlyArray<string>> => {
  const children = command.subcommands.flatMap((group) => group.commands);
  if (children.length === 0) return [prefix];
  return children.flatMap((child) => commandPaths(child, [...prefix, child.name]));
};
