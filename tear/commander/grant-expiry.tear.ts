// Pass 1. A grant's expiry (`PRODUCT.md` section 5.3: a grant has an expiry,
// and the general is not called once it has passed). Every grant here lasts
// 300 ms; the test lets 400 ms pass and then looks for a new decision call. One
// that is over before it is given is refused, so that nobody waits for a general
// who never comes.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Base,
  baseChoices,
  begin,
  drive,
  GENERAL_ALWAYS_CALLS,
  type Granted,
  heard,
  isGrant,
  newGranted,
  numbered,
  top,
} from "./llm.ts";
import { grant } from "./provider.ts";

type Act = Base | { readonly op: "wait" } | { readonly op: "past" };

interface State extends Granted {
  /** Set when the last grant had run out: the highest model call number at that moment. */
  expiredAt: number | null;
}

/** Such as an owner sends whose computer has the wrong time. */
const HOUR = 3_600_000;
const isPast = (call: Call): boolean =>
  call.as === "operator" && Number(call.body?.["expires_in_ms"]) < 0;

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-expiry",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ ...newGranted(), expiredAt: null }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = baseChoices(w, { hows: ["valid", "invalid"], short: true });
    if (w.state.budgets > 0 && w.state.expiredAt === null) out.push(choice<Act>({ op: "wait" }, 3));
    if (w.state.game.acked !== null) out.push(choice<Act>({ op: "past" }));
    return out;
  },
  act(w, action) {
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "wait") {
      send({ as: "wait", ms: 400 });
      return;
    }
    if (action.op === "past") {
      send(grant(w.state.game.epoch, 1, -HOUR));
      return;
    }
    drive(w, action, send, (id, part) => {
      w.services["llm"]?.reply(id, part);
    });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    heard(w, call, answer);
    if (isGrant(call) && isPast(call)) {
      assert(
        answer.status === 400,
        "a-grant-that-is-over-is-refused",
        `a grant that ended an hour ago was answered ${answer.status}`,
      );
      return;
    }
    if (isGrant(call) && answer.status === 200) state.expiredAt = null;
    // 400 ms after a 300 ms grant of an earlier step: it has run out.
    if (call.as === "wait" && state.grantStep < w.step) state.expiredAt ??= top(state.calls);
  },
  check(w) {
    const expiredAt = w.state.expiredAt;
    if (expiredAt === null) return;
    for (const call of numbered(w)) {
      // The debrief is not the general's, and a repair belongs to a request made in time.
      assert(
        call.number <= expiredAt || call.kind === "repair" || call.kind === "heavy",
        "no-general-call-after-expiry",
        `model call llm#${call.number} (${call.kind}) was made after the grant had expired`,
      );
    }
  },
});
