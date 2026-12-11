// Pass 1. The app's Host endpoints (`apps/stavka/README.md` "Host";
// `packages/operator-api/src/host-api.ts`'s documented errors) in front of the
// built host agent, with Podman stood in for at its socket and the tunnel
// between them able to go down or carry a stale bearer. The owner reaches the
// host and nobody else does; the agent's own errors keep their status and
// code; no usable answer becomes the documented state; the agent's bearer
// never leaves the Worker.
import { assert, type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS, SCENARIOS, type Scenario } from "../host-agent/support/agent.ts";
import { CHECK_PREFIX } from "../host-agent/support/fake-podman.ts";
import { observe, settle, type Snap, runIdOf } from "../host-agent/support/host.ts";
import { type Stack, stavka } from "../support/stack.ts";
import { type Answer, errorCode, send, signer, type Signer } from "./support/gate.ts";
import { type Exchange, Tunnel, type TunnelMode } from "./support/tunnel.ts";

const H = "/api/operator/host";
const UNKNOWN_RUN = "r-1796990000-0a0b0c";
const GONE_BUILD = "b-20261130T100000-gone";

type Who = "owner" | "stranger" | "service";

type Act =
  | {
      readonly op: "host";
      readonly who: Who;
      readonly endpoint:
        | "status"
        | "checks"
        | "builds"
        | "install-state"
        | "doctor"
        | "start"
        | "stop"
        | "restart";
    }
  | { readonly op: "check"; readonly who: Who; readonly scenario: Scenario }
  | { readonly op: "get-check"; readonly run: string }
  | { readonly op: "install"; readonly build: string }
  | { readonly op: "exit"; readonly run: string }
  | { readonly op: "tunnel"; readonly mode: TunnelMode };

type Request = {
  readonly who: Who;
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
};

interface Trial {
  readonly stack: Stack;
  readonly signer: Signer;
  readonly agent: Agent;
  readonly tunnel: Tunnel;
  readonly aliases: Map<string, string>;
  /** How many requests the tunnel had carried before the step's request. */
  before: number;
}

const requestOf = (trial: Trial, action: Act): Request | null => {
  switch (action.op) {
    case "host": {
      const paths = {
        status: ["GET", "/status"],
        checks: ["GET", "/checks"],
        builds: ["GET", "/builds"],
        "install-state": ["GET", "/server/addon"],
        doctor: ["GET", "/doctor"],
        start: ["POST", "/server/start"],
        stop: ["POST", "/server/stop"],
        restart: ["POST", "/server/restart"],
      } as const;
      const [method, path] = paths[action.endpoint];
      return { who: action.who, method, path: `${H}${path}` };
    }
    case "check":
      return {
        who: action.who,
        method: "POST",
        path: `${H}/checks`,
        body: { kind: SCENARIOS[action.scenario].kind, scenario: action.scenario },
      };
    case "get-check":
      return {
        who: "owner",
        method: "GET",
        path: `${H}/checks/${runIdOf(trial, action.run) ?? UNKNOWN_RUN}`,
      };
    case "install":
      return {
        who: "owner",
        method: "POST",
        path: `${H}/server/addon/start`,
        body: { build: action.build, wait_seconds: 0 },
      };
    case "exit":
    case "tunnel":
      return null;
  }
};

const proxy = host<Trial, Act, Answer, Snap>({
  async open(ctx) {
    const stack = await stavka();
    const agent = await Agent.start(ctx.seed, { bearer: stack.info.hostBearer });
    const tunnel = await Tunnel.start(agent.url);
    await stack.hostAgentAt(tunnel.url);
    return {
      stack,
      signer: await signer(stack.info),
      agent,
      tunnel,
      aliases: new Map(),
      before: 0,
    };
  },
  async act(trial, action) {
    trial.before = trial.tunnel.exchanges.length;
    if (action.op === "tunnel") {
      trial.tunnel.mode = action.mode;
      return { status: 0, body: null, text: "" };
    }
    if (action.op === "exit") {
      const id = runIdOf(trial, action.run);
      if (id !== undefined) trial.agent.podman.exitCheck(`${CHECK_PREFIX}${id}`, "passed");
      return { status: 0, body: null, text: "" };
    }
    const request = requestOf(trial, action)!;
    return send(trial.stack.info, {
      method: request.method,
      path: request.path,
      transport: "http",
      jwt: await trial.signer.jwt(request.who),
      bearer: "none",
      origin: "none",
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    });
  },
  settle,
  observe,
  async close(trial) {
    await trial.stack.hostAgentAt(null);
    await trial.tunnel.close();
    await trial.agent.close();
  },
});

const LIVE = new Set(["queued", "running"]);
const ok = (status: number): boolean => status >= 200 && status < 300;
const agentCode = (body: unknown): string | null => {
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

export default test<Act, Record<string, never>, { proxy: typeof proxy }>({
  id: "app-host-proxy",
  maxSteps: 10,
  hosts: { proxy },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [];
    for (const endpoint of ["status", "checks", "builds", "install-state", "doctor"] as const) {
      out.push(choice<Act>({ op: "host", who: "owner", endpoint }));
    }
    for (const endpoint of ["start", "stop", "restart"] as const) {
      out.push(choice<Act>({ op: "host", who: "owner", endpoint }));
    }
    out.push(choice<Act>({ op: "host", who: "stranger", endpoint: "stop" }));
    out.push(choice<Act>({ op: "host", who: "service", endpoint: "restart" }));
    out.push(choice<Act>({ op: "check", who: "service", scenario: "smoke" }));
    for (const scenario of ["smoke", "compile", "seize"] as const) {
      out.push(choice<Act>({ op: "check", who: "owner", scenario }, 2));
    }
    out.push(choice<Act>({ op: "get-check", run: "unknown" }));
    for (const run of w.snapshots.proxy.runs)
      out.push(choice<Act>({ op: "get-check", run: run.run }));
    for (const build of [BUILDS[2], GONE_BUILD]) out.push(choice<Act>({ op: "install", build }));
    for (const run of w.snapshots.proxy.runs.filter((entry) => LIVE.has(String(entry.status)))) {
      out.push(choice<Act>({ op: "exit", run: run.run }, 2));
    }
    for (const mode of ["up", "down", "stale-bearer"] as const) {
      out.push(choice<Act>({ op: "tunnel", mode }));
    }
    return out;
  },
  act(w, action) {
    w.hosts.proxy.send(action);
  },
  reply(w, sent, raw) {
    const answer = raw as Answer;
    const action = sent.action as Act;
    const trial = w.apps.proxy;
    if (action.op === "tunnel" || action.op === "exit") return;
    const request = requestOf(trial, action)!;
    const carried: ReadonlyArray<Exchange> = trial.tunnel.exchanges.slice(trial.before);
    const seen = { status: answer.status, code: errorCode(answer.body) };

    assert(
      !answer.text.includes(trial.stack.info.hostBearer),
      "no-bearer-in-body",
      `the app's answer to ${request.method} ${request.path} carries the host agent's bearer`,
    );
    for (const exchange of carried) {
      expect(
        { path: exchange.path, authorization: exchange.authorization },
        "app-sends-its-bearer",
      ).toEqual({ path: exchange.path, authorization: `Bearer ${trial.stack.info.hostBearer}` });
    }
    if (request.who !== "owner") {
      expect({ ...seen, carried: carried.length }, "host-is-owner-only").toEqual({
        status: 403,
        code: "OWNER_REQUIRED",
        carried: 0,
      });
      return;
    }
    const last = carried.at(-1);
    if (last === undefined) {
      // The app refused the request itself, before the host: only for a body it cannot accept.
      assert(
        answer.status === 400,
        "owner-reaches-host",
        `the owner's ${request.method} ${request.path} answered ${answer.status} ${seen.code} without reaching the host`,
      );
      return;
    }
    const isStatus = request.path === `${H}/status`;
    const unreachable = () =>
      isStatus
        ? {
            status: 200,
            reachable: (answer.body as { reachable?: unknown } | null)?.reachable,
            reason: (answer.body as { reason?: unknown } | null)?.reason,
          }
        : seen;
    const expectUnreachable = (name: string, reason: string) =>
      expect(unreachable(), name).toEqual(
        isStatus ? { status: 200, reachable: false, reason } : { status: 502, code: reason },
      );

    if (trial.tunnel.mode === "down") {
      expectUnreachable("tunnel-down-is-unreachable", "HOST_UNREACHABLE");
      return;
    }
    if (last.status === 401) {
      expectUnreachable("refused-bearer-is-host-refused", "HOST_REFUSED");
      return;
    }
    if (ok(last.status)) {
      if (isStatus) {
        expect(
          { status: answer.status, reachable: (answer.body as { reachable?: unknown }).reachable },
          "agent-answer-passes",
        ).toEqual({ status: 200, reachable: true });
      } else {
        expect({ status: answer.status, body: answer.body }, "agent-answer-passes").toEqual({
          status: last.status,
          body: last.body,
        });
      }
      return;
    }
    expect(seen, "agent-errors-pass-through").toEqual({
      status: last.status,
      code: agentCode(last.body),
    });
  },
  check(w) {
    assert(
      !w.apps.proxy.agent.output.includes(w.apps.proxy.stack.info.hostBearer),
      "no-bearer-in-log",
      "the host agent wrote the bearer to its log",
    );
  },
});
