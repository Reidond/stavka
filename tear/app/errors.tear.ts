// Pass 1. How the app refuses (`packages/operator-api/README.md`,
// `apps/stavka/README.md`): every error is the envelope
// `{ error: { code, message } }`, and the owner's writes from another origin
// are refused 403 `CROSS_ORIGIN`.
import { assert, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { BARE_400, BARE_400_ISSUE } from "../support/known-bugs.ts";
import {
  appHost,
  type Call,
  callOf,
  methodOf,
  ok,
  OPERATOR_WRITES,
  ROUTES,
} from "./support/app.ts";
import { type Answer, errorCode } from "./support/gate.ts";

const app = appHost();

export default test<Call, undefined, { app: typeof app }>({
  id: "app-error-envelope",
  maxSteps: 10,
  hosts: { app },
  choices: (): Choice<Call>[] => [
    callOf("owner-write", OPERATOR_WRITES, ["owner"]),
    callOf("write", OPERATOR_WRITES),
    callOf("unknown", ["unknown-api"]),
  ],
  act(w, call) {
    w.hosts.app.send(call);
  },
  reply(_w, sent, raw) {
    const answer = raw as Answer;
    const call = sent.action as Call;
    const route = ROUTES[call.route];
    const what = `${methodOf(call)} ${route.path} as ${call.identity}`;
    if (!ok(answer.status) && answer.status !== 101) {
      if (answer.status === 400 && answer.text === "" && "body" in route) {
        knownBug(BARE_400, { issue: BARE_400_ISSUE });
      }
      assert(
        errorCode(answer.body) !== null,
        "error-envelope",
        `${what} answered ${answer.status} without { error: { code, message } }: ${answer.text.slice(0, 200)}`,
      );
    }
    if (
      call.identity === "owner" &&
      call.origin === "foreign" &&
      OPERATOR_WRITES.includes(call.route)
    ) {
      expect({ status: answer.status, code: errorCode(answer.body) }, "same-origin-writes").toEqual(
        { status: 403, code: "CROSS_ORIGIN" },
      );
    }
  },
});
