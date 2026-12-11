// Pass 1. The mode switch and the grant's counter (`PRODUCT.md` section 5.3):
// the owner cannot turn the general on for a session that never had a grant,
// and what a grant has used does not go back down while the owner switches
// between the rule commander and the general.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { errorCode } from "../support/wire.ts";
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
} from "./llm.ts";

type Act = Base | { readonly op: "mode"; readonly mode: "rule" | "llm" };

interface State extends Granted {
  /** `requests_used` of the grant the owner's view last showed, with the step of that grant. */
  used: { value: number; grantStep: number } | null;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-mode",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ ...newGranted(), used: null }),
  choices: (w): Choice<Act>[] => [
    ...baseChoices(w, { hows: ["valid", "invalid"] }),
    choice<Act>({ op: "mode", mode: "rule" }, 2),
    choice<Act>({ op: "mode", mode: "llm" }, 2),
  ],
  act(w, action) {
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "mode") {
      const body = { mode: action.mode };
      send({ as: "operator", method: "PUT", path: "{session}/mode", body });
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
    if (call.as === "operator" && call.body?.["mode"] === "llm" && state.budgets === 0) {
      assert(
        // 404 while the game has not connected the session yet.
        errorCode(answer) === "GRANT_REQUIRED" || errorCode(answer) === "SESSION_NOT_FOUND",
        "llm-mode-needs-grant",
        `llm mode without any grant was answered ${answer.status}`,
      );
    }
    // The owner's view after this step, read once everything was quiet.
    const grant = grantShown(w.snapshots.stavka.detail);
    const before = state.used;
    state.used = grant === null ? null : { value: grant.requests_used, grantStep: state.grantStep };
    if (grant === null || before === null) return;
    if (before.grantStep !== state.grantStep || state.grantStep === w.step) return;
    assert(
      grant.requests_used >= before.value,
      "requests-used-never-decreases",
      `requests_used went from ${before.value} to ${grant.requests_used} under one grant`,
    );
  },
});
