import { readRevision, UNKNOWN_REVISION } from "@stavka/inference-api";
import { ConfigProvider, Effect } from "effect";
import { describe, expect, it } from "vitest";

import { configProviderFromEnv } from "../src/config";
import { makeWebHandler } from "../src/http";
import { harness, withProbes } from "./harness";

const COMMIT = "52a9d4b0c1d2e3f4a5b6c7d8e9f0011223344556";
const request = () => new Request("https://inference.internal/v1/revision");

describe("inference: GET /v1/revision", () => {
  it("reports the commit from the Worker's variables, as the Durable Object wires it", async () => {
    // A Worker `env`: the stamp's strings next to bindings, which are not configuration.
    const env = {
      AI: { run: () => Promise.reject(new Error("no model is involved")) },
      STAVKA_COMMIT: COMMIT,
      STAVKA_COMMIT_SHORT: "52a9d4b",
      STAVKA_COMMIT_DIRTY: "true",
      STAVKA_DEPLOYED_AT: "2026-12-10T16:05:09.000Z",
    };
    const { handler, dispose } = makeWebHandler(
      harness(withProbes({})).layer,
      Effect.provideService(
        readRevision,
        ConfigProvider.ConfigProvider,
        configProviderFromEnv(env),
      ),
    );
    const response = await handler(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      commit: COMMIT,
      commit_short: "52a9d4b",
      dirty: true,
      deployed_at: "2026-12-10T16:05:09.000Z",
    });
    await dispose();
  });

  it("reports `unknown` without a stamp and leaves the contract's routes alone", async () => {
    const { handler, dispose } = makeWebHandler(
      harness(withProbes({})).layer,
      Effect.provideService(readRevision, ConfigProvider.ConfigProvider, configProviderFromEnv({})),
    );
    const response = await handler(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(UNKNOWN_REVISION);
    const tiers = await handler(new Request("https://inference.internal/v1/tiers"));
    expect(tiers.status).toBe(200);
    await dispose();
  });
});
