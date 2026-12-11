// Pass 1. A grant's budget (`PRODUCT.md` section 5.3, "AI is opt-in per
// mission": a grant pays for at most `request_budget` requests). The owner
// grants, the game ticks, and every model call arrives at the fake service
// `llm`, where the test answers it well, badly, with a refusal, or not at all.
import { assert, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Base,
  baseChoices,
  begin,
  drive,
  GENERAL_ALWAYS_CALLS,
  type Granted,
  grantShown,
  heard,
  newGranted,
  numbered,
} from "./llm.ts";

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Base, Granted, { stavka: typeof stack }>({
  id: "commander-grant-budget",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: newGranted,
  choices: (w): Choice<Base>[] => baseChoices(w, { hows: ["valid", "invalid", "refused"] }),
  act(w, action) {
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    drive(w, action, send, (id, part) => {
      w.services["llm"]?.reply(id, part);
    });
  },
  reply(w, sent, reply) {
    heard(w, sent.action as Call, reply as { status: number; body: unknown });
  },
  check(w) {
    const grant = grantShown(w.snapshots.stavka.detail);
    if (grant !== null) {
      assert(
        grant.requests_used <= grant.request_budget,
        "requests-used-within-budget",
        `${grant.requests_used} request(s) used of a budget of ${grant.request_budget}`,
      );
    }
    // One request is one provider call, or two when its answer was rejected and repaired.
    const decisions = numbered(w).filter((call) => call.kind === "general").length;
    assert(
      decisions <= w.state.budgets,
      "general-calls-within-budgets",
      `${decisions} decision request(s) reached the provider; the owner granted ${w.state.budgets} in all`,
    );
  },
});
