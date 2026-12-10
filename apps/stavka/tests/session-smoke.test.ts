import { BackendFailed, BackendLimited, type Script } from "@stavka/inference/service";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type ModelContext,
  playCapture,
  readJson,
  type SessionRun,
} from "./session-smoke/session";

const SONNET = "anthropic/claude-sonnet-5.5";
const OPUS = "anthropic/claude-opus-5.5";
const GROUP = "g-capture-spawn";
const OBJECTIVE = "capture-obj";
const SESSION = "/sessions/check-capture/factions/OPFOR";

const PLAN_A = {
  intent: "Fix the enemy at capture-obj from the west and build a reserve.",
  orders: [
    { action: "reinforce", position: [9000, 9000], intent: "Open a second axis far away." },
    { action: "reinforce", position: [125, 125], intent: "Land a squad on the western shore." },
    {
      action: "attack",
      group_id: "g-ghost",
      objective_id: OBJECTIVE,
      intent: "Ghost squad takes the objective.",
    },
    { action: "sweep", group_id: GROUP, intent: "Sweep ahead." },
    { action: "patrol", objective_id: OBJECTIVE, intent: "Patrol around the objective." },
    { action: "defend", group_id: GROUP, objective_id: "hill-404", intent: "Hold the hill." },
    {
      action: "move",
      group_id: `g-${"x".repeat(200)}`,
      position: [2100, 2040],
      intent: "Bring up the long column.",
    },
    {
      action: "move",
      group_id: GROUP,
      position: [2120, 2030],
      intent: "Close to 60 m west of capture-obj and wait.",
    },
    {
      action: "move",
      group_id: GROUP,
      position: [2000, 2000],
      intent: "Then fall back to the start line.",
    },
    {
      action: "reinforce",
      position: [2060, 2045],
      intent: "Raise a second squad where the first one formed.",
    },
  ],
  standing_orders: [
    {
      group_id: GROUP,
      allowed: ["hold", "fall_back"],
      anchor_objective_id: OBJECTIVE,
      leash_m: 300,
    },
    { group_id: "g-ghost", allowed: ["press"] },
  ],
  memory_note: "One squad only; the objective is enemy-held and unscouted.",
};

const PLAN_B = {
  intent: "Block capture-obj until a second squad exists.",
  orders: [
    {
      action: "patrol",
      group_id: GROUP,
      objective_id: OBJECTIVE,
      radius: 120,
      intent: "Probe around capture-obj and report.",
    },
  ],
  standing_orders: [],
};

const NOT_A_PLAN = { intent: "Charge.", orders: [{ action: "charge", group_id: GROUP }] };

const DEBRIEF = "# Debrief\n\n## What the commander believed\n\nOne squad, one objective.\n";

const models = (context: ModelContext): Script => {
  let general = 0;
  return {
    classify: () =>
      Effect.fail(new BackendFailed({ message: "no classify call may reach a model" })),
    decide: (call) => {
      if (call.request.request_id === "probe") {
        return Effect.succeed({
          text: '{"ok":true}',
          usage: { input_tokens: 20, output_tokens: 5 },
        });
      }
      if (call.request.tier === "stavka/heavy") {
        return Effect.succeed({
          text: JSON.stringify({ markdown: DEBRIEF }),
          usage: { input_tokens: 9000, output_tokens: 1200 },
        });
      }
      general += 1;
      switch (general) {
        case 1:
          return context.untilNextTick.pipe(
            Effect.as({
              text: JSON.stringify(PLAN_A),
              usage: { input_tokens: 6000, output_tokens: 800 },
            }),
          );
        case 2:
          return Effect.fail(
            new BackendLimited({
              reason: "rate_limit",
              reset_at_ms: context.now() + 4000,
              message: "429 from the provider",
            }),
          );
        case 3:
          return Effect.succeed({
            text: JSON.stringify(PLAN_B),
            usage: { input_tokens: 6000, output_tokens: 800 },
          });
        case 4:
        case 5:
          return Effect.succeed({
            text: JSON.stringify(NOT_A_PLAN),
            usage: { input_tokens: 6000, output_tokens: 500 },
          });
        default:
          return Effect.fail(new BackendFailed({ message: `unexpected general call ${general}` }));
      }
    },
  };
};

let run: SessionRun;

beforeAll(async () => {
  run = await playCapture({
    models,
    commander: { ruleIntervalMs: 5000, generalIntervalMs: 5200 },
    spawnAnswer: () => ({ status: "failed", reason: "reinforcement_limit" }),
    before: async (stack) => {
      const r = await stack.operator("PUT", "/models/tiers", {
        "stavka/sergeant": null,
        "stavka/commander": { model: SONNET, daily_spend_cap_usd: 0.05 },
        "stavka/heavy": { model: OPUS, daily_spend_cap_usd: 5 },
      });
      console.log("tiers", r.status, await r.text());
    },
    afterTick: async (tickId, stack) => {
      if (tickId !== 20) return;
      const r = await stack.operator("PUT", `${SESSION}/grant`, {
        mission_epoch: 1,
        request_budget: 20,
        expires_at_ms: stack.clock.now + 3_600_000,
      });
      console.log("grant", r.status, await r.text());
    },
    inspectAfter: [16, 20, 25, 28, 34, 39, 40],
  });
  await run.advance(1100);
  const d = await run.stack.game(
    "/api/disconnect",
    new TextEncoder().encode(
      '{"protocol_version":1,"session_id":"check-capture","faction":"OPFOR","mission_epoch":1,"reason":"mission_ended"}',
    ),
  );
  console.log("disconnect", d.status, await d.text());
  await run.advance(0);
  console.log("debrief", await (await run.stack.operator("GET", `${SESSION}/debrief`)).text());
  console.log("final", await (await run.stack.operator("GET", SESSION)).text());
}, 60_000);

afterAll(async () => {
  await run?.stack.dispose();
});

describe("trace", () => {
  it("dumps", async () => {
    console.log("start", run.startMs, new Date(run.startMs).toISOString());
    console.log("alarms", run.alarms.join(" "));
    for (const t of run.ticks)
      console.log(
        t.tick_id,
        t.at_ms,
        t.reply.commander_status.mode,
        t.reply.commander_status.decision_pending,
        t.reply.tick_rate_hint,
        t.reply.request_full_snapshot,
        JSON.stringify(t.reply.commands),
      );
    console.log("reported", JSON.stringify(run.addon.reported));
    for (const [k, d] of run.details)
      console.log("detail", k, JSON.stringify({ s: d.summary, dec: d.decisions, rec: d.receipts }));
    console.log(
      "commander binding",
      JSON.stringify(run.stack.bindings.commander.filter((c) => !c.path.includes("tick"))),
    );
    console.log("inference binding", JSON.stringify(run.stack.bindings.inference));
    console.log(
      "decide calls",
      run.stack.backend.decide.map(
        (c) => `${c.request.request_id} ${c.request.tier} ${c.model} repair=${c.repair !== undefined}`,
      ),
    );
    console.log("usage", await (await run.stack.operator("GET", "/models/usage")).text());
    expect(readJson).toBeDefined();
  });
});
