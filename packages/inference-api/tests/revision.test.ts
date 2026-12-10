import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/unstable/http";
import { HttpApiClient } from "effect/unstable/httpapi";
import { describe, expect, it } from "vitest";

import {
  readRevision,
  Revision,
  REVISION_VARIABLES,
  RevisionApi,
  revisionConfig,
  revisionRoutes,
  UNKNOWN_REVISION,
} from "../src";

const COMMIT = "52a9d4b0c1d2e3f4a5b6c7d8e9f0011223344556";

const stamped = {
  STAVKA_COMMIT: COMMIT,
  STAVKA_COMMIT_SHORT: "52a9d4b",
  STAVKA_COMMIT_DIRTY: "false",
  STAVKA_DEPLOYED_AT: "2026-12-10T16:05:09.000Z",
};

const read = (env: Record<string, string>) =>
  Effect.runPromise(
    Effect.provideService(
      readRevision,
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({ env }),
    ),
  );

describe("the deployed revision as Effect Config", () => {
  it("names the four variables the deploy task sets", () => {
    expect(REVISION_VARIABLES).toEqual({
      commit: "STAVKA_COMMIT",
      commitShort: "STAVKA_COMMIT_SHORT",
      dirty: "STAVKA_COMMIT_DIRTY",
      deployedAt: "STAVKA_DEPLOYED_AT",
    });
    expect(Object.keys(stamped).sort()).toEqual(Object.values(REVISION_VARIABLES).sort());
  });

  it("reads a full stamp", async () => {
    expect(await read(stamped)).toEqual({
      commit: COMMIT,
      commit_short: "52a9d4b",
      dirty: false,
      deployed_at: "2026-12-10T16:05:09.000Z",
    });
    expect(await read({ ...stamped, STAVKA_COMMIT_DIRTY: "true" })).toMatchObject({ dirty: true });
  });

  it("is a clear `unknown` when the service was deployed without a stamp", async () => {
    expect(await read({})).toEqual(UNKNOWN_REVISION);
    expect(UNKNOWN_REVISION).toEqual({
      commit: "unknown",
      commit_short: "unknown",
      dirty: null,
      deployed_at: null,
    });
    // An empty variable is an absent one.
    expect(await read({ STAVKA_COMMIT: "", STAVKA_DEPLOYED_AT: "" })).toEqual(UNKNOWN_REVISION);
  });

  it("derives the short commit when only the full one is set", async () => {
    expect(await read({ STAVKA_COMMIT: COMMIT })).toEqual({
      commit: COMMIT,
      commit_short: "52a9d4b",
      dirty: null,
      deployed_at: null,
    });
  });

  it("fails as Config on a malformed flag, which the reader turns into `unknown`", async () => {
    const env = { ...stamped, STAVKA_COMMIT_DIRTY: "perhaps" };
    const parsed = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* revisionConfig;
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
        Effect.result,
      ),
    );
    expect(parsed._tag).toBe("Failure");
    expect(await read(env)).toEqual(UNKNOWN_REVISION);
  });
});

describe("GET /v1/revision", () => {
  it("answers the stamp to a client derived from the contract", async () => {
    const revision = Schema.decodeUnknownSync(Revision)({
      commit: COMMIT,
      commit_short: "52a9d4b",
      dirty: false,
      deployed_at: "2026-12-10T16:05:09.000Z",
    });
    const web = HttpRouter.toWebHandler(revisionRoutes(Effect.succeed(revision)), {
      disableLogger: true,
    });
    const binding = Layer.succeed(FetchHttpClient.Fetch, ((input, init) =>
      web.handler(new Request(input, init))) as typeof globalThis.fetch);
    const answered = await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* HttpApiClient.make(RevisionApi, { baseUrl: "https://x.internal" });
        return yield* client.revision.get();
      }).pipe(Effect.provide(FetchHttpClient.layer.pipe(Layer.provide(binding)))),
    );
    expect(answered).toEqual(revision);
    const raw = await web.handler(new Request("https://x.internal/v1/revision"));
    expect(raw.status).toBe(200);
    expect(await raw.json()).toEqual(revision);
    await web.dispose();
  });
});
