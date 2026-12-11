// Pass 1. The owner's end and the grant (`PRODUCT.md` section 5.4, "The
// debrief and the grant"): after "End mission" the general is not asked
// again, and the debrief is written with one call to the heavy tier.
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
  newGranted,
  numbered,
  top,
} from "./llm.ts";
import { end, isEnd } from "./mission.ts";

type Act = Base | { readonly op: "end" };

interface State extends Granted {
  /** Set when the owner ended the mission: the highest model call number at that moment. */
  endedAt: number | null;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-end",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ ...newGranted(), endedAt: null }),
  choices: (w): Choice<Act>[] => [
    ...baseChoices(w, { hows: ["valid", "invalid"] }),
    choice<Act>({ op: "end" }, 2),
  ],
  act(w, action) {
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "end") {
      send(end(w.state.game.epoch));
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
    if (isEnd(call) && answer.status === 200) state.endedAt ??= top(state.calls);
  },
  check(w) {
    const endedAt = w.state.endedAt;
    if (endedAt === null) return;
    const late = numbered(w).filter((call) => call.number > endedAt);
    assert(
      late.every((call) => call.kind !== "general"),
      "no-decision-after-end",
      "the general was called after the owner ended the mission",
    );
    const debriefs = late.filter((call) => call.kind === "heavy").length;
    assert(debriefs <= 1, "one-debrief-call", `${debriefs} debrief calls were made after the end`);
  },
});
