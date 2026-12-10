import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { NodeHttpClient, NodeServices } from "@effect/platform-node";
import { Effect, Fiber, Redacted, Result } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { decodeTickRequest } from "../../../packages/protocol/src/index";
import {
  addonBackoffMs,
  addonIntervalMs,
  credentialProblem,
  echoedIn,
  freshSessionId,
  parseOrigin,
  parseReplayArguments,
  type ReplayCredentials,
  type ReplayOptions,
  type ReplayReport,
  redactor,
  runSessionReplay,
} from "../src/session-replay";
import { loadCapture, withSession } from "../src/session-replay-capture";
import { verificationTask, workspaceReplayTask } from "../src/task-plan";
import {
  accessLogin,
  errorReply,
  type FakeOrigin,
  type FakeOriginOptions,
  json,
  startFakeOrigin,
} from "./support/fake-origin";

const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repositoryRoot = resolve(packageRoot, "../..");
const captureDirectory = resolve(repositoryRoot, "host/captures/arma-1.9.0.47");

// Made up for these tests; they open nothing.
const secrets = {
  accessClientId: "0f1e2d3c4b5a69788796a5b4c3d2e1f0.access",
  accessClientSecret: "5ec2e7c0ffee5ec2e7c0ffee5ec2e7c0ffee5ec2e7c0ffee5ec2e7c0ffee5ec2",
  gameBearer: "bearer-for-the-fake-origin-9f8e7d6c5b4a",
};
const credentials: ReplayCredentials = {
  accessClientId: Redacted.make(secrets.accessClientId),
  accessClientSecret: Redacted.make(secrets.accessClientSecret),
  gameBearer: Redacted.make(secrets.gameBearer),
};
const SESSION = "replay-test-0001";

const capture = await Effect.runPromise(
  loadCapture(captureDirectory, undefined).pipe(Effect.provide(NodeServices.layer)),
);

let fake: FakeOrigin | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

interface Run {
  readonly origin: FakeOrigin;
  readonly report: ReplayReport;
  readonly emitted: ReadonlyArray<ReplayReport>;
  readonly progress: ReadonlyArray<string>;
  /** Everything a person or a caller could read from the run. */
  readonly output: string;
}

const optionsFor = (
  origin: FakeOrigin,
  emitted: Array<ReplayReport>,
  progress: Array<string>,
  overrides: Partial<ReplayOptions>,
): ReplayOptions => ({
  origin: origin.origin,
  capture,
  credentials,
  sessionId: SESSION,
  pace: "fast",
  requestTimeoutMs: 5000,
  maxRetries: 3,
  backoffMs: () => 0,
  emit: (report) => Effect.sync(() => void emitted.push(report)),
  progress: (line) => Effect.sync(() => void progress.push(line)),
  ...overrides,
});

const play = async (
  server: Partial<FakeOriginOptions> = {},
  overrides: Partial<ReplayOptions> = {},
): Promise<Run> => {
  fake = await startFakeOrigin({ ...secrets, ...server });
  const emitted: Array<ReplayReport> = [];
  const progress: Array<string> = [];
  const { report, failure } = await Effect.runPromise(
    runSessionReplay(optionsFor(fake, emitted, progress, overrides)).pipe(
      Effect.provide(NodeHttpClient.layerNodeHttp),
    ),
  );
  const output = [JSON.stringify(emitted), JSON.stringify(failure), ...progress].join("\n");
  return { origin: fake, report, emitted, progress, output };
};

const expectNoSecrets = (text: string) => {
  for (const secret of Object.values(secrets)) expect(text).not.toContain(secret);
};

const lastRequest = (origin: FakeOrigin) => origin.requests.at(-1);

const expectDisconnectLast = (origin: FakeOrigin) => {
  const last = lastRequest(origin);
  expect(last?.path).toBe("/api/disconnect");
  expect(JSON.parse(last?.body ?? "null")).toEqual({
    protocol_version: 1,
    session_id: SESSION,
    faction: "OPFOR",
    mission_epoch: 1,
    reason: "mission_ended",
  });
  expect(origin.requests.filter((request) => request.path === "/api/disconnect")).toHaveLength(1);
};

describe("session replay against the fake origin", () => {
  it("plays the 1.9.0.47 capture as the engine sent it and disconnects", async () => {
    const run = await play();
    const { report, origin } = run;
    expect(report.failure).toBeNull();
    expect(report.ok).toBe(true);
    expect(run.emitted).toEqual([report]);
    expect(report.session_id).toBe(SESSION);
    expect(report.faction).toBe("OPFOR");
    expect(report.capture).toEqual({ directory: captureDirectory, bodies: 43, ticks: 41 });

    // connect, map, 41 ticks, disconnect: one request each.
    expect(origin.requests.map((request) => request.path)).toEqual([
      "/api/connect",
      "/api/map",
      ...Array.from({ length: 41 }, () => "/api/tick"),
      "/api/disconnect",
    ]);
    expect(report.steps).toHaveLength(44);
    expect(report.steps.every((step) => step.status === 200 && step.outcome === "accepted")).toBe(
      true,
    );
    expect(report.totals).toMatchObject({
      requests: 44,
      retries: 0,
      by_call: { connect: 1, map: 1, tick: 41, disconnect: 1 },
      ticks_acknowledged: 41,
      full_bodies: 5,
      delta_bodies: 36,
      synthesized_full_bodies: 0,
      captured_receipts_sent: 13,
      commands_received: 0,
      disconnect_accepted: true,
    });
    expect(report.steps[2]?.reply).toMatchObject({ tick_id: 0, mode: "rule", commands: 0 });
    expect(report.warnings).toEqual([]);

    // The engine's framing: POST, its media type, chunked, no Content-Length, its three headers.
    for (const request of origin.requests) {
      expect(request.method).toBe("POST");
      expect(request.headers["content-type"]).toBe("application/x-www-form-urlencoded");
      expect(request.headers["transfer-encoding"]).toBe("chunked");
      expect(request.headers["content-length"]).toBeUndefined();
      expect(request.headers.expect).toBe("100-continue");
      expect(request.headers.accept).toBe("*/*");
      expect(request.headers["user-agent"]).toBe("Arma Reforger/1.9.0.47 (Headless; LINUX)");
      expect(request.headers.authorization).toBe(`Bearer ${secrets.gameBearer}`);
      expect(request.headers["cf-access-client-id"]).toBe(secrets.accessClientId);
      expect(request.headers["cf-access-client-secret"]).toBe(secrets.accessClientSecret);
      expect([...request.headerNames].map((name) => name.toLowerCase()).sort()).toEqual([
        "accept",
        "authorization",
        "cf-access-client-id",
        "cf-access-client-secret",
        "connection",
        "content-type",
        "expect",
        "host",
        "transfer-encoding",
        "user-agent",
      ]);
    }

    // Every body is the captured bytes with only the session id replaced.
    const index = JSON.parse(readFileSync(join(captureDirectory, "index.json"), "utf8")) as Array<{
      readonly file: string;
    }>;
    index.forEach((entry, position) => {
      const captured = readFileSync(join(captureDirectory, entry.file), "utf8");
      const sent = origin.requests[position]?.body ?? "";
      expect(sent).not.toContain("check-capture");
      expect(sent.replaceAll(SESSION, "check-capture")).toBe(captured);
    });
    expectDisconnectLast(origin);
    expectNoSecrets(run.output);
  });

  it("names Access when the service token is not admitted, and still disconnects", async () => {
    const run = await play({ accessClientSecret: "another-secret-that-does-not-match-0000" });
    const { failure } = run.report;
    expect(run.report.ok).toBe(false);
    expect(failure).toMatchObject({
      kind: "AccessRefused",
      path: "/api/connect",
      status: 302,
      step: 1,
    });
    expect(failure?.hint).toContain("Service Auth");
    expect(failure?.message).toContain("login page");
    expect(run.report.steps[0]?.reply).toMatchObject({
      location: "https://stavka-team.cloudflareaccess.com/cdn-cgi/access/login/stavka.sands.red",
    });
    expect(run.origin.requests.map((request) => request.path)).toEqual([
      "/api/connect",
      "/api/disconnect",
    ]);
    expect(run.report.totals.disconnect_accepted).toBe(false);
    expect(run.report.warnings.join(" ")).toContain("disconnect was not accepted");
    expectNoSecrets(run.output);
  });

  it("names Access for an edge 403 and for the app's own Access errors", async () => {
    const edge = await play({
      override: () => ({
        status: 403,
        headers: { "content-type": "text/html" },
        body: "Forbidden",
      }),
    });
    expect(edge.report.failure).toMatchObject({ kind: "AccessRefused", status: 403 });
    expect(edge.report.failure?.hint).toContain("Service Auth");
    await fake?.close();

    const person = await play({
      override: () => errorReply(403, "SERVICE_TOKEN_REQUIRED"),
    });
    expect(person.report.failure).toMatchObject({ kind: "AccessRefused", status: 403 });
    await fake?.close();

    const unverified = await play({ override: () => errorReply(401, "ACCESS_REQUIRED") });
    expect(unverified.report.failure).toMatchObject({ kind: "AccessRefused", status: 401 });
  });

  it("names the bearer when the app refuses it, and still disconnects", async () => {
    const run = await play({ gameBearer: "the-bearer-the-app-really-expects-1234" });
    expect(run.report.failure).toMatchObject({
      kind: "BearerRefused",
      path: "/api/connect",
      status: 401,
      step: 1,
    });
    expect(run.report.failure?.hint).toContain("GAME_BEARER");
    expect(run.report.steps[0]?.reply).toMatchObject({ error_code: "MACHINE_AUTH_REQUIRED" });
    expect(lastRequest(run.origin)?.path).toBe("/api/disconnect");
    expectNoSecrets(run.output);
  });

  it("fails on the first reply the addon would not accept, and still disconnects", async () => {
    const wrongEcho = await play({
      override: (request, honest) =>
        request.index === 5
          ? json(200, { ...(JSON.parse(honest.body) as object), tick_id: 99 })
          : undefined,
    });
    expect(wrongEcho.report.failure).toMatchObject({
      kind: "ProtocolInvalidReply",
      path: "/api/tick",
      status: 200,
      step: 6,
    });
    expect(wrongEcho.report.failure?.message).toContain("echoes tick 99, not 3");
    expect(wrongEcho.report.failure?.expected).toContain("tick_id 3");
    expect(wrongEcho.report.totals.ticks_acknowledged).toBe(3);
    // Nothing after the bad reply but the disconnect.
    expect(wrongEcho.origin.requests).toHaveLength(7);
    expectDisconnectLast(wrongEcho.origin);
    await fake?.close();

    const missingKey = await play({
      override: (request, honest) => {
        if (request.path !== "/api/tick") return undefined;
        const body = JSON.parse(honest.body) as Record<string, unknown>;
        delete body["config_updates"];
        return json(200, body);
      },
    });
    expect(missingKey.report.failure).toMatchObject({ kind: "ProtocolInvalidReply", step: 3 });
    expect(missingKey.report.failure?.message).toContain("config_updates");
    await fake?.close();

    const refusedConnect = await play({
      override: (request) =>
        request.path === "/api/connect"
          ? json(200, { protocol_version: 1, accepted: false, request_full_snapshot: true })
          : undefined,
    });
    expect(refusedConnect.report.failure).toMatchObject({
      kind: "ProtocolInvalidReply",
      path: "/api/connect",
    });
    expect(refusedConnect.report.failure?.expected).toContain("DecodeConnect");
    await fake?.close();

    const notJson = await play({
      override: (request) =>
        request.path === "/api/tick" ? { status: 200, body: "<html>ok</html>" } : undefined,
    });
    expect(notJson.report.failure).toMatchObject({ kind: "ProtocolInvalidReply" });
    expectDisconnectLast(notJson.origin);
  });

  it("times out as the addon does: the identical body again, then a typed failure", async () => {
    const run = await play(
      { override: (request) => (request.path === "/api/tick" ? "hang" : undefined) },
      { requestTimeoutMs: 150, maxRetries: 1 },
    );
    expect(run.report.failure).toMatchObject({ kind: "ReplayTimeout", path: "/api/tick", step: 4 });
    const ticks = run.origin.requests.filter((request) => request.path === "/api/tick");
    expect(ticks).toHaveLength(2);
    expect(ticks[1]?.body).toBe(ticks[0]?.body);
    expect(run.report.steps.slice(2, 4)).toMatchObject([
      { call: "tick", attempt: 1, status: null, outcome: "retried", reply: { timeout: true } },
      { call: "tick", attempt: 2, status: null, outcome: "failed", reply: { timeout: true } },
    ]);
    expectDisconnectLast(run.origin);
    expectNoSecrets(run.output);
  });

  it("retries what the addon retries and stops where the addon stops", async () => {
    let failed = 0;
    const flaky = await play({
      override: (request) => {
        if (request.index === 4) return errorReply(503, "COMMANDER_UNAVAILABLE");
        if (request.index === 8) return errorReply(400, "EMPTY_REQUEST_BODY");
        if (request.index === 12) return { status: 429, body: "slow down" };
        return undefined;
      },
    });
    expect(flaky.report.ok).toBe(true);
    expect(flaky.report.totals).toMatchObject({ requests: 47, retries: 3, ticks_acknowledged: 41 });
    for (const index of [4, 8, 12]) {
      expect(flaky.origin.requests[index + 1]?.body).toBe(flaky.origin.requests[index]?.body);
    }
    await fake?.close();

    const down = await play(
      {
        override: (request) => {
          if (request.path !== "/api/map") return undefined;
          failed += 1;
          return errorReply(502, "COMMANDER_UNAVAILABLE");
        },
      },
      { maxRetries: 2 },
    );
    expect(failed).toBe(3);
    expect(down.report.failure).toMatchObject({ kind: "OriginUnavailable", status: 502, step: 4 });
    expectDisconnectLast(down.origin);
    await fake?.close();

    const stale = await play({
      override: (request) =>
        request.path === "/api/tick" ? errorReply(409, "STALE_EPOCH") : undefined,
    });
    expect(stale.report.failure).toMatchObject({ kind: "RequestRefused", status: 409, step: 3 });
    expect(stale.origin.requests.filter((request) => request.path === "/api/tick")).toHaveLength(1);
    await fake?.close();

    const empty = await play(
      {
        override: (request) =>
          request.path === "/api/connect" ? errorReply(400, "EMPTY_REQUEST_BODY") : undefined,
      },
      { maxRetries: 6 },
    );
    // `StavkaWire.RetryEmptyBody`: three retries, then the bridge stops.
    expect(empty.origin.requests.filter((request) => request.path === "/api/connect")).toHaveLength(
      4,
    );
    expect(empty.report.failure).toMatchObject({ kind: "RequestRefused", status: 400 });
  });

  it("sends a full snapshot when the reply before asked for one", async () => {
    const run = await play({
      override: (request, honest) =>
        request.index === 6
          ? json(200, { ...(JSON.parse(honest.body) as object), request_full_snapshot: true })
          : undefined,
    });
    expect(run.report.ok).toBe(true);
    expect(run.report.totals.synthesized_full_bodies).toBe(1);
    expect(run.report.steps[7]).toMatchObject({
      tick_id: 5,
      body: "synthesized_full",
      body_type: "full",
      file: "0007-api-tick-0005-delta.json",
    });
    const sent = Effect.runSync(decodeTickRequest(run.origin.requests[7]?.body ?? ""));
    expect(sent.type).toBe("full");
    if (sent.type !== "full") throw new Error("not full");
    expect(sent.session_id).toBe(SESSION);
    // The group the deltas before it described, folded into one snapshot.
    expect(sent.snapshot.friendly_groups.map((group) => group.id)).toEqual(["g-capture-spawn"]);
    // The tick after it is the captured delta again.
    expect(run.report.steps[8]).toMatchObject({ tick_id: 6, body: "captured", body_type: "delta" });
  });

  it("follows the reply's full snapshot interval and tick rate hint", async () => {
    const started = Date.now();
    const run = await play(
      {
        override: (request, honest) => {
          if (request.path === "/api/connect") {
            return json(200, { ...(JSON.parse(honest.body) as object), tick_rate_hint: 1 });
          }
          if (request.path !== "/api/tick") return undefined;
          return json(200, {
            ...(JSON.parse(honest.body) as object),
            tick_rate_hint: 20,
            config_updates: { full_snapshot_interval: 2, detection_range_meters: 900 },
          });
        },
      },
      { pace: "hint" },
    );
    expect(run.report.ok).toBe(true);
    // Every second tick is full from tick 2 on, and bodies report the new interval.
    const types = run.origin.requests
      .filter((request) => request.path === "/api/tick")
      .map((request) => Effect.runSync(decodeTickRequest(request.body)));
    expect(types.slice(1).map((tick) => tick.full_snapshot_interval)).toEqual(
      Array.from({ length: 40 }, () => 2),
    );
    expect(
      types.filter((tick) => tick.tick_id % 2 === 0).every((tick) => tick.type === "full"),
    ).toBe(true);
    expect(run.report.warnings.join(" ")).toContain("detection range");
    // 1 ms and 20 ms hints are held to the addon's floor of 100 ms between requests.
    expect(Date.now() - started).toBeGreaterThanOrEqual(42 * 100);
  }, 20_000);

  it("reports the commands a reply carries without answering them", async () => {
    const command = {
      command_id: "c1-1",
      type: "move_group",
      params: { group_id: "g-capture-spawn", destination: [2100, 41, 2050] },
    };
    const run = await play({
      override: (request, honest) =>
        request.index === 10
          ? json(200, { ...(JSON.parse(honest.body) as object), commands: [command] })
          : undefined,
    });
    expect(run.report.ok).toBe(true);
    expect(run.report.commands).toEqual([{ tick_id: 8, command }]);
    expect(run.report.totals.commands_received).toBe(1);
    expect(run.report.steps[10]?.reply).toMatchObject({ commands: 1 });
    expect(run.report.warnings.join(" ")).toContain("not executed");
  });

  it("disconnects and reports when it is interrupted", async () => {
    fake = await startFakeOrigin({
      ...secrets,
      override: (request) => (request.index === 6 ? "hang" : undefined),
    });
    const origin = fake;
    const emitted: Array<ReplayReport> = [];
    const progress: Array<string> = [];
    const fiber = Effect.runFork(
      runSessionReplay(optionsFor(origin, emitted, progress, { requestTimeoutMs: 60_000 })).pipe(
        Effect.provide(NodeHttpClient.layerNodeHttp),
      ),
    );
    for (let waited = 0; origin.requests.length < 7 && waited < 5000; waited += 10) {
      await new Promise((done) => setTimeout(done, 10));
    }
    expect(origin.requests).toHaveLength(7);
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.failure).toMatchObject({ kind: "ReplayInterrupted" });
    expect(emitted[0]?.totals).toMatchObject({ ticks_acknowledged: 4, disconnect_accepted: true });
    expectDisconnectLast(origin);
    expectNoSecrets([JSON.stringify(emitted), ...progress].join("\n"));
  });

  it("never shows a credential, even when the origin echoes one back", async () => {
    const run = await play({
      override: (request) =>
        request.path === "/api/map"
          ? errorReply(
              400,
              `BAD ${secrets.gameBearer}`,
              `got ${secrets.accessClientSecret} from ${secrets.accessClientId}`,
            )
          : undefined,
    });
    expect(run.report.failure).toMatchObject({ kind: "RequestRefused", status: 400 });
    expect(run.output).toContain("[redacted]");
    expectNoSecrets(run.output);

    const redact = redactor(credentials);
    expect(redact(`Bearer ${secrets.gameBearer}, id ${secrets.accessClientId}`)).toBe(
      "Bearer [redacted], id [redacted]",
    );
  });
});

describe("the command", () => {
  const start = (args: ReadonlyArray<string>, environment: Readonly<Record<string, string>>) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "session-replay", ...args],
      {
        cwd: packageRoot,
        env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "", ...environment },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
    return { child, done };
  };
  const cli = (args: ReadonlyArray<string>, environment: Readonly<Record<string, string>>) =>
    start(args, environment).done;

  it("prints one JSON document, progress on stderr, and reads credentials from files", async () => {
    fake = await startFakeOrigin(secrets);
    const directory = mkdtempSync(join(tmpdir(), "stavka-session-replay-"));
    try {
      const secretFile = join(directory, "secret");
      const bearerFile = join(directory, "bearer");
      writeFileSync(secretFile, `${secrets.accessClientSecret}\n`, { mode: 0o600 });
      writeFileSync(bearerFile, `${secrets.gameBearer}\n`, { mode: 0o600 });
      const result = await cli(["--", "--pace", "fast"], {
        STAVKA_ORIGIN: fake.origin,
        STAVKA_ACCESS_CLIENT_ID: secrets.accessClientId,
        STAVKA_ACCESS_CLIENT_SECRET_FILE: secretFile,
        STAVKA_GAME_BEARER_FILE: bearerFile,
      });
      expect(result.stderr).toContain("ok: 44 requests, 41 ticks acknowledged");
      expect(result.code).toBe(0);
      const report = JSON.parse(result.stdout) as ReplayReport;
      expect(report.ok).toBe(true);
      expect(report.session_id).toMatch(/^replay-\d{8}T\d{6}Z-[0-9a-f]{8}$/);
      expect(report.origin).toBe(fake.origin);
      expect(fake.requests).toHaveLength(44);
      expect(fake.requests[0]?.body).toContain(`"session_id":"${report.session_id}"`);
      expectNoSecrets(result.stdout + result.stderr);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it("refuses to run without credentials and sends nothing", async () => {
    fake = await startFakeOrigin(secrets);
    const result = await cli([], {
      STAVKA_ORIGIN: fake.origin,
      STAVKA_ACCESS_CLIENT_ID: secrets.accessClientId,
    });
    expect(result.code).not.toBe(0);
    const report = JSON.parse(result.stdout) as ReplayReport;
    expect(report.failure?.kind).toBe("MissingCredentials");
    expect(report.failure?.message).toContain("STAVKA_ACCESS_CLIENT_SECRET");
    expect(report.failure?.message).toContain("STAVKA_GAME_BEARER");
    expect(result.stderr).toContain("MissingCredentials");
    expect(fake.requests).toHaveLength(0);
  }, 30_000);

  it("fails with a typed error and one JSON document when Access refuses", async () => {
    fake = await startFakeOrigin({ ...secrets, override: () => accessLogin });
    const result = await cli(["--pace", "fast"], {
      STAVKA_ORIGIN: fake.origin,
      STAVKA_ACCESS_CLIENT_ID: secrets.accessClientId,
      STAVKA_ACCESS_CLIENT_SECRET: secrets.accessClientSecret,
      STAVKA_GAME_BEARER: secrets.gameBearer,
    });
    expect(result.code).not.toBe(0);
    expect((JSON.parse(result.stdout) as ReplayReport).failure?.kind).toBe("AccessRefused");
    expect(result.stderr).toContain("AccessRefused");
    expect(result.stderr).toContain("Service Auth");
    expectNoSecrets(result.stdout + result.stderr);
  }, 30_000);

  it("disconnects and prints its document on SIGINT", async () => {
    fake = await startFakeOrigin({
      ...secrets,
      override: (request) => (request.index === 6 ? "hang" : undefined),
    });
    const origin = fake;
    const { child, done } = start(["--pace", "fast", "--timeout", "60"], {
      STAVKA_ORIGIN: origin.origin,
      STAVKA_ACCESS_CLIENT_ID: secrets.accessClientId,
      STAVKA_ACCESS_CLIENT_SECRET: secrets.accessClientSecret,
      STAVKA_GAME_BEARER: secrets.gameBearer,
    });
    for (let waited = 0; origin.requests.length < 7 && waited < 20_000; waited += 20) {
      await new Promise((wake) => setTimeout(wake, 20));
    }
    expect(origin.requests).toHaveLength(7);
    child.kill("SIGINT");
    const result = await done;
    expect(result.code).not.toBe(0);
    const report = JSON.parse(result.stdout) as ReplayReport;
    expect(report.failure?.kind).toBe("ReplayInterrupted");
    expect(report.totals).toMatchObject({ ticks_acknowledged: 4, disconnect_accepted: true });
    expect(origin.requests.at(-1)?.path).toBe("/api/disconnect");
    expectNoSecrets(result.stdout + result.stderr);
  }, 30_000);

  it("refuses a credential on the command line without repeating it", async () => {
    fake = await startFakeOrigin(secrets);
    const result = await cli(["--bearer", secrets.gameBearer], { STAVKA_ORIGIN: fake.origin });
    expect(result.code).not.toBe(0);
    expect((JSON.parse(result.stdout) as ReplayReport).failure?.kind).toBe("SecretWouldBeEchoed");
    expect(fake.requests).toHaveLength(0);
    expectNoSecrets(result.stdout + result.stderr);
  }, 30_000);
});

describe("session replay inputs", () => {
  it("parses its options and never repeats an unknown argument", () => {
    expect(Result.getOrThrow(parseReplayArguments([]))).toEqual({
      origin: undefined,
      capture: undefined,
      sessionId: undefined,
      pace: "capture",
      faction: undefined,
      timeoutSeconds: 20,
      retries: 3,
    });
    expect(
      Result.getOrThrow(
        parseReplayArguments([
          "--",
          "--origin",
          "http://127.0.0.1:8787",
          "--capture",
          "arma-1.9.0.47",
          "--session-id",
          "replay-a",
          "--pace",
          "hint",
          "--faction",
          "OPFOR",
          "--timeout",
          "5",
          "--retries",
          "0",
        ]),
      ),
    ).toEqual({
      origin: "http://127.0.0.1:8787",
      capture: "arma-1.9.0.47",
      sessionId: "replay-a",
      pace: "hint",
      faction: "OPFOR",
      timeoutSeconds: 5,
      retries: 0,
    });
    const stray = parseReplayArguments([secrets.gameBearer]);
    expect(Result.isFailure(stray) && stray.failure._tag).toBe("SessionReplayUsage");
    expect(JSON.stringify(stray)).not.toContain(secrets.gameBearer);
    for (const flag of ["--bearer", "--access-client-secret", "--api-key=x", "--token"]) {
      const refused = parseReplayArguments([flag, "value"]);
      expect(Result.isFailure(refused) && refused.failure._tag).toBe("SecretWouldBeEchoed");
    }
    expect(Result.isFailure(parseReplayArguments(["--pace", "slow"]))).toBe(true);
    expect(Result.isFailure(parseReplayArguments(["--origin"]))).toBe(true);
  });

  it("sends credentials only over TLS or to a loopback address", () => {
    expect(Result.getOrThrow(parseOrigin("https://stavka.sands.red"))).toBe(
      "https://stavka.sands.red",
    );
    expect(Result.getOrThrow(parseOrigin("http://127.0.0.1:8787/"))).toBe("http://127.0.0.1:8787");
    for (const origin of [
      "http://stavka.sands.red",
      "https://user:pass@stavka.sands.red",
      "https://stavka.sands.red/api",
      "https://stavka.sands.red/?a=b",
      "stavka.sands.red",
    ]) {
      expect(Result.isFailure(parseOrigin(origin))).toBe(true);
    }
  });

  it("marks a fresh session as a replay", () => {
    expect(freshSessionId(Date.UTC(2026, 11, 10, 18, 1, 2), "3f9a2c1d")).toBe(
      "replay-20261210T180102Z-3f9a2c1d",
    );
  });

  it("holds credentials to the addon's own rules and refuses to echo them", () => {
    expect(credentialProblem(secrets.gameBearer)).toBeUndefined();
    expect(credentialProblem("")).toBeDefined();
    expect(credentialProblem("short")).toBeDefined();
    expect(credentialProblem("has,comma-in-the-value")).toBeDefined();
    expect(credentialProblem(" padded-value-here")).toBeDefined();
    expect(credentialProblem("line\nbreak-in-value")).toBeDefined();
    expect(
      echoedIn(credentials, {
        "the session id": `replay-${secrets.gameBearer}`,
        "the origin": "https://stavka.sands.red",
      }),
    ).toEqual(["the session id"]);
  });

  it("uses the addon's backoff and interval limits", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(addonBackoffMs)).toEqual([
      2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000,
    ]);
    expect([1, 100, 5000, 120_000].map(addonIntervalMs)).toEqual([100, 100, 5000, 60_000]);
  });

  it("rewrites the session id in the envelope and in event ids only", () => {
    const body =
      '{"protocol_version":1,"session_id":"check-capture","events":[{"id":"check-capture:1:2","group_id":"g-check-capture"}]}';
    expect(withSession(body, { sessionId: "check-capture", missionEpoch: 1 }, "replay-x")).toBe(
      '{"protocol_version":1,"session_id":"replay-x","events":[{"id":"replay-x:1:2","group_id":"g-check-capture"}]}',
    );
  });

  it("loads one faction of a capture and refuses one it does not hold", async () => {
    expect(capture.sessionId).toBe("check-capture");
    expect(capture.ticks).toHaveLength(41);
    const missing = await Effect.runPromise(
      loadCapture(captureDirectory, "BLUFOR").pipe(Effect.provide(NodeServices.layer), Effect.flip),
    );
    expect(missing._tag).toBe("CaptureInvalid");
    expect(missing.message).toContain("OPFOR");
  });
});

describe("session replay stays an explicit operator action", () => {
  it("is a short root alias and is not part of verification or the replay evaluation", () => {
    const scripts = (
      JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")) as {
        readonly scripts: Readonly<Record<string, string>>;
      }
    ).scripts;
    expect(scripts["session:replay"]).toBe("pnpm --silent --filter @stavka/tasks session:replay");
    const words = [...verificationTask, ...workspaceReplayTask].flatMap((c) => c.arguments);
    expect(words.join(" ")).not.toContain("session");
    const ci = readFileSync(join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
    expect(ci).not.toContain("session:replay");
    expect(ci).not.toContain("STAVKA_GAME_BEARER");
  });
});
