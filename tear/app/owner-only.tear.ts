// Pass 1. The operator API is the owner's alone (`apps/stavka/README.md`,
// `PRODUCT.md` section 7): no operator endpoint answers 2xx to anyone but the
// owner, whether the request carries a stranger's identity, the game server's
// service token or the machine bearer. AGENTS.md: Access verification holds
// for HTTP and WebSocket upgrades alike, so an expired, forged or otherwise
// unverifiable token is refused either way.
import { assert, type Choice, expect, test } from "@anomaly/tear/mbt";

import {
  appHost,
  type Call,
  callOf,
  methodOf,
  ok,
  OPERATOR_READS,
  OPERATOR_WRITES,
  ROUTES,
} from "./support/app.ts";
import { type Answer, errorCode, REFUSED } from "./support/gate.ts";

const app = appHost();

export default test<Call, undefined, { app: typeof app }>({
  id: "app-owner-only",
  maxSteps: 10,
  hosts: { app },
  choices: (): Choice<Call>[] => [callOf("read", OPERATOR_READS), callOf("write", OPERATOR_WRITES)],
  act(w, call) {
    w.hosts.app.send(call);
  },
  reply(_w, sent, raw) {
    const answer = raw as Answer;
    const call = sent.action as Call;
    const what = `${methodOf(call)} ${ROUTES[call.route].path} (${call.transport})`;
    assert(
      !ok(answer.status) || call.identity === "owner",
      "owner-only",
      `${what} answered ${answer.status} to ${call.identity} with bearer ${call.bearer}`,
    );
    if (REFUSED.has(call.identity)) {
      expect(
        { identity: call.identity, status: answer.status, code: errorCode(answer.body) },
        "access-required",
      ).toEqual({ identity: call.identity, status: 401, code: "ACCESS_REQUIRED" });
    }
  },
});
