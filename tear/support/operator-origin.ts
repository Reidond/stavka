// A stand-in for the deployment's origin, for the `stavka` command line: it
// answers every route of the operator API (`packages/operator-api/README.md`,
// `PRODUCT.md` section 6) with one fixed answer of the documented shape and
// keeps what it was sent. `../app/support/told-pages.ts` takes from here what
// the app's services say. Nothing here is Stavka's code.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/** One request the stand-in received. */
export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  /** The body, parsed; `null` when there was none. */
  readonly body: unknown;
  /** The `cf-access-token` header, or `null` when there was none. */
  readonly token: string | null;
  /** The `Origin` header; a browser sends one, a command line must not. */
  readonly origin: string | null;
  readonly cookie: string | null;
}

/**
 * What the stand-in answers one run's calls of a route with instead of its
 * fixed answer: each entry once, in order, the last one from then on. Either
 * the fixed answer with some fields changed (`but`; the entries of a list are
 * each made from the fixed list's first; `{ ago_ms }` is the time that long
 * before the answer, `{ days_ago }` the UTC day so many before that of the
 * answer), a refusal in the error envelope, a redirect, or the page with this
 * status that Cloudflare sends while the deployment does not answer.
 */
export interface Told {
  /** `<method> <path>`. */
  readonly route: string;
  readonly answers: ReadonlyArray<
    /** `aheadMs`: how far its clock is ahead of the owner's computer (`Date`, as Cloudflare adds it). */
    | { readonly but: unknown; readonly aheadMs?: number }
    /** The request arrives, and the connection breaks before an answer. */
    | { readonly lost: true }
    | { readonly status: number; readonly code: string; readonly probes?: true }
    | { readonly redirect: string }
    | { readonly page: number }
  >;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const changed = (fixed: unknown, but: unknown): unknown => {
  if (Array.isArray(but)) {
    const first = Array.isArray(fixed) ? (fixed as ReadonlyArray<unknown>)[0] : undefined;
    return but.map((entry) => changed(first, entry));
  }
  if (!isRecord(but)) return but;
  if (typeof but["ago_ms"] === "number") return Date.now() - but["ago_ms"];
  if (typeof but["days_ago"] === "number") {
    return new Date(Date.now() - but["days_ago"] * 86_400_000).toISOString().slice(0, 10);
  }
  const out = isRecord(fixed) ? { ...fixed } : {};
  for (const [key, value] of Object.entries(but)) out[key] = changed(out[key], value);
  return out;
};

/** How long before the stand-in started its tier mapping was saved. */
const MAPPING_AGE_MS = 1_000_000;

/**
 * A body as it was sent, without its times, so that two runs compare equal: an
 * expiry in whole minutes from now, and of the mapping a save names
 * (`expected_updated_at_ms`) whether it is the one the stand-in has.
 */
const received = (body: unknown, mappingSavedAtMs: number): unknown => {
  if (!isRecord(body)) return body;
  const { expires_at_ms: expires, expected_updated_at_ms: named, ...rest } = body;
  return {
    ...rest,
    ...(typeof expires === "number"
      ? { expires_in_minutes: Math.round((expires - Date.now()) / 60_000) }
      : expires === undefined
        ? {}
        : { expires_at_ms: expires }),
    ...(named === undefined ? {} : { names_the_saved_mapping: named === mappingSavedAtMs }),
  };
};

export interface OperatorOrigin {
  readonly url: string;
  /** Tells the stand-in what to answer the run that comes with this Access token. */
  readonly tell: (token: string, told: ReadonlyArray<Told>) => void;
  /** Every request so far, oldest first. */
  readonly seen: ReadonlyArray<Seen>;
}

export const SESSION = "tear-cli";
/** A session on the native commander seat (`hq_mode`), which the list of sessions leaves out. */
export const NATIVE = "tear-native";
export const FACTION = "OPFOR";
export const DECISION = "d-7";
export const BUILD = "b-new";
export const RUN = "r-1";

type Answer = readonly [status: number, body: unknown, type?: string];

const answers = (
  now: number,
): ReadonlyArray<readonly [string, string, (body: unknown) => Answer]> => {
  const grant = {
    mission_epoch: 3,
    request_budget: 500,
    expires_at_ms: now + 3_600_000,
    granted_by: "owner@tear.test",
    granted_at_ms: now - 60_000,
    requests_used: 12,
  };
  const summary = (extra: Record<string, unknown> = {}) => ({
    session_id: SESSION,
    faction: FACTION,
    mission_id: "m1",
    mission_epoch: 3,
    map_name: "Everon",
    doctrine: "balanced",
    mode: "llm",
    connected: true,
    mission_ended: false,
    last_tick_id: 42,
    last_tick_at_ms: now - 4000,
    group_count: 1,
    grant,
    degraded: null,
    sergeants_suspended: null,
    ...extra,
  });
  const decision = {
    id: DECISION,
    actor: "general",
    group_id: null,
    trigger: "heartbeat",
    status: "applied",
    intent: "Hold the ridge and probe north",
    orders: [
      {
        command_id: "c-1",
        type: "move_group",
        group_id: "g1",
        intent: "Probe north",
        outcome: "accepted",
        reason: null,
      },
    ],
    model: "anthropic/claude-x-1",
    inference_status: "ok",
    started_at_ms: now - 20_000,
    latency_ms: 4200,
    input_tokens: 1200,
    output_tokens: 300,
  };
  const receipt = {
    command_id: "c-1",
    status: "accepted",
    reason: null,
    type: "move_group",
    decision_id: DECISION,
    sent_tick_id: 41,
    updated_at_ms: now - 9000,
    order: {
      command: {
        command_id: "c-1",
        type: "move_group",
        params: { group_id: "g1", destination: [100.4, 0, 250.6] },
      },
      intent: "Probe north",
      group_id: "g1",
      objective_id: null,
      state: "accepted",
      attempts: 1,
      queued_at_ms: now - 12_000,
      sent_at_ms: now - 10_000,
      answer: { status: "accepted", reason: null },
    },
  };
  const detail = {
    summary: summary(),
    mission: {
      id: "m1",
      epoch: 3,
      name: "Op",
      map: "Everon",
      time_elapsed_seconds: 754,
      player_count: { friendly: 2, enemy: 0 },
    },
    resources: {
      manpower: 40,
      vehicle_pool: 3,
      reinforcement_cooldown_seconds: 30,
      max_active_units: 12,
    },
    groups: [
      {
        id: "g1",
        faction: FACTION,
        template: "rifle_squad",
        position: [10, 0, 20],
        strength: { current: 7, max: 8 },
        behavior: "native",
        status: "moving",
      },
    ],
    objectives: [
      {
        id: "o1",
        name: "Ridge",
        position: [300, 0, 400],
        status: "contested",
        capture_progress: 0.4,
        capturable: true,
      },
    ],
    contacts: [],
    decisions: [decision],
    receipts: [receipt],
    unmatched_receipts: [
      {
        command_id: "x-9",
        status: "failed",
        reason: "unknown_command",
        mission_epoch: 3,
        tick_id: 40,
        received_at_ms: now - 50_000,
      },
    ],
    notes: [{ at_ms: now - 70_000, text: "AI granted by owner@tear.test" }],
  };
  const decisionDetail = {
    entry: decision,
    mission_epoch: 3,
    request_id: "req-1",
    note: null,
    input: { json: "{}", truncated: false },
    raw_output: { json: "{}", truncated: false },
    orders: [
      {
        ...decision.orders[0],
        verdict: "accepted",
        verdict_reason: null,
        params: { json: "{}", truncated: false },
        command: receipt,
      },
    ],
  };
  const debrief = {
    status: "ready",
    markdown: "# Debrief\n\nHeld the ridge.",
    model: null,
    written_at_ms: now - 5000,
    cause: "operator",
    without_model: "no_grant",
    rewritable: true,
    mission_epoch: 3,
  };
  const match = {
    mission_epoch: 2,
    map_name: "Arland",
    last_tick_at_ms: now - 900_000,
    outcome: {
      winner_factions: [FACTION],
      end_reason: "SCORE",
      own_result: "won",
      reported_at_ms: now - 900_000,
    },
  };
  const matchDetail = {
    ...match,
    notes: [{ at_ms: now - 1_000_000, text: "granted at ten" }],
    timeline: { facts: [{ at_ms: now - 950_000, text: "Town: ours to enemy" }], left_out: 0 },
    debrief: { ...debrief, mission_epoch: 2 },
  };
  const probe = (model: string, operation: string) => ({
    status: "ok",
    operation,
    model,
    latency_ms: 812,
    probed_at_ms: now - 1000,
    message: "ok",
  });
  const mapping = {
    tiers: {
      "stavka/sergeant": {
        model: "typesafe/jev-1.13.0",
        daily_spend_cap_usd: 2,
        last_probe: probe("typesafe/jev-1.13.0", "classify"),
      },
      "stavka/commander": {
        model: "anthropic/claude-x-1",
        daily_spend_cap_usd: 10,
        last_probe: null,
      },
      "stavka/heavy": null,
    },
    credentials: { anthropic_key_present: true, providers: [] },
    detached_calls: { not_started: 0, last_not_started_at_ms: null },
    updated_at_ms: now - MAPPING_AGE_MS,
  };
  const server = {
    state: "running",
    container: "reforger-server",
    image: "localhost/stavka/reforger-server:latest",
    game_version: "1.4.0",
    addon_build: "b-old",
    started_at_ms: now - 3_600_000,
    uptime_seconds: 3600,
    player_count: 2,
    bridge_connected: true,
    bridge: {
      state: "connected",
      mission_epoch: 3,
      stopped_http_status: null,
      stopped_reason: null,
      last_line_at_ms: now - 20_000,
    },
    checked_at_ms: now - 500,
  };
  const install = {
    build: BUILD,
    status: "connected",
    wait_seconds: 90,
    started_at_ms: now - 3000,
    finished_at_ms: now - 500,
    waited_ms: 2500,
    message: null,
  };
  const run = {
    run_id: RUN,
    kind: "smoke",
    scenario: "smoke",
    status: "passed",
    build: null,
    created_at_ms: now - 60_000,
    started_at_ms: now - 50_000,
    finished_at_ms: now - 1000,
    message: null,
    source_hash: "abc123",
    game_version: "1.4.0",
    diagnostics: [],
    assertions: [{ name: "bridge connects", passed: true, message: null }],
    timings: [{ step: "compile", ms: 20_000 }],
  };
  const doctor = {
    ok: true,
    checked_at_ms: now - 100,
    agent_version: "0.4.0",
    podman_version: "5.2",
    game_version: "1.4.0",
    disk: { path: "/data", free_bytes: 50 * 1024 ** 3, total_bytes: 200 * 1024 ** 3 },
    containers: [],
    locks: [],
    findings: [{ name: "podman", status: "ok", message: "socket answers" }],
  };
  const field = (body: unknown, name: string): unknown =>
    typeof body === "object" && body !== null ? (body as Record<string, unknown>)[name] : undefined;
  const session = `/api/operator/sessions/${SESSION}/factions/${FACTION}`;
  const native = `/api/operator/sessions/${NATIVE}/factions/${FACTION}`;
  const seat = { session_id: NATIVE, hq_mode: true };
  return [
    ["GET", "/api/operator/me", () => [200, { email: "owner@tear.test", role: "owner" }]],
    [
      "GET",
      "/api/operator/alarm",
      () => [
        200,
        {
          checked_at_ms: now - 100,
          watched: [{ session_id: SESSION, faction: FACTION }],
          troubles: [
            { name: "server", session: null, message: "The game server is gone.", since_ms: null },
          ],
        },
      ],
    ],
    [
      "GET",
      "/api/operator/revision",
      () => [
        200,
        {
          app: {
            commit: "a".repeat(40),
            commit_short: "aaaaaaa",
            dirty: false,
            deployed_at: "2026-12-11T10:00:00Z",
          },
          commander: null,
          inference: null,
          state: "unknown",
        },
      ],
    ],
    [
      "GET",
      "/api/operator/sessions",
      () => [
        200,
        {
          sessions: [
            summary({
              session_id: "offline",
              map_name: "Arland",
              mission_id: "training",
              connected: false,
            }),
            summary({
              session_id: "finished",
              faction: "BLUFOR",
              mission_ended: true,
              hq_mode: true,
              outcome: {
                winner_factions: ["BLUFOR"],
                end_reason: "FACTION_VICTORY_SCORE",
                own_result: "won",
                reported_at_ms: now - 2000,
              },
            }),
            summary(),
          ],
        },
      ],
    ],
    [
      "DELETE",
      "/api/operator/sessions/grants",
      () => [
        200,
        { stopped: [{ summary: summary({ grant: null, mode: "rule" }), grant }], not_stopped: [] },
      ],
    ],
    ["GET", session, () => [200, detail]],
    ["GET", native, () => [200, { ...detail, summary: summary(seat) }]],
    ["PUT", `${native}/mode`, (body) => [200, summary({ ...seat, mode: field(body, "mode") })]],
    ["DELETE", session, () => [200, { session_id: SESSION, faction: FACTION }]],
    ["PUT", `${native}/grant`, () => [200, summary(seat)]],
    ["PUT", `${session}/grant`, () => [200, summary()]],
    ["DELETE", `${session}/grant`, () => [200, summary({ grant: null, mode: "rule" })]],
    ["PUT", `${session}/mode`, (body) => [200, summary({ mode: field(body, "mode") })]],
    [
      "GET",
      `${session}/decisions`,
      () => [200, { mission_epoch: 3, decisions: [decision], next: null }],
    ],
    [
      "GET",
      `${session}/commands`,
      () => [200, { mission_epoch: 3, receipts: [receipt], next: null }],
    ],
    ["GET", `${session}/decisions/${DECISION}`, () => [200, decisionDetail]],
    ["GET", `${session}/matches`, () => [200, { mission_epoch: 3, matches: [match], next: null }]],
    ["GET", `${session}/matches/2`, () => [200, matchDetail]],
    ["POST", `${session}/end`, () => [200, summary({ mission_ended: true })]],
    ["GET", `${session}/debrief`, () => [200, debrief]],
    [
      "POST",
      `${session}/debrief/rewrite`,
      () => [200, { ...debrief, status: "writing", markdown: null, rewritable: false }],
    ],
    [
      "GET",
      `${session}/debrief/export`,
      () => [200, "# Debrief\n\nHeld the ridge.\n", "text/markdown"],
    ],
    ["GET", "/api/operator/models/tiers", () => [200, mapping]],
    ["PUT", "/api/operator/models/tiers", () => [200, mapping]],
    [
      "POST",
      "/api/operator/models/probe",
      (body) => [200, probe(String(field(body, "model")), String(field(body, "operation")))],
    ],
    ["GET", "/api/operator/models/usage", () => [200, { rows: [] }]],
    ["GET", "/api/operator/host/status", () => [200, { reachable: true, server }]],
    ["POST", "/api/operator/host/server/start", () => [200, server]],
    ["POST", "/api/operator/host/server/stop", () => [200, server]],
    ["POST", "/api/operator/host/server/restart", () => [200, server]],
    [
      "POST",
      "/api/operator/host/server/addon",
      () => [200, { build: BUILD, status: "connected", waited_ms: 2400, server }],
    ],
    ["POST", "/api/operator/host/server/addon/start", () => [202, install]],
    ["GET", "/api/operator/host/server/addon", () => [200, { install }]],
    ["GET", "/api/operator/host/builds", () => [200, { builds: [], truncated: false, keep: 5 }]],
    ["POST", "/api/operator/host/checks", () => [202, { run_id: RUN }]],
    ["GET", "/api/operator/host/checks", () => [200, { runs: [run] }]],
    ["GET", `/api/operator/host/checks/${RUN}`, () => [200, run]],
    [
      "GET",
      "/api/operator/host/logs",
      () => [200, { source: "server", level: "error", lines: [], truncated: false }],
    ],
    ["GET", "/api/operator/host/doctor", () => [200, doctor]],
  ];
};

/** A session or a check run the stand-in does not have, as the operator API answers it. */
const unknown = (method: string, path: string): Answer => {
  const code = path.startsWith("/api/operator/sessions/")
    ? "SESSION_NOT_FOUND"
    : path.startsWith("/api/operator/host/checks/")
      ? "RUN_NOT_FOUND"
      : "NO_ROUTE";
  return [404, { error: { code, message: `${method} ${path} is not here` } }];
};

const header = (request: IncomingMessage, name: string): string | null => {
  const value = request.headers[name];
  return typeof value === "string" ? value : null;
};

const parsed = (text: string): unknown => {
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

/** Starts the stand-in on a free loopback port. It lives as long as the test process. */
export const operatorOrigin = (): Promise<OperatorOrigin> =>
  new Promise((ready, failed) => {
    const seen: Array<Seen> = [];
    const told = new Map<string, Array<{ route: string; left: Array<Told["answers"][number]> }>>();
    const started = Date.now();
    const routes = answers(started);
    const server = createServer((request, response) => {
      const chunks: Array<Buffer> = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const method = request.method ?? "";
        const url = new URL(request.url ?? "/", "http://stand-in");
        const path = url.pathname;
        const sent = parsed(Buffer.concat(chunks).toString("utf8"));
        const token = header(request, "cf-access-token");
        seen.push({
          method,
          path,
          query: Object.fromEntries(url.searchParams),
          body: received(sent, started - MAPPING_AGE_MS),
          token,
          origin: header(request, "origin"),
          cookie: header(request, "cookie"),
        });
        const own = told.get(token ?? "")?.find((entry) => entry.route === `${method} ${path}`);
        const next = own !== undefined && own.left.length > 1 ? own.left.shift() : own?.left[0];
        if (next !== undefined && "lost" in next) {
          request.socket.destroy();
          return;
        }
        if (next !== undefined && "redirect" in next) {
          response.writeHead(302, { location: next.redirect });
          response.end();
          return;
        }
        if (next !== undefined && "page" in next) {
          response.writeHead(next.page, { "content-type": "text/html" });
          response.end(`<html><body>error code: ${next.page}</body></html>`);
          return;
        }
        const route = routes.find((entry) => entry[0] === method && entry[1] === path);
        const [status, body, type]: Answer =
          token === null
            ? [401, { error: { code: "ACCESS_REQUIRED", message: "no Access token" } }]
            : route === undefined
              ? unknown(method, path)
              : route[2](sent);
        if (next !== undefined && token !== null) {
          const refused = "code" in next;
          const said = refused
            ? {
                error: {
                  code: next.code,
                  message: `the stand-in says ${next.code}`,
                  ...(next.probes === true ? { probes: [] } : {}),
                },
              }
            : changed(body, next.but);
          const aheadMs = "but" in next ? (next.aheadMs ?? 0) : 0;
          // Not in `writeHead`: Bun would send its own `Date` as well.
          response.setHeader("date", new Date(Date.now() + aheadMs).toUTCString());
          response.writeHead(refused ? next.status : status, {
            "content-type": "application/json",
          });
          response.end(JSON.stringify(said));
          return;
        }
        response.writeHead(status, { "content-type": type ?? "application/json" });
        response.end(typeof body === "string" ? body : JSON.stringify(body));
      });
    });
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      const { port } = server.address() as AddressInfo;
      ready({
        url: `http://127.0.0.1:${port}`,
        seen,
        tell: (token, routes) =>
          void told.set(
            token,
            routes.map(({ route, answers: list }) => ({ route, left: [...list] })),
          ),
      });
    });
  });
