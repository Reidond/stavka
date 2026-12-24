// Pass 1. The app's Host endpoints (`apps/stavka/README.md` "Host";
// `packages/operator-api/src/host-api.ts`'s documented errors) in front of the
// built host agent, with Podman stood in for at its socket and the tunnel
// between them able to go down or carry a stale bearer. Nobody but the owner
// reaches the host, and what the host did becomes the documented answer: the
// agent's answers and errors keep their status and code, a tunnel that is down
// is `HOST_UNREACHABLE` and a refused bearer `HOST_REFUSED`. The host is asked
// for what the owner asked for, by the table of `packages/host-api/README.md`,
// and a log with the same query.
import { type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS, SCENARIOS, type Scenario } from "../host-agent/support/agent.ts";
import { observe, settle, type Snap } from "../host-agent/support/host.ts";
import { type Stack, stavka } from "../support/stack.ts";
import { type Answer, errorCode, send, signer, type Signer } from "./support/gate.ts";
import { type Exchange, Tunnel, type TunnelMode } from "../support/tunnel.ts";

const H = "/api/operator/host";
const GONE_BUILD = "b-20261130T100000-gone";
/** A run id as the agent makes them, of a run it does not have. */
const GONE_RUN = "r-1796083200-0dead0";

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
        | "gone-run"
        | "start"
        | "stop"
        | "restart";
    }
  | { readonly op: "check"; readonly who: Who; readonly scenario: Scenario }
  | { readonly op: "install"; readonly build: string }
  | { readonly op: "logs"; readonly query: Readonly<Record<string, string>> }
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
  /** run_id → alias, as the host agent harness names runs. */
  readonly aliases: Map<string, string>;
  /** How many requests the tunnel had carried before the step's request. */
  before: number;
}

const requestOf = (action: Act): Request | null => {
  switch (action.op) {
    case "host": {
      const paths = {
        status: ["GET", "/status"],
        checks: ["GET", "/checks"],
        builds: ["GET", "/builds"],
        "install-state": ["GET", "/server/addon"],
        doctor: ["GET", "/doctor"],
        "gone-run": ["GET", `/checks/${GONE_RUN}`],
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
    case "install":
      return {
        who: "owner",
        method: "POST",
        path: `${H}/server/addon/start`,
        body: { build: action.build, wait_seconds: 0 },
      };
    case "logs":
      return {
        who: "owner",
        method: "GET",
        path: `${H}/logs?${new URLSearchParams(action.query)}`,
      };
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
    const request = requestOf(action)!;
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

/** The agent's own endpoint for one of the app's. */
const agentRoute = ({ method, path }: Request): string => {
  const { pathname } = new URL(path, "http://app");
  return `${method} /v1${pathname === `${H}/status` ? "/server" : pathname.slice(H.length)}`;
};

const ok = (status: number): boolean => status >= 200 && status < 300;
const agentCode = (body: unknown): string | null => {
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

export default test<Act, Record<string, never>, { proxy: typeof proxy }>({
  id: "app-host-proxy",
  maxSteps: 6,
  hosts: { proxy },
  state: () => ({}),
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "host",
      g.object({
        op: "host" as const,
        who: g.frequency<Who>(
          [3, g.constant("owner")],
          [1, g.element<Who>(["stranger", "service"])],
        ),
        endpoint: g.element([
          "status",
          "checks",
          "builds",
          "install-state",
          "doctor",
          "gone-run",
          "start",
          "stop",
          "restart",
        ] as const),
      }) as never,
    ),
    // Drawn often: a server that restarts for `Start` or stays down for `Restart` ends an evening.
    generated<Act>(
      "lifecycle",
      g.object({
        op: "host" as const,
        who: g.constant<Who>("owner"),
        endpoint: g.element(["start", "stop", "restart"] as const),
      }) as never,
      3,
    ),
    generated<Act>(
      "check",
      g.object({
        op: "check" as const,
        who: g.frequency<Who>([3, g.constant("owner")], [1, g.constant("service")]),
        scenario: g.element<Scenario>(["smoke", "compile", "seize"]),
      }) as never,
    ),
    generated<Act>(
      "install",
      g.object({ op: "install" as const, build: g.element([BUILDS[2], GONE_BUILD]) }) as never,
    ),
    generated<Act>(
      "logs",
      g.object({
        op: "logs" as const,
        query: g.element([
          { source: "server", level: "error", limit: "100" },
          { source: "server", level: "all", limit: "2", contains: "stavka" },
          { source: "check", run_id: GONE_RUN },
        ]),
      }) as never,
    ),
    generated<Act>(
      "tunnel",
      g.object({
        op: "tunnel" as const,
        mode: g.element<TunnelMode>(["up", "down", "stale-bearer"]),
      }) as never,
    ),
  ],
  act(w, action) {
    w.hosts.proxy.send(action);
  },
  reply(w, sent, raw) {
    const answer = raw as Answer;
    const action = sent.action as Act;
    const trial = w.apps.proxy;
    if (action.op === "tunnel") return;
    const request = requestOf(action)!;
    const carried: ReadonlyArray<Exchange> = trial.tunnel.exchanges.slice(trial.before);
    const seen = { status: answer.status, code: errorCode(answer.body) };
    if (request.who !== "owner") {
      expect({ ...seen, carried: carried.length }, "host-is-owner-only").toEqual({
        status: 403,
        code: "OWNER_REQUIRED",
        carried: 0,
      });
      return;
    }
    const last = carried.at(-1);
    // The app refuses a body it cannot accept itself, before the host.
    if (last === undefined && answer.status === 400) return;
    if (last !== undefined) {
      const asked = new URL(last.path, "http://host-agent");
      expect(`${last.method} ${asked.pathname}`, "host-asked-as-the-owner-did").toEqual(
        agentRoute(request),
      );
      if (action.op === "logs") {
        expect(Object.fromEntries(asked.searchParams), "log-query-carried").toEqual(action.query);
      }
    }
    const isStatus = request.path === `${H}/status`;
    const body = answer.body as { reachable?: unknown; reason?: unknown } | null;
    // `/host/status` answers 200 and says whether the host was reached; the rest answer the error.
    const failed = (reason: string) =>
      isStatus
        ? { status: 200, reachable: false, reason }
        : { status: 502, reachable: undefined, reason };
    const outcome = isStatus
      ? { status: answer.status, reachable: body?.reachable, reason: body?.reason }
      : { status: answer.status, reachable: undefined, reason: seen.code };
    const documented =
      last === undefined
        ? { status: -1, reachable: undefined, reason: "the request to reach the host" }
        : trial.tunnel.mode === "down"
          ? failed("HOST_UNREACHABLE")
          : last.status === 401
            ? failed("HOST_REFUSED")
            : ok(last.status)
              ? isStatus
                ? { status: 200, reachable: true, reason: body?.reason }
                : { status: last.status, reachable: undefined, reason: seen.code }
              : { status: last.status, reachable: undefined, reason: agentCode(last.body) };
    expect(outcome, "host-outcome-mapped").toEqual(documented);
    if (last !== undefined && ok(last.status) && !isStatus) {
      expect(answer.body, "host-outcome-mapped").toEqual(last.body);
    }
  },
});
