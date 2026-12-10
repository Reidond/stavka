import type { Debrief, SessionDetail, SessionList, SessionSummary } from "@stavka/commander-api";
import type { TierMapping, UsageReport } from "@stavka/inference-api";
import { BackendFailed, BackendLimited, type Script } from "@stavka/inference/service";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OWNER } from "./harness";
import { type ModelContext, playCapture, readJson, type SessionRun } from "./session-smoke/session";
import type { BindingCall } from "./session-smoke/stack";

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

const DISCONNECT =
  '{"protocol_version":1,"session_id":"check-capture","faction":"OPFOR","mission_epoch":1,"reason":"mission_ended"}';

const decideCalls = (calls: ReadonlyArray<BindingCall>): number =>
  calls.filter((call) => call.path === "/v1/decide").length;

let run: SessionRun;
let tiers: TierMapping;
let granted: SessionSummary;
/** What the operator API and the bindings showed a minute after the spend cap was reached. */
let capped: { readonly summary: SessionSummary; readonly decides: number; readonly before: number };
let disconnect: { readonly accepted: boolean };

beforeAll(async () => {
  run = await playCapture({
    models,
    // The capture lasts 57 seconds. The defaults (rules every 30 s, the
    // general every 45 s) would give it one cycle of each.
    commander: { ruleIntervalMs: 5000, generalIntervalMs: 5200 },
    spawnAnswer: () => ({ status: "failed", reason: "reinforcement_limit" }),
    before: async (stack) => {
      // The deployment today: Anthropic tiers mapped, the sergeant tier not.
      tiers = await readJson<TierMapping>(
        await stack.operator("PUT", "/models/tiers", {
          "stavka/sergeant": null,
          "stavka/commander": { model: SONNET, daily_spend_cap_usd: 0.05 },
          "stavka/heavy": { model: OPUS, daily_spend_cap_usd: 5 },
        }),
        "tier mapping",
      );
    },
    afterTick: async (tickId, stack) => {
      if (tickId !== 20) return;
      granted = await readJson<SessionSummary>(
        await stack.operator("PUT", `${SESSION}/grant`, {
          mission_epoch: 1,
          request_budget: 20,
          expires_at_ms: stack.clock.now + 3_600_000,
        }),
        "grant",
      );
    },
    inspectAfter: [16, 20, 25, 28, 34, 39, 40],
  });
  const before = decideCalls(run.stack.bindings.inference);
  await run.advance(60_000);
  capped = {
    summary: (await readJson<SessionDetail>(await run.stack.operator("GET", SESSION), "session"))
      .summary,
    decides: decideCalls(run.stack.bindings.inference),
    before,
  };
  // The capture ends with the last tick; `StavkaRuntime.Stop` would send this.
  disconnect = await readJson(
    await run.stack.game("/api/disconnect", new TextEncoder().encode(DISCONNECT)),
    "disconnect",
  );
  await run.advance(0);
}, 60_000);

afterAll(async () => {
  await run?.stack.dispose();
});

const tick = (tickId: number) => {
  const found = run.ticks.find((exchange) => exchange.tick_id === tickId);
  if (found === undefined) throw new Error(`no tick ${tickId}`);
  return found.reply;
};

const detail = (tickId: number): SessionDetail => {
  const found = run.details.get(tickId);
  if (found === undefined) throw new Error(`no session detail after tick ${tickId}`);
  return found;
};

const decision = (from: SessionDetail, id: string) => {
  const found = from.decisions.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no decision ${id}`);
  return found;
};

const modes = (from: number, to: number): ReadonlyArray<string> =>
  run.ticks
    .filter((exchange) => exchange.tick_id >= from && exchange.tick_id <= to)
    .map((exchange) => exchange.reply.commander_status.mode);

const commandsOf = (tickId: number) => tick(tickId).commands;

describe("one captured session through the app, the Commander and inference", () => {
  it("plays every captured body in order and answers each one", () => {
    expect(run.connect.accepted).toBe(true);
    expect(run.map.accepted).toBe(true);
    expect(run.ticks.map((exchange) => exchange.tick_id)).toEqual(
      Array.from({ length: 41 }, (_, index) => index),
    );
    for (const exchange of run.ticks) expect(exchange.reply.tick_id).toBe(exchange.tick_id);
    const game = run.stack.bindings.commander.filter((call) => call.path.startsWith("/v1/game/"));
    expect(game.map((call) => call.path)).toEqual([
      "/v1/game/connect",
      "/v1/game/map",
      ...Array.from({ length: 41 }, () => "/v1/game/tick"),
      "/v1/game/disconnect",
    ]);
    expect(game.every((call) => call.status === 200)).toBe(true);
  });

  describe("1. rule mode", () => {
    it("stays in rule mode until the owner grants AI and calls no model", () => {
      expect(modes(0, 20)).toEqual(Array.from({ length: 21 }, () => "rule"));
      expect(detail(16).summary).toMatchObject({ mode: "rule", connected: true, grant: null });
      expect(detail(20).decisions.map((entry) => entry.actor)).toEqual(["rule"]);
      // Only the two probes of the tier mapping reached a model before the grant.
      const first = run.stack.backend.decide.findIndex(
        (call) => call.request.request_id !== "probe",
      );
      expect(first).toBe(2);
      expect(run.stack.backend.decide[first]?.request.request_id).toMatch(/:g1$/);
    });

    it("orders nothing while the faction has no objective, then attacks the one that appears", () => {
      // The captured world has no objective before tick 17.
      expect(detail(16).decisions).toEqual([]);
      for (let id = 0; id <= 17; id += 1) expect(commandsOf(id)).toEqual([]);
      expect(commandsOf(18)).toEqual([
        {
          command_id: "c1-1",
          type: "attack_group",
          params: { group_id: GROUP, destination: [2179, 47.831, 2047] },
        },
      ]);
      expect(commandsOf(19)).toEqual([]);
      expect(commandsOf(20)).toEqual([]);
    });

    it("shows the rule decision, its intent and the receipt's effect to the operator", () => {
      expect(run.addon.reported[0]).toEqual({
        command_id: "c1-1",
        status: "accepted",
        tick_id: 19,
      });
      const rule = decision(detail(20), "d1-1");
      expect(rule).toMatchObject({
        actor: "rule",
        trigger: "alarm",
        status: "applied",
        model: null,
        inference_status: null,
      });
      expect(rule.orders).toEqual([
        {
          command_id: "c1-1",
          type: "attack_group",
          group_id: GROUP,
          intent: "Take capture-obj with g-capture-spawn.",
          outcome: "accepted",
          reason: null,
        },
      ]);
      expect(detail(20).receipts).toEqual([
        expect.objectContaining({
          command_id: "c1-1",
          status: "accepted",
          reason: null,
          decision_id: "d1-1",
          sent_tick_id: 18,
        }),
      ]);
      // An accepted command is not sent again.
      expect(run.addon.delivered.get("c1-1")?.ticks).toEqual([18]);
    });
  });

  describe("2. the owner grants AI", () => {
    it("switches the session to llm for the operator and for the addon", () => {
      expect(granted).toMatchObject({
        mode: "llm",
        grant: { mission_epoch: 1, request_budget: 20, requests_used: 0, granted_by: OWNER },
      });
      expect(modes(21, 25)).toEqual(["llm", "llm", "llm", "llm", "llm"]);
    });

    it("answers the tick that arrives while the general is still deciding", () => {
      expect(tick(20).commander_status.decision_pending).toBe(false);
      expect(tick(21).commander_status).toMatchObject({ mode: "llm", decision_pending: true });
      expect(commandsOf(21)).toEqual([]);
      expect(tick(22).commander_status.decision_pending).toBe(false);
    });

    it("turns the general's valid orders into commands on the next tick", () => {
      expect(commandsOf(22)).toEqual([
        {
          command_id: "c1-2",
          type: "move_group",
          params: { group_id: GROUP, destination: [2120, expect.any(Number), 2030] },
        },
        {
          command_id: "c1-3",
          type: "spawn_group",
          params: { template: "infantry_squad", position: [2060, 0, 2045] },
        },
      ]);
      const call = run.stack.backend.decide[2];
      expect(call?.request.tier).toBe("stavka/commander");
      expect(call?.model).toBe(SONNET);
    });

    it("logs the decision with the model, the usage and an intent on every order", () => {
      const general = decision(detail(25), "d1-2");
      expect(general).toMatchObject({
        actor: "general",
        status: "applied",
        intent: PLAN_A.intent,
        model: SONNET,
        inference_status: "ok",
        input_tokens: 6000,
        output_tokens: 800,
      });
      expect(general.orders).toHaveLength(PLAN_A.orders.length);
      expect(
        general.orders
          .map((order) => order.intent)
          .slice()
          .sort(),
      ).toEqual(
        PLAN_A.orders
          .map((order) => order.intent)
          .slice()
          .sort(),
      );
      expect(detail(25).summary.grant?.requests_used).toBe(1);
    });

    it("rejects every bad order in the planner, with the reason, and sends none of them", () => {
      const general = decision(detail(25), "d1-2");
      const outcome = (intent: string) => {
        const order = general.orders.find((entry) => entry.intent === intent);
        return [order?.outcome, order?.reason];
      };
      // Out of bounds, in water, a group that does not exist, the wrong shape
      // (no target, no group, an unknown objective, an id over the limit) and
      // a second order for one group.
      expect(outcome("Open a second axis far away.")).toEqual(["rejected", "position_outside_map"]);
      expect(outcome("Land a squad on the western shore.")).toEqual([
        "rejected",
        "position_not_traversable",
      ]);
      expect(outcome("Ghost squad takes the objective.")).toEqual(["rejected", "unknown_group"]);
      expect(outcome("Sweep ahead.")).toEqual(["rejected", "missing_target"]);
      expect(outcome("Patrol around the objective.")).toEqual(["rejected", "missing_group"]);
      expect(outcome("Hold the hill.")).toEqual(["rejected", "unknown_objective"]);
      expect(outcome("Bring up the long column.")).toEqual(["rejected", "invalid_command"]);
      expect(outcome("Then fall back to the start line.")).toEqual([
        "rejected",
        "duplicate_group_order",
      ]);
      expect(general.orders.filter((order) => order.outcome === "rejected")).toHaveLength(8);

      // Nothing the addon received in the whole session came from a rejected order.
      expect([...run.addon.delivered.keys()]).toEqual(["c1-1", "c1-2", "c1-3", "c1-4", "c1-5"]);
      const sent = JSON.stringify(run.commands);
      for (const never of ["g-ghost", "9000", "hill-404", "xxxx", "[125,", "[2000,"]) {
        expect(sent).not.toContain(never);
      }
      expect(
        detail(25)
          .receipts.map((receipt) => receipt.command_id)
          .slice()
          .sort(),
      ).toEqual(["c1-1", "c1-2", "c1-3"]);
    });

    it("follows the receipts: superseded, refused by the game, accepted", () => {
      expect(run.addon.reported.filter((receipt) => receipt.tick_id === 23)).toEqual([
        { command_id: "c1-1", status: "failed", reason: "superseded", tick_id: 23 },
        { command_id: "c1-2", status: "accepted", tick_id: 23 },
        { command_id: "c1-3", status: "failed", reason: "reinforcement_limit", tick_id: 23 },
      ]);
      const after = detail(25);
      expect(decision(after, "d1-1").orders[0]).toMatchObject({
        outcome: "failed",
        reason: "superseded",
      });
      const orders = decision(after, "d1-2").orders;
      expect(orders.find((order) => order.command_id === "c1-2")).toMatchObject({
        outcome: "accepted",
        reason: null,
      });
      expect(orders.find((order) => order.command_id === "c1-3")).toMatchObject({
        outcome: "failed",
        reason: "reinforcement_limit",
      });
      // A command the game answered, even with a refusal, is not sent again.
      expect(run.addon.delivered.get("c1-3")?.ticks).toEqual([22]);
    });
  });

  describe("3. the sergeant tier has no saved model", () => {
    it("is mapped as the deployment is today", () => {
      expect(tiers.tiers["stavka/sergeant"]).toBeNull();
      expect(tiers.tiers["stavka/commander"]?.last_probe?.status).toBe("ok");
      expect(tiers.tiers["stavka/heavy"]?.last_probe?.status).toBe("ok");
    });

    it("sends no triage call for an event that leaves no group in contact", () => {
      // The group's destruction at tick 37 is the one event after the grant,
      // and it leaves the faction without a group: there is nobody a sergeant
      // could decide for, so inference is not asked (PRODUCT.md section 5.3,
      // decision of 2026-12-10). Before that decision this was one classify
      // call, refused for the unmapped tier and logged as a failed decision.
      // A failing sergeant tier with groups in contact is covered by the
      // Commander's own sergeant-suspension tests.
      const classify = run.stack.bindings.inference.filter((call) => call.path === "/v1/classify");
      expect(classify).toEqual([]);
      expect(run.stack.backend.classify).toEqual([]);
      expect(detail(39).decisions.filter((entry) => entry.actor === "sergeant")).toEqual([]);
      expect(detail(39).summary.sergeants_suspended ?? null).toBeNull();
    });

    it("keeps the session playing in llm mode", () => {
      expect(modes(37, 39)).toEqual(["llm", "llm", "llm"]);
      expect(detail(39).summary).toMatchObject({ mode: "llm", connected: true });
      for (const id of [38, 39]) expect(tick(id).tick_id).toBe(id);
    });

    it("charges the grant's request budget for the general's calls only", () => {
      // Four general calls; no triage call was made, so none is charged.
      expect(detail(34).summary.grant?.requests_used).toBe(3);
      expect(detail(39).summary.grant?.requests_used).toBe(4);
    });
  });

  describe("4. limits", () => {
    it("falls to degraded on a limited answer and the rule commander leaves the squad on its order", () => {
      expect(modes(25, 29)).toEqual(["llm", "degraded", "degraded", "degraded", "degraded"]);
      // The squad is carrying out the general's move, accepted three ticks
      // earlier. The rule commander takes the cycle and keeps it there: a new
      // order would make the game fail the move as superseded (PRODUCT.md
      // section 5.3, "Orders are stable"). Before that rule this was an
      // attack order, c1-4, in the reply to tick 26.
      for (const id of [26, 27, 28, 29]) expect(commandsOf(id)).toEqual([]);
      const after = detail(28);
      expect(after.summary.mode).toBe("degraded");
      expect(decision(after, "d1-3")).toMatchObject({
        actor: "general",
        status: "failed",
        inference_status: "limited",
        orders: [],
      });
      expect(after.decisions.map((entry) => entry.id)).not.toContain("d1-4");
      expect(
        decision(after, "d1-2").orders.find((order) => order.command_id === "c1-2"),
      ).toMatchObject({ outcome: "accepted", reason: null });
    });

    it("returns to llm at the reported reset and the next decision is applied", () => {
      // The provider reported a reset four seconds after the refusal.
      expect(modes(29, 34)).toEqual(["degraded", "llm", "llm", "llm", "llm", "llm"]);
      expect(commandsOf(31)).toEqual([
        {
          command_id: "c1-4",
          type: "patrol_group",
          params: { group_id: GROUP, position: [2179, 47.831, 2047], radius: 120 },
        },
      ]);
      const after = detail(34);
      expect(after.summary.mode).toBe("llm");
      expect(decision(after, "d1-4")).toMatchObject({
        actor: "general",
        status: "applied",
        intent: PLAN_B.intent,
        inference_status: "ok",
      });
      expect(decision(after, "d1-4").orders[0]).toMatchObject({
        command_id: "c1-4",
        intent: "Probe around capture-obj and report.",
        outcome: "completed",
      });
    });

    it("stays in llm on an invalid answer and plays that cycle on rules", () => {
      // The model answered off the schema twice: the first try and the one repair.
      const tries = run.stack.backend.decide.filter((call) =>
        call.request.request_id.endsWith(":g4"),
      );
      expect(tries.map((call) => call.repair !== undefined)).toEqual([false, true]);
      expect(modes(35, 36)).toEqual(["llm", "llm"]);
      expect(commandsOf(35)).toEqual([
        {
          command_id: "c1-5",
          type: "attack_group",
          params: { group_id: GROUP, destination: [2179, 47.831, 2047] },
        },
      ]);
      const after = detail(39);
      expect(decision(after, "d1-5")).toMatchObject({
        actor: "general",
        status: "failed",
        inference_status: "invalid",
      });
      // The patrol is finished, so the squad is free and the rules order it.
      expect(decision(after, "d1-6")).toMatchObject({ actor: "rule", trigger: "fallback:d1-5" });
    });

    it("falls to degraded when the tier's daily spend cap is reached, without a model call", () => {
      expect(tick(39).commander_status.mode).toBe("llm");
      expect(tick(40).commander_status.mode).toBe("degraded");
      const after = detail(40);
      expect(after.summary.mode).toBe("degraded");
      expect(decision(after, "d1-7")).toMatchObject({
        actor: "general",
        status: "failed",
        inference_status: "limited",
        model: null,
      });
      // Probes, four general calls (one repaired) and the debrief; no fifth general call.
      expect(
        run.stack.backend.decide.map((call) => call.request.request_id.split(":").at(-1)),
      ).toEqual(["probe", "probe", "g1", "g2", "g3", "g4", "g4", expect.stringMatching(/^h/)]);
    });

    it("stays degraded until the cap resets, and asks inference nothing meanwhile", () => {
      // The cap resets at the next UTC midnight; a minute later nothing has changed.
      expect(capped.summary.mode).toBe("degraded");
      expect(capped.decides).toBe(capped.before);
    });
  });

  describe("5. disconnect", () => {
    it("accepts the disconnect and marks the mission ended", async () => {
      expect(disconnect.accepted).toBe(true);
      const final = await readJson<SessionDetail>(
        await run.stack.operator("GET", SESSION),
        "session",
      );
      expect(final.summary).toMatchObject({ connected: false, mission_ended: true });
    });

    it("asks stavka/heavy for the debrief, once", () => {
      const heavy = run.stack.backend.decide.filter(
        (call) => call.request.tier === "stavka/heavy" && call.request.request_id !== "probe",
      );
      expect(heavy).toHaveLength(1);
      expect(heavy[0]?.model).toBe(OPUS);
      // It is written from the log: the decisions and what the commander noted.
      const input = JSON.stringify(heavy[0]?.request.input);
      expect(input).toContain(PLAN_A.intent);
      expect(input).toContain("reinforcement_limit");
    });

    it("serves the debrief through the operator API", async () => {
      const debrief = await readJson<Debrief>(
        await run.stack.operator("GET", `${SESSION}/debrief`),
        "debrief",
      );
      expect(debrief).toMatchObject({ status: "ready", markdown: DEBRIEF, model: OPUS });
      const exported = await run.stack.operator("GET", `${SESSION}/debrief/export`);
      expect(exported.status).toBe(200);
      expect(await exported.text()).toContain("## What the commander believed");
    });
  });

  describe("6. the log and the usage after the run", () => {
    it("lists the session with its final state", async () => {
      const list = await readJson<SessionList>(
        await run.stack.operator("GET", "/sessions"),
        "sessions",
      );
      expect(list.sessions).toHaveLength(1);
      expect(list.sessions[0]).toMatchObject({
        session_id: "check-capture",
        faction: "OPFOR",
        mission_epoch: 1,
        map_name: "Arland",
        mode: "degraded",
        connected: false,
        mission_ended: true,
        last_tick_id: 40,
        group_count: 0,
      });
      // Four general calls that reached a model, and the debrief. The fifth
      // general call was refused at the spend cap before any provider call,
      // so its charge was returned (PRODUCT.md section 5.3, decision of
      // 2026-12-10). Before that decision this was 6.
      expect(list.sessions[0]?.grant?.requests_used).toBe(5);
    });

    it("keeps every decision, newest first, with who made it and how it ended", async () => {
      const final = await readJson<SessionDetail>(
        await run.stack.operator("GET", SESSION),
        "session",
      );
      expect(
        final.decisions.map((entry) => [
          entry.id,
          entry.actor,
          entry.status,
          entry.inference_status,
          entry.orders.filter((order) => order.outcome !== "rejected").length,
        ]),
      ).toEqual([
        ["d1-7", "general", "failed", "limited", 0],
        ["d1-6", "rule", "applied", null, 1],
        ["d1-5", "general", "failed", "invalid", 0],
        ["d1-4", "general", "applied", "ok", 1],
        ["d1-3", "general", "failed", "limited", 0],
        ["d1-2", "general", "applied", "ok", 2],
        ["d1-1", "rule", "applied", null, 1],
      ]);
      for (const entry of final.decisions) {
        for (const order of entry.orders) expect(order.intent).not.toBe("");
      }
    });

    it("keeps one receipt per command sent, in its last reported state", async () => {
      const final = await readJson<SessionDetail>(
        await run.stack.operator("GET", SESSION),
        "session",
      );
      const receipts = final.receipts
        .map((receipt) => [
          receipt.command_id,
          receipt.type,
          receipt.decision_id,
          receipt.sent_tick_id,
          receipt.status,
          receipt.reason,
        ])
        .slice()
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      expect(receipts).toEqual([
        ["c1-1", "attack_group", "d1-1", 18, "failed", "superseded"],
        ["c1-2", "move_group", "d1-2", 22, "failed", "superseded"],
        ["c1-3", "spawn_group", "d1-2", 22, "failed", "reinforcement_limit"],
        ["c1-4", "patrol_group", "d1-4", 31, "completed", null],
        // The group was destroyed at tick 37 with this order open.
        ["c1-5", "attack_group", "d1-6", 35, "failed", "despawned"],
      ]);
      // Every receipt the addon reported named a command the Commander had sent.
      for (const receipt of run.addon.reported) {
        expect(run.addon.delivered.has(receipt.command_id)).toBe(true);
      }
      // No command was sent twice: each was answered before the resend delay.
      for (const delivery of run.addon.delivered.values()) expect(delivery.ticks).toHaveLength(1);
      for (const receipt of final.receipts) expect(receipt.order?.attempts).toBe(1);
      expect(final.receipts.find((receipt) => receipt.command_id === "c1-2")?.order).toMatchObject({
        intent: "Close to 60 m west of capture-obj and wait.",
        group_id: GROUP,
        state: "failed",
        answer: { status: "failed", reason: "superseded" },
      });
    });

    it("keeps the captured receipts for commands it did not send apart from its own", async () => {
      // The capture was recorded against a scripted endpoint; its receipts
      // name that script's command ids.
      const final = await readJson<SessionDetail>(
        await run.stack.operator("GET", SESSION),
        "session",
      );
      const foreign = new Set((final.unmatched_receipts ?? []).map((entry) => entry.command_id));
      expect([...foreign].slice().sort()).toEqual([
        "capture-attack",
        "capture-bad-template",
        "capture-defend",
        "capture-despawn",
        "capture-move",
        "capture-objective",
        "capture-patrol",
        "capture-spawn",
        "capture-unknown-group",
      ]);
      expect(final.receipts.some((receipt) => foreign.has(receipt.command_id))).toBe(false);
    });

    it("reports usage per tier and model for the calls that ran, and nothing for the others", async () => {
      const usage = await readJson<UsageReport>(
        await run.stack.operator("GET", "/models/usage"),
        "usage",
      );
      const day = new Date(run.startMs).toISOString().slice(0, 10);
      expect(usage.rows).toHaveLength(2);
      // Three answered general calls and the rate-limited one; the repair's
      // tokens are counted with its call. 24 000 in at 2 USD and 2 600 out at
      // 10 USD per million.
      expect(usage.rows.find((row) => row.tier === "stavka/commander")).toEqual({
        day,
        tier: "stavka/commander",
        model: SONNET,
        calls: 4,
        input_tokens: 24_000,
        output_tokens: 2600,
        spend_usd: expect.closeTo(0.074, 6),
      });
      // 9 000 in at 4 USD and 1 200 out at 20 USD per million.
      expect(usage.rows.find((row) => row.tier === "stavka/heavy")).toEqual({
        day,
        tier: "stavka/heavy",
        model: OPUS,
        calls: 1,
        input_tokens: 9000,
        output_tokens: 1200,
        spend_usd: expect.closeTo(0.06, 6),
      });
      // The sergeant tier, the probes and the call the spend cap refused cost nothing.
      expect(usage.rows.some((row) => row.tier === "stavka/sergeant")).toBe(false);
    });
  });
});
