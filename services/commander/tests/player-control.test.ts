import type { Command, GameEvent } from "@stavka/protocol";
import { describe, expect, it } from "vitest";

import {
  connectBody,
  deltaTick,
  event,
  fullTick,
  grantRequest,
  group,
  objective,
} from "../eval/support/bodies";
import { buildSituation, GENERAL_INSTRUCTIONS } from "../src/brain/general";
import { situationFacts } from "../src/brain/general-digest";
import { emptyTactical, newGroupMemory, shownTrigger, type Tactical } from "../src/session/model";
import { noOrders, okClassify, openSession, type TestSession } from "./support/session";

const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squadA = group("g-a", [520, 20, 520]);
const squadB = group("g-b", [600, 20, 450]);
const held = { ...squadA, controllable: false };

const groupOf = (command: Command): string | null =>
  "group_id" in command.params ? command.params.group_id : null;

const ordersFor = (commands: ReadonlyArray<Command>, groupId: string) =>
  commands.filter((command) => groupOf(command) === groupId);

const notes = async (session: TestSession) =>
  ((await session.ok({ op: "getSession" })).notes ?? []).map((entry) => entry.text);

const orderOf = async (session: TestSession, commandId: string) =>
  (await session.ok({ op: "getSession" })).decisions
    .flatMap((decision) => decision.orders)
    .find((order) => order.command_id === commandId);

/** Connect, one full snapshot, one rule cycle: both squads hold an order the addon accepted. */
const ordered = async (session: TestSession) => {
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({
    op: "tick",
    body: fullTick({ tickId: 1, groups: [squadA, squadB], objectives }),
  });
  await session.alarm();
  const sent = await session.ok({
    op: "tick",
    body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
  });
  const own = ordersFor(sent.commands, "g-a");
  const order = own[0];
  if (own.length !== 1 || order === undefined) throw new Error("g-a got no single order");
  return order.command_id;
};

/** One more rule cycle, and what the Commander then sends. */
const nextCycle = async (
  session: TestSession,
  tickId: number,
  parts: { groups?: ReadonlyArray<typeof squadA>; events?: ReadonlyArray<GameEvent> } = {},
) => {
  session.clock.now += 46_000;
  await session.ok({
    op: "tick",
    body: deltaTick({ tickId, sinceTick: tickId - 1, objectives, ...parts }),
  });
  await session.alarm();
  return session.ok({
    op: "tick",
    body: deltaTick({ tickId: tickId + 1, sinceTick: tickId, objectives }),
  });
};

describe("a player takes a Commander squad", () => {
  it("asks the addon to keep such a squad in the snapshot", async () => {
    const session = await openSession();
    await session.ok({ op: "connect", body: connectBody() });
    const reply = await session.ok({
      op: "tick",
      body: fullTick({ tickId: 1, groups: [squadA, squadB], objectives }),
    });
    expect(reply.config_updates).toMatchObject({ report_player_control: true });
  });

  it("stops ordering the squad, says so in the war room, and orders it again when the player leaves", async () => {
    const session = await openSession();
    const commandId = await ordered(session);

    // The addon's tick after the takeover: the row, the event, the cancelled order.
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        groups: [held],
        receipts: [{ command_id: commandId, status: "failed", reason: "control_lost" }],
        events: [event(1, "group_control_lost", "g-a", [520, 20, 520])],
      }),
    });
    expect(await notes(session)).toContain(
      "g-a: a player took the squad; no orders to it until the player lets go",
    );
    expect(await orderOf(session, commandId)).toMatchObject({
      outcome: "failed",
      reason: "control_lost",
    });

    // Two rule cycles with the player in the squad: nothing for it, and the
    // other squad is still commanded.
    const during = await nextCycle(session, 4);
    expect(ordersFor(during.commands, "g-a")).toEqual([]);
    const later = await nextCycle(session, 6);
    expect(ordersFor(later.commands, "g-a")).toEqual([]);
    expect((await notes(session)).filter((text) => text.startsWith("g-a:"))).toHaveLength(1);

    // The player leaves: the row no longer says `controllable: false`.
    const back = await nextCycle(session, 8, {
      groups: [squadA],
      events: [event(2, "group_control_returned", "g-a", [520, 20, 520])],
    });
    expect(await notes(session)).toContain(
      "g-a: the player let the squad go; the Commander orders it again",
    );
    expect(ordersFor(back.commands, "g-a")).toHaveLength(1);
  });

  it("closes an order still on its way to a squad a player took, without sending it again", async () => {
    const session = await openSession();
    const commandId = await ordered(session);
    // No receipt came for the order; the squad is the player's on the next tick.
    session.clock.now += 20_000;
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 3, sinceTick: 2, objectives, groups: [held] }),
    });
    expect(reply.commands.map((command) => command.command_id)).not.toContain(commandId);
    expect(await orderOf(session, commandId)).toMatchObject({
      outcome: "failed",
      reason: "group_lost",
    });
  });

  it("rejects the general's order to such a squad and calls it again when the squad returns", async () => {
    const decides: Array<unknown> = [];
    const session = await openSession({
      classify: () => okClassify({}),
      decide: (request) => {
        decides.push(request.input);
        return decides.length === 1
          ? {
              ...noOrders,
              output: {
                intent: "Take the farm.",
                orders: [
                  {
                    action: "attack",
                    group_id: "g-a",
                    objective_id: "obj-farm",
                    intent: "Take the farm.",
                  },
                ],
                standing_orders: [],
              } as never,
            }
          : noOrders;
      },
    });
    await session.ok({ op: "connect", body: connectBody() });
    await session.ok({
      op: "tick",
      body: fullTick({ tickId: 1, groups: [held, squadB], objectives }),
    });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    const told = decides[0] as { groups: ReadonlyArray<Record<string, unknown>> };
    expect(told.groups.find((entry) => entry["id"] === "g-a")).toMatchObject({
      controllable: false,
      player_controlled: true,
    });
    expect(told.groups.find((entry) => entry["id"] === "g-b")).not.toHaveProperty(
      "player_controlled",
    );
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    expect(ordersFor(reply.commands, "g-a")).toEqual([]);
    const decision = (await session.ok({ op: "getSession" })).decisions.find(
      (entry) => entry.actor === "general",
    );
    expect(decision?.orders[0]).toMatchObject({
      outcome: "rejected",
      reason: "group_not_controllable",
    });

    // The squad returns: the situation digest differs, so the next look is a call.
    session.clock.now += 46_000;
    await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 3, sinceTick: 2, objectives, groups: [squadA] }),
    });
    await session.alarm();
    expect(decides).toHaveLength(2);
    const after = decides[1] as { groups: ReadonlyArray<Record<string, unknown>> };
    const returned = after.groups.find((entry) => entry["id"] === "g-a");
    expect(returned).toMatchObject({ controllable: true });
    expect(returned).not.toHaveProperty("player_controlled");
  });

  it("keeps a squad lost for another reason lost", async () => {
    const session = await openSession();
    const commandId = await ordered(session);
    // No `controllable` on any row: the addon only answered `group_not_controllable`.
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        receipts: [{ command_id: commandId, status: "failed", reason: "group_not_controllable" }],
      }),
    });
    const reply = await nextCycle(session, 4);
    expect(ordersFor(reply.commands, "g-a")).toEqual([]);
    expect((await notes(session)).filter((text) => text.startsWith("g-a:"))).toEqual([]);
  });
});

describe("what the general and its timer see of a squad a player has", () => {
  const world = {
    mission: null,
    resources: null,
    groups: [held, squadB],
    objectives,
    contacts: [],
  };
  const tactical = {
    ...emptyTactical,
    groups: { "g-a": { ...newGroupMemory(), uncontrollable: true, player_held: true } },
  } satisfies Tactical;

  it("marks it in the situation and explains the key in the instructions", () => {
    const situation = buildSituation({
      world,
      tactical,
      doctrine: "balanced",
      trigger: "alarm",
      pending: [],
      recent: [],
      contactRangeMeters: 600,
      reserveManpower: 12,
    });
    expect(situation.groups[0]).toMatchObject({
      id: "g-a",
      controllable: false,
      player_controlled: true,
    });
    expect(situation.groups[1]).not.toHaveProperty("player_controlled");
    expect(GENERAL_INSTRUCTIONS).toContain('"player_controlled": true');
  });

  it("counts the takeover and the return as something new", () => {
    const facts = (groups: typeof world.groups, memory: Tactical) =>
      JSON.stringify(
        situationFacts({
          world: { ...world, groups },
          tactical: memory,
          doctrine: "balanced",
          current: {},
          reserveManpower: 12,
          recalls: 0,
        }),
      );
    expect(facts([held, squadB], tactical)).not.toEqual(facts([squadA, squadB], emptyTactical));
  });
});

describe("the name of the timer's trigger", () => {
  it("is `scheduled` where a model reads it; stored rows and the session detail keep `alarm`", async () => {
    expect(shownTrigger("alarm")).toBe("scheduled");
    expect(shownTrigger("event:eval-session:7:3")).toBe("event:eval-session:7:3");
    expect(shownTrigger("fallback:d7-1")).toBe("fallback:d7-1");
    const situation = buildSituation({
      world: { mission: null, resources: null, groups: [], objectives, contacts: [] },
      tactical: emptyTactical,
      doctrine: "balanced",
      trigger: "alarm",
      pending: [],
      recent: [],
      contactRangeMeters: 600,
      reserveManpower: 12,
    });
    expect(situation.trigger).toBe("scheduled");

    const session = await openSession();
    await ordered(session);
    const decisions = (await session.ok({ op: "getSession" })).decisions;
    expect(decisions.map((entry) => entry.trigger)).toEqual(["alarm"]);

    // The debrief written without a model reads from the same digest the model gets.
    await session.ok({
      op: "endMission",
      body: { mission_epoch: 7, ended_by: "owner@example.com" },
    });
    const debrief = await session.ok({ op: "getDebrief" });
    expect(debrief.markdown).toContain("**rule** (scheduled, applied)");
    expect(debrief.markdown).not.toContain("alarm");
  });
});
