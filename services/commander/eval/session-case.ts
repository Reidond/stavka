import { GrantRequest } from "@stavka/commander-api";
import { canonicalJson, ReplayCase } from "@stavka/inference-api";
import {
  type Command,
  ConnectRequest,
  DisconnectRequest,
  MapRequest,
  TickRequest,
} from "@stavka/protocol";
import { Effect, type Layer, Schema } from "effect";

import { runCall, type SessionCall } from "../src/api/sessions";
import type { Inference } from "../src/inference/inference";
import { makeHarness } from "./support/harness";

/** One thing that happens to a session, in order. `advance` moves the clock. */
export const Step = Schema.Union([
  Schema.Struct({ do: Schema.Literal("connect"), body: ConnectRequest }),
  Schema.Struct({ do: Schema.Literal("map"), body: MapRequest }),
  Schema.Struct({ do: Schema.Literal("tick"), body: TickRequest }),
  Schema.Struct({ do: Schema.Literal("disconnect"), body: DisconnectRequest }),
  Schema.Struct({ do: Schema.Literal("grant"), request: GrantRequest }),
  Schema.Struct({ do: Schema.Literal("revoke") }),
  Schema.Struct({ do: Schema.Literal("mode"), mode: Schema.Literals(["rule", "llm"]) }),
  Schema.Struct({ do: Schema.Literal("alarm") }),
  Schema.Struct({ do: Schema.Literal("advance"), ms: Schema.Number }),
]);
export type Step = typeof Step.Type;

/**
 * A recorded session: what the game and the operator did, what inference
 * answered (a `ReplayCase`), and what the Commander did in return. Replaying
 * the steps against the recordings must reproduce `expect` exactly.
 */
export const SessionCase = Schema.Struct({
  version: Schema.Literal(1),
  name: Schema.String,
  description: Schema.String,
  /** Where the recording came from. `scripted` cases were not captured from a live session. */
  source: Schema.Literals(["scripted", "live"]),
  start_ms: Schema.Number,
  steps: Schema.Array(Step),
  inference: ReplayCase,
  expect: Schema.Unknown,
});
export type SessionCase = typeof SessionCase.Type;

const toCall = (step: Step): SessionCall | null => {
  switch (step.do) {
    case "connect":
    case "map":
    case "tick":
    case "disconnect":
      return { op: step.do, body: step.body } as SessionCall;
    case "grant":
      return { op: "grantAi", body: step.request };
    case "revoke":
      return { op: "revokeAi" };
    case "mode":
      return { op: "setMode", mode: step.mode };
    default:
      return null;
  }
};

/** Runs the steps against a fresh in-process session and reports what it did. */
export const observe = async (
  startMs: number,
  steps: ReadonlyArray<Step>,
  inference: Layer.Layer<Inference>,
): Promise<unknown> => {
  const harness = await makeHarness({ inference, startMs });
  const call = (request: SessionCall) => Effect.runPromise(runCall(harness.engine, request));
  const ticks: Array<unknown> = [];
  const errors: Array<unknown> = [];
  try {
    for (const [index, step] of steps.entries()) {
      if (step.do === "advance") {
        harness.clock.now += step.ms;
        continue;
      }
      if (step.do === "alarm") {
        await Effect.runPromise(harness.engine.alarm);
        continue;
      }
      const request = toCall(step);
      if (request === null) continue;
      const result = await call(request);
      if (!result.ok) {
        errors.push({ step: index, do: step.do, code: result.error.code });
        continue;
      }
      if (step.do === "tick") {
        const reply = result.value as {
          readonly tick_id: number;
          readonly request_full_snapshot: boolean;
          readonly tick_rate_hint: number;
          readonly commander_status: { readonly mode: string; readonly decision_pending: boolean };
          readonly commands: ReadonlyArray<Command>;
        };
        ticks.push({
          tick_id: reply.tick_id,
          mode: reply.commander_status.mode,
          request_full_snapshot: reply.request_full_snapshot,
          tick_rate_hint: reply.tick_rate_hint,
          commands: reply.commands,
        });
      }
    }
    const detail = await call({ op: "getSession" });
    const debrief = await call({ op: "getDebrief" });
    const session = detail.ok
      ? (detail.value as {
          readonly summary: {
            readonly mode: string;
            readonly mission_ended: boolean;
            readonly grant: { readonly requests_used: number } | null;
            readonly outcome?: unknown;
          };
          readonly decisions: ReadonlyArray<Record<string, unknown>>;
          readonly receipts: ReadonlyArray<Record<string, unknown>>;
        })
      : null;
    return JSON.parse(
      canonicalJson({
        ticks,
        errors,
        final:
          session === null
            ? null
            : {
                mode: session.summary.mode,
                mission_ended: session.summary.mission_ended,
                requests_used: session.summary.grant?.requests_used ?? null,
                // Only a session the game reported an end to has one; older cases read as before.
                ...(session.summary.outcome === undefined
                  ? {}
                  : { outcome: session.summary.outcome }),
                // Oldest first, without wall-clock noise.
                decisions: session.decisions
                  .map((decision) => ({
                    id: decision["id"],
                    actor: decision["actor"],
                    group_id: decision["group_id"],
                    trigger: decision["trigger"],
                    status: decision["status"],
                    intent: decision["intent"],
                    inference_status: decision["inference_status"],
                    model: decision["model"],
                    orders: decision["orders"],
                  }))
                  .reverse(),
                receipts: session.receipts
                  .map((receipt) => ({
                    command_id: receipt["command_id"],
                    type: receipt["type"],
                    status: receipt["status"],
                    reason: receipt["reason"],
                    decision_id: receipt["decision_id"],
                  }))
                  .sort((left, right) =>
                    String(left.command_id).localeCompare(String(right.command_id), "en", {
                      numeric: true,
                    }),
                  ),
              },
        debrief: debrief.ok ? debrief.value : null,
      }),
    ) as unknown;
  } finally {
    await harness.dispose();
  }
};
