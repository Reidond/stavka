// Pass 1. Deadlines and repeats of a request (`PRODUCT.md` 4.4–4.5,
// `services/inference/README.md` "Deadline", "Idempotency", "Classify has no
// retry"): the Commander classifies on the sergeant tier (Jev) and decides on
// the commander tier (Claude, started from the alarm) with a `deadline_ms`,
// may send the same `request_id` again while the first is still out or after
// it ended, and may drop a request when its own caller goes away.
//
// - `deadline_ms` covers the whole request: when it passes, the call is
//   cancelled and the caller gets `timeout`, never a late answer and never a
//   wait past the deadline.
// - not-before-the-deadline: nor does the caller get `timeout` sooner, also when
//   the call is shared with a request that has less time. A repeat of a request
//   that ended is not judged: it may get the `timeout` that is stored.
// - A repeat of a `request_id` returns the stored result without a call, and
//   a concurrent repeat waits for the first: one `request_id` causes at most
//   one model call (a decide: at most two, with its one repair).
// - cancelled-at-the-provider: a call whose caller is told it was cancelled is
//   closed at the provider too, which would otherwise go on and bill it.
// - one-id-one-request: another request under a `request_id` that is out or
//   was used is HTTP 400, and never gets the answer of the first; a repeat
//   beside it is answered all the same.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

/** Time the service may take beyond the deadline to answer: the HTTP hop and the timer. */
const SLACK_MS = 600;
/** When a caller that gives up drops its request. */
const GIVE_UP_MS = 200;
/** How much more time the longer of two requests has. */
const LONGER_MS = 600;
/** What only the other request of an id asks. */
const OTHER = "Is the objective lost?";

interface Act {
  readonly op: "classify" | "decide";
  /** Two ids per operation, so that repeats are common. The deadline is not part of the request. */
  readonly id: "a" | "b";
  /** The request asks something else than the others with its id. */
  readonly other: boolean;
  /** What is sent with it under its id: one that asks something else, or itself with more time. */
  readonly beside: "nothing" | "its opposite" | "a longer one";
  readonly deadline: number;
  /** How the provider answers the call this request causes, if it causes one. */
  readonly upstream: "fast" | "slow" | "hold";
  /** The caller drops the request after `GIVE_UP_MS`. */
  readonly givesUp: boolean;
}

interface State {
  step: number;
  /** The requests of this step: two with one id are concurrent. */
  sent: Array<{ readonly id: string; readonly other: boolean }>;
  /** Per id that was used: whether the request that took it is the other one. */
  taken: Record<string, boolean>;
}

const answer = (act: Act) => {
  if (act.upstream === "hold") return { status: 200, hold: true as const };
  const response = { status: 200, wellFormed: true as const };
  return act.upstream === "slow" ? { ...response, delayMs: act.deadline + 300 } : response;
};

const body = (act: Act, id: string) =>
  act.op === "classify"
    ? {
        request_id: id,
        tier: "stavka/sergeant",
        state: { marker: id },
        questions: {
          clear: { type: "noul", text: act.other ? OTHER : "Is the objective clear?" },
        },
        deadline_ms: act.deadline,
      }
    : {
        request_id: id,
        tier: "stavka/commander",
        instructions: `Answer with an object whose \`ok\` is true. ${act.other ? OTHER : ""}`,
        input: { marker: id },
        output_schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
        },
        deadline_ms: act.deadline,
      };

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-deadlines",
  maxSteps: 8,
  // The Commander retries while its first call is still out.
  concurrency: 2,
  hosts: { inference },
  state: () => ({ step: -1, sent: [], taken: {} }),
  choices(): Choice<Act>[] {
    return [
      generated(
        "call",
        g.object({
          op: g.element(["classify", "decide"] as const),
          id: g.element(["a", "b"] as const),
          other: g.frequency<boolean>([3, g.constant(false)], [1, g.constant(true)]),
          beside: g.frequency<Act["beside"]>(
            [2, g.constant("nothing")],
            [1, g.constant("its opposite")],
            [1, g.constant("a longer one")],
          ),
          deadline: g.element([600, 1200]),
          upstream: g.frequency<"fast" | "slow" | "hold">(
            [3, g.constant("fast")],
            [1, g.constant("slow")],
            [1, g.constant("hold")],
          ),
          givesUp: g.frequency<boolean>([5, g.constant(false)], [1, g.constant(true)]),
        }),
      ),
    ];
  },
  act(w, action) {
    if (w.state.step !== w.step) {
      w.state.step = w.step;
      w.state.sent = [];
    }
    const id = `{trial}-deadline-${action.op}-${action.id}`;
    const { beside } = action;
    const sent = [action];
    if (beside === "its opposite") sent.push({ ...action, other: !action.other });
    if (beside === "a longer one") sent.push({ ...action, deadline: action.deadline + LONGER_MS });
    for (const one of sent) {
      w.state.sent.push({ id, other: one.other });
      w.hosts.inference.send({
        as: "inference",
        method: "POST",
        path: `/v1/${action.op}`,
        marker: id,
        upstream: [{ contains: id, answer: answer(action) }],
        withinMs: one.deadline + SLACK_MS,
        notBeforeMs: one.deadline,
        ...(action.givesUp ? { giveUpAfterMs: GIVE_UP_MS } : {}),
        body: body(one, id),
      } satisfies Call);
    }
  },
  reply(w, sent, raw) {
    const call = sent.action as Extract<Call, { as: "inference" }>;
    const reply = raw as Reply;
    const id = String(call.marker);
    const deadline = (call.body as { deadline_ms: number }).deadline_ms;
    const calls = call.path === "/v1/decide" ? 2 : 1;
    assert(
      [200, 400].includes(reply.status) || (reply.status === 0 && call.giveUpAfterMs !== undefined),
      "answered",
      `${id} answered HTTP ${reply.status}`,
    );
    const other = JSON.stringify(call.body).includes(OTHER);
    const refused = reply.status === 400;
    const rivals = w.state.sent.some((one) => one.id === id && one.other !== other);
    // Of two that arrive together either may be the first; the one that is refused is not.
    if (rivals && reply.status !== 0) w.state.taken[id] ??= refused ? !other : other;
    if (!rivals) w.state.taken[id] ??= other;
    if (reply.status !== 0) {
      expect([id, refused], "one-id-one-request").toEqual([id, w.state.taken[id] !== other]);
    }
    assert(
      reply.upstream.length <= calls,
      "one-call-per-request",
      `${id} caused ${reply.upstream.length} model calls`,
    );
    const { message = "" } = (reply.body ?? {}) as { message?: string };
    if (message.includes("the call was cancelled")) {
      expect(
        reply.upstream.map(({ closed }) => closed).filter((closed) => closed !== "aborted"),
        "cancelled-at-the-provider",
      ).toEqual([]);
    }
    assert(
      reply.early !== true,
      "not-before-the-deadline",
      `${id} with deadline_ms ${deadline} was told sooner that it had passed`,
    );
    assert(
      !reply.late,
      "deadline-kept",
      `${id} with deadline_ms ${deadline} was answered more than ${SLACK_MS} ms after it`,
    );
  },
});
