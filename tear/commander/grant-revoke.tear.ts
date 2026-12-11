// Pass 1. Revoking a grant (`PRODUCT.md` section 5.3: the owner can revoke at
// any time, and no model is called for the session after that until a new
// grant). Calls already on the wire may still be answered; the one repair of
// a rejected answer belongs to the request that was already paid for.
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

type Act = Base | { readonly op: "revoke" };

interface State extends Granted {
  /** Set when the grant was revoked: the highest model call number at that moment. */
  revokedAt: number | null;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-revoke",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ ...newGranted(), revokedAt: null }),
  choices: (w): Choice<Act>[] => [
    // A budget of 6 is not used up before the owner revokes.
    ...baseChoices(w, { hows: ["valid", "invalid"], budgets: [1, 6] }),
    choice<Act>({ op: "revoke" }, 2),
  ],
  act(w, action) {
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "revoke") {
      send({ as: "operator", method: "DELETE", path: "{session}/grant" });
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
    if (call.as !== "operator" || answer.status !== 200) return;
    if (isGrant(call)) state.revokedAt = null;
    // A grant given in the same round may have landed after this revoke.
    else state.revokedAt = state.grantStep === w.step ? null : top(state.calls);
  },
  check(w) {
    const revokedAt = w.state.revokedAt;
    if (revokedAt === null) return;
    for (const call of numbered(w)) {
      assert(
        call.number <= revokedAt || call.kind === "repair",
        "no-call-after-revoke",
        `model call llm#${call.number} (${call.kind}) was made after the grant was revoked`,
      );
    }
  },
});
