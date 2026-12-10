import type { ClassifyResult, DecideResult, ReplayCase } from "@stavka/inference-api";
import { Effect } from "effect";

import { type Harness, type HarnessOptions, makeHarness } from "../../eval/support/harness";
import {
  type CallResult,
  runCall,
  type SessionCall,
  type SessionReplies,
} from "../../src/api/sessions";
import {
  layerScripted,
  newReplayJournal,
  type ReplayJournal,
  type Script,
  type Scripted,
} from "../../src/inference/inference";

export interface TestSession extends Harness {
  readonly journal: ReplayJournal;
  /** A call as the Worker makes it; the result is the value or the contract error. */
  readonly call: <Call extends SessionCall>(
    call: Call,
  ) => Promise<CallResult<SessionReplies[Call["op"]]>>;
  /** The value, or a thrown error naming the contract code. */
  readonly ok: <Call extends SessionCall>(call: Call) => Promise<SessionReplies[Call["op"]]>;
  readonly alarm: () => Promise<void>;
}

export const noModel: Script = {
  classify: () => {
    throw new Error("no classify call was expected");
  },
  decide: () => {
    throw new Error("no decide call was expected");
  },
};

export const okDecide = (output: unknown): Scripted<DecideResult> => ({
  status: "ok",
  model: "test/general",
  latency_ms: 10,
  usage: { input_tokens: 100, output_tokens: 20 },
  output: output as never,
});

export const okClassify = (answers: Record<string, unknown>): Scripted<ClassifyResult> => ({
  status: "ok",
  model: "test/sergeant",
  latency_ms: 5,
  usage: { input_tokens: 50, output_tokens: 0 },
  answers: answers as never,
});

export const noOrders = okDecide({ intent: "Hold.", orders: [], standing_orders: [] });

export const openSession = async (
  script: Script = noModel,
  options: Omit<HarnessOptions, "inference"> = {},
): Promise<TestSession> => {
  const journal = newReplayJournal();
  const recordings: Record<string, ReplayCase["recordings"][string]> = {};
  const harness = await makeHarness({
    ...options,
    inference: layerScripted(script, journal, recordings),
  });
  const call = <Call extends SessionCall>(request: Call) =>
    Effect.runPromise(runCall(harness.engine, request)) as Promise<
      CallResult<SessionReplies[Call["op"]]>
    >;
  return {
    ...harness,
    journal,
    call,
    ok: async (request) => {
      const result = await call(request);
      if (!result.ok) throw new Error(`${request.op} failed: ${result.error.code}`);
      return result.value;
    },
    alarm: () => Effect.runPromise(harness.engine.alarm),
  };
};
