import {
  CHECK_SCENARIO_NAMES,
  CheckScenario,
  InstallAddonRequest,
  LogQuery,
  RunId,
  Slug,
  type StartCheckRequest,
  startCheckRequest,
} from "@stavka/host-api";
import { Exit, Schema } from "effect";

import type { LogRequest } from "./host";

export const USAGE = `host-agent <command>

  serve                                   run the HTTP API (needs the machine bearer secret)
  status | start | stop | restart         the game server
  install <build> [--wait <seconds>]      install an addon build and restart
  install-state                           the install in progress, or the last one
  builds                                  addon builds on the host, newest first
  prune-builds                            remove builds outside the retention rule
  check <scenario> [--build <build>]      run a check and print its result; a scenario
                                          is one of ${CHECK_SCENARIO_NAMES.join(", ")}
  scenarios                               the check scenarios and their time limits
  checks                                  recent check runs
  check-result <run_id>                   one check run
  logs [--source server|check|agent] [--level error|warning|all] [--limit <n>]
       [--since-ms <ms>] [--contains <text>] [--run-id <run_id>]
  doctor                                  is the host ready

Every command prints one JSON document. These are the only operations.`;

export type Command =
  | {
      readonly name:
        | "serve"
        | "status"
        | "start"
        | "stop"
        | "restart"
        | "checks"
        | "doctor"
        | "builds"
        | "prune-builds"
        | "install-state"
        | "scenarios";
    }
  | { readonly name: "install"; readonly request: InstallAddonRequest }
  | { readonly name: "check"; readonly request: StartCheckRequest }
  | { readonly name: "check-result"; readonly runId: string }
  | { readonly name: "logs"; readonly request: LogRequest };

const strict = { onExcessProperty: "error" } as const;

/** `--some-flag value` pairs after the positionals; anything else is an error. */
const flags = (
  args: ReadonlyArray<string>,
  allowed: ReadonlyArray<string>,
): Record<string, string> | string => {
  const result: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? "";
    const value = args[index + 1];
    const key = flag.slice(2).replaceAll("-", "_");
    if (!flag.startsWith("--") || !allowed.includes(key)) return `unknown argument: ${flag}`;
    if (value === undefined) return `${flag} needs a value`;
    result[key] = value;
  }
  return result;
};

const decode = <S extends Schema.Top>(schema: S, value: unknown): S["Type"] | string => {
  const exit = Schema.decodeUnknownExit(schema as never, strict)(value);
  return Exit.isSuccess(exit) ? (exit.value as S["Type"]) : "invalid arguments";
};

/** Parse the command line with the contract's own schemas. A string is a usage error. */
export const parseCommand = (argv: ReadonlyArray<string>): Command | string => {
  const [name, ...rest] = argv;
  switch (name) {
    case "serve":
    case "status":
    case "start":
    case "stop":
    case "restart":
    case "checks":
    case "doctor":
    case "builds":
    case "prune-builds":
    case "install-state":
    case "scenarios":
      return rest.length === 0 ? { name } : `${name} takes no arguments`;
    case "install": {
      const [build, ...options] = rest;
      const parsed = flags(options, ["wait"]);
      if (typeof parsed === "string") return parsed;
      const wait = parsed["wait"] === undefined ? {} : { wait_seconds: Number(parsed["wait"]) };
      const request = decode(InstallAddonRequest, { build, ...wait });
      return typeof request === "string"
        ? "install needs a build id and an optional --wait of 0 to 300"
        : { name, request };
    }
    case "check": {
      const [scenario, ...options] = rest;
      const parsed = flags(options, ["build"]);
      if (typeof parsed === "string") return parsed;
      const known = Schema.is(CheckScenario);
      const build = parsed["build"] === undefined ? undefined : decode(Slug, parsed["build"]);
      return !known(scenario) || build !== parsed["build"]
        ? `check needs one of ${CHECK_SCENARIO_NAMES.join(", ")} and an optional --build`
        : { name, request: startCheckRequest(scenario, build) };
    }
    case "check-result": {
      const runId = decode(RunId, rest[0]);
      return rest.length === 1 && rest[0] === runId
        ? { name, runId }
        : "check-result needs one run id";
    }
    case "logs": {
      const parsed = flags(rest, ["source", "level", "limit", "since_ms", "contains", "run_id"]);
      if (typeof parsed === "string") return parsed;
      const request = decode(Schema.Struct(LogQuery), parsed);
      return typeof request === "string" ? "invalid logs arguments" : { name, request };
    }
    default:
      return name === undefined ? "no command" : `unknown command: ${name}`;
  }
};
