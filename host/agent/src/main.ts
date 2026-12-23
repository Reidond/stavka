#!/usr/bin/env node
import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Duration, Effect, FileSystem, Layer, Logger, Redacted } from "effect";
import { HttpRouter } from "effect/http";

import { authLayer } from "./auth";
import { type Command, parseCommand, USAGE } from "./cli";
import { AgentConfigLive, MIN_BEARER_LENGTH, serverSettings } from "./config";
import { Host, HostLive } from "./host";
import { HostApiLive } from "./http";
import { PodmanLive } from "./podman-live";
import { StoreLive } from "./store";

/**
 * A connection the agent closes while a caller sends the next request on it
 * loses that request, and the caller cannot repeat an install or a restart: it
 * does not know whether the agent got it. So the callers close first. Node
 * would close after 5 s; `cloudflared` keeps an idle connection for 90 s, and
 * Cloudflare's own proxies for up to 15 min.
 */
const KEEP_IDLE_CONNECTION = Duration.minutes(16);
const createAgentServer = () =>
  createServer({ keepAliveTimeout: Duration.toMillis(KEEP_IDLE_CONNECTION) });

class UsageError extends Data.TaggedError("UsageError")<{ readonly message: string }> {}

const HostLayer = HostLive.pipe(
  Layer.provide([PodmanLive, StoreLive]),
  Layer.provide(AgentConfigLive),
  Layer.provide(NodeServices.layer),
);

/**
 * The bridge's state is read from the part of the server log written since
 * the last read. Reading the status on a timer keeps that part short, so a
 * stop is not missed while nobody has the Host page open.
 */
const FOLLOW_INTERVAL = Duration.seconds(30);
const followBridge = Effect.gen(function* () {
  const host = yield* Host;
  while (true) {
    yield* Effect.ignore(host.status);
    yield* Effect.sleep(FOLLOW_INTERVAL);
  }
}).pipe(Effect.provide(HostLayer));

const serve = Effect.gen(function* () {
  const settings = yield* serverSettings;
  const fs = yield* FileSystem.FileSystem;
  const secret =
    settings.bearer._tag === "Some"
      ? Redacted.value(settings.bearer.value)
      : yield* fs.readFileString(settings.bearerFile).pipe(
          Effect.mapError(
            () =>
              new UsageError({
                message: `no machine bearer: ${settings.bearerFile} is unreadable and STAVKA_HOST_AGENT_BEARER is not set`,
              }),
          ),
        );
  // A secret file often ends in a newline; a header value never does.
  const bearer = Redacted.make(secret.trim());
  if (Redacted.value(bearer).length < MIN_BEARER_LENGTH) {
    return yield* new UsageError({
      message: `STAVKA_HOST_AGENT_BEARER must be at least ${MIN_BEARER_LENGTH} characters`,
    });
  }
  yield* Effect.flatMap(Host, (host) => host.recover(performance.timeOrigin)).pipe(
    Effect.provide(HostLayer),
  );
  yield* Effect.forkDetach(followBridge);
  const server = HttpRouter.serve(HostApiLive.pipe(Layer.provide(authLayer(bearer)))).pipe(
    Layer.provide(
      NodeHttpServer.layer(createAgentServer, { host: settings.host, port: settings.port }),
    ),
    Layer.provide(HostLayer),
  );
  return yield* Layer.launch(server);
});

const print = (value: unknown) => Console.log(JSON.stringify(value));

/**
 * A CLI command's standard output is its one JSON document and nothing else:
 * whatever an operation logs on the way (pruned builds, say) goes to standard
 * error.
 */
const CliLogger = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)]);

const run = (command: Exclude<Command, { readonly name: "serve" }>) =>
  Effect.gen(function* () {
    const host = yield* Host;
    switch (command.name) {
      case "status":
        return yield* host.status;
      case "start":
        return yield* host.start;
      case "stop":
        return yield* host.stop;
      case "restart":
        return yield* host.restart;
      case "install":
        return yield* host.installAddon(command.request);
      case "install-state":
        return yield* host.installState;
      case "builds":
        return yield* host.listBuilds;
      case "prune-builds":
        return yield* host.pruneBuilds;
      case "check":
        return yield* host.runCheck(command.request);
      case "checks":
        return { runs: yield* host.listChecks };
      case "scenarios":
        return { scenarios: host.scenarios };
      case "check-result":
        return yield* host.getCheck(command.runId);
      case "logs":
        return yield* host.logs(command.request);
      case "doctor":
        return yield* host.doctor;
    }
  }).pipe(Effect.flatMap(print), Effect.provide(HostLayer), Effect.provide(CliLogger));

const program = Effect.gen(function* () {
  const command = parseCommand(process.argv.slice(2));
  if (typeof command === "string") {
    return yield* new UsageError({ message: `${command}\n\n${USAGE}` });
  }
  return yield* command.name === "serve"
    ? serve.pipe(Effect.provide(NodeServices.layer))
    : run(command);
}).pipe(
  // One JSON document on stderr; a `Redacted` bearer never serializes.
  Effect.tapError((error) =>
    Console.error(
      JSON.stringify({ error: error._tag, message: "message" in error ? error.message : "" }),
    ),
  ),
);

NodeRuntime.runMain(program, { disableErrorReporting: true });
