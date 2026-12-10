import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeWebHandler } from "../src/http";
import { backendErrorFromThrown } from "../src/workers-ai-backend";
import { classifyOk, decideText, harness, JEV, SETTINGS } from "./harness";

const put = (body: unknown): Request =>
  new Request("https://inference.internal/v1/tiers", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

describe("PUT /v1/tiers over HTTP", () => {
  it("names the failing model and why in the 409 message, for a caller that shows only that", async () => {
    const h = harness({
      classify: () =>
        Effect.fail(
          backendErrorFromThrown(
            new Error("AiGatewayError: 7003: Typesafe is not available in your region"),
          ),
        ),
      decide: () => Effect.succeed(decideText('{"ok":true}')),
    });
    const { handler, dispose } = makeWebHandler(h.layer);
    const response = await handler(put(SETTINGS));
    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      code: string;
      message: string;
      probes: Array<Record<string, unknown>>;
    };
    expect(body.code).toBe("PROBE_REJECTED");
    expect(body.message).toContain("nothing was saved");
    expect(body.message).toContain(`${JEV}: failed, The provider does not serve this region`);
    expect(body.probes).toMatchObject([
      { model: JEV, status: "failed", failure: "region_refused" },
    ]);
    await dispose();
  });

  it("saves a lower cap and an unmapped tier with HTTP 200 while every model call fails", async () => {
    let down = false;
    const failed = Effect.fail(backendErrorFromThrown(new Error("AiGatewayError: 2002: failed")));
    const h = harness({
      classify: (call) => (down ? failed : Effect.succeed(classifyOk(call))),
      decide: () => (down ? failed : Effect.succeed(decideText('{"ok":true}'))),
    });
    const { handler, dispose } = makeWebHandler(h.layer);
    expect((await handler(put(SETTINGS))).status).toBe(200);
    down = true;
    const response = await handler(
      put({
        ...SETTINGS,
        "stavka/commander": { ...SETTINGS["stavka/commander"], daily_spend_cap_usd: 0.25 },
        "stavka/heavy": null,
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      tiers: {
        "stavka/commander": { daily_spend_cap_usd: 0.25, last_probe: { status: "ok" } },
        "stavka/heavy": null,
      },
    });
    await dispose();
  });
});
