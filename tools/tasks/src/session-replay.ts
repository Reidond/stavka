import { randomBytes } from "node:crypto";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import {
  Cause,
  Clock,
  Config,
  Console,
  Data,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Redacted,
  Result,
  Schema,
  Stream,
} from "effect";
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http";

import {
  Acknowledgement,
  type Command,
  ConnectResponse,
  EMPTY_REQUEST_BODY,
  ErrorEnvelope,
  MAX_BODY_BYTES,
  TickResponse,
} from "../../../packages/protocol/src/index";
import {
  type CapturedSession,
  type CapturedTick,
  CaptureInvalid,
  emptyWorld,
  foldTick,
  fullFromDelta,
  loadCapture,
  withFullInterval,
  withSession,
} from "./session-replay-capture";

/**
 * `pnpm session:replay`: play a captured engine session against a deployment
 * as the addon would, without the game. An explicit operator action: it sends
 * real requests to the origin with the game server's credentials.
 *
 * The addon's side is `mods/Stavka/scripts/Game/Stavka/StavkaRuntime.c`
 * (order of calls, retries, backoff, stop conditions), `StavkaWire.c` (which
 * replies it accepts), `StavkaSnapshot.c` (full versus delta) and
 * `StavkaConfig.c` (headers, identity, credential rules).
 */

export const PRODUCTION_ORIGIN = "https://stavka.sands.red";
export const DEFAULT_CAPTURE = "arma-1.9.0.47";
const CAPTURES = "host/captures";
/** Marks a session as a replay wherever its id is shown. */
export const REPLAY_PREFIX = "replay-";
const SESSION_ID = /^replay-[A-Za-z0-9._-]{1,96}$/;
const REDACTED = "[redacted]";

export const ENVIRONMENT = {
  origin: "STAVKA_ORIGIN",
  accessClientId: "STAVKA_ACCESS_CLIENT_ID",
  accessClientSecret: "STAVKA_ACCESS_CLIENT_SECRET",
  gameBearer: "STAVKA_GAME_BEARER",
} as const;

// --- failures ----------------------------------------------------------------

/** What every failure says: what happened, what was needed, and what to do. */
export interface FailureDetail {
  readonly message: string;
  readonly expected: string;
  readonly hint: string | null;
  readonly path: string | null;
  readonly status: number | null;
  /** The step of the report that failed; null before any request. */
  readonly step: number | null;
}

/** The arguments cannot be used. */
export class SessionReplayUsage extends Data.TaggedError("SessionReplayUsage")<FailureDetail> {}
/** One of the three credentials is absent or is one the addon itself would refuse. */
export class MissingCredentials extends Data.TaggedError("MissingCredentials")<FailureDetail> {}
/** A credential would appear in the command line or in the output. */
export class SecretWouldBeEchoed extends Data.TaggedError("SecretWouldBeEchoed")<FailureDetail> {}
/** Cloudflare Access did not admit the service token. */
export class AccessRefused extends Data.TaggedError("AccessRefused")<FailureDetail> {}
/** The app did not accept the machine bearer. */
export class BearerRefused extends Data.TaggedError("BearerRefused")<FailureDetail> {}
/** A 2xx reply the addon would not accept. */
export class ProtocolInvalidReply extends Data.TaggedError("ProtocolInvalidReply")<FailureDetail> {}
/** No reply within the addon's request timeout, retries included. */
export class ReplayTimeout extends Data.TaggedError("ReplayTimeout")<FailureDetail> {}
/** A 4xx after which the addon stops its bridge. */
export class RequestRefused extends Data.TaggedError("RequestRefused")<FailureDetail> {}
/** Statuses the addon retries (5xx, 408, 429) or no connection, retries included. */
export class OriginUnavailable extends Data.TaggedError("OriginUnavailable")<FailureDetail> {}
/** The operator stopped the replay. */
export class ReplayInterrupted extends Data.TaggedError("ReplayInterrupted")<FailureDetail> {}
/** A fault in this task. */
export class ReplayDefect extends Data.TaggedError("ReplayDefect")<FailureDetail> {}

export type ReplayFailure =
  | SessionReplayUsage
  | MissingCredentials
  | SecretWouldBeEchoed
  | CaptureInvalid
  | AccessRefused
  | BearerRefused
  | ProtocolInvalidReply
  | ReplayTimeout
  | RequestRefused
  | OriginUnavailable
  | ReplayInterrupted
  | ReplayDefect;

const detail = (
  message: string,
  expected: string,
  rest: Partial<Omit<FailureDetail, "message" | "expected">> = {},
): FailureDetail => ({
  message,
  expected,
  hint: rest.hint ?? null,
  path: rest.path ?? null,
  status: rest.status ?? null,
  step: rest.step ?? null,
});

const usage = (message: string) =>
  new SessionReplayUsage(
    detail(
      message,
      "pnpm session:replay [-- --origin <url>] [--capture <name or directory>] [--session-id replay-<id>] [--pace capture|hint|fast] [--faction <faction>] [--timeout <seconds>] [--retries <count>]",
    ),
  );

const ACCESS_HINT =
  "In Cloudflare Zero Trust, open the Access application for stavka.sands.red and add a policy with the action Service Auth that includes this service token; an Allow policy does not admit service tokens. Check that the client id and secret are the pair shown when the token was created and that the token has not expired.";
const BEARER_HINT =
  "STAVKA_GAME_BEARER must be the value of the app Worker's GAME_BEARER secret, the same one the game server profile holds as api_key.";

// --- arguments ---------------------------------------------------------------

export type Pace = "capture" | "hint" | "fast";

export interface ReplayArguments {
  readonly origin: string | undefined;
  readonly capture: string | undefined;
  readonly sessionId: string | undefined;
  readonly pace: Pace;
  readonly faction: string | undefined;
  readonly timeoutSeconds: number;
  readonly retries: number;
}

const FLAG = /^--[a-z][a-z-]*$/;
const CREDENTIAL_FLAG = /secret|bearer|token|client|key|auth|password|credential/i;

/**
 * Credentials are never arguments: pnpm prints the command line it runs, and
 * the process list and the shell history keep it. An argument that is not a
 * known flag is not repeated in the message, because it may be a credential.
 */
export const parseReplayArguments = (
  args: ReadonlyArray<string>,
): Result.Result<ReplayArguments, SessionReplayUsage | SecretWouldBeEchoed> => {
  let origin: string | undefined;
  let capture: string | undefined;
  let sessionId: string | undefined;
  let pace: Pace = "capture";
  let faction: string | undefined;
  let timeoutSeconds = 20;
  let retries = 3;
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index] as string;
    if (flag === "--") continue;
    if (CREDENTIAL_FLAG.test(flag.split("=")[0] ?? "") && flag.startsWith("-")) {
      return Result.fail(
        new SecretWouldBeEchoed(
          detail(
            `argument ${index + 1} looks like a credential option; credentials are never taken from the command line`,
            `${ENVIRONMENT.accessClientId}, ${ENVIRONMENT.accessClientSecret} and ${ENVIRONMENT.gameBearer} in the environment, or a file path in the same name with _FILE`,
          ),
        ),
      );
    }
    if (!FLAG.test(flag)) {
      return Result.fail(usage(`argument ${index + 1} is not an option of this command`));
    }
    const value = args[index + 1];
    index += 1;
    if (value === undefined || value.startsWith("--")) {
      return Result.fail(usage(`${flag} needs a value`));
    }
    if (flag === "--origin") origin = value;
    else if (flag === "--capture") capture = value;
    else if (flag === "--session-id") sessionId = value;
    else if (flag === "--faction") faction = value;
    else if (flag === "--pace") {
      if (value !== "capture" && value !== "hint" && value !== "fast") {
        return Result.fail(usage("--pace is capture, hint or fast"));
      }
      pace = value;
    } else if (flag === "--timeout") {
      timeoutSeconds = Number(value);
      if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 120) {
        return Result.fail(usage("--timeout is a number of seconds, at most 120"));
      }
    } else if (flag === "--retries") {
      retries = Number(value);
      if (!Number.isInteger(retries) || retries < 0 || retries > 6) {
        return Result.fail(usage("--retries is a whole number from 0 to 6"));
      }
    } else return Result.fail(usage(`${flag} is not an option of this command`));
  }
  return Result.succeed({ origin, capture, sessionId, pace, faction, timeoutSeconds, retries });
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The origin as a bare `scheme://host[:port]`. Credentials go only over TLS,
 * except to a loopback address. The addon itself accepts no origin but the
 * production one (`StavkaConfig.Load`).
 */
export const parseOrigin = (input: string): Result.Result<string, SessionReplayUsage> => {
  const expected = usage(
    "the origin must be an https:// origin without a path (http:// only for a loopback address)",
  );
  if (!URL.canParse(input)) return Result.fail(expected);
  const url = new URL(input);
  const bare =
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    (url.pathname === "/" || url.pathname === "");
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  return bare && secure ? Result.succeed(url.origin) : Result.fail(expected);
};

const stamp = (nowMs: number) =>
  new Date(nowMs)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

/** `replay-<UTC time>-<random>`: unique, and never the id of a real match. */
export const freshSessionId = (nowMs: number, random: string): string =>
  `${REPLAY_PREFIX}${stamp(nowMs)}-${random}`;

// --- credentials -------------------------------------------------------------

export interface ReplayCredentials {
  readonly accessClientId: Redacted.Redacted<string>;
  readonly accessClientSecret: Redacted.Redacted<string>;
  readonly gameBearer: Redacted.Redacted<string>;
}

/**
 * `StavkaConfig.HeaderSafe`: 1–4096 characters, trimmed, no control characters
 * and no comma (the engine's header definition is comma-separated). A value of
 * fewer than 8 characters is refused as well: it could not be told apart from
 * ordinary text when output is redacted.
 */
export const credentialProblem = (value: string): string | undefined => {
  if (value === "") return "is empty";
  if (value.length < 8) return "is shorter than 8 characters";
  if (value.length > 4096) return "is longer than 4096 characters";
  if (value !== value.trim()) return "has leading or trailing whitespace";
  if (value.includes(",")) return "contains a comma, which the engine's header list cannot carry";
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 32) return "contains a control character";
  }
  return undefined;
};

const readCredential = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const found = yield* Config.all({
      value: Config.option(Config.Redacted(name)),
      file: Config.option(Config.String(`${name}_FILE`)),
    }).pipe(Effect.orElseSucceed(() => ({ value: Option.none(), file: Option.none() })));
    const inline = Option.filter(found.value, (value) => Redacted.value(value) !== "");
    const file = Option.filter(found.file, (value) => value !== "");
    if (Option.isSome(inline) && Option.isSome(file)) {
      return Result.fail(`${name} and ${name}_FILE are both set; set one`);
    }
    if (Option.isSome(inline)) {
      const problem = credentialProblem(Redacted.value(inline.value));
      return problem === undefined
        ? Result.succeed(inline.value)
        : Result.fail(`${name} ${problem}`);
    }
    if (Option.isNone(file)) return Result.fail(`${name} (or ${name}_FILE) is not set`);
    const text = yield* fs.readFileString(file.value).pipe(Effect.option);
    if (Option.isNone(text)) return Result.fail(`the file named by ${name}_FILE cannot be read`);
    // A file written by an editor or `echo` ends in a newline that is not part of the value.
    const value = text.value.replace(/\r?\n$/, "");
    const problem = credentialProblem(value);
    return problem === undefined
      ? Result.succeed(Redacted.make(value))
      : Result.fail(`the value in the file named by ${name}_FILE ${problem}`);
  });

/** The three values a game server holds, from the environment or from files it names. */
export const loadCredentials = Effect.gen(function* () {
  const accessClientId = yield* readCredential(ENVIRONMENT.accessClientId);
  const accessClientSecret = yield* readCredential(ENVIRONMENT.accessClientSecret);
  const gameBearer = yield* readCredential(ENVIRONMENT.gameBearer);
  if (
    Result.isSuccess(accessClientId) &&
    Result.isSuccess(accessClientSecret) &&
    Result.isSuccess(gameBearer)
  ) {
    return {
      accessClientId: accessClientId.success,
      accessClientSecret: accessClientSecret.success,
      gameBearer: gameBearer.success,
    } satisfies ReplayCredentials;
  }
  const problems = [accessClientId, accessClientSecret, gameBearer].flatMap((result) =>
    Result.isFailure(result) ? [result.failure] : [],
  );
  return yield* new MissingCredentials(
    detail(
      problems.join("; "),
      `${ENVIRONMENT.accessClientId}, ${ENVIRONMENT.accessClientSecret} and ${ENVIRONMENT.gameBearer} in the environment, or a file path in the same name with _FILE`,
      {
        hint: "The Access service token's client id and secret, and the app Worker's GAME_BEARER. See `Session replay` in host/README.md.",
      },
    ),
  );
});

const secretsOf = (credentials: ReplayCredentials): ReadonlyArray<string> => [
  Redacted.value(credentials.accessClientId),
  Redacted.value(credentials.accessClientSecret),
  Redacted.value(credentials.gameBearer),
];

/** Replace every credential, and its JSON-escaped form, in text that is about to be shown. */
export const redactor = (credentials: ReplayCredentials) => {
  const secrets = secretsOf(credentials)
    .flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)])
    .sort((left, right) => right.length - left.length);
  return (text: string): string =>
    secrets.reduce((shown, secret) => shown.replaceAll(secret, REDACTED), text);
};

/** Names of the visible inputs that contain a credential; the run is refused when any does. */
export const echoedIn = (
  credentials: ReplayCredentials,
  visible: Readonly<Record<string, string>>,
): ReadonlyArray<string> =>
  Object.entries(visible).flatMap(([name, value]) =>
    secretsOf(credentials).some((secret) => value.includes(secret)) ? [name] : [],
  );

// --- report ------------------------------------------------------------------

export type Call = "connect" | "map" | "tick" | "disconnect";

/** `captured`: the engine's bytes under this session's id. */
export type BodyForm = "captured" | "synthesized_full" | "addon";

export interface Step {
  readonly index: number;
  readonly call: Call;
  readonly path: string;
  /** The capture file the body came from; null for the disconnect, which is never captured. */
  readonly file: string | null;
  readonly tick_id: number | null;
  readonly body: BodyForm;
  readonly body_type: "full" | "delta" | null;
  readonly bytes: number;
  /** 1 for the first send of a body; more is the addon's retry of the identical body. */
  readonly attempt: number;
  readonly status: number | null;
  readonly latency_ms: number;
  readonly outcome: "accepted" | "retried" | "failed";
  readonly reply: Readonly<Record<string, unknown>> | null;
}

export interface ReplayReport {
  readonly tool: "session-replay";
  readonly ok: boolean;
  readonly origin: string | null;
  readonly session_id: string | null;
  readonly faction: string | null;
  readonly mission_epoch: number | null;
  readonly capture: {
    readonly directory: string;
    readonly bodies: number;
    readonly ticks: number;
  } | null;
  readonly pace: Pace | null;
  readonly started_at: string | null;
  readonly steps: ReadonlyArray<Step>;
  readonly totals: {
    readonly requests: number;
    readonly retries: number;
    readonly by_call: Readonly<Record<Call, number>>;
    readonly ticks_acknowledged: number;
    readonly full_bodies: number;
    readonly delta_bodies: number;
    readonly synthesized_full_bodies: number;
    readonly captured_receipts_sent: number;
    readonly commands_received: number;
    /** False when it was sent and not answered with a 2xx, or when no request went out. */
    readonly disconnect_accepted: boolean;
    readonly latency_ms: {
      readonly min: number;
      readonly median: number;
      readonly max: number;
    } | null;
    readonly duration_ms: number;
  };
  /** Every command a tick reply carried, in order. They are not executed and get no receipt. */
  readonly commands: ReadonlyArray<{ readonly tick_id: number; readonly command: Command }>;
  /** What differs from a real session, and replies off the contract that the addon tolerates. */
  readonly warnings: ReadonlyArray<string>;
  readonly failure: ({ readonly kind: ReplayFailure["_tag"] } & FailureDetail) | null;
}

const failureEntry = (failure: ReplayFailure): NonNullable<ReplayReport["failure"]> =>
  failure._tag === "CaptureInvalid"
    ? {
        kind: failure._tag,
        ...detail(failure.message, "a capture directory as host/reforger/capture.py writes it"),
      }
    : {
        kind: failure._tag,
        message: failure.message,
        expected: failure.expected,
        hint: failure.hint,
        path: failure.path,
        status: failure.status,
        step: failure.step,
      };

const emptyTotals: ReplayReport["totals"] = {
  requests: 0,
  retries: 0,
  by_call: { connect: 0, map: 0, tick: 0, disconnect: 0 },
  ticks_acknowledged: 0,
  full_bodies: 0,
  delta_bodies: 0,
  synthesized_full_bodies: 0,
  captured_receipts_sent: 0,
  commands_received: 0,
  disconnect_accepted: false,
  latency_ms: null,
  duration_ms: 0,
};

/** The report of a run that could not start. */
export const refusedReport = (failure: ReplayFailure): ReplayReport => ({
  tool: "session-replay",
  ok: false,
  origin: null,
  session_id: null,
  faction: null,
  mission_epoch: null,
  capture: null,
  pace: null,
  started_at: null,
  steps: [],
  totals: emptyTotals,
  commands: [],
  warnings: [],
  failure: failureEntry(failure),
});

// --- replies -----------------------------------------------------------------

export interface Reply {
  readonly status: number;
  readonly contentType: string | undefined;
  readonly location: string | undefined;
  readonly text: string;
}

type Verdict =
  | {
      readonly kind: "accepted";
      readonly summary: Readonly<Record<string, unknown>>;
      readonly connect: ConnectResponse | undefined;
      readonly tick: TickResponse | undefined;
      readonly warning: string | undefined;
    }
  | {
      readonly kind: "retry";
      readonly summary: Readonly<Record<string, unknown>>;
      readonly emptyBody: boolean;
      readonly failure: (step: number) => ReplayFailure;
    }
  | {
      readonly kind: "stop";
      readonly summary: Readonly<Record<string, unknown>>;
      readonly failure: (step: number) => ReplayFailure;
    };

const decodeWith =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (input: unknown): Result.Result<S["Type"], string> =>
    Result.mapError(Effect.runSync(Effect.result(Schema.decodeUnknownEffect(schema)(input))), (e) =>
      String(e.message).slice(0, 400),
    );

const decodeConnect = decodeWith(ConnectResponse);
const decodeTick = decodeWith(TickResponse);
const decodeAcknowledgement = decodeWith(Acknowledgement);
const decodeError = decodeWith(ErrorEnvelope);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** Where a redirect points, without its query: an Access login URL carries a signed blob. */
const locationOf = (location: string | undefined): string | undefined => {
  if (location === undefined) return undefined;
  if (!URL.canParse(location)) return location.split("?")[0]?.slice(0, 200);
  const url = new URL(location);
  return `${url.origin}${url.pathname}`;
};

const EXPECTED = {
  connect:
    "HTTP 2xx with protocol_version 1, accepted true, a boolean request_full_snapshot and tick_rate_hint above 0 (StavkaWire.DecodeConnect)",
  map: "HTTP 2xx; the addon reads only the status of a map reply",
  tick: (tickId: number) =>
    `HTTP 2xx with protocol_version 1, tick_id ${tickId}, tick_rate_hint above 0, request_full_snapshot, config_updates, commander_status and at most 64 commands with unique ids (StavkaWire.DecodeTick)`,
  disconnect: "HTTP 2xx; the addon does not wait for a disconnect reply",
} as const;

/**
 * What the addon does with one reply (`StavkaRuntime.Response` and `Fail`),
 * and which failure it is when the replay ends on it.
 */
export const judge = (call: Call, path: string, tickId: number, reply: Reply): Verdict => {
  const { status, text } = reply;
  const json = parseJson(text);
  const expected = call === "tick" ? EXPECTED.tick(tickId) : EXPECTED[call];
  const at = (step: number) => ({ path, status, step });

  if (status >= 200 && status < 300) {
    const invalid = (message: string, summary: Readonly<Record<string, unknown>>): Verdict => ({
      kind: "stop",
      summary,
      failure: (step) =>
        new ProtocolInvalidReply(
          detail(message, expected, {
            ...at(step),
            hint: "The addon discards such a reply and sends the same body again, with backoff, for as long as the mission runs.",
          }),
        ),
    });
    if (call === "connect" || call === "tick") {
      // `StavkaWire` refuses a reply longer than 900,000 characters before parsing it.
      if (text.length > MAX_BODY_BYTES) {
        return invalid(`the reply is ${text.length} characters`, { bytes: text.length });
      }
      if (json === undefined) return invalid("the reply is not JSON", { json: false });
    }
    if (call === "connect") {
      const decoded = decodeConnect(json);
      if (Result.isFailure(decoded)) {
        return invalid(`not a connect reply: ${decoded.failure}`, { valid: false });
      }
      const { accepted, request_full_snapshot, tick_rate_hint } = decoded.success;
      return {
        kind: "accepted",
        summary: { accepted, request_full_snapshot, tick_rate_hint },
        connect: decoded.success,
        tick: undefined,
        warning: undefined,
      };
    }
    if (call === "tick") {
      const decoded = decodeTick(json);
      if (Result.isFailure(decoded)) {
        return invalid(`not a tick reply: ${decoded.failure}`, { valid: false });
      }
      const tick = decoded.success;
      const summary = {
        tick_id: tick.tick_id,
        tick_rate_hint: tick.tick_rate_hint,
        request_full_snapshot: tick.request_full_snapshot,
        config_updates: tick.config_updates,
        mode: tick.commander_status.mode,
        decision_pending: tick.commander_status.decision_pending,
        active_groups: tick.commander_status.active_groups,
        commands: tick.commands.length,
      };
      if (tick.tick_id !== tickId) {
        return invalid(`the reply echoes tick ${tick.tick_id}, not ${tickId}`, summary);
      }
      return { kind: "accepted", summary, connect: undefined, tick, warning: undefined };
    }
    const acknowledged = Result.isSuccess(decodeAcknowledgement(json));
    return {
      kind: "accepted",
      summary: { acknowledgement: acknowledged },
      connect: undefined,
      tick: undefined,
      warning: acknowledged
        ? undefined
        : `${path} answered ${status} without the protocol's acknowledgement body; the addon reads only the status`,
    };
  }

  const envelope = decodeError(json);
  const code = Result.isSuccess(envelope) ? envelope.success.error.code : null;
  const location = locationOf(reply.location);
  const summary = {
    error_code: code,
    content_type: reply.contentType ?? null,
    ...(location === undefined ? {} : { location }),
    bytes: text.length,
  };
  const said = code === null ? `HTTP ${status}` : `HTTP ${status} ${code}`;
  const stop = (failure: (step: number) => ReplayFailure): Verdict => ({
    kind: "stop",
    summary,
    failure,
  });

  const accessLogin =
    status >= 300 &&
    status < 400 &&
    location !== undefined &&
    (location.includes("cloudflareaccess.com") || location.includes("/cdn-cgi/access/"));
  if (accessLogin) {
    return stop(
      (step) =>
        new AccessRefused(
          detail(
            `${said}: Cloudflare Access redirected to its login page, so no policy admitted the service token`,
            expected,
            { ...at(step), hint: ACCESS_HINT },
          ),
        ),
    );
  }
  if ((status === 401 || status === 403) && code === null) {
    return stop(
      (step) =>
        new AccessRefused(
          detail(
            `${said} that is not the app's error body: Cloudflare Access refused the service token at the edge`,
            expected,
            { ...at(step), hint: ACCESS_HINT },
          ),
        ),
    );
  }
  if (code === "ACCESS_REQUIRED" || code === "SERVICE_TOKEN_REQUIRED") {
    return stop(
      (step) =>
        new AccessRefused(
          detail(
            code === "ACCESS_REQUIRED"
              ? `${said}: the request reached the app without a valid Access token for it`
              : `${said}: the request passed Access as a person, not as a service token`,
            expected,
            { ...at(step), hint: ACCESS_HINT },
          ),
        ),
    );
  }
  if (status === 401) {
    return stop(
      (step) =>
        new BearerRefused(
          detail(
            `${said}: Access admitted the service token and the app refused the bearer`,
            expected,
            { ...at(step), hint: BEARER_HINT },
          ),
        ),
    );
  }
  if (status === 400 && code === EMPTY_REQUEST_BODY && text.length <= 4096) {
    return {
      kind: "retry",
      summary,
      emptyBody: true,
      failure: (step) =>
        new RequestRefused(
          detail(`${said}: the origin received no body, more than three times`, expected, at(step)),
        ),
    };
  }
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return stop(
      (step) =>
        new RequestRefused(
          detail(`${said}: the addon stops its bridge on this status`, expected, {
            ...at(step),
            hint:
              status === 409
                ? "The session id or epoch is known to the Commander in another state. Run again without --session-id to use a fresh one."
                : null,
          }),
        ),
    );
  }
  return {
    kind: "retry",
    summary,
    emptyBody: false,
    failure: (step) =>
      new OriginUnavailable(
        detail(`${said}, after every retry the addon's backoff allows here`, expected, at(step)),
      ),
  };
};

// --- the run -----------------------------------------------------------------

export interface ReplayOptions {
  readonly origin: string;
  readonly capture: CapturedSession;
  readonly credentials: ReplayCredentials;
  readonly sessionId: string;
  readonly pace: Pace;
  readonly requestTimeoutMs: number;
  /** Retries of one body before the replay gives up; the addon itself never does. */
  readonly maxRetries: number;
  /** Delay before retry `failures`; the addon's own when absent. */
  readonly backoffMs?: (failures: number) => number;
  /** Called exactly once, when the run ends for any reason, an interrupt included. */
  readonly emit: (report: ReplayReport) => Effect.Effect<void>;
  readonly progress: (line: string) => Effect.Effect<void>;
}

/** `StavkaRuntime.Fail`: 2, 4, 8, 16, 32, then 60 seconds. */
export const addonBackoffMs = (failures: number): number =>
  Math.min(60, 2 ** Math.min(failures, 6)) * 1000;

/** `StavkaWire.TickIntervalSeconds`, in milliseconds. */
export const addonIntervalMs = (hintMs: number): number => Math.min(60_000, Math.max(100, hintMs));

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

const NOT_REPRODUCED =
  "Commands are not executed: no receipt answers them, and the receipts in the captured bodies name the capture's own commands.";

/**
 * Play one captured session. Never fails: the outcome is the report, which is
 * also handed to `emit` from a finalizer so that an interrupted run still
 * disconnects and still reports.
 */
export const runSessionReplay = (options: ReplayOptions) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const { capture, credentials, sessionId } = options;
    const redact = redactor(credentials);
    const say = (line: string) => options.progress(redact(line));
    const backoff = options.backoffMs ?? addonBackoffMs;
    const engine = capture.connect.entry;
    const startedMs = yield* Clock.currentTimeMillis;

    const steps: Array<Step> = [];
    const commands: Array<{ readonly tick_id: number; readonly command: Command }> = [];
    const warnings: Array<string> = [];
    let ticksAcknowledged = 0;
    let receiptsSent = 0;
    let disconnectAccepted = false;
    let result: { report: ReplayReport; failure: ReplayFailure | null } | undefined;

    const headers = (entry: typeof engine) => ({
      // `StavkaConfig.HeaderDefinition`: the engine's three custom headers.
      Authorization: `Bearer ${Redacted.value(credentials.gameBearer)}`,
      "CF-Access-Client-Id": Redacted.value(credentials.accessClientId),
      "CF-Access-Client-Secret": Redacted.value(credentials.accessClientSecret),
      ...(entry.accept == null ? {} : { Accept: entry.accept }),
      ...(entry.user_agent == null ? {} : { "User-Agent": entry.user_agent }),
      ...(entry.expect == null ? {} : { Expect: entry.expect }),
    });

    /** One POST as the engine frames it; `undefined` is the addon's request timeout. */
    const post = (entry: typeof engine, path: string, body: string) =>
      Effect.gen(function* () {
        const bytes = new TextEncoder().encode(body);
        const chunked = entry.transfer_encoding?.toLowerCase() === "chunked";
        const request = HttpClientRequest.post(new URL(path, options.origin)).pipe(
          HttpClientRequest.setHeaders(headers(entry)),
          HttpClientRequest.setBody(
            // A stream of unknown length is sent chunked, without Content-Length.
            chunked
              ? HttpBody.stream(Stream.succeed(bytes), entry.content_type)
              : HttpBody.uint8Array(bytes, entry.content_type),
          ),
        );
        const response = yield* client.execute(request);
        const text = yield* response.text;
        return {
          status: response.status,
          contentType: response.headers["content-type"],
          location: response.headers["location"],
          text,
        } satisfies Reply;
      }).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.map(Result.succeed),
        Effect.catch((error) => Effect.succeed(Result.fail(transportReason(error)))),
        Effect.timeoutOption(options.requestTimeoutMs),
      );

    interface Sent {
      readonly connect: ConnectResponse | undefined;
      readonly tick: TickResponse | undefined;
    }

    /** Send one body until the addon would move on, stop, or the retries run out. */
    const send = (
      call: Call,
      entry: typeof engine,
      meta: Pick<Step, "file" | "tick_id" | "body" | "body_type">,
      body: string,
      maxRetries: number,
    ): Effect.Effect<Sent, ReplayFailure> =>
      Effect.gen(function* () {
        const path = call === "disconnect" ? "/api/disconnect" : entry.path;
        let failures = 0;
        let emptyBodyFailures = 0;
        for (;;) {
          const index = steps.length + 1;
          const sentAt = yield* Clock.currentTimeMillis;
          const outcome = yield* post(entry, path, body);
          const latency = (yield* Clock.currentTimeMillis) - sentAt;
          const record = (
            status: number | null,
            verdict: Step["outcome"],
            reply: Step["reply"],
          ): Step => {
            const step = {
              index,
              call,
              path,
              ...meta,
              bytes: new TextEncoder().encode(body).byteLength,
              attempt: failures + 1,
              status,
              latency_ms: latency,
              outcome: verdict,
              reply,
            };
            steps.push(step);
            return step;
          };
          const label = `${String(index).padStart(3)} POST ${path}${
            meta.tick_id === null ? "" : ` tick ${meta.tick_id} ${meta.body_type}`
          }${failures > 0 ? ` (attempt ${failures + 1})` : ""}`;

          let retry: ((step: number) => ReplayFailure) | undefined;
          if (Option.isNone(outcome)) {
            record(null, failures < maxRetries ? "retried" : "failed", { timeout: true });
            yield* say(`${label}: no reply in ${options.requestTimeoutMs} ms`);
            retry = (step) =>
              new ReplayTimeout(
                detail(
                  `no reply within ${options.requestTimeoutMs} ms, ${failures} time(s) in a row`,
                  "a reply within the addon's request timeout of 20 seconds",
                  { path, step },
                ),
              );
          } else if (Result.isFailure(outcome.value)) {
            const reason = outcome.value.failure;
            record(null, failures < maxRetries ? "retried" : "failed", { error: reason });
            yield* say(`${label}: no reply (${reason})`);
            retry = (step) =>
              new OriginUnavailable(
                detail(`no HTTP reply: ${redact(reason)}`, "an HTTP reply from the origin", {
                  path,
                  step,
                }),
              );
          } else {
            const reply = outcome.value.success;
            const verdict = judge(call, path, meta.tick_id ?? 0, reply);
            const summary = JSON.parse(redact(JSON.stringify(verdict.summary))) as Step["reply"];
            if (verdict.kind === "accepted") {
              record(reply.status, "accepted", summary);
              if (verdict.warning !== undefined) warnings.push(verdict.warning);
              yield* say(`${label}: ${reply.status} in ${latency} ms ${JSON.stringify(summary)}`);
              return { connect: verdict.connect, tick: verdict.tick };
            }
            const again =
              verdict.kind === "retry" &&
              failures < maxRetries &&
              // `StavkaWire.RetryEmptyBody`: at most three retries of an empty-body rejection.
              (!verdict.emptyBody || emptyBodyFailures < 3);
            record(reply.status, again ? "retried" : "failed", summary);
            yield* say(`${label}: ${reply.status} in ${latency} ms ${JSON.stringify(summary)}`);
            if (!again) return yield* Effect.fail(redacted(verdict.failure(index), redact));
            if (verdict.kind === "retry" && verdict.emptyBody) emptyBodyFailures += 1;
            retry = verdict.failure;
          }
          failures += 1;
          if (failures > maxRetries) {
            return yield* Effect.fail(redacted(retry(index), redact));
          }
          const delay = backoff(failures);
          yield* say(`    retrying the identical body in ${delay} ms, as the addon does`);
          yield* Effect.sleep(delay);
        }
      });

    const own = (text: string) => withSession(text, capture, sessionId);

    const play = Effect.gen(function* () {
      const origin = engine.elapsed_ms;
      const firstSendMs = yield* Clock.currentTimeMillis;
      // `StavkaConfig`: 5 seconds between requests until a reply says otherwise.
      let intervalMs = 5000;
      const pause = (entry: typeof engine) =>
        Effect.gen(function* () {
          if (options.pace === "fast") return;
          if (options.pace === "hint") return yield* Effect.sleep(intervalMs);
          const dueMs = firstSendMs + (entry.elapsed_ms - origin);
          const waitMs = dueMs - (yield* Clock.currentTimeMillis);
          if (waitMs > 0) yield* Effect.sleep(waitMs);
        });

      const connected = yield* send(
        "connect",
        engine,
        { file: engine.file, tick_id: null, body: "captured", body_type: null },
        own(capture.connect.text),
        options.maxRetries,
      );
      if (connected.connect !== undefined) {
        intervalMs = addonIntervalMs(connected.connect.tick_rate_hint);
      }

      if (capture.map !== undefined) {
        yield* pause(capture.map.entry);
        yield* send(
          "map",
          capture.map.entry,
          { file: capture.map.entry.file, tick_id: null, body: "captured", body_type: null },
          own(capture.map.text),
          options.maxRetries,
        );
      }

      // `StavkaRuntime` and `StavkaSnapshot.Build`: the first tick is full, and
      // so is every tick after a reply that asked for one or on the interval.
      let forceFull = true;
      let acknowledged = -1;
      const capturedInterval = capture.ticks[0]?.tick.full_snapshot_interval ?? 12;
      let fullInterval = capturedInterval;
      let world = emptyWorld;
      let unappliedUpdates = false;
      for (const captured of capture.ticks) {
        yield* pause(captured.entry);
        const { tick } = captured;
        world = foldTick(world, tick);
        const wantsFull = forceFull || acknowledged < 0 || tick.tick_id % fullInterval === 0;
        const form = bodyFor(captured, wantsFull, world, fullInterval, capturedInterval, own);
        receiptsSent += tick.command_results.length;
        const sent = yield* send("tick", captured.entry, form.meta, form.body, options.maxRetries);
        const reply = sent.tick;
        if (reply === undefined) continue;
        // `StavkaRuntime.Response`, the tick branch.
        acknowledged = tick.tick_id;
        ticksAcknowledged += 1;
        intervalMs = addonIntervalMs(reply.tick_rate_hint);
        const updates = reply.config_updates;
        if (updates.full_snapshot_interval !== undefined) {
          fullInterval = clamp(Math.trunc(updates.full_snapshot_interval), 1, 120);
        }
        if (
          updates.delta_movement_threshold_meters !== undefined ||
          updates.contact_expiry_seconds !== undefined ||
          updates.detection_range_meters !== undefined
        ) {
          unappliedUpdates = true;
        }
        forceFull = reply.request_full_snapshot;
        for (const command of reply.commands) commands.push({ tick_id: tick.tick_id, command });
      }
      if (commands.length > 0) warnings.push(NOT_REPRODUCED);
      if (unappliedUpdates) {
        warnings.push(
          "config_updates for the movement threshold, contact expiry or detection range were received; the captured bodies were produced under the capture's own values.",
        );
      }
    });

    /** `StavkaRuntime.Stop`: one best-effort disconnect; its reply decides nothing. */
    const disconnect = send(
      "disconnect",
      engine,
      { file: null, tick_id: null, body: "addon", body_type: null },
      `{"protocol_version":1,"session_id":${JSON.stringify(sessionId)},"faction":${JSON.stringify(
        capture.faction,
      )},"mission_epoch":${capture.missionEpoch},"reason":"mission_ended"}`,
      0,
    ).pipe(
      Effect.tap(() => Effect.sync(() => (disconnectAccepted = true))),
      Effect.catch((failure) =>
        Effect.sync(() => {
          warnings.push(`the disconnect was not accepted: ${failure.message}`);
        }),
      ),
    );

    const failureOf = (exit: Exit.Exit<void, ReplayFailure>): ReplayFailure | null => {
      if (Exit.isSuccess(exit)) return null;
      const typed = Exit.findErrorOption(exit);
      if (Option.isSome(typed)) return typed.value;
      if (Cause.hasInterrupts(exit.cause)) {
        return new ReplayInterrupted(
          detail("interrupted before the capture was played to its end", "a full run", {
            step: steps.length === 0 ? null : steps.length,
          }),
        );
      }
      return new ReplayDefect(
        detail(redact(String(Cause.squash(exit.cause))).slice(0, 400), "no fault in this task"),
      );
    };

    const finish = (exit: Exit.Exit<void, ReplayFailure>) =>
      Effect.gen(function* () {
        const failure = failureOf(exit);
        // The addon disconnects only after a connect was accepted. A connect
        // whose reply was lost may still have opened the session, so the
        // replay disconnects whenever any request went out.
        if (steps.length > 0) yield* Effect.exit(disconnect);
        const latencies = steps
          .filter((step) => step.status !== null)
          .map((step) => step.latency_ms)
          .sort((left, right) => left - right);
        const count = (call: Call) => steps.filter((step) => step.call === call).length;
        const ticks = steps.filter((step) => step.call === "tick" && step.attempt === 1);
        const report: ReplayReport = {
          tool: "session-replay",
          ok: failure === null,
          origin: options.origin,
          session_id: sessionId,
          faction: capture.faction,
          mission_epoch: capture.missionEpoch,
          capture: {
            directory: capture.directory,
            bodies: 1 + (capture.map === undefined ? 0 : 1) + capture.ticks.length,
            ticks: capture.ticks.length,
          },
          pace: options.pace,
          started_at: new Date(startedMs).toISOString(),
          steps,
          totals: {
            requests: steps.length,
            retries: steps.filter((step) => step.attempt > 1).length,
            by_call: {
              connect: count("connect"),
              map: count("map"),
              tick: count("tick"),
              disconnect: count("disconnect"),
            },
            ticks_acknowledged: ticksAcknowledged,
            full_bodies: ticks.filter((step) => step.body_type === "full").length,
            delta_bodies: ticks.filter((step) => step.body_type === "delta").length,
            synthesized_full_bodies: ticks.filter((step) => step.body === "synthesized_full")
              .length,
            captured_receipts_sent: receiptsSent,
            commands_received: commands.length,
            disconnect_accepted: disconnectAccepted,
            latency_ms:
              latencies.length === 0
                ? null
                : {
                    min: latencies[0] as number,
                    median: latencies[Math.floor(latencies.length / 2)] as number,
                    max: latencies.at(-1) as number,
                  },
            duration_ms: (yield* Clock.currentTimeMillis) - startedMs,
          },
          commands,
          warnings,
          failure: failure === null ? null : failureEntry(failure),
        };
        result = { report, failure };
        yield* say(
          failure === null
            ? `ok: ${steps.length} requests, ${ticksAcknowledged} ticks acknowledged, ${commands.length} command(s) received`
            : `FAILED ${failure._tag}: ${failure.message}`,
        );
        yield* options.emit(report);
      });

    yield* say(
      `session replay -> ${options.origin} session ${sessionId} faction ${capture.faction} epoch ${capture.missionEpoch}, pace ${options.pace}, ${capture.ticks.length} ticks`,
    );
    yield* play.pipe(Effect.onExit(finish), Effect.exit);
    // `finish` always ran: `onExit` is a finalizer of `play`.
    return result as NonNullable<typeof result>;
  });

/** The body the addon would send for this tick, from the capture. */
const bodyFor = (
  captured: CapturedTick,
  wantsFull: boolean,
  world: Parameters<typeof fullFromDelta>[1],
  fullInterval: number,
  capturedInterval: number,
  own: (text: string) => string,
): {
  readonly meta: Pick<Step, "file" | "tick_id" | "body" | "body_type">;
  readonly body: string;
} => {
  const { tick, entry } = captured;
  if (tick.type === "delta" && wantsFull) {
    return {
      meta: {
        file: entry.file,
        tick_id: tick.tick_id,
        body: "synthesized_full",
        body_type: "full",
      },
      // Through the same rewrite, so event ids carry this session's id too.
      body: own(fullFromDelta(tick, world, fullInterval)),
    };
  }
  // A captured full snapshot where the addon would now send a delta is sent
  // as it is: a full snapshot is always a valid answer to "what changed".
  return {
    meta: { file: entry.file, tick_id: tick.tick_id, body: "captured", body_type: tick.type },
    body: withFullInterval(own(captured.text), capturedInterval, fullInterval),
  };
};

/** A transport error as a short word: never the request, which carries the credentials. */
const transportReason = (error: unknown): string => {
  const seen = new Set<unknown>();
  let current: unknown = error;
  let tag = "transport error";
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const item = current as {
      readonly code?: unknown;
      readonly _tag?: unknown;
      readonly reason?: unknown;
      readonly cause?: unknown;
    };
    if (typeof item.code === "string") return item.code;
    if (typeof item._tag === "string") tag = item._tag;
    current = item.reason ?? item.cause;
  }
  return tag;
};

const redacted = (failure: ReplayFailure, redact: (text: string) => string): ReplayFailure => {
  if (failure._tag === "CaptureInvalid") return failure;
  const shown = {
    ...detail(redact(failure.message), failure.expected, {
      hint: failure.hint,
      path: failure.path,
      status: failure.status,
      step: failure.step,
    }),
  };
  switch (failure._tag) {
    case "AccessRefused":
      return new AccessRefused(shown);
    case "BearerRefused":
      return new BearerRefused(shown);
    case "ProtocolInvalidReply":
      return new ProtocolInvalidReply(shown);
    case "ReplayTimeout":
      return new ReplayTimeout(shown);
    case "RequestRefused":
      return new RequestRefused(shown);
    case "OriginUnavailable":
      return new OriginUnavailable(shown);
    default:
      return failure;
  }
};

// --- the command -------------------------------------------------------------

const environment = Config.all({
  origin: Config.String(ENVIRONMENT.origin).pipe(Config.withDefault(PRODUCTION_ORIGIN)),
  // pnpm runs a package script in the package's directory and keeps the caller's here.
  callerDirectory: Config.option(Config.String("INIT_CWD")),
});

const printReport = (report: ReplayReport) => Console.log(JSON.stringify(report, null, 2));

/**
 * `pnpm session:replay`. Exactly one JSON document on stdout, progress on
 * stderr, and a typed failure (a non-zero exit) when the run is not `ok`.
 */
export const sessionReplay = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const prepared = yield* Effect.gen(function* () {
      const parsed = parseReplayArguments(args);
      if (Result.isFailure(parsed)) return yield* parsed.failure;
      const found = yield* environment.pipe(
        Effect.mapError(() => usage(`${ENVIRONMENT.origin} cannot be read`)),
      );
      const origin = parseOrigin(parsed.success.origin ?? found.origin);
      if (Result.isFailure(origin)) return yield* origin.failure;
      const sessionId =
        parsed.success.sessionId ??
        freshSessionId(yield* Clock.currentTimeMillis, randomBytes(4).toString("hex"));
      if (!SESSION_ID.test(sessionId)) {
        return yield* usage(
          `--session-id must start with ${REPLAY_PREFIX} and continue with letters, digits, dot, underscore or hyphen, so that a replay is never mistaken for a real match`,
        );
      }

      const credentials = yield* loadCredentials;
      const named = parsed.success.capture ?? DEFAULT_CAPTURE;
      const underCaptures = path.join(repositoryRoot, CAPTURES, named);
      const directory =
        !named.includes("/") &&
        (yield* fs.exists(underCaptures).pipe(Effect.orElseSucceed(() => false)))
          ? underCaptures
          : path.resolve(
              Option.getOrElse(found.callerDirectory, () => process.cwd()),
              named,
            );
      const echoed = echoedIn(credentials, {
        "the command line": args.join(" "),
        "the origin": origin.success,
        "the session id": sessionId,
        "the capture directory": directory,
        "the faction": parsed.success.faction ?? "",
      });
      if (echoed.length > 0) {
        return yield* new SecretWouldBeEchoed(
          detail(
            `a credential appears in ${echoed.join(" and ")}, which the output shows`,
            "credentials only in the environment or in the files it names",
          ),
        );
      }
      const capture = yield* loadCapture(directory, parsed.success.faction);
      return { options: parsed.success, origin: origin.success, sessionId, credentials, capture };
    }).pipe(Effect.tapError((failure) => printReport(refusedReport(failure))));

    const { failure } = yield* runSessionReplay({
      origin: prepared.origin,
      capture: prepared.capture,
      credentials: prepared.credentials,
      sessionId: prepared.sessionId,
      pace: prepared.options.pace,
      requestTimeoutMs: prepared.options.timeoutSeconds * 1000,
      maxRetries: prepared.options.retries,
      emit: printReport,
      progress: Console.error,
    }).pipe(Effect.provide(NodeHttpClient.layerNodeHttp));
    if (failure !== null) return yield* failure;
  });
