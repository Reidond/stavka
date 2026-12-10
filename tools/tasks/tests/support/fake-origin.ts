import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

import { Effect, Result } from "effect";

import {
  decodeConnectRequest,
  decodeDisconnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  GAME_CONTENT_TYPE,
  type TickRequest,
  type TickResponse,
} from "../../../../packages/protocol/src/index";

/**
 * An in-process stand-in for `https://stavka.sands.red`: Cloudflare Access in
 * front (a login redirect unless the service token matches), then the app's
 * game ingress (bearer, strict protocol decoding, the Commander's rules for
 * full and delta). It keeps every request it saw.
 */

export interface SeenRequest {
  readonly index: number;
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly headerNames: ReadonlyArray<string>;
  readonly body: string;
}

export interface FakeReply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface FakeOriginOptions {
  readonly accessClientId: string;
  readonly accessClientSecret: string;
  readonly gameBearer: string;
  /** Replace the honest reply to one request; `"hang"` never answers. */
  readonly override?: (request: SeenRequest, honest: FakeReply) => FakeReply | "hang" | undefined;
}

export interface FakeOrigin {
  readonly origin: string;
  readonly requests: ReadonlyArray<SeenRequest>;
  readonly close: () => Promise<void>;
}

export const json = (status: number, body: unknown): FakeReply => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const errorReply = (status: number, code: string, message = code): FakeReply =>
  json(status, { error: { code, message } });

export const accessLogin: FakeReply = {
  status: 302,
  headers: {
    "content-type": "text/html",
    location:
      "https://stavka-team.cloudflareaccess.com/cdn-cgi/access/login/stavka.sands.red?kid=0123456789abcdef&redirect_url=%2Fapi%2Fconnect&meta=eyJhbGciOiJSUzI1NiJ9.signed",
  },
  body: "<html><body>Redirecting to Cloudflare Access</body></html>",
};

export const tickReply = (
  tick: TickRequest,
  requestFull: boolean,
  groups: number,
): TickResponse => ({
  protocol_version: 1,
  tick_id: tick.tick_id,
  tick_rate_hint: 1000,
  request_full_snapshot: requestFull,
  config_updates: {},
  commander_status: {
    mode: "rule",
    connected: true,
    decision_pending: false,
    active_groups: groups,
    doctrine: "balanced",
  },
  commands: [],
});

const decoded = <A>(effect: Effect.Effect<A, { readonly _tag: string }>): A | undefined =>
  Result.getOrUndefined(Effect.runSync(Effect.result(effect)));

export const startFakeOrigin = async (options: FakeOriginOptions): Promise<FakeOrigin> => {
  const requests: Array<SeenRequest> = [];
  const sessions = new Map<string, { acknowledged: number | null; baseline: boolean }>();
  const groups = new Set<string>();

  const honest = (request: SeenRequest): FakeReply => {
    const { headers, body } = request;
    if (
      headers["cf-access-client-id"] !== options.accessClientId ||
      headers["cf-access-client-secret"] !== options.accessClientSecret
    ) {
      return accessLogin;
    }
    if (headers.authorization !== `Bearer ${options.gameBearer}`) {
      return errorReply(401, "MACHINE_AUTH_REQUIRED", "Game server authorization required");
    }
    if (request.method !== "POST") return errorReply(405, "METHOD_NOT_ALLOWED");
    if (headers["content-type"] !== GAME_CONTENT_TYPE) {
      return { status: 415, body: `Unsupported content-type: ${headers["content-type"]}` };
    }
    if (body === "") return errorReply(400, "EMPTY_REQUEST_BODY");
    const bad = errorReply(400, "INVALID_MESSAGE");
    switch (request.path) {
      case "/api/connect": {
        const connect = decoded(decodeConnectRequest(body));
        if (connect === undefined) return bad;
        sessions.set(connect.session_id, { acknowledged: null, baseline: false });
        return json(200, {
          protocol_version: 1,
          accepted: true,
          request_full_snapshot: true,
          tick_rate_hint: 1000,
        });
      }
      case "/api/map":
        return decoded(decodeMapRequest(body)) === undefined
          ? bad
          : json(200, { protocol_version: 1, accepted: true });
      case "/api/tick": {
        const tick = decoded(decodeTickRequest(body));
        if (tick === undefined) return bad;
        const session = sessions.get(tick.session_id);
        if (session === undefined) return errorReply(409, "STALE_EPOCH");
        if (session.acknowledged !== null && tick.tick_id < session.acknowledged) {
          return errorReply(409, "TICK_REPLAYED");
        }
        const needsFull =
          tick.type === "delta" && !(session.baseline && tick.since_tick === session.acknowledged);
        if (tick.type === "full") {
          session.baseline = true;
          groups.clear();
          for (const group of tick.snapshot.friendly_groups) groups.add(group.id);
        } else if (!needsFull) {
          for (const group of tick.changes.groups_upserted) groups.add(group.id);
          for (const id of tick.changes.groups_destroyed) groups.delete(id);
        } else session.baseline = false;
        session.acknowledged = tick.tick_id;
        return json(200, tickReply(tick, needsFull, groups.size));
      }
      case "/api/disconnect": {
        const disconnect = decoded(decodeDisconnectRequest(body));
        if (disconnect === undefined) return bad;
        sessions.delete(disconnect.session_id);
        return json(200, { protocol_version: 1, accepted: true });
      }
      default:
        return errorReply(404, "NOT_FOUND");
    }
  };

  const server = createServer((incoming, outgoing) => {
    const chunks: Array<Buffer> = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const request: SeenRequest = {
        index: requests.length,
        method: incoming.method ?? "",
        path: incoming.url ?? "",
        headers: incoming.headers,
        headerNames: incoming.rawHeaders.filter((_, position) => position % 2 === 0),
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(request);
      const truthful = honest(request);
      const reply = options.override?.(request, truthful) ?? truthful;
      if (reply === "hang") return;
      outgoing.writeHead(reply.status, reply.headers);
      outgoing.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
