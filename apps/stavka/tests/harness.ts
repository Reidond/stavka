import { CommanderApi, type Debrief, type SessionSummary } from "@stavka/commander-api";
import { InferenceApi, type ProbeResult, type TierMapping } from "@stavka/inference-api";
import type { TickResponse } from "@stavka/protocol";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/unstable/http";
import { HttpApiBuilder } from "effect/unstable/httpapi";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import { AccessKeys } from "../src/worker/access";
import { makeApp, type WorkerEnv } from "../src/worker/app";
import type { FetchBinding } from "../src/worker/upstream";

export const TEAM = "https://team.example.cloudflareaccess.com";
export const AUDIENCE = "aud-stavka-app";
export const OWNER = "owner@example.com";
export const BEARER = "machine-bearer-for-tests";
export const ORIGIN = "https://stavka.sands.red";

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
  readonly received: Array<{ readonly call: string; readonly payload: unknown }>;
}

export const commanderScript = (): CommanderScript => ({
  fail: null,
  tick: null,
  debrief: { status: "unavailable", markdown: null, model: null, written_at_ms: null },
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
        run("getSession", params, {
          summary,
          mission: null,
          resources: null,
          groups: [],
          objectives: [],
          contacts: [],
          decisions: [],
          receipts: [],
        }),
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
      .handle("getDebrief", ({ params }) => run("getDebrief", params, script.debrief)),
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
        return Effect.succeed({ ...probe, ...payload });
      })
      .handle("getTiers", () => Effect.succeed(tiers))
      .handle("putTiers", ({ payload }) => {
        script.received.push({ call: "putTiers", payload });
        return script.rejectTiers
          ? Effect.fail({
              code: "PROBE_REJECTED" as const,
              message: "probe failed",
              probes: [{ ...probe, status: "unauthenticated" as const }],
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

export interface Harness {
  readonly commander: CommanderScript;
  readonly inference: InferenceScript;
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
}

/** The whole app in process, with fake bindings and a local Access key set. */
export const harness = (overrides: Partial<WorkerEnv> = {}): Harness => {
  const commander = commanderScript();
  const inference: InferenceScript = { rejectTiers: false, received: [] };
  const env: WorkerEnv = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUDIENCE,
    OWNER_EMAILS: ` ${OWNER.toUpperCase()} , second@example.com`,
    GAME_BEARER: BEARER,
    COMMANDER: fakeCommander(commander),
    INFERENCE: fakeInference(inference),
    ASSETS: fakeAssets,
    ...overrides,
  };
  const app = makeApp(env, { accessKeys: TestAccessKeys, disableLogger: true });
  return {
    commander,
    inference,
    fetch: (path, init) => app.handler(new Request(`${ORIGIN}${path}`, init)),
  };
};

export const errorCode = async (response: Response): Promise<string> => {
  const body = (await response.json()) as { readonly error?: { readonly code?: string } };
  return body.error?.code ?? "";
};
