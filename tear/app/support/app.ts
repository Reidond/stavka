// The app's routes as the gate models send them, and a Tear host that sends
// one request per action as anyone at all (`gate.ts`). Nothing is remembered
// between requests.
import { type Choice, g, generated, host } from "@anomaly/tear/mbt";

import { type Stack, stavka } from "../../support/stack.ts";
import {
  type Bearer,
  type Identity,
  IDENTITIES,
  type Origin,
  type Received,
  REFUSED,
  send,
  signer,
  type Signer,
  type Transport,
} from "./gate.ts";

export interface Route {
  readonly method: "GET" | "PUT" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: string;
  readonly contentType?: string;
}

const SESSION = "/api/operator/sessions/tear-gate/factions/OPFOR";
const FORM = "application/x-www-form-urlencoded";

/**
 * A few endpoints of each group. The owner's writes here change nothing
 * another trial sees: a body the contract refuses, or a session that does not
 * exist.
 */
export const ROUTES = {
  me: { method: "GET", path: "/api/operator/me" },
  sessions: { method: "GET", path: "/api/operator/sessions" },
  tiers: { method: "GET", path: "/api/operator/models/tiers" },
  revision: { method: "GET", path: "/api/operator/revision" },
  alarm: { method: "GET", path: "/api/operator/alarm" },
  "host-status": { method: "GET", path: "/api/operator/host/status" },
  "save-tiers": { method: "PUT", path: "/api/operator/models/tiers", body: "{}" },
  "host-stop": { method: "POST", path: "/api/operator/host/server/stop" },
  revoke: { method: "DELETE", path: `${SESSION}/grant` },
  "stop-all": { method: "DELETE", path: "/api/operator/sessions/grants" },
  end: { method: "POST", path: `${SESSION}/end`, body: "{}" },
  forget: { method: "DELETE", path: SESSION },
  tick: { method: "POST", path: "/api/tick", body: "{}", contentType: FORM },
  connect: { method: "POST", path: "/api/connect", body: "{}", contentType: FORM },
  map: { method: "POST", path: "/api/map", body: "{}", contentType: FORM },
  disconnect: { method: "POST", path: "/api/disconnect", body: "{}", contentType: FORM },
  page: { method: "GET", path: "/" },
  "deep-page": { method: "GET", path: "/models" },
  "unknown-api": { method: "GET", path: "/api/operator/no-such-route" },
} as const satisfies Record<string, Route>;
export type RouteName = keyof typeof ROUTES;

export const OPERATOR_READS: ReadonlyArray<RouteName> = [
  "me",
  "sessions",
  "tiers",
  "revision",
  "host-status",
  "alarm",
];
export const OPERATOR_WRITES: ReadonlyArray<RouteName> = [
  "save-tiers",
  "host-stop",
  "revoke",
  "stop-all",
  "end",
  "forget",
];

export interface Call {
  readonly route: RouteName;
  readonly identity: Identity;
  readonly bearer: Bearer;
  readonly origin: Origin;
  readonly transport: Transport;
}

export interface Trial {
  readonly stack: Stack;
  readonly signer: Signer;
  /** The JWT of the request in flight, to look for it in the answer. */
  jwt: string | null;
}

export const methodOf = (call: Call): string =>
  call.transport === "ws" ? "GET" : ROUTES[call.route].method;

export const appHost = () =>
  host<Trial, Call, Received, null>({
    async open() {
      const stack = await stavka();
      return { stack, signer: await signer(stack.info), jwt: null };
    },
    async act(trial, call) {
      const route: Route = ROUTES[call.route];
      const jwt = await trial.signer.jwt(call.identity);
      trial.jwt = jwt;
      return send(trial.stack.info, {
        method: methodOf(call),
        path: route.path,
        transport: call.transport,
        jwt,
        bearer: call.bearer,
        origin: call.origin,
        ...(route.body === undefined || call.transport === "ws" ? {} : { body: route.body }),
        ...(route.contentType === undefined ? {} : { contentType: route.contentType }),
      });
    },
    settle: async () => {},
    observe: async () => null,
  });

const PEOPLE: ReadonlyArray<Identity> = ["owner", "stranger", "service"];
const REFUSALS: ReadonlyArray<Identity> = IDENTITIES.filter((identity) => REFUSED.has(identity));

/**
 * One action per group of routes: a route of the group, sent as anyone, with
 * any bearer and `Origin`, and as a WebSocket upgrade where the route is a GET.
 */
export const callOf = (
  name: string,
  routes: ReadonlyArray<RouteName>,
  identities: ReadonlyArray<Identity> = [],
): Choice<Call> =>
  generated<Call>(
    name,
    g.object({
      route: g.element(routes),
      identity:
        identities.length > 0
          ? g.element(identities)
          : g.frequency<Identity>([3, g.element(PEOPLE)], [2, g.element(REFUSALS)]),
      bearer: g.element<Bearer>(["game", "wrong", "none"]),
      origin: g.element<Origin>(["none", "same", "foreign"]),
      transport: routes.every((route) => ROUTES[route].method === "GET")
        ? g.element<Transport>(["http", "ws"])
        : ("http" as const),
    }) as never,
  );

export const ok = (status: number): boolean => status >= 200 && status < 300;
