// Pass 1. The owner's grant and the model calls it pays for (`PRODUCT.md`
// section 5.3, "AI is opt-in per mission" and "The debrief and the grant").
// The owner grants with a budget and an expiry, revokes, switches mode and
// ends the mission; the game ticks; every model call of the trial arrives at
// the fake service `llm`, where the test answers it well, badly, with a
// refusal, or not at all.
import { assert, choice, type Choice, reply as part, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  deltaTick,
  type Detail,
  errorCode,
  fullTick,
  group,
  sequence,
  tickReply,
} from "../support/wire.ts";

type Act =
  | { readonly op: "tick" }
  /** `short`: the grant expires 300 ms after it is given, before the next step. */
  | { readonly op: "grant"; readonly budget: number; readonly short: boolean }
  | { readonly op: "revoke" }
  | { readonly op: "mode"; readonly mode: "rule" | "llm" }
  | { readonly op: "end" }
  /** The game restarts: `connect` with the next mission epoch. */
  | { readonly op: "restart" }
  /** Lets a short grant run out. */
  | { readonly op: "wait" }
  | {
      readonly op: "answer";
      readonly call: string;
      readonly how: "valid" | "invalid" | "refused";
    };

/** `general`: a decision of the general. `repair`: the one retry of a rejected answer. `heavy`: a debrief. */
type Kind = "general" | "repair" | "heavy" | "other";

interface State {
  epoch: number;
  next: number;
  acked: number | null;
  /** Every model call seen so far, by its arrival number. */
  calls: Record<string, Kind>;
  /** The sum of the budgets of every grant given. */
  budgets: number;
  grantStep: number;
  short: boolean;
  /** Set when the grant was revoked or ran out: the highest call number at that moment. */
  closed: { at: number; why: "revoked" | "expired" | "restarted" } | null;
  /** Set when the owner ended the mission: the highest call number at that moment. */
  endedAt: number | null;
  /** The step of the round being built, and whether it answers model calls. */
  round: { step: number; answers: boolean };
  /** `requests_used` of the grant the owner's view last showed, with the step of that grant. */
  used: { value: number; grantStep: number } | null;
}

const SQUADS = [group("g-alpha", 0), group("g-bravo", 1)];
const REPORTED = new Set(SQUADS.map((squad) => squad.id));

// The general looks every quarter second and every look is a call; the rule
// commander keeps its default 45 s and stays out of the way.
const stack = stavkaHost({ GENERAL_INTERVAL_SECONDS: "0.1", GENERAL_MAX_SILENCE_SECONDS: "0.1" });

const anthropic = (text: string) => ({
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  usage: { input_tokens: 10, output_tokens: 10 },
});

/** A decision that orders one squad the game reported and one it never did. */
const DECISION = JSON.stringify({
  intent: "Take the airport.",
  orders: [
    {
      action: "attack",
      group_id: "g-alpha",
      objective_id: "base-AirportNorth",
      intent: "Take the airport with g-alpha.",
    },
    {
      action: "defend",
      group_id: "g-ghost",
      objective_id: "base-HQWest",
      intent: "Hold the headquarters with a squad that does not exist.",
    },
  ],
  standing_orders: [],
});
const DEBRIEF = JSON.stringify({ markdown: "# Debrief\n\nThe airport was attacked." });

interface OpenCall {
  readonly id: string;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: unknown;
}

const kindOf = (call: OpenCall): Kind => {
  const model = String(call.headers["cf-consn-model-id"] ?? "");
  const messages =
    (call.body as { inputs?: { messages?: { role?: string }[] } } | null)?.inputs?.messages ?? [];
  // A repair replays the rejected answer as an assistant message.
  if (messages.some((message) => message.role === "assistant")) return "repair";
  if (model.includes("opus")) return "heavy";
  if (model.includes("sonnet")) return "general";
  return "other";
};

const see = (state: State, calls: ReadonlyArray<OpenCall>): void => {
  for (const call of calls) state.calls[String(sequence(call.id))] ??= kindOf(call);
};

const top = (calls: Readonly<Record<string, Kind>>): number =>
  Math.max(0, ...Object.keys(calls).map(Number));

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grants",
  maxSteps: 10,
  // A tick and an owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    epoch: 1,
    next: 0,
    acked: null,
    calls: {},
    budgets: 0,
    grantStep: -1,
    short: false,
    closed: null,
    endedAt: null,
    used: null,
    round: { step: -1, answers: false },
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "tick" }, 3),
      choice<Act>({ op: "grant", budget: 1, short: false }, 2),
      choice<Act>({ op: "grant", budget: 2, short: false }, 2),
      choice<Act>({ op: "grant", budget: 2, short: true }),
      choice<Act>({ op: "revoke" }),
      choice<Act>({ op: "mode", mode: "rule" }),
      choice<Act>({ op: "mode", mode: "llm" }),
      choice<Act>({ op: "end" }),
      choice<Act>({ op: "restart" }),
    ];
    if (w.state.short && w.state.closed === null) out.push(choice<Act>({ op: "wait" }, 2));
    for (const call of w.calls) {
      out.push(choice<Act>({ op: "answer", call: call.id, how: "valid" }, 3));
      out.push(choice<Act>({ op: "answer", call: call.id, how: "invalid" }));
      out.push(choice<Act>({ op: "answer", call: call.id, how: "refused" }));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    see(state, w.calls);
    // Tear cannot put a request to the app and an answer to a model call in
    // one round: the first action of a round decides which kind the round is,
    // and an action of the other kind does nothing.
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    else if (state.round.answers !== answers) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "tick": {
        const body =
          state.acked === null
            ? fullTick({ epoch: state.epoch, tickId: state.next, groups: SQUADS })
            : deltaTick({ epoch: state.epoch, tickId: state.next, sinceTick: state.acked });
        state.next += 1;
        return send({ as: "game", call: "tick", body });
      }
      case "grant":
        state.budgets += action.budget;
        state.grantStep = w.step;
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: state.epoch,
            request_budget: action.budget,
            expires_in_ms: action.short ? 300 : 600_000,
          },
        });
      case "revoke":
        return send({ as: "operator", method: "DELETE", path: "{session}/grant" });
      case "mode":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/mode",
          body: { mode: action.mode },
        });
      case "end":
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/end",
          body: { mission_epoch: state.epoch },
        });
      case "restart":
        state.epoch += 1;
        state.next = 0;
        state.acked = null;
        return send({ as: "game", call: "connect", body: connect(state.epoch) });
      case "wait":
        return send({ as: "wait", ms: 400 });
      case "answer": {
        const open = w.calls.find((call) => call.id === action.call);
        if (open === undefined) return;
        const heavy = String(open.headers["cf-consn-model-id"]).includes("opus");
        const answer =
          action.how === "valid"
            ? part.json(200, anthropic(heavy ? DEBRIEF : DECISION))
            : action.how === "invalid"
              ? part.json(200, anthropic("Certainly! Here is my plan: attack."))
              : part.json(401, {
                  success: false,
                  errors: [{ code: 2009, message: "Unauthorized" }],
                });
        w.services["llm"]?.reply(action.call, answer);
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    see(state, w.calls);
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (call.as === "game" && call.call === "connect") {
      if (answer.status !== 200) return;
      // A grant is for one epoch: the new one has none until the owner gives it.
      state.short = false;
      state.endedAt = null;
      state.used = null;
      state.closed = state.grantStep === w.step ? null : { at: top(state.calls), why: "restarted" };
      return;
    }
    if (call.as === "game") {
      const tick = tickReply(answer);
      if (tick === null) return;
      state.acked = Math.max(state.acked ?? -1, call.body["tick_id"] as number);
      for (const command of tick.commands) {
        const target = command.params["group_id"];
        assert(
          typeof target !== "string" || REPORTED.has(target),
          "orders-only-reported-groups",
          `${command.command_id} orders ${String(target)}, which the game never reported`,
        );
      }
      return;
    }
    if (call.as === "wait") {
      // 400 ms after a 300 ms grant of an earlier step: it has run out.
      if (state.short && state.grantStep < w.step && state.closed === null) {
        state.closed = { at: top(state.calls), why: "expired" };
      }
      return;
    }
    if (call.path.endsWith("/grant") && call.method === "PUT" && answer.status === 200) {
      state.short = (call.body?.["expires_in_ms"] as number) < 1000;
      state.closed = null;
    }
    if (call.path.endsWith("/grant") && call.method === "DELETE" && answer.status === 200) {
      // A grant given in the same round may have landed after this revoke.
      state.short = false;
      state.closed = state.grantStep === w.step ? null : { at: top(state.calls), why: "revoked" };
    }
    if (call.path.endsWith("/end") && answer.status === 200 && state.endedAt === null) {
      state.endedAt = top(state.calls);
    }
    if (call.path.endsWith("/mode") && call.body?.["mode"] === "llm" && state.budgets === 0) {
      assert(
        // 404 while the game has not connected the session yet.
        errorCode(answer) === "GRANT_REQUIRED" || errorCode(answer) === "SESSION_NOT_FOUND",
        "llm-mode-needs-grant",
        `llm mode without any grant was answered ${answer.status}`,
      );
    }

    // The owner's view after this step, read once everything was quiet.
    const grant = (w.snapshots.stavka.detail as Detail | null)?.summary.grant ?? null;
    if (
      grant !== null &&
      state.used !== null &&
      state.used.grantStep === state.grantStep &&
      state.grantStep !== w.step
    ) {
      assert(
        grant.requests_used >= state.used.value,
        "requests-used-never-decreases",
        `requests_used went from ${state.used.value} to ${grant.requests_used} under one grant`,
      );
    }
    state.used = grant === null ? null : { value: grant.requests_used, grantStep: state.grantStep };
  },
  check(w) {
    const { state } = w;
    const calls: Record<string, Kind> = { ...state.calls };
    see({ ...state, calls }, w.calls);
    const numbered = Object.entries(calls).map(([number, kind]) => ({
      number: Number(number),
      kind,
    }));

    const grant = (w.snapshots.stavka.detail as Detail | null)?.summary.grant ?? null;
    if (grant !== null) {
      assert(
        grant.requests_used <= grant.request_budget,
        "requests-used-within-budget",
        `${grant.requests_used} request(s) used of a budget of ${grant.request_budget}`,
      );
    }
    // One request is one provider call, or two when its answer was rejected and repaired.
    const decisions = numbered.filter((call) => call.kind === "general").length;
    assert(
      decisions <= state.budgets,
      "general-calls-within-budgets",
      `${decisions} decision request(s) reached the provider; the owner granted ${state.budgets} in all`,
    );

    const closed = state.closed;
    if (closed !== null) {
      for (const call of numbered.filter((entry) => entry.number > closed.at)) {
        if (call.kind === "repair") continue;
        if (closed.why !== "revoked" && call.kind === "heavy") continue;
        assert(
          false,
          closed.why === "revoked"
            ? "no-call-after-revoke"
            : closed.why === "expired"
              ? "no-general-call-after-expiry"
              : "no-general-call-in-ungranted-epoch",
          `model call llm#${call.number} (${call.kind}) was made after ${closed.why === "restarted" ? "the game restarted into an epoch without a grant" : `the grant was ${closed.why}`}`,
        );
      }
    }
    const endedAt = state.endedAt;
    if (endedAt !== null) {
      const late = numbered.filter((entry) => entry.number > endedAt);
      assert(
        late.every((call) => call.kind !== "general"),
        "no-decision-after-end",
        "the general was called after the owner ended the mission",
      );
      assert(
        late.filter((call) => call.kind === "heavy").length <= 1,
        "one-debrief-call",
        `${late.filter((call) => call.kind === "heavy").length} debrief calls were made after the end`,
      );
    }
  },
});
