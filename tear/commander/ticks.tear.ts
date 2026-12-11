// Pass 1. The tick contract as the game sees it through the app's ingress
// (`PRODUCT.md` section 5.2): a tick is answered with its own id, a repeated
// tick gets the same reply, and a delta that does not follow the last
// acknowledged tick is answered with `request_full_snapshot` and no commands.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { deltaTick, fullTick, group, tickReply } from "../support/wire.ts";

type Act =
  | { readonly op: "full" }
  | { readonly op: "delta" }
  /** A delta that skips a tick id, so its `since_tick` was never acknowledged. */
  | { readonly op: "gap" }
  /** The last tick again, byte for byte, as the addon retries one. */
  | { readonly op: "repeat" };

/** Only what the Commander cannot tell the game: what the game itself sent. */
interface State {
  next: number;
  acked: number | null;
  last: { tickId: number; body: Record<string, unknown>; reply: unknown } | null;
}

const EPOCH = 1;
const GROUPS = [group("g-alpha", 0), group("g-bravo", 1)];

// The rule commander decides a quarter second after a tick instead of 45 s.
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-ticks",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ next: 0, acked: null, last: null }),
  choices(w): Choice<Act>[] {
    if (w.state.acked === null) return [choice<Act>({ op: "full" })];
    return [
      choice<Act>({ op: "delta" }, 3),
      choice<Act>({ op: "full" }),
      choice<Act>({ op: "gap" }),
      choice<Act>({ op: "repeat" }, 2),
    ];
  },
  act(w, action) {
    const { state } = w;
    let body: Record<string, unknown>;
    if (action.op === "repeat" && state.last !== null) {
      body = state.last.body;
    } else if (action.op === "full" || state.acked === null) {
      body = fullTick({ epoch: EPOCH, tickId: state.next, groups: GROUPS });
      state.next += 1;
    } else if (action.op === "delta") {
      body = deltaTick({ epoch: EPOCH, tickId: state.next, sinceTick: state.acked });
      state.next += 1;
    } else {
      body = deltaTick({ epoch: EPOCH, tickId: state.next + 1, sinceTick: state.next });
      state.next += 2;
    }
    w.hosts.stavka.send({ as: "game", call: "tick", body });
  },
  reply(w, sent, reply) {
    const call = sent.action as Extract<Call, { as: "game" }>;
    const answer = reply as { status: number; body: unknown };
    const tickId = call.body["tick_id"] as number;
    const tick = tickReply(answer);
    assert(tick !== null, "tick-answered", `tick ${tickId} was answered ${answer.status}`);
    expect(tick.tick_id, "tick-echo").toEqual(tickId);
    const { last, acked } = w.state;
    if (last !== null && last.tickId === tickId) {
      expect(answer.body, "repeat-same-reply").toEqual(last.reply);
      return;
    }
    if (call.body["type"] === "delta" && call.body["since_tick"] !== acked) {
      assert(
        tick.request_full_snapshot && tick.commands.length === 0,
        "gap-requests-full",
        `a delta since tick ${String(call.body["since_tick"])} after tick ${String(acked)} was applied`,
      );
    }
    w.state.acked = tickId;
    w.state.last = { tickId, body: { ...call.body }, reply: answer.body };
  },
});
