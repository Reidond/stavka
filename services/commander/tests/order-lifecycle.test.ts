import type { DecideResult } from "@stavka/inference-api";
import type { Command, CommandReceipt } from "@stavka/protocol";
import { afterEach, describe, expect, it } from "vitest";

import {
  connectBody,
  deltaTick,
  fullTick,
  grantRequest,
  group,
  objective,
} from "../eval/support/bodies";
import { defaultSettings } from "../src/config";
import { refusedBeforeProvider, type Script, type Scripted } from "../src/inference/inference";
import { type ScriptedAddon, scriptedAddon } from "./support/addon";
import { noModel, noOrders, okDecide, openSession, type TestSession } from "./support/session";

const HQ = objective("base-HQWest", "HQ West", [1158, 10, 3282], "friendly");
const AIRPORT = objective("base-Airport", "Airport Base", [947, 10, 2896], "enemy");
const objectives = [HQ, AIRPORT];

let session: TestSession;
afterEach(() => session.dispose());

const open = async (script: Script = noModel, groups = [group("g-a", [1150, 10, 3270])]) => {
  session = await openSession(script);
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({ op: "tick", body: fullTick({ tickId: 0, groups, objectives, manpower: 12 }) });
  return session;
};

const receiptsOf = async () => (await session.ok({ op: "getSession" })).receipts;

describe("an order whose group is gone", () => {
  it("is not sent again and is closed", async () => {
    await open();
    await session.alarm();
    const first = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 1, sinceTick: 0, objectives, manpower: 12 }),
    });
    expect(first.commands.map((command) => command.type)).toEqual(["attack_group"]);
    const id = first.commands[0]!.command_id;

    // No receipt came. Past the resend interval the tick reports the group destroyed.
    session.clock.now += defaultSettings.commandResendMs + 1_000;
    const gone = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives, destroyed: ["g-a"], manpower: 12 }),
    });
    expect(gone.commands).toEqual([]);
    expect(await receiptsOf()).toMatchObject([
      { command_id: id, status: "failed", reason: "group_gone", order: { state: "expired" } },
    ]);

    session.clock.now += defaultSettings.commandResendMs + 1_000;
    const later = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 3, sinceTick: 2, objectives, manpower: 12 }),
    });
    expect(later.commands).toEqual([]);
  });

  it("is still sent again while its group is there", async () => {
    await open();
    await session.alarm();
    const first = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 1, sinceTick: 0, objectives, manpower: 12 }),
    });
    session.clock.now += defaultSettings.commandResendMs + 1_000;
    const again = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives, manpower: 12 }),
    });
    expect(again.commands).toEqual(first.commands);
  });

  it("never leaves the queue when the group goes in the tick that would carry it", async () => {
    await open();
    await session.alarm();
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 1, sinceTick: 0, objectives, destroyed: ["g-a"], manpower: 12 }),
    });
    expect(reply.commands).toEqual([]);
    // Dropped by the planner before it was sent: it is not a receipt at all.
    expect(await receiptsOf()).toEqual([]);
  });
});

describe("a spawn's receipts", () => {
  const spawnWorld = async () => {
    // Every squad has work, so the first rule cycle reinforces.
    session = await openSession();
    await session.ok({ op: "connect", body: connectBody() });
    const groups = [group("g-a", [1150, 10, 3270], { status: "defending" })];
    await session.ok({ op: "tick", body: fullTick({ tickId: 0, groups, objectives }) });
    await session.alarm();
    const reply = await session.ok({
      op: "tick",
      body: fullTick({ tickId: 1, groups, objectives }),
    });
    const spawn = reply.commands.find((command) => command.type === "spawn_group");
    if (spawn === undefined) throw new Error("the rule commander ordered no spawn");
    return { groups, spawn };
  };
  const spawnReceipt = async (id: string) =>
    (await receiptsOf()).find((receipt) => receipt.command_id === id);

  it("keep the group id through accepted (group), a bare accepted, and completed (group)", async () => {
    const { groups, spawn } = await spawnWorld();
    const id = spawn.command_id;
    const squad = `g-${id}`;
    const forming = [...groups, group(squad, [1158, 10, 3282], { status: "initializing" })];
    const tick = (tickId: number, world: typeof groups, receipts: ReadonlyArray<CommandReceipt>) =>
      session.ok({ op: "tick", body: fullTick({ tickId, groups: world, objectives, receipts }) });

    await tick(2, forming, [{ command_id: id, status: "accepted", reason: squad }]);
    expect(await spawnReceipt(id)).toMatchObject({ status: "accepted", reason: squad });

    // `Assign` answers the squad's first order under the spawn's own id, with no reason.
    await tick(3, forming, [{ command_id: id, status: "accepted" }]);
    expect(await spawnReceipt(id)).toMatchObject({
      status: "accepted",
      reason: squad,
      order: { state: "accepted", answer: { status: "accepted", reason: squad } },
    });

    const ready = [...groups, group(squad, [1158, 10, 3282], { status: "moving" })];
    await tick(4, ready, [{ command_id: id, status: "completed", reason: squad }]);
    expect(await spawnReceipt(id)).toMatchObject({ status: "completed", reason: squad });

    // A late repeat of an earlier receipt changes nothing.
    await tick(5, ready, [{ command_id: id, status: "accepted" }]);
    expect(await spawnReceipt(id)).toMatchObject({ status: "completed", reason: squad });
  });

  it("name the group even when the bare accepted is the first one seen", async () => {
    const { groups, spawn } = await spawnWorld();
    const id = spawn.command_id;
    const squad = `g-${id}`;
    const forming = [...groups, group(squad, [1158, 10, 3282], { status: "initializing" })];
    await session.ok({
      op: "tick",
      body: fullTick({
        tickId: 2,
        groups: forming,
        objectives,
        receipts: [{ command_id: id, status: "accepted" }],
      }),
    });
    expect(await spawnReceipt(id)).toMatchObject({ status: "accepted", reason: squad });
  });

  it("keep the addon's reason when the spawn fails after it was accepted", async () => {
    const { groups, spawn } = await spawnWorld();
    const id = spawn.command_id;
    const squad = `g-${id}`;
    const forming = [...groups, group(squad, [1158, 10, 3282], { status: "initializing" })];
    await session.ok({
      op: "tick",
      body: fullTick({
        tickId: 2,
        groups: forming,
        objectives,
        receipts: [{ command_id: id, status: "accepted", reason: squad }],
      }),
    });
    await session.ok({
      op: "tick",
      body: fullTick({
        tickId: 3,
        groups,
        objectives,
        receipts: [{ command_id: id, status: "failed", reason: "spawn_timeout" }],
      }),
    });
    expect(await spawnReceipt(id)).toMatchObject({ status: "failed", reason: "spawn_timeout" });
  });

  it("do not count a spawn as pending once its squad is in the snapshot", async () => {
    const { groups, spawn } = await spawnWorld();
    const squad = `g-${spawn.command_id}`;
    // The squad formed and got its order; the spawn was never answered `completed`.
    const working = [...groups, group(squad, [1100, 10, 3200], { status: "engaged" })];
    await session.ok({
      op: "tick",
      body: fullTick({
        tickId: 2,
        groups: working,
        objectives,
        manpower: 42,
        receipts: [{ command_id: spawn.command_id, status: "accepted", reason: squad }],
      }),
    });
    session.clock.now += defaultSettings.ruleIntervalMs;
    await session.alarm();
    const next = await session.ok({
      op: "tick",
      body: fullTick({ tickId: 3, groups: working, objectives, manpower: 42 }),
    });
    expect(next.commands.map((command) => command.type)).toContain("spawn_group");
  });
});

describe("reinforcement in a Conflict opening", () => {
  // Eight bases, the faction holds only its headquarters; two squads to begin with.
  const bases = [
    HQ,
    AIRPORT,
    objective("base-North", "North", [1400, 10, 3700], "enemy"),
    objective("base-East", "East", [2200, 10, 2900], "enemy"),
    objective("base-South", "South", [1400, 10, 1850], "enemy"),
    objective("base-Mill", "Mill", [2500, 10, 3500], "enemy"),
    objective("base-Port", "Port", [600, 10, 2000], "enemy"),
    objective("base-Hill", "Hill", [3000, 10, 2000], "enemy"),
  ];
  const conflict = async (): Promise<ScriptedAddon> => {
    session = await openSession();
    await session.ok({ op: "connect", body: connectBody() });
    return scriptedAddon(session, {
      groups: [group("g-1", [1150, 10, 3270]), group("g-2", [1165, 10, 3290])],
      objectives: bases,
      manpower: 48,
    });
  };
  const spawnOrders = (addon: ScriptedAddon) =>
    addon.orders.filter((order) => order.command.type === "spawn_group");

  it("never takes manpower below the reserve", async () => {
    const addon = await conflict();
    let lowest = addon.manpower;
    for (let minute = 0; minute < 20; minute += 1) {
      await addon.run(60_000);
      lowest = Math.min(lowest, addon.manpower);
    }
    expect(lowest).toBe(defaultSettings.reserveManpower);
    // 48 down to 12 is six squads, and not one more is asked for.
    expect(spawnOrders(addon)).toHaveLength(6);
    expect(addon.log.filter((receipt) => receipt.reason === "reinforcement_limit")).toEqual([]);
  });

  it("spawns one squad at a time, each only after the one before has its order", async () => {
    const addon = await conflict();
    await addon.run(600_000);
    const spawns = spawnOrders(addon);
    const ordered = (groupId: string) =>
      addon.orders.find(
        (order) =>
          (order.command.type === "attack_group" || order.command.type === "defend_group") &&
          order.command.params.group_id === groupId,
      );
    for (const [index, spawn] of spawns.entries()) {
      const next = spawns[index + 1];
      if (next === undefined) break;
      const first = ordered(`g-${spawn.command.command_id}`);
      expect(first).toBeDefined();
      expect(first!.at_ms).toBeLessThanOrEqual(next.at_ms);
      // More than one rule cycle apart: a cycle goes to giving the squad its order.
      expect(next.at_ms - spawn.at_ms).toBeGreaterThan(defaultSettings.ruleIntervalMs + 5_000);
    }
    expect(spawns.length).toBeGreaterThan(1);
  });

  it("supersedes nothing in ten minutes", async () => {
    const addon = await conflict();
    await addon.run(600_000);
    expect(addon.log.filter((receipt) => receipt.reason === "superseded")).toEqual([]);
  });
});

describe("the general's orders", () => {
  const attackAirport = okDecide({
    intent: "Take the Airport.",
    orders: [{ action: "attack", group_id: "g-a", objective_id: AIRPORT.id, intent: "Take it." }],
    standing_orders: [],
  });
  const general = async (decide: () => Scripted<DecideResult>) => {
    session = await openSession({ ...noModel, decide });
    await session.ok({ op: "connect", body: connectBody() });
    const addon = scriptedAddon(session, {
      groups: [group("g-a", [1150, 10, 3270])],
      objectives,
      manpower: 12,
    });
    // The first full snapshot, then the owner's grant.
    await addon.tick();
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    return addon;
  };
  const sentTo = (addon: ScriptedAddon, type: Command["type"]) =>
    addon.orders.filter((order) => order.command.type === type);

  it("are not sent again while the squad is carrying the same one out", async () => {
    const addon = await general(() => attackAirport);
    // 440 m at 2.5 m/s is about three minutes; the general decides four times on the way.
    await addon.run(170_000);
    expect(sentTo(addon, "attack_group")).toHaveLength(1);
    expect(addon.log.filter((receipt) => receipt.reason === "superseded")).toEqual([]);
    const { decisions } = await session.ok({ op: "getSession" });
    const repeats = decisions
      .filter((decision) => decision.actor === "general")
      .flatMap((decision) => decision.orders)
      .filter((order) => order.reason === "already_ordered");
    expect(repeats.length).toBeGreaterThanOrEqual(2);
    expect(repeats.every((order) => order.outcome === "rejected")).toBe(true);
  });

  it("change a squad's target at once when the general names another", async () => {
    let target = AIRPORT.id;
    const addon = await general(() =>
      okDecide({
        intent: "Attack.",
        orders: [{ action: "attack", group_id: "g-a", objective_id: target, intent: "Take it." }],
        standing_orders: [],
      }),
    );
    await addon.run(60_000);
    expect(sentTo(addon, "attack_group")).toHaveLength(1);
    // The general changes its mind: back to the headquarters, to hold it.
    target = HQ.id;
    await addon.run(60_000);
    const attacks = sentTo(addon, "attack_group").map((order) =>
      order.command.type === "attack_group" ? order.command.params.destination : null,
    );
    expect(attacks).toEqual([AIRPORT.position, HQ.position]);
    expect(addon.log.filter((receipt) => receipt.reason === "superseded")).toHaveLength(1);
  });
});

describe("the grant's request budget", () => {
  const used = async () => (await session.ok({ op: "getSession" })).summary.grant?.requests_used;
  const granted = async (result: Scripted<DecideResult>) => {
    await open({ ...noModel, decide: () => result });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    expect(session.journal.requests).toHaveLength(1);
    return used();
  };

  it("is charged for a call a model answered", async () => {
    expect(await granted(noOrders)).toBe(1);
  });

  it("is charged for a call that reached a provider and failed there", async () => {
    expect(await granted({ status: "failed", message: "provider error" })).toBe(1);
    await session.dispose();
    expect(await granted({ status: "timeout", message: "deadline passed" })).toBe(1);
    await session.dispose();
    expect(await granted({ status: "unauthenticated", message: "key rejected" })).toBe(1);
    await session.dispose();
    expect(await granted({ status: "invalid", message: "schema" })).toBe(1);
    await session.dispose();
    expect(
      await granted({
        status: "limited",
        reason: "rate_limit",
        reset_at_ms: null,
        message: "429 from the provider",
      }),
    ).toBe(1);
  });

  it("is not charged when the tier has no saved model", async () => {
    expect(
      await granted({
        status: "failed",
        message:
          "tier stavka/commander has no saved model; save a probed mapping with PUT /v1/tiers",
      }),
    ).toBe(0);
  });

  it("is not charged when the tier's daily spend cap is reached", async () => {
    expect(
      await granted({
        status: "limited",
        reason: "spend_cap",
        reset_at_ms: null,
        message: "tier stavka/commander reached its daily spend cap of 5 USD",
      }),
    ).toBe(0);
    // The refusal still counts against the tier: the session is degraded.
    expect((await session.ok({ op: "getSession" })).summary.mode).toBe("degraded");
  });

  it("knows a refusal by the contract's type or by the service's own words", () => {
    const base = { request_id: "r" };
    expect(
      refusedBeforeProvider({
        ...base,
        status: "limited",
        reason: "spend_cap",
        reset_at_ms: null,
        message: "",
      }),
    ).toBe(true);
    expect(
      refusedBeforeProvider({
        ...base,
        status: "limited",
        reason: "usage",
        reset_at_ms: null,
        message: "",
      }),
    ).toBe(false);
    expect(
      refusedBeforeProvider({
        ...base,
        status: "failed",
        message: "no price is configured for some/model, so its spend cap cannot be enforced",
      }),
    ).toBe(true);
    expect(
      refusedBeforeProvider({
        ...base,
        status: "failed",
        message: "inference call failed: fetch failed",
      }),
    ).toBe(false);
  });
});
