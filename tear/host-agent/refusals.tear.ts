// Pass 1. A request the contract refuses (`packages/host-api/README.md`: an id
// that is no slug, a limit out of range, an unknown word, a body that is
// missing or no object) is answered 400 with the documented error body, says
// which part is wrong, and starts nothing. Without the bearer it is 401.
import { type Choice, expect, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import { codeOf, type Reply } from "./support/agent.ts";
import { agentHost } from "./support/host.ts";

const REFUSED = {
  "check-of-no-kind": ["POST", "/v1/checks", {}, "body"],
  "check-unknown-kind": ["POST", "/v1/checks", { kind: "nope" }, "body"],
  "check-no-object": ["POST", "/v1/checks", "compile", "body"],
  "check-no-body": ["POST", "/v1/checks", undefined, "body"],
  "install-path": ["POST", "/v1/server/addon", { build: "../x" }, "body"],
  "install-long-wait": [
    "POST",
    "/v1/server/addon/start",
    { build: "b-1", wait_seconds: 9999 },
    "body",
  ],
  "run-path": ["GET", "/v1/checks/..%2Fx", undefined, "path"],
  "logs-unknown-source": ["GET", "/v1/logs?source=nope", undefined, "query"],
  "logs-too-many": ["GET", "/v1/logs?limit=501", undefined, "query"],
} as const;
type Refused = keyof typeof REFUSED;

interface Act {
  readonly request: Refused;
  readonly bearer: "agent" | "none";
}

const agent = agentHost();

/** The agent refuses with an empty 400: issue #126. */
const ISSUE = "https://github.com/Reidond/stavka/issues/126";

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-refusals",
  maxSteps: 6,
  hosts: { agent },
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "refused",
      g.object({
        request: g.element(Object.keys(REFUSED) as ReadonlyArray<Refused>),
        bearer: g.element(["agent", "agent", "none"] as const),
      }) as never,
    ),
  ],
  act(w, action) {
    const [method, path, body] = REFUSED[action.request];
    w.hosts.agent.send({
      as: "api",
      method,
      path,
      bearer: action.bearer,
      ...(body === undefined ? {} : { body }),
    });
  },
  reply(_w, sent, raw) {
    const call = sent.action as { readonly path: string; readonly bearer: Act["bearer"] };
    const reply = raw as Reply;
    const message = String((reply.body as { readonly message?: unknown } | null)?.message);
    if (reply.status === 400 && codeOf(reply) === null) {
      knownBug("a-refusal-has-the-error-body", { issue: ISSUE });
    }
    const part = Object.values(REFUSED).find(([, path]) => path === call.path)?.[3];
    expect(
      {
        status: reply.status,
        code: codeOf(reply),
        names: message.includes(`the request's ${part}`),
      },
      "a-refusal-has-the-error-body",
    ).toEqual(
      call.bearer === "none"
        ? { status: 401, code: "UNAUTHORIZED", names: false }
        : { status: 400, code: "BAD_REQUEST", names: true },
    );
  },
  check(w) {
    const snap = w.snapshots.agent;
    expect(
      { runs: snap.runs.length, install: snap.install, locks: snap.locks },
      "a-refusal-starts-nothing",
    ).toEqual({ runs: 0, install: null, locks: [] });
  },
});
