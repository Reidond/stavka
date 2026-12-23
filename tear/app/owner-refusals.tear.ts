// Pass 1. What the owner is told when a session cannot do what they asked
// (`packages/commander-api/README.md`): the Commander's refusals reach them
// through the app with their status and code, and a grant carries the address
// Access signed them in with.
//
// - refused-by-its-reason: each request that cannot be done is answered with
//   the documented status and code for its reason.
// - granted-by-the-owner: a grant that is taken names the owner.
import { type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";

import { FACTION, type HttpReply, type Stack, stavka } from "../support/stack.ts";
import { connect, errorCode } from "../support/wire.ts";

/** The mission's epoch; the one before it has been left. */
const EPOCH = 2;
const OLD = 1;

/** One request of the owner. `{session}` in the path is the trial's session. */
interface Ask {
  readonly method: "GET" | "PUT" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: Readonly<Record<string, unknown>>;
}
const grant = (epoch: number): Ask => ({
  method: "PUT",
  path: "{session}/grant",
  body: { mission_epoch: epoch, request_budget: 3 },
});

const ASKED = {
  grant: grant(EPOCH),
  revoke: { method: "DELETE", path: "{session}/grant" },
  "grant of an old epoch": grant(OLD),
  "end of an old epoch": { method: "POST", path: "{session}/end", body: { mission_epoch: OLD } },
  "rewrite of an epoch that is not on record": {
    method: "POST",
    path: "{session}/debrief/rewrite",
    body: { mission_epoch: OLD },
  },
  "rewrite of an epoch to come": {
    method: "POST",
    path: "{session}/debrief/rewrite",
    body: { mission_epoch: EPOCH + 1 },
  },
  "unknown match": { method: "GET", path: `{session}/matches/${OLD}` },
  "model mode without a grant": { method: "PUT", path: "{session}/mode", body: { mode: "llm" } },
  "forget while the game is connected": { method: "DELETE", path: "{session}" },
  "unknown session": { method: "GET", path: `/sessions/no-such-session/factions/${FACTION}` },
  "unknown decision": { method: "GET", path: "{session}/decisions/no-such-decision" },
} as const satisfies Readonly<Record<string, Ask>>;
type Asked = keyof typeof ASKED;

const STALE = { status: 409, code: "STALE_EPOCH" };
const REFUSED: Partial<Record<Asked, { readonly status: number; readonly code: string }>> = {
  "grant of an old epoch": STALE,
  "end of an old epoch": STALE,
  "rewrite of an epoch that is not on record": { status: 400, code: "BAD_REQUEST" },
  "rewrite of an epoch to come": STALE,
  "unknown match": { status: 404, code: "MATCH_NOT_FOUND" },
  "model mode without a grant": { status: 409, code: "GRANT_REQUIRED" },
  "forget while the game is connected": { status: 409, code: "SESSION_CONNECTED" },
  "unknown session": { status: 404, code: "SESSION_NOT_FOUND" },
  "unknown decision": { status: 404, code: "DECISION_NOT_FOUND" },
};

interface Trial {
  readonly stack: Stack;
  readonly session: string;
}

/** The app over one connected session, asked as the owner. */
const app = host<Trial, Asked, HttpReply, null>({
  async open() {
    const stack = await stavka();
    const session = stack.nextSession();
    const connected = await stack.game("connect", { ...connect(EPOCH), session_id: session });
    if (connected.status !== 200) throw new Error(`connect answered ${connected.status}`);
    return { stack, session };
  },
  act({ stack, session }, asked) {
    const { method, path, body }: Ask = ASKED[asked];
    const until = asked.startsWith("grant") ? { expires_at_ms: Date.now() + 600_000 } : {};
    return stack.operator(
      method,
      path.replace("{session}", `/sessions/${session}/factions/${FACTION}`),
      body === undefined ? undefined : { ...body, ...until },
    );
  },
  observe: () => null,
  close: () => undefined,
});

export default test<Asked, { granted: boolean }, { app: typeof app }>({
  id: "app-owner-refusals",
  maxSteps: 10,
  hosts: { app },
  state: () => ({ granted: false }),
  choices: (w): Choice<Asked>[] =>
    (Object.keys(ASKED) as Asked[])
      .filter((asked) => asked !== "model mode without a grant" || !w.state.granted)
      .map((asked) => choice(asked)),
  act(w, asked) {
    if (asked === "grant" || asked === "revoke") w.state.granted = asked === "grant";
    w.hosts.app.send(asked);
  },
  reply(_w, sent, raw) {
    const answer = raw as HttpReply;
    const asked = sent.action as Asked;
    expect({ status: answer.status, code: errorCode(answer) }, "refused-by-its-reason").toEqual(
      REFUSED[asked] ?? { status: 200, code: null },
    );
    if (asked === "grant") {
      const { grant: taken } = answer.body as { grant: { granted_by: string } };
      expect(taken.granted_by, "granted-by-the-owner").toEqual("owner@tear.test");
    }
  },
});
