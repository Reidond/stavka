import { Effect, Layer } from "effect";

import {
  type BackendError,
  BackendFailed,
  type ClassifyCall,
  type ClassifyOutput,
  type DecideCall,
  type DecideOutput,
  ModelBackend,
} from "./model-backend";

export interface Script {
  /** `attempt` counts calls to this operation from 1. */
  readonly classify?: (
    call: ClassifyCall,
    attempt: number,
  ) => Effect.Effect<ClassifyOutput, BackendError>;
  readonly decide?: (
    call: DecideCall,
    attempt: number,
  ) => Effect.Effect<DecideOutput, BackendError>;
}

export interface ScriptedBackend {
  readonly layer: Layer.Layer<ModelBackend>;
  /** Every call made so far, in order. */
  readonly classifyCalls: ReadonlyArray<ClassifyCall>;
  readonly decideCalls: ReadonlyArray<DecideCall>;
}

/** A fake backend for unit tests: it answers from the given functions only. */
export const scriptedBackend = (script: Script): ScriptedBackend => {
  const classifyCalls: Array<ClassifyCall> = [];
  const decideCalls: Array<DecideCall> = [];
  const unscripted = (operation: string) =>
    Effect.fail(new BackendFailed({ message: `no script for ${operation}` }));
  return {
    classifyCalls,
    decideCalls,
    layer: Layer.succeed(ModelBackend, {
      classify: (call) =>
        Effect.suspend(() => {
          classifyCalls.push(call);
          return script.classify?.(call, classifyCalls.length) ?? unscripted("classify");
        }),
      decide: (call) =>
        Effect.suspend(() => {
          decideCalls.push(call);
          return script.decide?.(call, decideCalls.length) ?? unscripted("decide");
        }),
    }),
  };
};
