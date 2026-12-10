import { DatabaseSync } from "node:sqlite";

import type { ClassifyResult, ProbeResult, TierMapping } from "@stavka/inference-api";
import { describe, expect, it } from "vitest";

import { InferenceStore } from "../src/durable-object";
import { ENV, HAIKU, OPUS, SONNET } from "./harness";

type SqlValue = string | number | null;

const anthropicReply = (text: string) => ({
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  usage: { input_tokens: 40, output_tokens: 10 },
});

/**
 * The Durable Object over a real SQLite database and a fake alarm. While
 * `alarms.deliver` is true an alarm set by the object runs on the next
 * macrotask, as the platform's does; set it to false and no alarm ever runs.
 */
const store = (database = new DatabaseSync(":memory:")) => {
  const alarms = { deliver: true, set: 0 };
  const calls: Array<{ readonly model: string; readonly options: Record<string, unknown> }> = [];
  const object: InferenceStore = new InferenceStore(
    {
      storage: {
        sql: {
          exec: (query: string, ...bindings: ReadonlyArray<SqlValue>) => ({
            toArray: () =>
              database.prepare(query).all(...bindings) as Array<Record<string, unknown>>,
          }),
        },
        setAlarm: () => {
          alarms.set += 1;
          // An alarm already on its way is dropped too once delivery stops.
          setTimeout(() => (alarms.deliver ? object.alarm() : undefined), 0);
          return Promise.resolve();
        },
      },
    },
    {
      ...ENV,
      AI: {
        run: (
          model: string,
          _inputs: Record<string, unknown>,
          options: Record<string, unknown>,
        ) => {
          calls.push({ model, options });
          return Promise.resolve(
            anthropicReply(model === HAIKU ? '{"clear":{"probability":0.9}}' : '{"ok":true}'),
          );
        },
        runDetached: () => Promise.reject(new Error("the object builds its own")),
      },
      INFERENCE_STORE: { idFromName: () => "", get: () => ({ fetch: () => Promise.reject() }) },
    } as never,
  );
  const call = async <A>(method: string, path: string, body?: unknown): Promise<A> => {
    const response = await object.fetch(
      new Request(`https://inference.internal${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      }),
    );
    return (await response.json()) as A;
  };
  return { alarms, calls, call, database };
};

const SETTINGS = {
  "stavka/sergeant": { model: HAIKU, daily_spend_cap_usd: 1 },
  "stavka/commander": { model: SONNET, daily_spend_cap_usd: 5 },
  "stavka/heavy": { model: OPUS, daily_spend_cap_usd: 5 },
};

const classify = (requestId: string) => ({
  request_id: requestId,
  tier: "stavka/sergeant",
  state: { facts: ["the sky is clear"] },
  questions: { clear: { type: "noul", text: "Is the sky clear?" } },
  // Half of it, 500 ms, is how long the call may wait for the alarm.
  deadline_ms: 1000,
});

describe("InferenceStore: Anthropic calls and the alarm", () => {
  it("starts every Anthropic call from the alarm and gives the binding its own options only", async () => {
    const s = store();
    const probe = await s.call<ProbeResult>("POST", "/v1/probe", {
      operation: "decide",
      model: SONNET,
    });
    expect(probe).toMatchObject({ status: "ok", model: SONNET });
    expect(s.alarms.set).toBe(1);
    expect(s.calls).toHaveLength(1);
    expect(Object.keys(s.calls[0]?.options ?? {}).sort()).toEqual(["gateway", "signal"]);
  });

  it("fails a call the alarm never starts as failed/not_started, counts it, and recovers", async () => {
    const s = store();
    const saved = await s.call<TierMapping>("PUT", "/v1/tiers", SETTINGS);
    expect(saved.detached_calls).toEqual({ not_started: 0, last_not_started_at_ms: null });
    const sent = s.calls.length;

    s.alarms.deliver = false;
    const started = Date.now();
    const stranded = await s.call<ClassifyResult>("POST", "/v1/classify", classify("c-1"));
    const waited = Date.now() - started;
    expect(stranded).toMatchObject({ status: "failed", failure: "not_started" });
    expect((stranded as { message: string }).message).toContain(
      "the call was not started within 500 ms",
    );
    // Before the 1000 ms deadline, which would have read as a plain timeout.
    expect(waited).toBeGreaterThanOrEqual(450);
    expect(waited).toBeLessThan(950);
    // The alarm was set again while the call waited, and nothing was sent.
    expect(s.alarms.set).toBeGreaterThanOrEqual(5);
    expect(s.calls).toHaveLength(sent);

    const after = await s.call<TierMapping>("GET", "/v1/tiers");
    expect(after.detached_calls).toMatchObject({ not_started: 1 });
    expect(after.detached_calls?.last_not_started_at_ms).toEqual(expect.any(Number));
    // A call that was never sent says nothing about the provider.
    expect(after.credentials.providers).toMatchObject([{ provider: "anthropic", outcome: "ok" }]);

    s.alarms.deliver = true;
    const next = await s.call<ClassifyResult>("POST", "/v1/classify", classify("c-2"));
    expect(next).toMatchObject({ status: "ok", model: HAIKU });
  });

  it("opens storage that already holds a mapping and usage, and keeps both", async () => {
    const first = store();
    await first.call("PUT", "/v1/tiers", SETTINGS);
    await first.call("POST", "/v1/classify", classify("c-1"));
    // The storage as a deployment before this change left it.
    first.database.exec("DROP TABLE provider_observation");
    first.database.exec("DROP TABLE service_counter");

    const reopened = store(first.database);
    const mapping = await reopened.call<TierMapping>("GET", "/v1/tiers");
    expect(mapping.tiers["stavka/sergeant"]).toMatchObject({
      model: HAIKU,
      daily_spend_cap_usd: 1,
      last_probe: { status: "ok" },
    });
    expect(mapping.credentials).toEqual({ anthropic_key_present: false, providers: [] });
    expect(mapping.detached_calls).toEqual({ not_started: 0, last_not_started_at_ms: null });
    const usage = await reopened.call<{ rows: Array<{ tier: string; calls: number }> }>(
      "GET",
      "/v1/usage",
    );
    expect(usage.rows).toMatchObject([{ tier: "stavka/sergeant", calls: 1 }]);
  });
});
