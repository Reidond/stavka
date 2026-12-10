import type { Command } from "@stavka/protocol";
import { afterEach, describe, expect, it } from "vitest";

import { connectBody, group, objective } from "../eval/support/bodies";
import { type ScriptedAddon, scriptedAddon } from "./support/addon";
import { openSession, type TestSession } from "./support/session";

/**
 * The rule commander against a scripted addon that answers and moves as
 * `StavkaGroups.c` does. What the first live Conflict session showed, and what
 * must not come back: the same two squads trading `attack_group` and
 * `defend_group` on one base every 45-second cycle, each new order failing
 * the one before it as `superseded` long before a squad could arrive.
 */
const TEN_MINUTES = 600_000;

const groupOrders = (addon: ScriptedAddon) =>
  addon.orders
    .map((order) => order.command)
    .filter(
      (command): command is Extract<Command, { type: "attack_group" | "defend_group" }> =>
        command.type === "attack_group" || command.type === "defend_group",
    );

const superseded = (addon: ScriptedAddon) =>
  addon.log.filter((receipt) => receipt.status === "failed" && receipt.reason === "superseded");

/** `attack_group`/`defend_group` and the place, per group, in the order they were sent. */
const sequences = (addon: ScriptedAddon): Record<string, ReadonlyArray<string>> => {
  const byGroup: Record<string, Array<string>> = {};
  for (const command of groupOrders(addon)) {
    const place =
      command.type === "attack_group" ? command.params.destination : command.params.position;
    (byGroup[command.params.group_id] ??= []).push(`${command.type}@${place[0]},${place[2]}`);
  }
  return byGroup;
};

describe("two squads and one base that is fought over", () => {
  let session: TestSession;
  afterEach(() => session.dispose());

  // The Airport is 440 m from the headquarters, three minutes on foot. A squad
  // walking under a defend order is a little slower than one attacking, so the
  // two overtake each other and "the nearest squad" changes every cycle.
  const world = async () => {
    session = await openSession();
    await session.ok({ op: "connect", body: connectBody() });
    return scriptedAddon(session, {
      groups: [group("g-47", [1150, 10, 3270]), group("g-49", [1158, 10, 3282])],
      objectives: [
        objective("base-HQWest", "HQ West", [1158, 10, 3282], "friendly"),
        objective("base-Airport", "Airport Base", [947, 10, 2896], "contested"),
      ],
      // Twelve is the reserve: nobody is spawned and only the two squads act.
      manpower: 12,
      speed: (kind) => (kind === "defend_group" ? 1.5 : 2.5),
    });
  };

  it("never supersedes an order a squad is still carrying out", async () => {
    const addon = await world();
    await addon.run(TEN_MINUTES);
    expect(superseded(addon)).toEqual([]);
  });

  it("never swaps the two squads' roles on the base", async () => {
    const addon = await world();
    await addon.run(TEN_MINUTES);
    // Each squad was given one kind of order for the Airport and kept it.
    const given = sequences(addon);
    expect(Object.keys(given).sort()).toEqual(["g-47", "g-49"]);
    for (const orders of Object.values(given)) expect(new Set(orders).size).toBe(1);
    expect(new Set(Object.values(given).map((orders) => orders[0]))).toEqual(
      new Set(["attack_group@947,2896", "defend_group@947,2896"]),
    );
  });

  it("sends a handful of orders in ten minutes, not two every cycle", async () => {
    const addon = await world();
    await addon.run(TEN_MINUTES);
    // Fourteen rule cycles. Before assignments were stable this was 16 orders,
    // 10 of them superseded, all in the four minutes before the squads arrived.
    expect(groupOrders(addon).length).toBeLessThanOrEqual(6);
  });

  it("lets both squads arrive", async () => {
    const addon = await world();
    await addon.run(TEN_MINUTES);
    for (const squad of addon.squads.values()) {
      expect(
        Math.hypot(squad.state.position[0] - 947, squad.state.position[2] - 2896),
      ).toBeLessThan(60);
    }
  });
});
