import { type Revision, revisionRoutes, UNKNOWN_REVISION } from "@stavka/inference-api";
import { Effect } from "effect";
import { HttpRouter } from "effect/unstable/http";
import { describe, expect, it } from "vitest";

import { type Deployment, deploymentState } from "../src/api";
import { revisionTitle, revisionView } from "../src/ui/revision-view";
import type { FetchBinding } from "../src/worker/upstream";
import { accessToken, errorCode, harness } from "./harness";
import { makeStack } from "./session-smoke/stack";

const NEW = "52a9d4b0c1d2e3f4a5b6c7d8e9f0011223344556";
const OLD = "0f1e2d3c4b5a69788796a5b4c3d2e1f001122334";
const AT = "2026-12-10T16:05:09.000Z";

const revision = (commit: string, dirty = false): Revision => ({
  commit,
  commit_short: commit.slice(0, 7),
  dirty,
  deployed_at: AT,
});

/** The variables the deploy task gives a Worker, as they appear in its `env`. */
const stamp = (commit: string, dirty = false) => ({
  STAVKA_COMMIT: commit,
  STAVKA_COMMIT_SHORT: commit.slice(0, 7),
  STAVKA_COMMIT_DIRTY: String(dirty),
  STAVKA_DEPLOYED_AT: AT,
});

/** A private service that serves the real `RevisionApi`, behind a binding. */
const serving = (answer: Revision): FetchBinding => {
  const web = HttpRouter.toWebHandler(revisionRoutes(Effect.succeed(answer)), {
    disableLogger: true,
  });
  return { fetch: (request) => web.handler(request) };
};

const as = async (options: Parameters<typeof accessToken>[0] = {}) => ({
  "cf-access-jwt-assertion": await accessToken(options),
});

const read = async (app: ReturnType<typeof harness>): Promise<Deployment> => {
  const response = await app.fetch("/api/operator/revision", { headers: await as() });
  expect(response.status).toBe(200);
  return (await response.json()) as Deployment;
};

describe("GET /api/operator/revision", () => {
  it("reports the app's own commit and the two it reads over its service bindings", async () => {
    const app = harness({
      ...stamp(NEW),
      COMMANDER: serving(revision(NEW)),
      INFERENCE: serving(revision(NEW)),
    });
    expect(await read(app)).toEqual({
      app: revision(NEW),
      commander: revision(NEW),
      inference: revision(NEW),
      state: "match",
    });
  });

  it("marks a mismatch when a service runs another commit", async () => {
    const app = harness({
      ...stamp(NEW),
      COMMANDER: serving(revision(OLD)),
      INFERENCE: serving(revision(NEW)),
    });
    const deployment = await read(app);
    expect(deployment.state).toBe("mismatch");
    expect(deployment.commander?.commit).toBe(OLD);
  });

  it("is `unknown`, not an error, when the app was deployed without a stamp", async () => {
    const app = harness({ COMMANDER: serving(revision(NEW)), INFERENCE: serving(revision(NEW)) });
    expect(await read(app)).toMatchObject({ app: UNKNOWN_REVISION, state: "unknown" });
  });

  it("still answers when a service has no revision endpoint or no binding", async () => {
    // The harness's own Commander and inference serve their contracts only:
    // a Worker deployed before the endpoint existed answers 404.
    const older = await read(harness(stamp(NEW)));
    expect(older).toEqual({
      app: revision(NEW),
      commander: null,
      inference: null,
      state: "unknown",
    });
    const unbound = await read(
      harness({ ...stamp(NEW), COMMANDER: undefined, INFERENCE: serving(revision(NEW)) }),
    );
    expect(unbound).toMatchObject({ commander: null, inference: revision(NEW), state: "unknown" });
  });

  it("reads the real Commander and inference handlers over their bindings", async () => {
    // The three services in one process, none of them deployed by the task:
    // each answers, and each says `unknown`.
    const stack = await makeStack({ startMs: 1_800_000_000_000, models: {} });
    const response = await stack.operator("GET", "/revision");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      app: UNKNOWN_REVISION,
      commander: UNKNOWN_REVISION,
      inference: UNKNOWN_REVISION,
      state: "unknown",
    });
    const asked = { method: "GET", path: "/v1/revision", status: 200 };
    expect(stack.bindings.commander).toEqual([asked]);
    expect(stack.bindings.inference).toEqual([asked]);
    await stack.dispose();
  });

  it("is owner-only", async () => {
    const app = harness(stamp(NEW));
    const anonymous = await app.fetch("/api/operator/revision");
    expect(anonymous.status).toBe(401);
    const visitor = await app.fetch("/api/operator/revision", {
      headers: await as({ email: "visitor@example.com" }),
    });
    expect(visitor.status).toBe(403);
    expect(await errorCode(visitor)).toBe("OWNER_REQUIRED");
    const machine = await app.fetch("/api/operator/revision", {
      headers: await as({ kind: "service" }),
    });
    expect(machine.status).toBe(403);
  });
});

describe("deployment state", () => {
  it("is a match only when all three name the same commit", () => {
    expect(deploymentState([revision(NEW), revision(NEW), revision(NEW)])).toBe("match");
    expect(deploymentState([revision(NEW), revision(NEW), revision(OLD)])).toBe("mismatch");
    expect(deploymentState([revision(NEW), null, revision(NEW)])).toBe("unknown");
    expect(deploymentState([revision(NEW), UNKNOWN_REVISION, revision(NEW)])).toBe("unknown");
    // Two known commits that differ are a mismatch whatever the third says.
    expect(deploymentState([UNKNOWN_REVISION, revision(OLD), revision(NEW)])).toBe("mismatch");
    expect(deploymentState([revision(NEW), null, revision(OLD)])).toBe("mismatch");
  });
});

describe("the shell's revision corner", () => {
  const deployment = (commander: Revision | null, inference: Revision | null): Deployment => ({
    app: revision(NEW),
    commander,
    inference,
    state: deploymentState([revision(NEW), commander, inference]),
  });

  it("is quiet when the three services match", () => {
    const view = revisionView(deployment(revision(NEW), revision(NEW)));
    expect(view).toMatchObject({ label: "52a9d4b", state: "match", attention: false });
    expect(view.rows.map((row) => [row.service, row.commit, row.differs])).toEqual([
      ["App", "52a9d4b", false],
      ["Commander", "52a9d4b", false],
      ["Inference", "52a9d4b", false],
    ]);
    expect(revisionTitle(view)).toBe(
      [
        "All three services run the same commit.",
        `App: 52a9d4b, deployed ${AT}`,
        `Commander: 52a9d4b, deployed ${AT}`,
        `Inference: 52a9d4b, deployed ${AT}`,
      ].join("\n"),
    );
  });

  it("draws attention to a mismatch and marks the service that differs", () => {
    const view = revisionView(deployment(revision(OLD), revision(NEW)));
    expect(view).toMatchObject({ label: "52a9d4b", state: "mismatch", attention: true });
    expect(view.summary).toContain("different commits");
    expect(view.rows.map((row) => [row.service, row.commit, row.differs])).toEqual([
      ["App", "52a9d4b", false],
      ["Commander", "0f1e2d3", true],
      ["Inference", "52a9d4b", false],
    ]);
  });

  it("stays quiet but honest when a service does not report", () => {
    const view = revisionView(deployment(null, UNKNOWN_REVISION));
    expect(view).toMatchObject({ state: "unknown", attention: false });
    expect(view.summary).toBe("Not every service reports its commit.");
    expect(view.rows.map((row) => [row.commit, row.full, row.differs])).toEqual([
      ["52a9d4b", NEW, false],
      ["no answer", null, false],
      ["unknown", null, false],
    ]);
  });

  it("marks a build deployed from a dirty tree", () => {
    const view = revisionView({
      app: revision(NEW, true),
      commander: revision(NEW, true),
      inference: revision(NEW, true),
      state: "match",
    });
    expect(view).toMatchObject({ label: "52a9d4b-dirty", state: "match", attention: true });
    expect(view.summary).toContain("dirty tree");
    expect(revisionTitle(view)).toContain("App: 52a9d4b (dirty)");
  });
});
