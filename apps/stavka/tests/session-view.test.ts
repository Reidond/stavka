import type { ReceiptEntry, ReceiptOrder, SessionSummary } from "@stavka/commander-api";
import type { Command } from "@stavka/protocol";
import { describe, expect, it } from "vitest";

import {
  answerText,
  commandsTabLabel,
  debriefCauseText,
  debriefPlan,
  debriefWriterText,
  noAnswerText,
  orderText,
  verdictText,
  verdictTone,
  pauseNotices,
  stateTone,
  UNMATCHED_EXPLANATION,
  unmatchedText,
} from "../src/ui/session-view";

const attack: Command = {
  command_id: "c3-1",
  type: "attack_group",
  params: { group_id: "g-1", destination: [2179.4, 47.831, 2046.6] },
};

const receipt = (order: Partial<ReceiptOrder> = {}, legacy: Partial<ReceiptEntry> = {}) =>
  ({
    command_id: "c3-1",
    status: "pending",
    reason: null,
    type: "attack_group",
    decision_id: "d-1",
    sent_tick_id: 40,
    updated_at_ms: 1_788_645_160_000,
    order: {
      command: attack,
      intent: "Take the lighthouse.",
      group_id: "g-1",
      objective_id: null,
      state: "sent",
      attempts: 1,
      queued_at_ms: 1_788_645_100_000,
      sent_at_ms: 1_788_645_160_000,
      answer: null,
      ...order,
    },
    ...legacy,
  }) satisfies ReceiptEntry;

describe("war room: what a command orders", () => {
  it("says each of the eight commands in one line", () => {
    const at = [1200, 30, 900] as const;
    const lines = (
      [
        { type: "spawn_group", params: { template: "infantry_squad", position: at } },
        {
          type: "spawn_group",
          params: { template: "infantry_squad", position: at, target_objective: "obj-farm" },
        },
        { type: "despawn_group", params: { group_id: "g-1" } },
        { type: "move_group", params: { group_id: "g-1", destination: at } },
        { type: "attack_group", params: { group_id: "g-1", destination: at } },
        { type: "sweep_group", params: { group_id: "g-1", destination: at } },
        { type: "defend_group", params: { group_id: "g-1", position: at } },
        { type: "defend_group", params: { group_id: "g-1", position: at, radius: 50 } },
        { type: "patrol_group", params: { group_id: "g-1", position: at, radius: 200 } },
        {
          type: "set_objective",
          params: { objective_id: "o-1", action: "create", position: at, status: "enemy" },
        },
        {
          type: "set_objective",
          params: { objective_id: "o-1", action: "update", status: "friendly" },
        },
        { type: "set_objective", params: { objective_id: "o-1", action: "remove" } },
        {
          type: "set_objective",
          params: { objective_id: "o-1", action: "assign", assignee_group_id: "g-1" },
        },
      ] as const
    ).map((body) => orderText({ command_id: "c", ...body } as Command));
    expect(lines).toEqual([
      "Spawn infantry_squad at 1200, 900",
      "Spawn infantry_squad at 1200, 900, bound for obj-farm",
      "Despawn g-1",
      "Move g-1 to 1200, 900",
      "g-1 attacks 1200, 900",
      "g-1 sweeps toward 1200, 900",
      "g-1 defends 1200, 900",
      "g-1 defends 1200, 900, 50 m radius",
      "g-1 patrols 1200, 900, 200 m radius",
      "Create objective o-1 at 1200, 900, enemy",
      "Update objective o-1: friendly",
      "Remove objective o-1",
      "Assign g-1 to objective o-1",
    ]);
    // East and north, in whole metres; height is left out.
    expect(orderText(attack)).toBe("g-1 attacks 2179, 2047");
  });
});

describe("war room: what the addon answered", () => {
  it("says where an unanswered command stands", () => {
    expect(answerText(receipt({ state: "queued", attempts: 0, sent_at_ms: null }))).toBe(
      "Not sent yet: it goes out with the next tick reply",
    );
    expect(answerText(receipt())).toBe("Sent once, no answer from the addon yet");
    expect(answerText(receipt({ state: "resent", attempts: 2 }))).toBe(
      "Sent 2 times, no answer from the addon yet",
    );
  });

  it("tells a command the Commander gave up on from one the addon failed", () => {
    expect(
      answerText(
        receipt({ state: "expired", attempts: 3 }, { status: "failed", reason: "receipt_timeout" }),
      ),
    ).toBe("No answer after being sent 3 times; the Commander stopped waiting");
    expect(
      answerText(
        receipt({ state: "expired", attempts: 1 }, { status: "failed", reason: "epoch_ended" }),
      ),
    ).toBe("No final answer before the mission restarted; the Commander closed it");
    expect(
      answerText(
        receipt(
          { state: "failed", answer: { status: "failed", reason: "group_not_controllable" } },
          { status: "failed", reason: "group_not_controllable" },
        ),
      ),
    ).toBe("Addon answered failed: group_not_controllable");
  });

  it("gives the addon's own status and reason, and reads a spawn's reason as the new group", () => {
    expect(
      answerText(receipt({ state: "accepted", answer: { status: "accepted", reason: null } })),
    ).toBe("Addon answered accepted");
    const spawn: Command = {
      command_id: "c3-9",
      type: "spawn_group",
      params: { template: "infantry_squad", position: [1, 2, 3] },
    };
    expect(
      answerText(
        receipt({
          command: spawn,
          state: "completed",
          answer: { status: "completed", reason: "g-c3-9" },
        }),
      ),
    ).toBe("Addon answered completed, group g-c3-9");
    expect(
      answerText(
        receipt({
          command: spawn,
          state: "failed",
          answer: { status: "failed", reason: "reinforcement_limit" },
        }),
      ),
    ).toBe("Addon answered failed: reinforcement_limit");
  });

  it("falls back to the merged status for a Commander that sends no order", () => {
    const { order: _order, ...legacy } = receipt();
    expect(answerText(legacy)).toBe("No answer from the addon yet");
    expect(answerText({ ...legacy, status: "failed", reason: "invalid_position" })).toBe(
      "failed: invalid_position",
    );
    expect(answerText({ ...legacy, status: "completed" })).toBe("completed");
  });

  it("colours every state the Commander can report", () => {
    expect(Object.keys(stateTone).sort()).toEqual(
      ["accepted", "completed", "expired", "failed", "queued", "resent", "sent"].sort(),
    );
  });
});

describe("war room: receipts for commands this Commander did not send", () => {
  it("counts them in the tab only when there are some", () => {
    expect(commandsTabLabel(5, undefined)).toBe("Commands 5");
    expect(commandsTabLabel(5, [])).toBe("Commands 5");
    const one = {
      command_id: "capture-spawn",
      status: "accepted" as const,
      reason: "g-capture-spawn",
      mission_epoch: 1,
      tick_id: 4,
      received_at_ms: 1_788_645_020_000,
    };
    expect(commandsTabLabel(0, [one])).toBe("Commands 0 · 1 unmatched");
    expect(unmatchedText(one)).toBe("g-capture-spawn");
    expect(unmatchedText({ ...one, reason: null })).toBe("no reason given");
  });

  it("explains what they usually mean", () => {
    for (const cause of ["previous Commander instance", "a restart", "another controller"]) {
      expect(UNMATCHED_EXPLANATION).toContain(cause);
    }
  });
});

describe("war room: why the models are not all deciding", () => {
  const now = 1_788_645_200_000;
  const base: SessionSummary = {
    session_id: "live-01",
    faction: "OPFOR",
    mission_id: "conflict-arland",
    mission_epoch: 3,
    map_name: "Arland",
    doctrine: "balanced",
    mode: "llm",
    connected: true,
    mission_ended: false,
    last_tick_id: 41,
    last_tick_at_ms: now - 2_000,
    group_count: 1,
    grant: null,
  };
  const pause = { reason: "limited (spend_cap)", since_ms: now - 60_000, flagged: false };

  it("says nothing for a healthy session or a Commander from before the keys", () => {
    expect(pauseNotices(base, now)).toEqual([]);
    expect(pauseNotices({ ...base, mode: "degraded" }, now)).toEqual([]);
    expect(pauseNotices({ ...base, degraded: null, sergeants_suspended: null }, now)).toEqual([]);
  });

  it("says why a session is degraded and when the general's tier is retried", () => {
    const [notice, ...rest] = pauseNotices(
      { ...base, mode: "degraded", degraded: { ...pause, until_ms: now + 120_000 } },
      now,
    );
    expect(rest).toEqual([]);
    expect(notice).toMatchObject({
      kind: "degraded",
      tone: "alert",
      title: "Degraded: limited (spend_cap)",
      until_ms: now + 120_000,
    });
    expect(notice?.text).toBe(
      "The rule commander has the session. The general's tier is tried again in 2 min.",
    );
  });

  it("says a retry is under way once the session is back in llm on probation", () => {
    const [notice] = pauseNotices(
      { ...base, mode: "llm", degraded: { ...pause, until_ms: now - 1_000 } },
      now,
    );
    expect(notice?.title).toBe("Retrying after degraded: limited (spend_cap)");
    expect(notice?.text).toContain("its next call decides");
  });

  it("makes a rejected key an error that names the Models page", () => {
    const [notice] = pauseNotices(
      {
        ...base,
        mode: "degraded",
        degraded: { reason: "unauthenticated", since_ms: now, until_ms: now + 1, flagged: true },
      },
      now,
    );
    expect(notice?.tone).toBe("error");
    expect(notice?.text).toContain("Inference rejected the key");
    expect(notice?.text).toContain("Models page");
  });

  it("shows suspended sergeants beside a session that stays in llm", () => {
    const notices = pauseNotices(
      {
        ...base,
        degraded: null,
        sergeants_suspended: {
          reason: "5 sergeant failures in a row (failed)",
          since_ms: now,
          until_ms: now + 45_000,
          flagged: false,
        },
      },
      now,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: "sergeants",
      tone: "alert",
      title: "Sergeants suspended: 5 sergeant failures in a row (failed)",
    });
    expect(notices[0]?.text).toBe(
      "The general keeps deciding and urgent events go to it directly. The sergeant tier is tried again in 45 s.",
    );
  });
});

describe("war room: why a debrief was written", () => {
  it("marks a debrief of a session that only went away as interim", () => {
    expect(debriefCauseText("operator")).toBe("Written when the owner ended the mission.");
    expect(debriefCauseText("mission_ended")).toContain("the game reported the end");
    for (const cause of ["disconnected", "timed_out"] as const) {
      expect(debriefCauseText(cause)).toContain("Interim");
      expect(debriefCauseText(cause)).toContain("Ending the mission writes the final debrief");
    }
    // A Commander from before the key says nothing.
    expect(debriefCauseText(undefined)).toBeNull();
  });
});

describe("war room: one decision end to end", () => {
  it("says what the planner did with an order and why", () => {
    expect(verdictText({ verdict: "accepted", verdict_reason: null })).toBe(
      "The planner accepted it and queued a command.",
    );
    expect(verdictText({ verdict: "rejected", verdict_reason: "unknown_group" })).toBe(
      "The planner rejected it, so no command was queued: unknown_group.",
    );
    expect(verdictText({ verdict: "dropped", verdict_reason: "superseded" })).toBe(
      "The planner accepted it, then dropped the command before it was sent: superseded.",
    );
    expect(verdictText({ verdict: "rejected", verdict_reason: null })).toContain(
      "no reason logged",
    );
    expect(verdictTone).toEqual({ accepted: "green", rejected: "red", dropped: "orange" });
  });

  it("says why a decision has no raw answer", () => {
    expect(noAnswerText({ actor: "rule", status: "applied", inference_status: null })).toContain(
      "without a model",
    );
    expect(noAnswerText({ actor: "general", status: "pending", inference_status: null })).toContain(
      "has not answered",
    );
    expect(
      noAnswerText({ actor: "sergeant", status: "failed", inference_status: "timeout" }),
    ).toContain("inference status timeout");
  });
});

describe("war room: whether a model writes the debrief", () => {
  const NOW = 1_788_645_300_000;
  const grant = {
    mission_epoch: 3,
    request_budget: 40,
    expires_at_ms: NOW + 60_000,
    granted_by: "owner@example.com",
    granted_at_ms: NOW - 600_000,
    requests_used: 12,
  };

  it("says before the mission ends whether a model will be used, and why not", () => {
    const live = debriefPlan({ mission_epoch: 3, grant }, NOW);
    expect(live.model).toBe(true);
    expect(live.text).toContain("stavka/heavy");
    // The live session of 2026-12-10: the grant ran out five minutes before the end.
    const expired = debriefPlan({ mission_epoch: 3, grant }, NOW + 360_000);
    expect(expired.model).toBe(true);
    expect(expired.text).toContain("The grant has expired, but it covered this mission");
    const none = debriefPlan({ mission_epoch: 3, grant: null }, NOW);
    expect(none.model).toBe(false);
    expect(none.text).toContain("No model will be used: this mission has no AI grant");
    expect(none.text).toContain("rewrite it afterwards from the Debrief tab");
    // A grant of an earlier mission epoch is no grant for this one.
    expect(debriefPlan({ mission_epoch: 4, grant }, NOW).model).toBe(false);
    const spent = debriefPlan({ mission_epoch: 3, grant: { ...grant, requests_used: 40 } }, NOW);
    expect(spent.model).toBe(false);
    expect(spent.text).toContain("request budget is spent (40 of 40)");
  });

  it("says afterwards who wrote it, and why no model did", () => {
    const text = (debrief: Parameters<typeof debriefWriterText>[0]) => debriefWriterText(debrief);
    expect(text({ status: "ready", model: "anthropic/claude-opus-5" })).toBe(
      "Written by the model anthropic/claude-opus-5.",
    );
    expect(text({ status: "ready", model: null, without_model: "no_grant" })).toContain(
      "No model was used: the mission had no AI grant",
    );
    expect(text({ status: "ready", model: null, without_model: "budget_spent" })).toContain(
      "request budget was spent",
    );
    expect(text({ status: "ready", model: null, without_model: "grant_expired" })).toContain(
      "had expired when the session went away",
    );
    expect(text({ status: "failed", model: null, without_model: "model_failed" })).toContain(
      "was asked and did not return a debrief",
    );
    // A Commander from before the key gives no reason.
    expect(text({ status: "ready", model: null })).toBe(
      "No model was used. This is the decision log.",
    );
    expect(text({ status: "writing", model: null })).toContain("is writing it");
  });
});
