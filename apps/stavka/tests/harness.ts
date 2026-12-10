import {
  CommanderApi,
  type Debrief,
  type DecisionDetail,
  type SessionDetail,
  type SessionSummary,
} from "@stavka/commander-api";
import {
  type BuildList,
  type CheckRun,
  type DoctorReport,
  HostAgentAuth,
  HostApi,
  type InstallState,
  type LogPage,
  type ServerStatus,
} from "@stavka/host-api";
import { InferenceApi, type ProbeResult, type TierMapping } from "@stavka/inference-api";
import type { TickResponse } from "@stavka/protocol";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/unstable/http";
import { HttpApiBuilder } from "effect/unstable/httpapi";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import { AccessKeys } from "../src/worker/access";
import { makeApp, type WorkerEnv } from "../src/worker/app";
import type { FetchBinding, HostAgentBinding } from "../src/worker/upstream";

export const TEAM = "https://team.example.cloudflareaccess.com";
export const AUDIENCE = "aud-stavka-app";
export const OWNER = "owner@example.com";
export const BEARER = "machine-bearer-for-tests";
export const ORIGIN = "https://stavka.sands.red";
export const HOST_BEARER = "host-agent-bearer-for-tests-0123456789abcdef";

const signer = await generateKeyPair("RS256");
const stranger = await generateKeyPair("RS256");
const jwks = createLocalJWKSet({
  keys: [{ ...(await exportJWK(signer.publicKey)), kid: "k1", alg: "RS256", use: "sig" }],
});

/** The app verifies against this key set instead of the team's remote one. */
export const TestAccessKeys = Layer.succeed(AccessKeys, { forTeam: () => jwks });

export interface TokenOptions {
  readonly kind?: "person" | "service";
  readonly email?: string;
  readonly audience?: string;
  readonly issuer?: string;
  /** Seconds from now; negative is already expired. */
  readonly expiresIn?: number;
  /** Signed by a key the team does not publish. */
  readonly wrongKey?: boolean;
}

export const accessToken = (options: TokenOptions = {}): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  const claims =
    options.kind === "service"
      ? { type: "app", common_name: "0123456789abcdef.access", sub: "" }
      : { type: "app", email: options.email ?? OWNER, sub: "user-1" };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(options.issuer ?? TEAM)
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + (options.expiresIn ?? 300))
    .sign(options.wrongKey === true ? stranger.privateKey : signer.privateKey);
};

export const summary: SessionSummary = {
  session_id: "live-01",
  faction: "OPFOR",
  mission_id: "conflict-arland",
  mission_epoch: 3,
  map_name: "Arland",
  doctrine: "balanced",
  mode: "rule",
  connected: true,
  mission_ended: false,
  last_tick_id: 41,
  last_tick_at_ms: 1_788_645_160_000,
  group_count: 1,
  grant: null,
};

export const tickReply = (tick: number): TickResponse => ({
  protocol_version: 1,
  tick_id: tick,
  tick_rate_hint: 5000,
  request_full_snapshot: false,
  config_updates: {},
  commander_status: {
    mode: "rule",
    connected: true,
    decision_pending: false,
    active_groups: 1,
    doctrine: "balanced",
  },
  commands: [],
});

type CommanderFailure =
  | { readonly code: "BAD_REQUEST"; readonly message: string }
  | { readonly code: "SESSION_NOT_FOUND"; readonly message: string }
  | {
      readonly code: "STALE_EPOCH" | "TICK_REPLAYED" | "GRANT_REQUIRED";
      readonly message: string;
    }
  | { readonly code: "INTERNAL"; readonly message: string };

/** What the fake Commander does next, and what it was sent. */
export interface CommanderScript {
  fail: CommanderFailure | null;
  /** Replace the tick reply, for example with one that breaks the protocol. */
  tick: ((tick: number) => TickResponse) | null;
  debrief: Debrief;
  /** The war room the Commander returns; `null` is an empty one, as an older Commander sends it. */
  detail: SessionDetail | null;
  /** The log record `getDecision` returns; `null` is a decision the Commander does not have. */
  decision: DecisionDetail | null;
  readonly received: Array<{ readonly call: string; readonly payload: unknown }>;
}

export const commanderScript = (): CommanderScript => ({
  fail: null,
  tick: null,
  debrief: { status: "unavailable", markdown: null, model: null, written_at_ms: null },
  detail: null,
  decision: null,
  received: [],
});

type Served = HttpRouter.HttpRouter | Layer.Success<typeof HttpServer.layerServices>;

const toBinding = (layer: Layer.Layer<never, never, Served>): FetchBinding => {
  const web = HttpRouter.toWebHandler(layer.pipe(Layer.provide(HttpServer.layerServices)), {
    disableLogger: true,
  });
  return { fetch: (request) => web.handler(request) };
};

/** A Commander that implements the real `CommanderApi` contract in process. */
export const fakeCommander = (script: CommanderScript): FetchBinding => {
  // A scripted failure may be one the endpoint does not declare; the double
  // fails with it anyway, which is what the type cast permits.
  const run = <A>(call: string, payload: unknown, value: A): Effect.Effect<A> => {
    script.received.push({ call, payload });
    return script.fail === null
      ? Effect.succeed(value)
      : (Effect.fail(script.fail) as unknown as Effect.Effect<never>);
  };
  const game = HttpApiBuilder.group(CommanderApi, "game", (handlers) =>
    handlers
      .handle("connect", ({ payload }) =>
        run("connect", payload, {
          protocol_version: 1 as const,
          accepted: true as const,
          request_full_snapshot: true,
          tick_rate_hint: 5000,
        }),
      )
      .handle("map", ({ payload }) =>
        run("map", payload, { protocol_version: 1 as const, accepted: true as const }),
      )
      .handle("tick", ({ payload }) =>
        run("tick", payload, (script.tick ?? tickReply)(payload.tick_id)),
      )
      .handle("disconnect", ({ payload }) =>
        run("disconnect", payload, {
          protocol_version: 1 as const,
          accepted: true as const,
        }),
      ),
  );
  const operator = HttpApiBuilder.group(CommanderApi, "operator", (handlers) =>
    handlers
      .handle("listSessions", () => run("listSessions", null, { sessions: [summary] }))
      .handle("getSession", ({ params }) =>
        run(
          "getSession",
          params,
          script.detail ?? {
            summary,
            mission: null,
            resources: null,
            groups: [],
            objectives: [],
            contacts: [],
            decisions: [],
            receipts: [],
          },
        ),
      )
      .handle("grantAi", ({ params, payload }) =>
        run(
          "grantAi",
          { params, payload },
          {
            ...summary,
            grant: { ...payload, granted_at_ms: 1_788_645_000_000, requests_used: 0 },
          },
        ),
      )
      .handle("revokeAi", ({ params }) => run("revokeAi", params, summary))
      .handle("setMode", ({ params, payload }) =>
        run("setMode", { params, payload }, { ...summary, mode: payload.mode }),
      )
      .handle("getDebrief", ({ params }) => run("getDebrief", params, script.debrief))
      .handle("getDecision", ({ params }) =>
        run("getDecision", params, script.decision).pipe(
          Effect.flatMap((decision) =>
            decision === null
              ? Effect.fail({
                  code: "DECISION_NOT_FOUND" as const,
                  message: "no such decision",
                })
              : Effect.succeed(decision),
          ),
        ),
      )
      .handle("endMission", ({ params, payload }) =>
        run("endMission", { params, payload }, { ...summary, mission_ended: true }),
      )
      .handle("rewriteDebrief", ({ params, payload }) =>
        run(
          "rewriteDebrief",
          { params, payload },
          { ...script.debrief, status: "writing" as const, rewritable: false },
        ),
      ),
  );
  return toBinding(HttpApiBuilder.layer(CommanderApi).pipe(Layer.provide([game, operator])));
};

export const probe: ProbeResult = {
  status: "ok",
  operation: "decide",
  model: "anthropic/claude-test-1",
  latency_ms: 420,
  probed_at_ms: 1_788_645_000_000,
  message: "ok",
};

export const tiers: TierMapping = {
  tiers: {
    "stavka/sergeant": null,
    "stavka/commander": { model: probe.model, daily_spend_cap_usd: 5, last_probe: probe },
    "stavka/heavy": null,
  },
  credentials: { anthropic_key_present: true },
  updated_at_ms: 1_788_645_000_000,
};

export interface InferenceScript {
  rejectTiers: boolean;
  /** What `GET /v1/tiers` answers in place of `tiers`. */
  mapping?: TierMapping;
  /** Fields laid over every probe result. */
  probed?: Partial<ProbeResult>;
  readonly received: Array<{ readonly call: string; readonly payload: unknown }>;
}

/** Inference implementing the real `InferenceApi` contract in process. */
export const fakeInference = (script: InferenceScript): FetchBinding => {
  const unused = () => Effect.die("not used by the app");
  const group = HttpApiBuilder.group(InferenceApi, "inference", (handlers) =>
    handlers
      .handle("classify", unused)
      .handle("decide", unused)
      .handle("probe", ({ payload }) => {
        script.received.push({ call: "probe", payload });
        return Effect.succeed({ ...probe, ...payload, ...script.probed });
      })
      .handle("getTiers", () => Effect.succeed(script.mapping ?? tiers))
      .handle("putTiers", ({ payload }) => {
        script.received.push({ call: "putTiers", payload });
        return script.rejectTiers
          ? Effect.fail({
              code: "PROBE_REJECTED" as const,
              message: "probe failed",
              probes: [{ ...probe, status: "unauthenticated" as const, ...script.probed }],
            })
          : Effect.succeed(tiers);
      })
      .handle("usage", ({ query }) => {
        script.received.push({ call: "usage", payload: query });
        return Effect.succeed({
          rows: [
            {
              day: "2026-12-10",
              tier: "stavka/commander" as const,
              model: probe.model,
              calls: 3,
              input_tokens: 1200,
              output_tokens: 300,
              spend_usd: 0.02,
            },
          ],
        });
      }),
  );
  return toBinding(HttpApiBuilder.layer(InferenceApi).pipe(Layer.provide(group)));
};

export const fakeAssets: FetchBinding = {
  fetch: () =>
    Promise.resolve(
      new Response("<!doctype html><title>Stavka</title>", {
        headers: { "content-type": "text/html" },
      }),
    ),
};

export const serverStatus: ServerStatus = {
  state: "running",
  container: "reforger-server",
  image: "localhost/stavka/reforger-server:dev",
  game_version: "1.9.0.47",
  addon_build: "20261210-8d51e4f",
  started_at_ms: 1_796_918_000_000,
  uptime_seconds: 5400,
  player_count: 3,
  bridge_connected: true,
  checked_at_ms: 1_796_923_400_000,
};

export const checkRun: CheckRun = {
  run_id: "run-20261210-0001",
  kind: "smoke",
  status: "failed",
  build: null,
  created_at_ms: 1_796_920_000_000,
  started_at_ms: 1_796_920_001_000,
  finished_at_ms: 1_796_920_095_000,
  message: null,
  source_hash: "sha256:0f1e2d",
  game_version: "1.9.0.47",
  diagnostics: [{ file: "scripts/Game/StavkaWire.c", line: 41, message: "Unknown type" }],
  assertions: [{ name: "bridge connects", passed: false, message: "no connected marker" }],
  timings: [{ step: "compile", ms: 61_000 }],
};

export const buildList: BuildList = {
  builds: [
    {
      build: "b-20261210T173044-06cc0c1b7960",
      created_at_ms: 1_796_923_844_000,
      size_bytes: 104_000,
      installed: false,
      commit: "06cc0c1b7960aa11bb22cc33dd44ee55ff667788",
      label: null,
      dirty: true,
    },
    {
      build: "20261210-8d51e4f",
      created_at_ms: 1_796_918_000_000,
      size_bytes: 103_000,
      installed: true,
      commit: null,
      label: null,
      dirty: null,
    },
  ],
  truncated: false,
  keep: 5,
};

export const installRunning: InstallState = {
  build: "20261210-abc",
  status: "running",
  wait_seconds: 90,
  started_at_ms: 1_796_923_400_000,
  finished_at_ms: null,
  waited_ms: null,
  message: null,
};

export const logPage: LogPage = {
  source: "server",
  level: "error",
  lines: [{ at_ms: 1_796_923_000_000, level: "error", text: "SCRIPT (E): StavkaBridge: timeout" }],
  truncated: false,
};

export const doctorReport: DoctorReport = {
  ok: true,
  checked_at_ms: 1_796_923_400_000,
  agent_version: "0.1.0",
  podman_version: "6.2.1",
  game_version: "1.9.0.47",
  disk: { path: "/data", free_bytes: 200_000_000_000, total_bytes: 500_000_000_000 },
  containers: [
    {
      name: "reforger-server",
      image: "localhost/stavka/reforger-server:dev",
      state: "running",
      created_at_ms: 1_796_900_000_000,
      stale: false,
    },
  ],
  locks: [{ name: "server", holder: null, held_since_ms: null }],
  findings: [{ name: "podman", status: "ok", message: "Podman 6.2.1 answers" }],
};

type HostFailure =
  | { readonly code: "BAD_REQUEST"; readonly message: string }
  | { readonly code: "RUN_NOT_FOUND" | "BUILD_NOT_FOUND"; readonly message: string }
  | { readonly code: "BUSY" | "SERVER_MISSING"; readonly message: string }
  | { readonly code: "PODMAN_UNAVAILABLE"; readonly message: string }
  | { readonly code: "INTERNAL"; readonly message: string };

/** What the fake host agent does next, and what reached it. */
export interface HostScript {
  fail: HostFailure | null;
  readonly received: Array<{ readonly call: string; readonly payload: unknown }>;
  /** Every request as the binding's `fetch` was called: the URL and the bearer header. */
  readonly requests: Array<{
    readonly url: string;
    readonly method: string;
    readonly authorization: string | null;
  }>;
}

export const hostScript = (): HostScript => ({ fail: null, received: [], requests: [] });

/**
 * A host agent that implements the real `HostApi` contract in process,
 * bearer middleware included, behind the same `fetch(url, init)` shape as the
 * Workers VPC binding.
 */
export const fakeHostAgent = (script: HostScript, bearer = HOST_BEARER): HostAgentBinding => {
  const run = <A>(call: string, payload: unknown, value: A): Effect.Effect<A> => {
    script.received.push({ call, payload });
    return script.fail === null
      ? Effect.succeed(value)
      : (Effect.fail(script.fail) as unknown as Effect.Effect<never>);
  };
  const server = HttpApiBuilder.group(HostApi, "server", (handlers) =>
    handlers
      .handle("status", () => run("status", null, serverStatus))
      .handle("start", () => run("start", null, serverStatus))
      .handle("stop", () => run("stop", null, { ...serverStatus, state: "stopped" as const }))
      .handle("restart", () => run("restart", null, serverStatus))
      .handle("installAddon", ({ payload }) =>
        run("installAddon", payload, {
          build: payload.build,
          status: "connected" as const,
          waited_ms: 21_000,
          server: { ...serverStatus, addon_build: payload.build },
        }),
      )
      .handle("startInstall", ({ payload }) =>
        run("startInstall", payload, {
          ...installRunning,
          build: payload.build,
          wait_seconds: payload.wait_seconds ?? 90,
        }),
      )
      .handle("installState", () => run("installState", null, { install: installRunning })),
  );
  const builds = HttpApiBuilder.group(HostApi, "builds", (handlers) =>
    handlers.handle("listBuilds", () => run("listBuilds", null, buildList)),
  );
  const checks = HttpApiBuilder.group(HostApi, "checks", (handlers) =>
    handlers
      .handle("startCheck", ({ payload }) =>
        run("startCheck", payload, { run_id: checkRun.run_id }),
      )
      .handle("listChecks", () => run("listChecks", null, { runs: [checkRun] }))
      .handle("getCheck", ({ params }) => run("getCheck", params, checkRun)),
  );
  const observe = HttpApiBuilder.group(HostApi, "observe", (handlers) =>
    handlers
      .handle("logs", ({ query }) => run("logs", query, logPage))
      .handle("doctor", () => run("doctor", null, doctorReport)),
  );
  const auth = Layer.succeed(HostAgentAuth, {
    bearer: (httpEffect, { credential }) =>
      Redacted.value(credential) === bearer
        ? httpEffect
        : Effect.fail({
            code: "UNAUTHORIZED" as const,
            message: "missing or wrong machine bearer",
          }),
  });
  const agent = toBinding(
    HttpApiBuilder.layer(HostApi).pipe(
      Layer.provide([server, builds, checks, observe]),
      Layer.provide(auth),
    ),
  );
  return {
    fetch: (input, init) => {
      const request = new Request(input, init);
      script.requests.push({
        url: request.url,
        method: request.method,
        authorization: request.headers.get("authorization"),
      });
      return agent.fetch(request);
    },
  };
};

export interface Harness {
  readonly commander: CommanderScript;
  readonly inference: InferenceScript;
  readonly host: HostScript;
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
}

/** The whole app in process, with fake bindings and a local Access key set. */
export const harness = (overrides: Partial<WorkerEnv> = {}): Harness => {
  const commander = commanderScript();
  const inference: InferenceScript = { rejectTiers: false, received: [] };
  const host = hostScript();
  const env: WorkerEnv = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUDIENCE,
    OWNER_EMAILS: ` ${OWNER.toUpperCase()} , second@example.com`,
    GAME_BEARER: BEARER,
    COMMANDER: fakeCommander(commander),
    INFERENCE: fakeInference(inference),
    ASSETS: fakeAssets,
    HOST_AGENT: fakeHostAgent(host),
    HOST_AGENT_BEARER: HOST_BEARER,
    ...overrides,
  };
  const app = makeApp(env, { accessKeys: TestAccessKeys, disableLogger: true });
  return {
    commander,
    inference,
    host,
    fetch: (path, init) => app.handler(new Request(`${ORIGIN}${path}`, init)),
  };
};

export const errorCode = async (response: Response): Promise<string> => {
  const body = (await response.json()) as { readonly error?: { readonly code?: string } };
  return body.error?.code ?? "";
};
