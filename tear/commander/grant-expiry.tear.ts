// Pass 1. A grant's expiry (`PRODUCT.md` section 5.3: a grant has an expiry,
// and the general is not called once it has passed). Every grant here lasts
// 300 ms; the test lets 400 ms pass and then looks for a new decision call.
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

type Act = Base | { readonly op: "wait" };

interface State extends Granted {
  /** Set when the last grant had run out: the highest model call number at that moment. */
  expiredAt: number | null;
}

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
    drive(w, action, send, (id, part) => {
      w.services["llm"]?.reply(id, part);
    });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    heard(w, call, answer);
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
