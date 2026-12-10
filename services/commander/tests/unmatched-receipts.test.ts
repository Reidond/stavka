import { SessionDetail, UNMATCHED_RECEIPT_LIMIT } from "@stavka/commander-api";
import { MAX_COMMANDS_PER_REPLY, type CommandReceipt } from "@stavka/protocol";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { connectBody, deltaTick, fullTick, group, objective } from "../eval/support/bodies";
import { memorySql } from "../eval/support/memory-sql";
import type { UnmatchedReceiptRecord } from "../src/session/model";
import { makeSessionRepository } from "../src/session/session-repository";
import { openSession } from "./support/session";

const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];

/** Connect and one full snapshot; the rule commander has not run yet. */
const opened = async () => {
  const session = await openSession();
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
  return session;
};

const record = (
  commandId: string,
  overrides: Partial<UnmatchedReceiptRecord> = {},
): UnmatchedReceiptRecord => ({
  mission_epoch: 7,
  command_id: commandId,
  status: "completed",
  reason: null,
  tick_id: 1,
  received_at_ms: 1_800_000_000_000,
  ...overrides,
});

const repository = () => Effect.runPromise(makeSessionRepository(memorySql()));

describe("the unmatched receipt record", () => {
  it("is empty before anything is kept", async () => {
    const repo = await repository();
    await Effect.runPromise(repo.recordUnmatchedReceipts([], 10));
    expect(await Effect.runPromise(repo.listUnmatchedReceipts(10))).toEqual([]);
  });

  it("returns what was kept, newest first, with every field as given", async () => {
    const repo = await repository();
    const first = record("capture-spawn", { status: "accepted", reason: "g-capture-spawn" });
    const second = record("capture-move", { status: "failed", reason: "superseded", tick_id: 2 });
    const third = record("capture-spawn", { tick_id: 3, received_at_ms: 1_800_000_004_000 });
    await Effect.runPromise(repo.recordUnmatchedReceipts([first, second], 10));
    await Effect.runPromise(repo.recordUnmatchedReceipts([third], 10));
    expect(await Effect.runPromise(repo.listUnmatchedReceipts(10))).toEqual([third, second, first]);
    expect(await Effect.runPromise(repo.listUnmatchedReceipts(2))).toEqual([third, second]);
  });

  it("keeps a repeated receipt once, as it was first seen", async () => {
    const repo = await repository();
    const seen = record("x-1", { status: "accepted", tick_id: 4 });
    await Effect.runPromise(repo.recordUnmatchedReceipts([seen], 10));
    await Effect.runPromise(
      repo.recordUnmatchedReceipts(
        [{ ...seen, tick_id: 5, received_at_ms: seen.received_at_ms + 2000 }],
        10,
      ),
    );
    expect(await Effect.runPromise(repo.listUnmatchedReceipts(10))).toEqual([seen]);
    // The same id in another epoch, or with another status, is another receipt.
    await Effect.runPromise(
      repo.recordUnmatchedReceipts(
        [record("x-1", { status: "completed" }), record("x-1", { mission_epoch: 8 })],
        10,
      ),
    );
    expect(await Effect.runPromise(repo.listUnmatchedReceipts(10))).toHaveLength(3);
  });

  it("drops the oldest beyond the bound, within one call and across calls", async () => {
    const repo = await repository();
    const ids = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => record(`x-${from + index}`));
    await Effect.runPromise(repo.recordUnmatchedReceipts(ids(1, 5), 3));
    const kept = async () =>
      (await Effect.runPromise(repo.listUnmatchedReceipts(100))).map((item) => item.command_id);
    expect(await kept()).toEqual(["x-5", "x-4", "x-3"]);
    await Effect.runPromise(repo.recordUnmatchedReceipts(ids(6, 2), 3));
    expect(await kept()).toEqual(["x-7", "x-6", "x-5"]);
    // A receipt that was dropped and comes again is new again.
    await Effect.runPromise(repo.recordUnmatchedReceipts(ids(1, 1), 3));
    expect(await kept()).toEqual(["x-1", "x-7", "x-6"]);
  });
});

describe("receipts for commands this session did not send", () => {
  it("bounds the record at twice the commands of one reply", () => {
    expect(UNMATCHED_RECEIPT_LIMIT).toBe(2 * MAX_COMMANDS_PER_REPLY);
  });

  it("starts empty", async () => {
    const session = await opened();
    expect((await session.ok({ op: "getSession" })).unmatched_receipts).toEqual([]);
  });

  it("keeps them as the addon sent them, with the tick and the time", async () => {
    const session = await opened();
    const startedAt = session.clock.now;
    session.clock.now += 2000;
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 2,
        sinceTick: 1,
        objectives,
        receipts: [
          { command_id: "capture-spawn", status: "accepted", reason: "g-capture-spawn" },
          { command_id: "capture-move", status: "failed", reason: "superseded" },
        ],
      }),
    });
    session.clock.now += 2000;
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        receipts: [{ command_id: "capture-spawn", status: "completed", reason: "g-capture-spawn" }],
      }),
    });
    const detail = await session.ok({ op: "getSession" });
    expect(detail.unmatched_receipts).toEqual([
      {
        command_id: "capture-spawn",
        status: "completed",
        reason: "g-capture-spawn",
        mission_epoch: 7,
        tick_id: 3,
        received_at_ms: startedAt + 4000,
      },
      {
        command_id: "capture-move",
        status: "failed",
        reason: "superseded",
        mission_epoch: 7,
        tick_id: 2,
        received_at_ms: startedAt + 2000,
      },
      {
        command_id: "capture-spawn",
        status: "accepted",
        reason: "g-capture-spawn",
        mission_epoch: 7,
        tick_id: 2,
        received_at_ms: startedAt + 2000,
      },
    ]);
    expect(detail.receipts).toEqual([]);
    // What the engine returns is what the contract carries, byte for byte.
    const encoded = Schema.encodeUnknownSync(SessionDetail)(detail);
    expect(Schema.decodeUnknownSync(SessionDetail)(encoded)).toEqual(detail);
  });

  it("neither acts on them nor lets them touch its own commands", async () => {
    const session = await opened();
    await session.alarm();
    const sent = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    expect(sent.commands.map((command) => command.command_id)).toEqual(["c7-1", "c7-2", "c7-3"]);
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        receipts: [
          { command_id: "c7-1", status: "accepted" },
          { command_id: "c9-404", status: "failed", reason: "group_not_controllable" },
        ],
      }),
    });
    expect(reply.commands).toEqual([]);
    const detail = await session.ok({ op: "getSession" });
    expect(detail.unmatched_receipts?.map((receipt) => receipt.command_id)).toEqual(["c9-404"]);
    expect(
      Object.fromEntries(detail.receipts.map((receipt) => [receipt.command_id, receipt.status])),
    ).toEqual({ "c7-1": "accepted", "c7-2": "pending", "c7-3": "pending" });
  });

  it("does not keep a receipt twice when the addon repeats it", async () => {
    const session = await opened();
    const receipts: ReadonlyArray<CommandReceipt> = [{ command_id: "other-1", status: "accepted" }];
    const body = deltaTick({ tickId: 2, sinceTick: 1, objectives, receipts });
    await session.ok({ op: "tick", body });
    // The identical body again (a retry), then the same receipt on the next tick.
    await session.ok({ op: "tick", body });
    await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 3, sinceTick: 2, objectives, receipts }),
    });
    expect((await session.ok({ op: "getSession" })).unmatched_receipts).toMatchObject([
      { command_id: "other-1", status: "accepted", tick_id: 2 },
    ]);
  });

  it("counts a receipt for a command of an earlier epoch as unmatched", async () => {
    const session = await opened();
    await session.alarm();
    await session.ok({ op: "tick", body: deltaTick({ tickId: 2, sinceTick: 1, objectives }) });
    await session.ok({
      op: "tick",
      body: fullTick({
        tickId: 0,
        epoch: 8,
        groups: squads,
        objectives,
        receipts: [{ command_id: "c7-1", status: "completed" }],
      }),
    });
    const detail = await session.ok({ op: "getSession" });
    expect(detail.unmatched_receipts).toMatchObject([
      { command_id: "c7-1", status: "completed", mission_epoch: 8, tick_id: 0 },
    ]);
    // The old command was closed by the epoch change, not by this receipt.
    expect(detail.receipts.find((receipt) => receipt.command_id === "c7-1")).toMatchObject({
      status: "failed",
      reason: "epoch_ended",
    });
  });

  it("keeps only the newest when more arrive than the bound", async () => {
    const session = await opened();
    const perTick = 100;
    for (let tick = 0; tick < 3; tick += 1) {
      await session.ok({
        op: "tick",
        body: deltaTick({
          tickId: tick + 2,
          sinceTick: tick + 1,
          objectives,
          receipts: Array.from({ length: perTick }, (_, index) => ({
            command_id: `flood-${tick * perTick + index}`,
            status: "completed" as const,
          })),
        }),
      });
    }
    const kept = (await session.ok({ op: "getSession" })).unmatched_receipts ?? [];
    expect(kept).toHaveLength(UNMATCHED_RECEIPT_LIMIT);
    expect(kept[0]).toMatchObject({ command_id: "flood-299", tick_id: 4 });
    expect(kept.at(-1)).toMatchObject({
      command_id: `flood-${300 - UNMATCHED_RECEIPT_LIMIT}`,
      tick_id: 3,
    });
  });
});

describe("the order behind each command receipt", () => {
  const tickOf = (session: Awaited<ReturnType<typeof opened>>) => (tickId: number) =>
    session.ok({ op: "tick", body: deltaTick({ tickId, sinceTick: tickId - 1, objectives }) });

  it("carries the command, its intent and the addon's answer", async () => {
    const session = await opened();
    await session.alarm();
    const queued = (await session.ok({ op: "getSession" })).receipts;
    expect(queued.map((receipt) => receipt.order?.state)).toEqual(["queued", "queued", "queued"]);
    expect(queued.every((receipt) => receipt.order?.sent_at_ms === null)).toBe(true);

    const sent = await tickOf(session)(2);
    const sentAt = session.clock.now;
    session.clock.now += 2000;
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        receipts: [
          { command_id: "c7-1", status: "accepted" },
          { command_id: "c7-2", status: "failed", reason: "invalid_position" },
        ],
      }),
    });
    const detail = await session.ok({ op: "getSession" });
    const byId = new Map(detail.receipts.map((receipt) => [receipt.command_id, receipt.order]));
    for (const command of sent.commands) {
      expect(byId.get(command.command_id)).toMatchObject({
        command,
        attempts: 1,
        sent_at_ms: sentAt,
      });
      expect(byId.get(command.command_id)?.intent.length).toBeGreaterThan(0);
    }
    expect(byId.get("c7-1")).toMatchObject({
      state: "accepted",
      answer: { status: "accepted", reason: null },
    });
    expect(byId.get("c7-2")).toMatchObject({
      state: "failed",
      answer: { status: "failed", reason: "invalid_position" },
    });
    expect(byId.get("c7-3")).toMatchObject({ state: "sent", answer: null });
    const decision = detail.decisions.find((entry) => entry.actor === "rule");
    expect(decision?.orders.map((order) => order.intent)).toEqual(
      ["c7-1", "c7-2", "c7-3"].map((id) => byId.get(id)?.intent),
    );
  });

  it("goes from sent to resent to expired when the addon never answers", async () => {
    const session = await opened();
    await session.alarm();
    const tick = tickOf(session);
    const states = async () =>
      (await session.ok({ op: "getSession" })).receipts.map((receipt) => [
        receipt.order?.state,
        receipt.order?.attempts,
        receipt.order?.answer,
      ]);
    await tick(2);
    expect(await states()).toEqual(Array.from({ length: 3 }, () => ["sent", 1, null]));
    session.clock.now += 16_000;
    await tick(3);
    expect(await states()).toEqual(Array.from({ length: 3 }, () => ["resent", 2, null]));
    session.clock.now += 16_000;
    await tick(4);
    session.clock.now += 16_000;
    await tick(5);
    expect(await states()).toEqual(Array.from({ length: 3 }, () => ["expired", 3, null]));
    // The legacy fields still say what they said before.
    expect(
      (await session.ok({ op: "getSession" })).receipts.map((receipt) => [
        receipt.status,
        receipt.reason,
      ]),
    ).toEqual(Array.from({ length: 3 }, () => ["failed", "receipt_timeout"]));
  });

  it("marks a command closed by a new epoch as expired", async () => {
    const session = await opened();
    await session.alarm();
    await tickOf(session)(2);
    await session.ok({
      op: "tick",
      body: fullTick({ tickId: 0, epoch: 8, groups: squads, objectives }),
    });
    const closed = (await session.ok({ op: "getSession" })).receipts.filter((receipt) =>
      receipt.command_id.startsWith("c7-"),
    );
    expect(closed.map((receipt) => receipt.order?.state)).toEqual([
      "expired",
      "expired",
      "expired",
    ]);
  });
});
