import { Context } from "effect";

import { makeWebHandler } from "../../src/api/handlers";
import { Sessions } from "../../src/api/sessions";
import type { CommanderSettings } from "../../src/config";
import { type InferenceBinding, layerBinding } from "../../src/inference/inference";
import { makeLocalSessions } from "./local-sessions";

export { capturesRoot, type CapturedBody, loadCapture } from "../captures";
export { type CommanderSettings, defaultSettings } from "../../src/config";
export type { InferenceBinding } from "../../src/inference/inference";

export interface InProcessCommanderOptions {
  readonly startMs?: number;
  /** Overrides for every session, as Worker variables would set them. */
  readonly settings?: Partial<CommanderSettings>;
}

export interface SessionAddress {
  readonly session_id: string;
  readonly faction: string;
}

const keyOf = (address: SessionAddress): string => `${address.session_id}\n${address.faction}`;

/**
 * The Commander Worker without Cloudflare, for a test that runs it together
 * with the services around it. `fetch` is what the `COMMANDER` service binding
 * gives the app: the real `HttpApiBuilder` handlers over one engine per
 * session and faction. Every model call leaves through `inference` with the
 * same `HttpApiClient` the Durable Object uses over its `INFERENCE` binding.
 *
 * Two things a Durable Object does by itself are driven by hand: the clock
 * (`clock.now`) and the alarm (`dueAlarm`, `fireAlarm`). Background work is
 * started and not awaited, as under `ctx.waitUntil`: a general's decision or a
 * debrief is still running when the alarm or the request that started it
 * returns, and `settled` resolves when all of it has finished.
 */
export const makeInProcessCommander = async (
  inference: InferenceBinding,
  options: InProcessCommanderOptions = {},
) => {
  const local = await makeLocalSessions(layerBinding(inference), { ...options, detach: true });
  const web = makeWebHandler();
  const context = Context.make(Sessions, local.service);
  const fired = new Map<string, number>();
  return {
    clock: local.clock,
    fetch: (request: Request): Promise<Response> => web.handler(request, context),
    /** The time the session's alarm is set for, unless it has fired already. */
    dueAlarm: async (address: SessionAddress): Promise<number | undefined> => {
      const harness = await local.harness(address);
      return harness.alarms.length > (fired.get(keyOf(address)) ?? 0)
        ? harness.alarms.at(-1)
        : undefined;
    },
    /** Runs the session's alarm now, as its Durable Object would at the time it was set for. */
    fireAlarm: async (address: SessionAddress): Promise<void> => {
      const harness = await local.harness(address);
      fired.set(keyOf(address), harness.alarms.length);
      await local.alarm(address);
    },
    /** Resolves when the background work started so far has finished. */
    settled: async (address: SessionAddress): Promise<void> => {
      const harness = await local.harness(address);
      while (harness.pending.length > 0) await Promise.all(harness.pending.splice(0));
    },
    dispose: local.dispose,
  };
};

export type InProcessCommander = Awaited<ReturnType<typeof makeInProcessCommander>>;
