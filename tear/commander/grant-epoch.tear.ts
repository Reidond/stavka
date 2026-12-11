// Pass 1. A grant is for one mission epoch (`PRODUCT.md` section 5.3, "AI is
// opt-in per mission"): when the game restarts into the next epoch, the
// general is not called until the owner grants again.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { restart } from "./game.ts";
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

type Act = Base | { readonly op: "restart" };

interface State extends Granted {
  /** Set when the game restarted without a grant: the highest model call number at that moment. */
  restartedAt: number | null;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-epoch",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ ...newGranted(), restartedAt: null }),
  choices: (w): Choice<Act>[] => [
    ...baseChoices(w, { hows: ["valid", "invalid"] }),
    choice<Act>({ op: "restart" }, 2),
  ],
  act(w, action) {
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "restart") {
      send(restart(w.state.game));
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
    if (answer.status !== 200) return;
    if (isGrant(call)) state.restartedAt = null;
    if (call.as === "game" && call.call === "connect") {
      // A grant given in the same round may be for the new epoch.
      state.restartedAt = state.grantStep === w.step ? null : top(state.calls);
    }
  },
  check(w) {
    const restartedAt = w.state.restartedAt;
    if (restartedAt === null) return;
    for (const call of numbered(w)) {
      // The epoch that is over may still get its debrief and the repair of an answer.
      assert(
        call.number <= restartedAt || call.kind === "repair" || call.kind === "heavy",
        "no-general-call-in-ungranted-epoch",
        `model call llm#${call.number} (${call.kind}) was made after the game restarted into an epoch without a grant`,
      );
    }
  },
});
