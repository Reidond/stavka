import type { DecideRequest, DecideResult } from "@stavka/inference-api";
import type { CommandReceipt } from "@stavka/protocol";
import { afterEach, describe, expect, it } from "vitest";

import { connectBody, fullTick, grantRequest, group, objective } from "../eval/support/bodies";
import type { CommanderSettings } from "../src/config";
import type { Script, Scripted } from "../src/inference/inference";
import { type ScriptedAddon, scriptedAddon } from "./support/addon";
import { noModel, noOrders, okDecide, openSession, type TestSession } from "./support/session";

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
