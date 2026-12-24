// Pass 1. Calls that never leave the service (`services/inference/README.md`
// "Configuration", "Observed provider state"): a call, and its repair, waits for
// the service's alarm to send it, and an alarm can be late. The deadline then
// passes, or half of it, and the provider never had the request.
//
// - told-by-what-was-sent: the Models page's provider line is how the last call
//   that the provider received ended. A call that was not sent changes nothing
//   in it, and one whose repair was not sent says that the provider answered.
// - counted-as-not-started: the page counts each call that the alarm did not
//   send in time, whichever of the two limits ended it.
// - says-it-was-not-sent: a caller told that its deadline passed is told so when
//   the provider was not what it waited for.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

interface Timing {
  readonly deadline: number;
  /** How late the alarm is. */
  readonly late?: number;
  /** How long the provider takes to answer. */
  readonly delay?: number;
}

/**
 * How a decision ends. The alarm of an `unsent` one comes after its deadline,
 * that of an `unstarted` one after half of it. A `repair` is asked for after an
 * answer that does not fit the schema, and it is its alarm that is late.
 */
const ENDS: Readonly<Record<string, Timing>> = {
  answered: { deadline: 5000 },
  down: { deadline: 5000 },
  unsent: { deadline: 100, late: 600 },
  unstarted: { deadline: 1200, late: 900 },
  "repair-unsent": { deadline: 2000, late: 2200, delay: 1100 },
  "repair-unstarted": { deadline: 1200, late: 1400 },
};

interface Act {
  readonly op: "decide";
  readonly end: string;
}

interface State {
  sent: number;
  end: string | null;
  notStarted: number;
  /** What the last call that the provider received came to; `null` before one. */
  last: "ok" | "failed" | null;
}

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-unsent-calls",
  maxSteps: 6,
  hosts: { inference },
  state: () => ({ sent: 0, end: null, notStarted: 0, last: null }),
  choices: (): Choice<Act>[] => [
    generated("decide", g.object({ op: "decide" as const, end: g.element(Object.keys(ENDS)) })),
  ],
  act(w, { end }) {
    w.state.sent += 1;
    w.state.end = end;
    const id = `{trial}-unsent-${w.state.sent}`;
    const { deadline, late, delay = 0 } = ENDS[end] as Timing;
    const repair = end.startsWith("repair");
    if (late !== undefined) w.state.notStarted += 1;
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: "/v1/decide",
      marker: id,
      ...(late === undefined ? {} : { lateAlarmMs: late }),
      ...(repair ? { lateRepair: true as const } : {}),
      upstream: [
        {
          contains: id,
          answer:
            end === "down"
              ? { status: 500, text: "Internal server error" }
              : {
                  status: 200,
                  delayMs: delay,
                  json: {
                    content: [{ type: "text", text: repair ? '{"ok": 1}' : '{"ok": true}' }],
                    stop_reason: "end_turn",
                    usage: { input_tokens: 100, output_tokens: 10 },
                  },
                },
        },
      ],
      body: {
        request_id: id,
        tier: "stavka/commander",
        instructions: "Answer with an object whose `ok` is true.",
        input: { marker: id },
        output_schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
        },
        deadline_ms: deadline,
      },
    } satisfies Call);
  },
  reply(w, _sent, raw) {
    const { status, body, upstream } = raw as Reply;
    expect(status, "answered").toEqual(200);
    const { status: ended, message = "" } = body as { status: string; message?: string };
    const last = upstream.at(-1);
    if (
      w.state.end?.startsWith("repair") === true &&
      last !== undefined &&
      last.closed !== "answered"
    ) {
      // On a machine that stood still the deadline ended the call itself, which the provider
      // had, and no repair waited. When not even the call was sent, that is what is counted.
      w.state.notStarted -= 1;
    } else if (ended === "timeout") {
      const what = upstream.length === 0 ? "it" : "its repair";
      expect(message.split("; ")[1], "says-it-was-not-sent").toEqual(
        `the call was cancelled before ${what} was sent`,
      );
    }
    if (last === undefined) return;
    w.state.last = w.state.end === "down" || last.closed !== "answered" ? "failed" : "ok";
  },
  check(w) {
    const { providers, notStarted } = w.snapshots.inference;
    expect(providers["anthropic"] ?? null, "told-by-what-was-sent").toEqual(w.state.last);
    expect(notStarted, "counted-as-not-started").toEqual(w.state.notStarted);
  },
});
