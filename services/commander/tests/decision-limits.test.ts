import { DECISION_LIST_LIMITS } from "@stavka/commander-api";
import { describe, expect, it } from "vitest";

import {
  connectBody,
  contact,
  deltaTick,
  disconnectBody,
  event,
  fullTick,
  grantRequest,
  group,
  objective,
} from "../eval/support/bodies";
import { okClassify, okDecide, openSession } from "./support/session";

const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];

describe("decision lists", () => {
  it("keep the general's decisions in the war room and the debrief however many the sergeants log", async () => {
    let generals = 0;
    const session = await openSession(
      {
        decide: (request) => {
          if (request.tier === "stavka/heavy") return okDecide({ markdown: "# Debrief" });
          generals += 1;
          return okDecide({
            intent: `General decision ${generals}.`,
            orders: [],
            standing_orders: [],
          });
        },
        classify: () => okClassify({}),
      },
      // The lists are the subject: the general is called at every look, also
      // on a situation that did not change (`general-skips.test.ts`), and
      // under fire neither it nor the sergeants wait for their spacing.
      {
        settings: { generalMaxSilenceMs: 45_000, generalUnderFireMs: 0, sergeantRoundMs: 0 },
      },
    );
    await session.ok({ op: "connect", body: connectBody() });
    await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
    await session.ok({
      op: "grantAi",
      body: grantRequest(session.clock.now, { request_budget: 1_000 }),
    });
    await session.alarm();
    // Eleven minutes in contact: both sergeants and triage log on every alarm.
    for (let tickId = 2; tickId <= 61; tickId += 1) {
      session.clock.now += 11_000;
      await session.ok({
        op: "tick",
        body: deltaTick({
          tickId,
          sinceTick: tickId - 1,
          objectives,
          contacts: [contact("k-1", "g-b", [700, 20, 450])],
          events: [
            event(tickId * 2, "enemy_detected", "g-a", [700, 20, 450], "urgent"),
            event(tickId * 2 + 1, "enemy_detected", "g-b", [700, 20, 450], "urgent"),
          ],
        }),
      });
      await session.alarm();
    }
    // More decisions than the 100 parameters one Durable Object SQL statement
    // may bind, which the test database enforces: their commands are still read.
    const detail = await session.ok({ op: "getSession" });
    expect(detail.decisions.length).toBeGreaterThan(100);
    const of = (actor: string) => detail.decisions.filter((entry) => entry.actor === actor);
    expect(generals).toBeGreaterThan(10);
    // Far more sergeant entries were logged than the list shows…
    expect(of("sergeant")).toHaveLength(DECISION_LIST_LIMITS.sergeant);
    // …and every decision of the general is still there, the first one included.
    expect(of("general")).toHaveLength(generals);
    expect(of("general").at(-1)?.intent).toBe("General decision 1.");
    // The merged list is newest first.
    const started = detail.decisions.map((entry) => entry.started_at_ms);
    expect(started).toEqual([...started].sort((left, right) => right - left));

    await session.ok({ op: "disconnect", body: disconnectBody() });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({ status: "ready" });
    const heavy = session.journal.requests.at(-1)?.entry.request as unknown as {
      tier: string;
      input: {
        decisions: ReadonlyArray<{ actor: string; intent: string }>;
        sergeants: { decisions: number };
        log_limits?: string;
      };
    };
    expect(heavy.tier).toBe("stavka/heavy");
    expect(heavy.input.decisions.map((entry) => entry.intent)).toEqual(
      Array.from({ length: generals }, (_, index) => `General decision ${index + 1}.`),
    );
    expect(heavy.input.sergeants.decisions).toBeGreaterThan(DECISION_LIST_LIMITS.sergeant);
    expect(heavy.input.log_limits).toBeUndefined();
  });
});
