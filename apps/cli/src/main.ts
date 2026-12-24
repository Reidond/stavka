#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { type CliError, Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { type Operator, OperatorLive } from "./client";
import type { CliFailure } from "./failure";
import { allowClosedOutput } from "./output";
import { buildRoot } from "./root";
import { reportUsage } from "./usage";

const VERSION = "0.1.0";

const services = OperatorLive.pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(NodeServices.layer),
);

// The tree is assembled from the command table at run time, so its error and
// service types are not carried by the type of `buildRoot()`: every handler
// was checked against `CliFailure` and `CommandServices` when its command was
// defined, and the root takes the two global flags out of the services.
const run = Command.run(buildRoot(), { version: VERSION }) as Effect.Effect<
  void,
  CliFailure | CliError.CliError,
  Operator | Command.Environment
>;

// A line the parser refuses has no parsed `--json`: the word itself says how to print that.
const program = reportUsage(run, process.argv.includes("--json")).pipe(Effect.provide(services));

allowClosedOutput();
// Every `CliFailure` has been printed by now and carries its exit code.
NodeRuntime.runMain(program, { disableErrorReporting: true });
