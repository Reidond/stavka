import type { InferenceBinding } from "./inference/inference";

/** What a Commander object answers to the Worker: one JSON call, one JSON reply. */
export interface ObjectStub {
  readonly invoke: (call: string) => Promise<string>;
}

export interface ObjectNamespace {
  readonly idFromName: (name: string) => unknown;
  readonly get: (id: never) => ObjectStub;
}

/** The Worker's bindings (`wrangler.jsonc`). Optional strings are tuning variables. */
export interface Env {
  readonly SESSION: ObjectNamespace;
  readonly REGISTRY: ObjectNamespace;
  readonly INFERENCE: InferenceBinding;
  readonly [variable: string]: unknown;
}

export const REGISTRY_NAME = "registry";

/** One object per `session_id` and `faction`; a newline cannot occur in either. */
export const sessionName = (sessionId: string, faction: string): string =>
  `${sessionId}\n${faction}`;

/** The string variables of an environment, for Effect Config. */
export const variablesOf = (env: Readonly<Record<string, unknown>>): Record<string, string> => {
  const variables: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === "string") variables[name] = value;
  }
  return variables;
};
