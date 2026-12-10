import { UNKNOWN_REVISION } from "@stavka/inference-api";
import { describe, expect, it } from "vitest";

import { makeWebHandler } from "../src/api/handlers";
import { requestContext } from "../src/api/request-context";
import type { Env, ObjectNamespace } from "../src/env";

const COMMIT = "52a9d4b0c1d2e3f4a5b6c7d8e9f0011223344556";

/** Bindings that fail if touched: the revision endpoint must not reach a session. */
const untouched: ObjectNamespace = {
  idFromName: () => {
    throw new Error("no Durable Object is involved in the revision");
  },
  get: () => {
    throw new Error("no Durable Object is involved in the revision");
  },
};

const env = (variables: Record<string, string>): Env => ({
  SESSION: untouched,
  REGISTRY: untouched,
  INFERENCE: { fetch: () => Promise.reject(new Error("inference is not involved")) },
  ...variables,
});

const revisionOf = async (variables: Record<string, string>) => {
  const web = makeWebHandler();
  const response = await web.handler(
    new Request("https://commander.internal/v1/revision"),
    requestContext(env(variables)),
  );
  await web.dispose();
  return { status: response.status, body: await response.json() };
};

describe("Commander: GET /v1/revision", () => {
  it("reports the commit the deploy task stamped into the Worker's variables", async () => {
    expect(
      await revisionOf({
        STAVKA_COMMIT: COMMIT,
        STAVKA_COMMIT_SHORT: "52a9d4b",
        STAVKA_COMMIT_DIRTY: "false",
        STAVKA_DEPLOYED_AT: "2026-12-10T16:05:09.000Z",
      }),
    ).toEqual({
      status: 200,
      body: {
        commit: COMMIT,
        commit_short: "52a9d4b",
        dirty: false,
        deployed_at: "2026-12-10T16:05:09.000Z",
      },
    });
  });

  it("reports `unknown` when it was deployed without a stamp", async () => {
    expect(await revisionOf({ GENERAL_INTERVAL_SECONDS: "45" })).toEqual({
      status: 200,
      body: UNKNOWN_REVISION,
    });
  });
});
