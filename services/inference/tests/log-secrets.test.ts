import { ConfigProvider, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InferenceConfigLive } from "../src/config";
import { makeWebHandler } from "../src/http";
import { inferenceLayer } from "../src/layers";
import { memorySqlLayer } from "../src/node-sqlite";
import { redactCredentials } from "../src/redact";
import { SqlClient, type SqlRow, type SqlValue } from "../src/sql";
import { AiBinding, backendErrorFromThrown, WorkersAiBackendLive } from "../src/workers-ai-backend";
import { classifyRequest, decideRequest, ENV, SETTINGS } from "./harness";
import { captureLogs, leakedSecrets, type LogCapture } from "./log-capture";

/**
 * `PRODUCT.md` section 10: logs never contain bearer values, Access secrets or
 * provider keys. The inference Worker holds no key itself (the Anthropic key
 * is in AI Gateway's store), so the secrets in play are the ones that could
 * arrive: on a request, in a variable set on this Worker by mistake, and above
 * all in the text of an error the gateway or the provider throws. The real
 * service runs here over the real Workers AI backend with a fake `env.AI`.
 */

const PROVIDER_KEY = "sk-ant-api03-Zm9yLXRlc3RzLW9ubHktbm90LWEta2V5LTAxMjM0NTY3ODk";
const GATEWAY_TOKEN = "cf-aig-token-7b3d9e1f5a2c8046d3e9f1b7a4c2";
const GAME_BEARER = "game-bearer-8c1f6e2d4b7a9053c1e8f7a6";
const HOST_BEARER = "host-agent-bearer-5d2e9f1a7c4b8063e2f1a9d7";
const ACCESS_CLIENT_SECRET = "access-client-secret-4f6f1d0c9b8a7e6d5c4b3a2f1e0d9c8b";
const ACCESS_JWT =
  "eyJhbGciOiJSUzI1NiIsImtpZCI6ImsxIn0.eyJzdWIiOiIiLCJjb21tb25fbmFtZSI6IngifQ.c2lnbmF0dXJlLW9mLXRoZS1hY2Nlc3Mtand0LTAxMjM0NTY3ODk";

const secrets = {
  "provider key": PROVIDER_KEY,
  "gateway token": GATEWAY_TOKEN,
  GAME_BEARER,
  HOST_AGENT_BEARER: HOST_BEARER,
  "Access client secret": ACCESS_CLIENT_SECRET,
  "Access JWT": ACCESS_JWT,
};

type AiBehaviour = "ok" | "key rejected" | "gateway quotes its header" | "times out";

const jev = {
  model: "jev-1.13.0",
  answers: {
    threat: { type: "noul", noul: 0.9 },
    reaction: {
      type: "choice",
      choice: "hold",
      confidence: 0.8,
      probabilities: { press: 0.1, hold: 0.8, fall_back: 0.1 },
    },
    urgency: { type: "score", score: 1, confidence: 0.9, probabilities: { "0": 0, "1": 1 } },
  },
  usage: { input_tokens: 400, output_tokens: 0 },
};

const anthropic = (text: string) => ({
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  usage: { input_tokens: 120, output_tokens: 30 },
});

/** The service as the Durable Object builds it, with `env.AI` and the storage under test control. */
const service = () => {
  const control = { ai: "ok" as AiBehaviour, storageFails: false, calls: 0 };
  const respond = (model: string, inputs: Record<string, unknown>): Promise<unknown> => {
    control.calls += 1;
    switch (control.ai) {
      case "ok":
        if (model.startsWith("typesafe/")) {
          // The probe asks one question; a live call asks the three above.
          const asked = Object.keys(inputs["questions"] as Record<string, unknown>);
          const answers = Object.fromEntries(
            asked.map((name) => [
              name,
              (jev.answers as Record<string, unknown>)[name] ?? jev.answers.threat,
            ]),
          );
          return Promise.resolve({ ...jev, answers });
        }
        return Promise.resolve(
          anthropic(
            String(inputs["system"]).includes("connectivity probe")
              ? '{"ok":true}'
              : '{"orders":[]}',
          ),
        );
      case "key rejected":
        return Promise.reject(
          new Error(`AiGatewayError: 2009: provider rejected x-api-key: ${PROVIDER_KEY}`),
        );
      case "gateway quotes its header":
        return Promise.reject(
          new Error(
            `request to gateway failed: {"cf-aig-authorization":"Bearer ${GATEWAY_TOKEN}","authorization":"Bearer ${PROVIDER_KEY}"}`,
          ),
        );
      case "times out":
        return Promise.reject(new Error(`timed out; x-api-key=${PROVIDER_KEY}`));
    }
  };
  const provider = ConfigProvider.layer(
    ConfigProvider.fromEnv({
      env: {
        ...ENV,
        // Variables that do not belong on this Worker, set by mistake.
        ANTHROPIC_API_KEY: PROVIDER_KEY,
        AI_GATEWAY_TOKEN: GATEWAY_TOKEN,
        GAME_BEARER,
        HOST_AGENT_BEARER: HOST_BEARER,
      },
    }),
  );
  const backend = WorkersAiBackendLive.pipe(
    Layer.provide(Layer.succeed(AiBinding, { run: respond, runDetached: respond })),
    Layer.provide(InferenceConfigLive),
  );
  const sql = Layer.effect(
    SqlClient,
    SqlClient.useSync((memory) => ({
      exec: <Row extends SqlRow>(query: string, ...bindings: ReadonlyArray<SqlValue>) => {
        if (control.storageFails) throw new Error("disk I/O error");
        return memory.exec<Row>(query, ...bindings);
      },
    })),
  ).pipe(Layer.provide(memorySqlLayer()));
  const web = makeWebHandler(
    inferenceLayer(backend, sql).pipe(Layer.provide(provider), Layer.orDie),
  );
  const call = (path: string, method = "GET", body?: unknown) =>
    web.handler(
      new Request(`https://inference.internal${path}`, {
        method,
        headers: {
          // The game's and the owner's credentials, as if a caller had forwarded them.
          authorization: `Bearer ${GAME_BEARER}`,
          "cf-access-jwt-assertion": ACCESS_JWT,
          "cf-access-client-secret": ACCESS_CLIENT_SECRET,
          "cf-aig-authorization": `Bearer ${GATEWAY_TOKEN}`,
          cookie: `CF_Authorization=${ACCESS_JWT}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  return { control, call, dispose: web.dispose };
};

let logs: LogCapture;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => {
  logs.restore();
});

describe("inference's logs", () => {
  it("carry no secret when models answer, refuse the key, and fail", async () => {
    const inference = service();
    const saved = await inference.call("/v1/tiers", "PUT", SETTINGS);
    expect(saved.status).toBe(200);
    const classified = await inference.call("/v1/classify", "POST", classifyRequest());
    expect(await classified.json()).toMatchObject({ status: "ok" });
    const decided = await inference.call("/v1/decide", "POST", decideRequest());
    expect(await decided.json()).toMatchObject({ status: "ok" });
    expect((await inference.call("/v1/usage")).status).toBe(200);
    expect((await inference.call("/v1/revision")).status).toBe(200);

    const replies: Array<string> = [];
    const failing = [
      ["key rejected", "unauthenticated"],
      ["gateway quotes its header", "failed"],
      ["times out", "timeout"],
    ] as const;
    for (const [index, [behaviour, status]] of failing.entries()) {
      inference.control.ai = behaviour;
      const decide = await inference.call(
        "/v1/decide",
        "POST",
        decideRequest({ request_id: `d-fail-${index}` }),
      );
      expect(decide.status).toBe(200);
      const decideText = await decide.text();
      expect(JSON.parse(decideText)).toMatchObject({ status });
      const classify = await inference.call(
        "/v1/classify",
        "POST",
        classifyRequest({ request_id: `c-fail-${index}` }),
      );
      const probe = await inference.call("/v1/probe", "POST", {
        operation: "decide",
        model: SETTINGS["stavka/commander"].model,
      });
      replies.push(decideText, await classify.text(), await probe.text());
    }
    // Only a tier whose model changed is probed, so the save changes one.
    const rejected = await inference.call("/v1/tiers", "PUT", {
      ...SETTINGS,
      "stavka/heavy": SETTINGS["stavka/commander"],
    });
    expect(rejected.status).toBe(409);
    replies.push(await rejected.text());
    expect((await inference.call("/v1/classify", "POST", { tier: "stavka/heavy" })).status).toBe(
      400,
    );
    expect((await inference.call("/v1/usage?from=yesterday")).status).toBe(400);

    const text = logs.text();
    // The capture is real: the service's one line per model call is in it.
    expect(text).toContain("inference call");
    expect(text).toContain("unauthenticated");
    expect(leakedSecrets(text, secrets)).toEqual([]);
    // A result's `message` is written for logs and shown on the Models page:
    // the provider's and the gateway's text is passed on without the credential.
    expect(replies.join("\n")).toContain("provider rejected x-api-key");
    expect(leakedSecrets(replies.join("\n"), secrets)).toEqual([]);
    await inference.dispose();
  });

  it("carry no secret when storage fails, which it logs", async () => {
    const inference = service();
    expect((await inference.call("/v1/tiers", "PUT", SETTINGS)).status).toBe(200);
    inference.control.storageFails = true;
    const failed = await inference.call("/v1/decide", "POST", decideRequest());
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ code: "INTERNAL" });
    expect((await inference.call("/v1/tiers")).status).toBe(500);

    const text = logs.text();
    expect(text).toContain("inference request failed");
    expect(text).toContain("disk I/O error");
    expect(leakedSecrets(text, secrets)).toEqual([]);
    await inference.dispose();
  });
});

describe("credentials in a provider's or the gateway's error text", () => {
  it.each([
    [`invalid x-api-key: ${PROVIDER_KEY}`, "invalid x-api-key: [redacted]"],
    [`x-api-key=${PROVIDER_KEY} was rejected`, "x-api-key=[redacted] was rejected"],
    [`Authorization: Bearer ${GATEWAY_TOKEN}`, "Authorization: Bearer [redacted]"],
    [
      `{"cf-aig-authorization":"Bearer ${GATEWAY_TOKEN}"}`,
      '{"cf-aig-authorization":"Bearer [redacted]"}',
    ],
    [`{"api_key":"${GATEWAY_TOKEN}"}`, '{"api_key":"[redacted]"}'],
    [`key ${PROVIDER_KEY} is disabled`, "key [redacted] is disabled"],
    [`token ${ACCESS_JWT} expired`, "token [redacted] expired"],
  ])("are removed from %s", (raw, clean) => {
    expect(redactCredentials(raw)).toBe(clean);
  });

  it("leaves ordinary error text as it was", () => {
    for (const text of [
      "AiGatewayError: 2009: authentication_error: invalid x-api-key",
      "AiGatewayError: 3040: Capacity temporarily exceeded",
      "anthropic/claude-sonnet-5.5 stopped with max_tokens",
      "Error: 429 rate limit; retry after 12 seconds",
    ]) {
      expect(redactCredentials(text)).toBe(text);
    }
  });

  it("are gone before an error becomes a result, and its status is unchanged", () => {
    const rejected = backendErrorFromThrown(
      new Error(`AiGatewayError: 2009: provider rejected x-api-key: ${PROVIDER_KEY}`),
    );
    expect(rejected._tag).toBe("BackendUnauthenticated");
    expect(rejected.message).toBe(
      "Error: AiGatewayError: 2009: provider rejected x-api-key: [redacted]",
    );
    const limited = backendErrorFromThrown(`429 for Bearer ${GATEWAY_TOKEN}`);
    expect(limited._tag).toBe("BackendLimited");
    expect(limited.message).toBe("429 for Bearer [redacted]");
  });
});
