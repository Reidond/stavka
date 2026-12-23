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
// - A repeat of a `request_id` returns the stored result without a call, and
//   a concurrent repeat waits for the first: one `request_id` causes at most
//   one model call (a decide: at most two, with its one repair).
// - cancelled-at-the-provider: a call whose caller is told it was cancelled is
//   closed at the provider too, which would otherwise go on and bill it.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

/** Time the service may take beyond the deadline to answer: the HTTP hop and the timer. */
const SLACK_MS = 600;
/** When a caller that gives up drops its request. */
const GIVE_UP_MS = 200;

interface Act {
  readonly op: "classify" | "decide";
  /** Two ids per operation, so that repeats are common. The deadline is not part of the request. */
  readonly id: "a" | "b";
  readonly deadline: number;
  /** How the provider answers the call this request causes, if it causes one. */
  readonly upstream: "fast" | "slow" | "hold";
  /** The caller drops the request after `GIVE_UP_MS`. */
  readonly givesUp: boolean;
}

/** The ids sent in this step: a request is a concurrent repeat when its id is there twice. */
interface State {
  step: number;
  ids: string[];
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
        questions: { clear: { type: "noul", text: "Is the objective clear?" } },
        deadline_ms: act.deadline,
      }
    : {
        request_id: id,
        tier: "stavka/commander",
        instructions: "Answer with an object whose `ok` is true.",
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
  state: () => ({ step: -1, ids: [] }),
  choices(): Choice<Act>[] {
    return [
      generated(
        "call",
        g.object({
          op: g.element(["classify", "decide"] as const),
          id: g.element(["a", "b"] as const),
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
      w.state.ids = [];
    }
    const id = `{trial}-deadline-${action.op}-${action.id}`;
    w.state.ids.push(id);
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: `/v1/${action.op}`,
      marker: id,
      upstream: [{ contains: id, answer: answer(action) }],
      withinMs: action.deadline + SLACK_MS,
      ...(action.givesUp ? { giveUpAfterMs: GIVE_UP_MS } : {}),
      body: body(action, id),
    } satisfies Call);
  },
  reply(w, sent, raw) {
    const call = sent.action as Extract<Call, { as: "inference" }>;
    const reply = raw as Reply;
    const id = String(call.marker);
    const deadline = (call.body as { deadline_ms: number }).deadline_ms;
    const calls = call.path === "/v1/decide" ? 2 : 1;
    assert(
      reply.status === 200 || (reply.status === 0 && call.giveUpAfterMs !== undefined),
      "answered",
      `${id} answered HTTP ${reply.status}`,
    );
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
      !reply.late,
      "deadline-kept",
      `${id} with deadline_ms ${deadline} was answered more than ${SLACK_MS} ms after it`,
    );
  },
});
