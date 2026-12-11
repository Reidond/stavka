// Pass 1. The app's gates (`apps/stavka/README.md`, `packages/operator-api/README.md`,
// `PRODUCT.md` sections 6 and 7, AGENTS.md "Human surfaces must retain
// Cloudflare Access verification for HTTP and WebSocket upgrades"): Access
// verification on every request and upgrade, the owner allow-list and the
// same-origin rule on the operator API, and the service token plus machine
// bearer on the game ingress. Nothing here is remembered between requests.
import { assert, type Choice, expect, g, generated, host, knownBug, test } from "@anomaly/tear/mbt";

import { BARE_400, BARE_400_ISSUE } from "../support/known-bugs.ts";
import { type Stack, stavka } from "../support/stack.ts";
import {
  type Answer,
  type Bearer,
  errorCode,
  type Identity,
  IDENTITIES,
  type Origin,
  REFUSED,
  send,
  signer,
  type Signer,
  type Transport,
} from "./support/gate.ts";

type Kind = "operator" | "game" | "other";

interface Route {
  readonly kind: Kind;
  readonly method: "GET" | "PUT" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: string;
  readonly contentType?: string;
}

const SESSION = "/api/operator/sessions/tear-gate/factions/OPFOR";

/**
 * A few endpoints of each group and kind. The owner's writes here change
 * nothing another trial sees: a body the contract refuses, or a session that
 * does not exist.
 */
const ROUTES: Readonly<Record<string, Route>> = {
  me: { kind: "operator", method: "GET", path: "/api/operator/me" },
  sessions: { kind: "operator", method: "GET", path: "/api/operator/sessions" },
  tiers: { kind: "operator", method: "GET", path: "/api/operator/models/tiers" },
  "save-tiers": { kind: "operator", method: "PUT", path: "/api/operator/models/tiers", body: "{}" },
  revision: { kind: "operator", method: "GET", path: "/api/operator/revision" },
  "host-status": { kind: "operator", method: "GET", path: "/api/operator/host/status" },
  "host-stop": { kind: "operator", method: "POST", path: "/api/operator/host/server/stop" },
  revoke: { kind: "operator", method: "DELETE", path: `${SESSION}/grant` },
  end: { kind: "operator", method: "POST", path: `${SESSION}/end`, body: "{}" },
  tick: {
    kind: "game",
    method: "POST",
    path: "/api/tick",
    body: "{}",
    contentType: "application/x-www-form-urlencoded",
  },
  connect: {
    kind: "game",
    method: "POST",
    path: "/api/connect",
    body: "{}",
    contentType: "application/x-www-form-urlencoded",
  },
  "unknown-api": { kind: "other", method: "GET", path: "/api/operator/no-such-route" },
  ui: { kind: "other", method: "GET", path: "/" },
  "ui-page": { kind: "other", method: "GET", path: "/host" },
};
type RouteName = keyof typeof ROUTES;

interface Act {
  readonly op: "call";
  readonly route: RouteName;
  readonly identity: Identity;
  readonly bearer: Bearer;
  readonly origin: Origin;
  readonly transport: Transport;
}

interface Trial {
  readonly stack: Stack;
  readonly signer: Signer;
  /** The JWT of the request in flight, to look for it in the answer. */
  jwt: string | null;
}

const app = host<Trial, Act, Answer, null>({
  async open() {
    const stack = await stavka();
    return { stack, signer: await signer(stack.info), jwt: null };
  },
  async act(trial, action) {
    const route = ROUTES[action.route]!;
    const jwt = await trial.signer.jwt(action.identity);
    trial.jwt = jwt;
    return send(trial.stack.info, {
      method: action.transport === "ws" ? "GET" : route.method,
      path: route.path,
      transport: action.transport,
      jwt,
      bearer: action.bearer,
      origin: action.origin,
      ...(route.body === undefined || action.transport === "ws" ? {} : { body: route.body }),
      ...(route.contentType === undefined ? {} : { contentType: route.contentType }),
    });
  },
  settle: async () => {},
  observe: async () => null,
});

const PEOPLE: ReadonlyArray<Identity> = ["owner", "stranger", "service"];
const REFUSALS: ReadonlyArray<Identity> = IDENTITIES.filter((identity) => REFUSED.has(identity));
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

const ok = (status: number): boolean => status >= 200 && status < 300;

export default test<Act, Record<string, never>, { app: typeof app }>({
  id: "app-gate",
  maxSteps: 10,
  hosts: { app },
  state: () => ({}),
  choices(): Choice<Act>[] {
    return Object.entries(ROUTES).map(([name, route]) =>
      generated<Act>(
        name,
        g.object({
          op: "call" as const,
          route: name,
          identity: g.frequency<Identity>([3, g.element(PEOPLE)], [2, g.element(REFUSALS)]),
          bearer: g.element<Bearer>(["game", "wrong", "none"]),
          origin: g.element<Origin>(["none", "same", "foreign"]),
          transport:
            route.method === "GET" ? g.element<Transport>(["http", "ws"]) : ("http" as const),
        }) as never,
      ),
    );
  },
  act(w, action) {
    w.hosts.app.send(action);
  },
  reply(w, sent, raw) {
    const answer = raw as Answer;
    const action = sent.action as Act;
    const route = ROUTES[action.route]!;
    const method = action.transport === "ws" ? "GET" : route.method;
    const seen = { status: answer.status, code: errorCode(answer.body) };
    const info = w.apps.app.stack.info;

    // The headline rule first: no operator endpoint answers 2xx without the owner.
    if (route.kind === "operator") {
      assert(
        !ok(answer.status) || action.identity === "owner",
        "owner-only",
        `${method} ${route.path} answered ${answer.status} to ${action.identity}`,
      );
    }
    if (route.kind === "game") {
      assert(
        !ok(answer.status) || (action.identity === "service" && action.bearer === "game"),
        "ingress-needs-token-and-bearer",
        `${route.path} answered ${answer.status} to ${action.identity} with bearer ${action.bearer}`,
      );
    }

    for (const secret of [
      info.gameBearer,
      info.hostBearer,
      info.audience,
      String(info.privateJwk.d),
    ]) {
      assert(!answer.text.includes(secret), "no-secret-in-body", `the answer carries a secret`);
    }
    const jwt = w.apps.app.jwt;
    assert(
      jwt === null || !answer.text.includes(jwt),
      "no-secret-in-body",
      "the answer echoes the request's Access JWT",
    );
    if (!ok(answer.status) && answer.status !== 101) {
      if (answer.status === 400 && answer.text === "" && route.body !== undefined) {
        knownBug(BARE_400, { issue: BARE_400_ISSUE });
      }
      assert(
        seen.code !== null,
        "error-envelope",
        `${answer.status} without { error: { code, message } }: ${answer.text.slice(0, 200)}`,
      );
    }

    if (REFUSED.has(action.identity)) {
      expect(seen, "access-required").toEqual({ status: 401, code: "ACCESS_REQUIRED" });
      return;
    }
    if (route.kind === "operator") {
      if (action.identity !== "owner") {
        expect(seen, "owner-required").toEqual({ status: 403, code: "OWNER_REQUIRED" });
      } else if (!SAFE.has(method) && action.origin === "foreign") {
        expect(seen, "same-origin-writes").toEqual({ status: 403, code: "CROSS_ORIGIN" });
      } else {
        assert(
          answer.status !== 401 && answer.status !== 403,
          "owner-admitted",
          `the owner's ${method} ${route.path} answered ${answer.status} ${seen.code}`,
        );
      }
      return;
    }
    if (route.kind === "game") {
      if (action.identity !== "service") {
        expect(seen, "service-token-required").toEqual({
          status: 403,
          code: "SERVICE_TOKEN_REQUIRED",
        });
      } else if (action.bearer !== "game") {
        expect(seen, "machine-bearer-required").toEqual({
          status: 401,
          code: "MACHINE_AUTH_REQUIRED",
        });
      }
      return;
    }
    assert(
      answer.status !== 401,
      "verified-identity-admitted",
      `${action.identity}'s ${method} ${route.path} answered 401`,
    );
    if (route.path.startsWith("/api/")) {
      // An unknown API path is the envelope's 404, not the operator UI.
      expect(seen, "unknown-api-is-json-404").toEqual({ status: 404, code: "NOT_FOUND" });
    }
  },
});
