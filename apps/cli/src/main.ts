#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { CliError, Command } from "effect/unstable/cli";
import { FetchHttpClient } from "effect/unstable/http";

import { type Operator, OperatorLive } from "./client";
import { type CliFailure, failure } from "./failure";
import { buildRoot } from "./root";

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

const program = run.pipe(
  // The parser has already printed the help and what was wrong with the line.
  Effect.catchIf(CliError.isCliError, (error) =>
    error._tag === "ShowHelp" && error.errors.length === 0
      ? Effect.void
      : Effect.fail(failure("usage", "USAGE", "The command line was not understood.")),
  ),
  Effect.provide(services),
);

// A `CliFailure` was printed by its command and carries its exit code.
NodeRuntime.runMain(program, { disableErrorReporting: true });
