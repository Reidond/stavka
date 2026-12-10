import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { decodeMapRequest, type TickResponse } from "@stavka/protocol";
import { Effect } from "effect";
import { beforeAll, describe, expect, it } from "vitest";

import {
  captureFixtures,
  type CaptureRun,
  captureScenarios,
  capturesRoot,
  loadCapture,
  replayCapture,
} from "../eval/captures";
import { captureCases, replayCaptureCase } from "../eval/replay";
import { emptyWorld } from "../src/session/model";
import { checkPosition, indexMap } from "../src/session/world";

/**
 * The 43 bodies the shipped addon posted on game 1.9.0.47, through the real
 * `HttpApiBuilder` handlers in `rule` mode. `replayCapture` holds the checks:
 * a violation is a reply the addon would not accept or a state that is not the
 * engine's. The addon stops on a 4xx, so every status must be 200.
 */
const directory = resolve(capturesRoot, "arma-1.9.0.47");
const tickReplies = (run: CaptureRun): ReadonlyArray<TickResponse> =>
  run.exchanges
    .filter((exchange) => exchange.path === "/api/tick")
    .map((exchange) => exchange.reply as TickResponse);

/** Every receipt in the capture answers a command of the script that recorded it. */
const CAPTURED_RECEIPTS = 13;

describe("the 1.9.0.47 engine capture under the release defaults", () => {
  let run: CaptureRun;
  beforeAll(async () => {
    run = await replayCapture({ directory });
  });

  it("answers every body with a 200 the addon accepts", () => {
    expect(run.violations).toEqual([]);
    expect(run.exchanges.map((exchange) => exchange.status)).toEqual(
      Array.from({ length: 43 }, () => 200),
    );
    expect(run.exchanges.map((exchange) => exchange.path)).toEqual([
      "/api/connect",
      "/api/map",
      ...Array.from({ length: 41 }, () => "/api/tick"),
    ]);
    expect(run.inferenceRequests).toBe(0);
  });

  it("asks for a full snapshot at connect and never again while deltas continue", () => {
    expect(run.exchanges[0]!.reply).toMatchObject({ accepted: true, request_full_snapshot: true });
    const replies = tickReplies(run);
    expect(replies.map((reply) => reply.tick_id)).toEqual(replies.map((_, tick) => tick));
    expect(replies.some((reply) => reply.request_full_snapshot)).toBe(false);
  });

  it("keeps one objective although every later delta upserts it again", () => {
    expect(run.detail?.objectives).toEqual([
      {
        id: "capture-obj",
        name: "capture-obj",
        position: [2179, 47.831, 2047],
        status: "enemy",
        capture_progress: 0,
      },
    ]);
    // The group was despawned at tick 37; the objective outlives it.
    expect(run.detail?.groups).toEqual([]);
    expect(run.detail?.resources).toMatchObject({ manpower: 42, max_active_units: 12 });
    expect(run.detail?.summary).toMatchObject({
      mode: "rule",
      connected: true,
      last_tick_id: 40,
      mission_id: "check-arland",
      map_name: "Arland",
    });
  });

  it("does not take the idle tick rate for contact when a group merely holds an attack order", () => {
    // Ticks 33 to 36 report the group as `engaged` with no known enemy.
    expect(new Set(tickReplies(run).map((reply) => reply.tick_rate_hint))).toEqual(new Set([2000]));
  });

  it("runs the first rule cycle on the first full snapshot and the next one 45 s later", () => {
    // Connect arrives 9.093 s into the capture and tick 0, a full snapshot, at 11.380 s.
    expect(run.alarmsAt).toEqual([11_380 + 250, 11_380 + 250 + 45_000]);
  });

  it("refuses ground the engine left out of its terrain grid", () => {
    const { briefing } = Effect.runSync(decodeMapRequest(loadCapture(directory)[1]!.bytes));
    const map = indexMap(briefing);
    // Arland's grid is 16 by 16 cells of 250 m, sent without its last row.
    expect(briefing.terrain_grid).toHaveLength(240);
    expect(checkPosition(map, [2179, 47.831, 2047], emptyWorld)).toBeNull();
    expect(checkPosition(map, [2125, 0, 3875], emptyWorld)).toBe("position_not_traversable");
    expect(checkPosition(map, [125, 0, 125], emptyWorld)).toBe("position_not_traversable");
    expect(checkPosition(map, [2125, 0, 4125], emptyWorld)).toBe("position_outside_map");
  });

  it("matches no captured receipt to a command, having sent none", () => {
    expect(run.sent.size).toBe(0);
    expect(run.foreignReceipts).toHaveLength(CAPTURED_RECEIPTS);
    expect(run.detail?.receipts).toEqual([]);
    expect(run.detail?.decisions).toEqual([]);
  });

  it("keeps all 13 captured receipts for the operator, newest first", () => {
    const kept = run.detail?.unmatched_receipts ?? [];
    expect(kept).toHaveLength(CAPTURED_RECEIPTS);
    expect(
      kept.map(({ tick_id, command_id, status }) => ({ tick_id, command_id, status })),
    ).toEqual([...run.foreignReceipts].reverse());
    expect(kept.every((receipt) => receipt.mission_epoch === 1)).toBe(true);
    // The Commander's clock in a replay is the game's own timestamps.
    const times = kept.map((receipt) => receipt.received_at_ms);
    expect(times).toEqual([...times].sort((left, right) => right - left));
    // Reasons are the addon's own: the spawned group's id, or why an order ended.
    expect(kept.at(-1)).toMatchObject({
      command_id: "capture-spawn",
      status: "accepted",
      reason: "g-capture-spawn",
    });
    expect(
      kept
        .filter((receipt) => receipt.status === "failed")
        .map((receipt) => receipt.reason)
        .sort(),
    ).toEqual([
      "despawned",
      "group_not_controllable",
      "superseded",
      "superseded",
      "template_or_faction_not_allowed",
    ]);
  });
});

describe("the same capture with the rule commander deciding every 5 s", () => {
  let run: CaptureRun;
  beforeAll(async () => {
    run = await replayCapture({ directory, settings: { ruleIntervalMs: 5_000 } });
  });

  it("answers every body with a 200 the addon accepts", () => {
    expect(run.violations).toEqual([]);
    expect(run.exchanges.every((exchange) => exchange.status === 200)).toBe(true);
    expect(run.inferenceRequests).toBe(0);
  });

  it("orders the captured group against the captured objective, once", () => {
    expect([...run.sent.keys()]).toEqual(["c1-1"]);
    const order = run.sent.get("c1-1")!;
    expect(order.command).toEqual({
      command_id: "c1-1",
      type: "attack_group",
      params: { group_id: "g-capture-spawn", destination: [2179, 47.831, 2047] },
    });
    // The objective first appears at tick 17; the order rides the next reply after a rule cycle.
    expect(order.ticks[0]).toBeGreaterThan(17);
    expect(order.ticks[0]).toBeLessThanOrEqual(22);
    // The repeated objective upsert never makes the rules issue the order again.
    expect(run.detail?.decisions).toHaveLength(1);
    expect(run.detail?.decisions[0]).toMatchObject({ actor: "rule", status: "applied" });
  });

  it("resends the unanswered order after 15 s and closes it when its group is despawned", () => {
    const order = run.sent.get("c1-1")!;
    expect(order.ticks).toHaveLength(2);
    expect(order.at_ms[1]! - order.at_ms[0]!).toBeGreaterThanOrEqual(15_000);
    // Tick 37 reports the group gone: the order is closed there, not sent a third time.
    expect(run.detail?.receipts).toMatchObject([
      { command_id: "c1-1", status: "failed", reason: "group_gone", sent_tick_id: order.ticks[1] },
    ]);
  });

  it("gives no captured receipt to its own command", () => {
    expect(run.foreignReceipts).toHaveLength(CAPTURED_RECEIPTS);
    expect(run.foreignReceipts.map((receipt) => receipt.command_id)).not.toContain("c1-1");
    // Its own unanswered order is a command, not an unmatched receipt.
    const kept = run.detail?.unmatched_receipts ?? [];
    expect(kept).toHaveLength(CAPTURED_RECEIPTS);
    expect(kept.map((receipt) => receipt.command_id)).not.toContain("c1-1");
    expect(run.detail?.receipts[0]?.order).toMatchObject({
      state: "expired",
      attempts: 2,
      answer: null,
      group_id: "g-capture-spawn",
      command: { command_id: "c1-1", type: "attack_group" },
    });
  });
});

describe("the Conflict capture with the rule commander deciding every 5 s", () => {
  const conflict = resolve(capturesRoot, "arma-1.9.0.47-conflict");
  let run: CaptureRun;
  beforeAll(async () => {
    run = await replayCapture({ directory: conflict, settings: { ruleIntervalMs: 5_000 } });
  });

  it("answers every body with a 200 the addon accepts", () => {
    // On main this failed with `c1-3 orders unknown group g-capture-spawn`:
    // an unanswered order was sent again in the reply to tick 37, the tick
    // that reports the group gone.
    expect(run.violations).toEqual([]);
    expect(run.exchanges.every((exchange) => exchange.status === 200)).toBe(true);
    expect(run.inferenceRequests).toBe(0);
  });

  it("sends two commands where main sent seven", () => {
    expect([...run.sent.values()].map((sent) => sent.command.type)).toEqual([
      "spawn_group",
      "attack_group",
    ]);
  });

  it("keeps the group on its first order when a nearer objective appears", () => {
    const attacks = [...run.sent.values()].filter((sent) => sent.command.type === "attack_group");
    expect(attacks).toHaveLength(1);
    expect(attacks[0]!.command).toMatchObject({
      params: { group_id: "g-capture-spawn", destination: [1413.433, 10.959, 1857.548] },
    });
  });

  it("closes the order when its group is reported gone and never sends it again", () => {
    const [attack] = [...run.sent.values()].filter((sent) => sent.command.type === "attack_group");
    // Sent, sent again 15 s later with no receipt, and not a third time at tick 37.
    expect(attack!.ticks).toHaveLength(2);
    expect(Math.max(...attack!.ticks)).toBeLessThan(37);
    expect(
      run.detail?.receipts.find((receipt) => receipt.command_id === attack!.command.command_id),
    ).toMatchObject({ status: "failed", reason: "group_gone", order: { state: "expired" } });
    const after = tickReplies(run).filter((reply) => reply.tick_id >= 37);
    expect(
      after.flatMap((reply) => reply.commands).filter((c) => c.type !== "spawn_group"),
    ).toEqual([]);
  });

  it("has one reinforcement on order at a time", () => {
    const spawns = [...run.sent.values()].filter((sent) => sent.command.type === "spawn_group");
    expect(spawns).toHaveLength(1);
  });
});

describe("the capture as the network could deliver it", () => {
  it("answers a retried body with the same reply and sends nothing twice", async () => {
    const once = await replayCapture({ directory, settings: { ruleIntervalMs: 5_000 } });
    const twice = await replayCapture({
      directory,
      settings: { ruleIntervalMs: 5_000 },
      repeat: () => true,
    });
    expect(twice.violations).toEqual([]);
    expect(twice.observed).toEqual(once.observed);
  });

  it("asks a session it has never seen for a full snapshot until one arrives", async () => {
    // Body 7 is tick 5, a delta: the Commander lost everything before it.
    const run = await replayCapture({ directory, from: 7 });
    expect(run.violations).toEqual([]);
    expect(run.exchanges.every((exchange) => exchange.status === 200)).toBe(true);
    const replies = tickReplies(run);
    expect(replies[0]!.tick_id).toBe(5);
    expect(
      replies.filter((reply) => reply.request_full_snapshot).map((reply) => reply.tick_id),
    ).toEqual([5, 6, 7, 8, 9, 10, 11]);
    expect(replies.every((reply) => reply.commands.length === 0)).toBe(true);
    expect(run.detail?.objectives).toHaveLength(1);
  });
});

describe("recorded capture cases", () => {
  const recorded = Effect.runSync(captureCases(readFileSync(captureFixtures, "utf8")));

  it("records every scenario", () => {
    expect(recorded.cases.map(({ expect: _expect, ...scenario }) => scenario)).toEqual(
      captureScenarios,
    );
  });

  it.each(recorded.cases.map((item) => [item.name, item] as const))(
    "%s replays exactly",
    async (_name, captureCase) => {
      const report = await Effect.runPromise(replayCaptureCase(captureFixtures, captureCase));
      const bodies = loadCapture(resolve(capturesRoot, captureCase.capture)).length;
      expect(report).toMatchObject({ bodies, requests: 0 });
    },
  );

  it("fails when the Commander no longer does what was recorded", async () => {
    const [first] = recorded.cases;
    const failure = await Effect.runPromise(
      Effect.flip(replayCaptureCase(captureFixtures, { ...first!, expect: { ticks: [] } })),
    );
    expect(failure.reason).toContain("did not do what the recording expects");
  });
});
