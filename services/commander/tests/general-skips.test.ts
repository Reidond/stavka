import type { DecideRequest, DecideResult } from "@stavka/inference-api";
import type { Command, CommandReceipt, GameEvent } from "@stavka/protocol";
import { afterEach, describe, expect, it } from "vitest";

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
import type { CommanderSettings } from "../src/config";
import type { Script, Scripted } from "../src/inference/inference";
import { emptyTactical, newGroupMemory, shownTrigger, type Tactical } from "../src/session/model";
import { type ScriptedAddon, scriptedAddon } from "./support/addon";
import {
  noModel,
  noOrders,
  okClassify,
  okDecide,
  openSession,
  type TestSession,
} from "./support/session";

/**
 * What the deployment showed on 2026-12-10 at 22:50 EET: two bases held, no
 * other base in radio range, no contact, and the general asked every 45 to
 * 50 seconds, answering "hold" each time. Twelve requests in ten minutes.
 */
const TEN_MINUTES = 600_000;
const NOTHING_NEW = "general: nothing new since its last decision";

const objectives = () => [
  objective("base-HQWest", "HQ West", [1158, 10, 3282], "friendly"),
  objective("base-Airport", "Airport Base", [947, 10, 2896], "friendly"),
  { ...objective("base-Farm", "Farm", [2209, 10, 2909], "enemy"), capturable: false },
];
const squads = () => [group("g-220", [1150, 10, 3270]), group("g-222", [950, 10, 2900])];

const decides = (session: TestSession): ReadonlyArray<DecideRequest> =>
  session.journal.requests.flatMap(({ entry }) =>
    entry.operation === "decide" ? [entry.request] : [],
  );

const quietNotes = async (session: TestSession) =>
  ((await session.ok({ op: "getSession" })).notes ?? []).filter((entry) =>
    entry.text.startsWith(NOTHING_NEW),
  );

describe("a general with nothing new to decide on", () => {
  let session: TestSession;
  afterEach(() => session.dispose());

  /** A granted session whose world is the scripted addon's; the general answers `answer`. */
  const granted = async (
    answer: (call: number) => Scripted<DecideResult> = () => noOrders,
    settings: Partial<CommanderSettings> = {},
  ): Promise<ScriptedAddon> => {
    let calls = 0;
    const script: Script = {
      ...noModel,
      decide: () => {
        calls += 1;
        return answer(calls);
      },
    };
    session = await openSession(script, { settings });
    await session.ok({ op: "connect", body: connectBody() });
    const addon = scriptedAddon(session, { groups: squads(), objectives: objectives() });
    await addon.tick();
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    return addon;
  };

  it("is called twice in ten minutes of an unchanged situation, not fourteen times", async () => {
    const addon = await granted();
    await addon.run(TEN_MINUTES);
    // The first decision after the grant, then one after five minutes of
    // silence. Every other look, one each 45 seconds, found nothing new.
    expect(decides(session)).toHaveLength(2);
    const detail = await session.ok({ op: "getSession" });
    expect(detail.summary.mode).toBe("llm");
    expect(detail.summary.grant?.requests_used).toBe(2);
    expect(detail.decisions.filter((entry) => entry.actor === "general")).toHaveLength(2);
    expect(addon.orders).toEqual([]);
  });

  it("is called at every look when the longest silence is no longer than the interval", async () => {
    const addon = await granted(() => noOrders, { generalMaxSilenceMs: 45_000 });
    await addon.run(TEN_MINUTES);
    expect(decides(session).length).toBeGreaterThanOrEqual(13);
    expect(await quietNotes(session)).toEqual([]);
  });

  it("is called on the next cycle when a base opens", async () => {
    const addon = await granted();
    await addon.run(200_000);
    expect(decides(session)).toHaveLength(1);
    addon.objectives = addon.objectives.map((item) =>
      item.id === "base-Farm" ? { ...item, capturable: true } : item,
    );
    await addon.run(50_000);
    const asked = decides(session);
    expect(asked).toHaveLength(2);
    expect(asked[1]?.input).toMatchObject({
      trigger: "scheduled",
      objectives: expect.arrayContaining([
        expect.objectContaining({ id: "base-Farm", can_take_now: true }),
      ]),
    });
  });

  it("says in the session's notes when it last looked, one line for the whole run of looks", async () => {
    const addon = await granted();
    await addon.run(200_000);
    const notes = await quietNotes(session);
    expect(notes).toHaveLength(1);
    // Looks at 45, 90, 135 and 180 seconds after the decision.
    expect(notes[0]?.text).toContain("4 look(s) since ");
    expect(notes[0]?.text).toContain("no model call and no request spent");
    expect(notes[0]?.text).toContain("after 300 s without a decision at the latest");
    expect(session.clock.now - (notes[0]?.at_ms ?? 0)).toBeLessThan(45_000);
    // Newest first: it sits above the grant it followed.
    const all = (await session.ok({ op: "getSession" })).notes ?? [];
    expect(all[0]?.text.startsWith(NOTHING_NEW)).toBe(true);

    // After the next call a new run gets its own line; the old one stays.
    await addon.run(TEN_MINUTES - 200_000);
    expect(await quietNotes(session)).toHaveLength(2);
  });

  it("is asked again at once when its own order was rejected", async () => {
    const addon = await granted((call) =>
      call === 1
        ? okDecide({
            intent: "Send a squad that does not exist.",
            orders: [
              { action: "attack", group_id: "g-nope", objective_id: "base-Farm", intent: "Go." },
            ],
            standing_orders: [],
          })
        : noOrders,
    );
    await addon.run(100_000);
    // The rejected order changed nothing in the world, and still the look 45
    // seconds later was a call. The one after that found nothing new.
    expect(decides(session)).toHaveLength(2);
    expect(decides(session)[1]?.input).toMatchObject({
      recent_decisions: [
        expect.objectContaining({ rejected: [expect.stringContaining("attack_group")] }),
      ],
    });
    expect(await quietNotes(session)).toHaveLength(1);
  });

  it("is called after the operator sets llm mode again, and after a new grant", async () => {
    const addon = await granted();
    await addon.run(100_000);
    expect(decides(session)).toHaveLength(1);
    await session.ok({ op: "setMode", mode: "rule" });
    await session.ok({ op: "setMode", mode: "llm" });
    await addon.run(50_000);
    expect(decides(session)).toHaveLength(2);
    await addon.run(50_000);
    expect(decides(session)).toHaveLength(2);
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await addon.run(50_000);
    expect(decides(session)).toHaveLength(3);
  });

  it("is called after the game server connects again", async () => {
    const addon = await granted();
    await addon.run(100_000);
    expect(decides(session)).toHaveLength(1);
    await session.ok({ op: "connect", body: connectBody() });
    await addon.run(50_000);
    expect(decides(session)).toHaveLength(2);
  });
});

describe("a general whose order fails", () => {
  it("is called at the next look, and not again while nothing else happens", async () => {
    let calls = 0;
    const session = await openSession({
      ...noModel,
      decide: () => {
        calls += 1;
        return calls === 1
          ? okDecide({
              intent: "Stage g-222 north of the airport.",
              orders: [
                { action: "move", group_id: "g-222", position: [960, 2700], intent: "Stage." },
              ],
              standing_orders: [],
            })
          : noOrders;
      },
    });
    let tickId = 0;
    const tick = (receipts: ReadonlyArray<CommandReceipt> = []) => {
      tickId += 1;
      return session.ok({
        op: "tick",
        body: fullTick({ tickId, groups: squads(), objectives: objectives(), receipts }),
      });
    };
    /** One interval later, with the ticks that keep the session connected. */
    const nextLook = async () => {
      session.clock.now += 25_000;
      await tick();
      session.clock.now += 20_000;
      await tick();
      await session.alarm();
    };
    await session.ok({ op: "connect", body: connectBody() });
    await tick();
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    expect(calls).toBe(1);
    const sent = (await tick()).commands[0];
    expect(sent?.type).toBe("move_group");
    await tick([{ command_id: sent!.command_id, status: "accepted" }]);

    // Its order changed what the squad is doing: one call to see it placed.
    await nextLook();
    expect(calls).toBe(2);
    await nextLook();
    expect(calls).toBe(2);

    await tick([
      { command_id: sent!.command_id, status: "failed", reason: "destination_not_reached" },
    ]);
    await nextLook();
    expect(calls).toBe(3);
    await nextLook();
    expect(calls).toBe(3);
    await session.dispose();
  });
});

// The suite below was written as its own file before the rule against new
// test files; it lives here, in a block of its own names.
{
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
}
