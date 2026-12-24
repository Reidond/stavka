import { ConfigProvider, Effect, Layer, ManagedRuntime } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { AppApi } from "../api";
import { AlarmHandlersLive, checkAlarm } from "./alarm";
import { AccessGate, type AccessKeys, AccessKeysRemote } from "./access";
import { StaticRoutesLive } from "./assets";
import { GameHandlersLive } from "./game-handlers";
import { HostAgentLive } from "./host-agent";
import { HostHandlersLive } from "./host-handlers";
import {
  MeHandlersLive,
  ModelsHandlersLive,
  OwnerGateLive,
  RefusedRequestLive,
  SessionsHandlersLive,
} from "./operator-handlers";
import { DeploymentHandlersLive } from "./revision-handlers";
import { configProviderFromEnv, SettingsLive } from "./settings";
import { Bindings, CommanderLive, InferenceLive, type WorkerBindings } from "./upstream";

/** The Worker's `env`: string configuration and secrets, plus bindings. */
export type WorkerEnv = WorkerBindings & Readonly<Record<string, unknown>>;

export interface AppOptions {
  /** Replaces the remote Access JWKS; tests sign with their own key. */
  readonly accessKeys?: Layer.Layer<AccessKeys>;
  /** Silences the per-request log line; tests set it. */
  readonly disableLogger?: boolean;
}

/**
 * The whole application as one Fetch handler: contract-first API routes, the
 * static UI, and the Access gate in front of all of it.
 */
export const makeApp = (env: WorkerEnv, options: AppOptions = {}) => {
  const ApiLive = HttpApiBuilder.layer(AppApi).pipe(
    Layer.provide([
      GameHandlersLive,
      MeHandlersLive,
      SessionsHandlersLive,
      ModelsHandlersLive,
      HostHandlersLive,
      DeploymentHandlersLive,
      AlarmHandlersLive,
    ]),
    Layer.provide([OwnerGateLive, RefusedRequestLive]),
  );

  const ConfiguredLive = Layer.mergeAll(
    Layer.succeed(Bindings, env),
    ConfigProvider.layer(configProviderFromEnv(env)),
  );
  const ServicesLive = Layer.mergeAll(CommanderLive, InferenceLive, HostAgentLive);

  const AppLive = Layer.mergeAll(ApiLive, StaticRoutesLive).pipe(
    Layer.provide(AccessGate),
    Layer.provide(ServicesLive),
    Layer.provide(options.accessKeys ?? AccessKeysRemote),
    Layer.provide(SettingsLive),
    Layer.provide(ConfiguredLive),
    Layer.provide(HttpServer.layerServices),
  );

  const scheduled = ManagedRuntime.make(
    ServicesLive.pipe(Layer.provide(SettingsLive), Layer.provide(ConfiguredLive)),
  );

  return {
    ...HttpRouter.toWebHandler(AppLive, { disableLogger: options.disableLogger ?? false }),
    /** One run of the Worker's schedule: it fails when something is wrong, so that the run counts as failed. */
    runAlarm: (): Promise<void> =>
      scheduled.runPromise(
        checkAlarm.pipe(
          Effect.flatMap(({ troubles }) =>
            troubles.length === 0
              ? Effect.void
              : Effect.fail(
                  new Error(
                    `Alarm: ${troubles
                      .map(({ message, so_far }) =>
                        so_far === undefined ? message : `${message} ${so_far}.`,
                      )
                      .join(" ")}`,
                  ),
                ),
          ),
        ),
      ),
  };
};
