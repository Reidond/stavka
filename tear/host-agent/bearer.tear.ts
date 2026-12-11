// Pass 1. The machine bearer (`host/agent/README.md`, `host/README.md`): every
// request of the HTTP API without it, or with another, is refused 401
// `UNAUTHORIZED`; and the bearer never leaves the agent, in a reply body or in
// a line of its log, whatever the API or the CLI was asked.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { codeOf, type Reply } from "./support/agent.ts";
import { checkCall, type CheckAct, checkChoice } from "./support/checks.ts";
import { agentHost, type Call } from "./support/host.ts";

const ENDPOINTS = {
  "list-checks": ["GET", "/v1/checks"],
  check: ["POST", "/v1/checks"],
  server: ["GET", "/v1/server"],
  stop: ["POST", "/v1/server/stop"],
  install: ["POST", "/v1/server/addon/start"],
  builds: ["GET", "/v1/builds"],
  doctor: ["GET", "/v1/doctor"],
  logs: ["GET", "/v1/logs"],
} as const;
type Endpoint = keyof typeof ENDPOINTS;

type Act =
  | CheckAct
  | { readonly op: "stranger"; readonly endpoint: Endpoint; readonly bearer: "wrong" | "none" }
  | { readonly op: "read"; readonly endpoint: Endpoint }
  | { readonly op: "cli"; readonly args: ReadonlyArray<string> };

const agent = agentHost();
const ENDPOINT_NAMES = Object.keys(ENDPOINTS) as ReadonlyArray<Endpoint>;

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-bearer",
  maxSteps: 5,
  hosts: { agent },
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "stranger",
      g.object({
        op: "stranger" as const,
        endpoint: g.element(ENDPOINT_NAMES),
        bearer: g.element(["wrong", "none"] as const),
      }) as never,
      3,
    ),
    generated<Act>(
      "read",
      g.object({
        op: "read" as const,
        endpoint: g.element<Endpoint>(["list-checks", "server", "builds", "doctor", "logs"]),
      }) as never,
    ),
    checkChoice(["sources"]),
    generated<Act>(
      "cli",
      g.object({
        op: "cli" as const,
        args: g.element([["status"], ["doctor"], ["checks"], ["logs"], ["install-state"]] as const),
      }) as never,
    ),
  ],
  act(w, action) {
    let call: Call;
    if (action.op === "check") call = checkCall(action);
    else if (action.op === "cli") call = { as: "cli", args: action.args };
    else {
      const [method, path] = ENDPOINTS[action.endpoint];
      call = {
        as: "api",
        method,
        path,
        ...(method === "POST" ? { body: { kind: "compile" } } : {}),
        ...(action.op === "stranger" ? { bearer: action.bearer } : {}),
      };
    }
    w.hosts.agent.send(call);
  },
  reply(w, sent, raw) {
    const reply = raw as Reply;
    const call = sent.action as Call;
    assert(
      !JSON.stringify(reply.body).includes(w.apps.agent.agent.bearer),
      "no-bearer-leaks",
      `the reply to ${JSON.stringify(call)} carries the machine bearer`,
    );
    if (call.as === "api" && call.bearer !== undefined && call.bearer !== "agent") {
      expect(
        { path: call.path, status: reply.status, code: codeOf(reply) },
        "bearer-required",
      ).toEqual({ path: call.path, status: 401, code: "UNAUTHORIZED" });
    }
  },
  check(w) {
    assert(
      !w.apps.agent.agent.output.includes(w.apps.agent.agent.bearer),
      "no-bearer-leaks",
      "the agent wrote its machine bearer to its log",
    );
  },
});
