// Pass 1. The game ingress (`apps/stavka/README.md`, `PRODUCT.md` section 6)
// takes a request only with the game server's Access service token and the
// machine bearer together: a person's identity, a missing or wrong bearer is
// refused 401 or 403 with the code that names what was missing. No answer
// carries the machine bearer, the Host agent's bearer, the Access audience or
// key, or the request's own JWT.
import { assert, type Choice, expect, test } from "@anomaly/tear/mbt";

import { appHost, type Call, callOf, ROUTES } from "./support/app.ts";
import { type Answer, errorCode, REFUSED } from "./support/gate.ts";

const app = appHost();
/** Every route the game calls: each one has the gate of its own. */
const INGRESS = ["connect", "map", "tick", "disconnect"] as const;

export default test<Call, undefined, { app: typeof app }>({
  id: "app-game-ingress",
  maxSteps: 10,
  hosts: { app },
  choices: (): Choice<Call>[] => [
    callOf("ingress", INGRESS),
    // The game server's own token, with any bearer.
    callOf("as-game", INGRESS, ["service"]),
  ],
  act(w, call) {
    w.hosts.app.send(call);
  },
  reply(w, sent, raw) {
    const answer = raw as Answer;
    const call = sent.action as Call;
    // Without both, the request is refused, and the refusal names what was missing.
    const refusal = REFUSED.has(call.identity)
      ? { status: 401, code: "ACCESS_REQUIRED" }
      : call.identity !== "service"
        ? { status: 403, code: "SERVICE_TOKEN_REQUIRED" }
        : call.bearer !== "game"
          ? { status: 401, code: "MACHINE_AUTH_REQUIRED" }
          : null;
    if (refusal === null) {
      assert(
        answer.status !== 401 && answer.status !== 403,
        "ingress-needs-token-and-bearer",
        `${ROUTES[call.route].path} refused the game server: ${answer.status} ${answer.text.slice(0, 200)}`,
      );
    } else {
      expect(
        {
          identity: call.identity,
          bearer: call.bearer,
          status: answer.status,
          code: errorCode(answer.body),
        },
        "ingress-needs-token-and-bearer",
      ).toEqual({ identity: call.identity, bearer: call.bearer, ...refusal });
    }
    const info = w.apps.app.stack.info;
    const jwt = w.apps.app.jwt;
    const secrets = [info.gameBearer, info.hostBearer, info.audience, String(info.privateJwk.d)];
    if (jwt !== null) secrets.push(jwt);
    assert(
      secrets.every((secret) => !answer.text.includes(secret)),
      "no-secret-in-body",
      `the answer to ${call.identity} carries a secret or the request's JWT`,
    );
  },
});
