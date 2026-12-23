import type {
  CommandPage,
  Debrief,
  DecisionDetail,
  DecisionPage,
  EndMissionRequest,
  ForgottenSession,
  GrantRequest,
  MatchDetail,
  MatchPage,
  RewriteDebriefRequest,
  SessionDetail,
  SessionList,
  SessionSummary,
  UndecodedCall,
} from "@stavka/commander-api";
import type {
  Acknowledgement,
  ConnectRequest,
  ConnectResponse,
  DisconnectRequest,
  MapRequest,
  TickRequest,
  TickResponse,
} from "@stavka/protocol";
import { Context, Effect } from "effect";

import type {
  CommandPageRequest,
  DecisionPageRequest,
  EngineError,
  MatchPageRequest,
  SessionEngineShape,
} from "../session/engine";

/** One call to a session, as it crosses into its Durable Object. */
export type SessionCall =
  | { readonly op: "connect"; readonly body: ConnectRequest }
  | { readonly op: "map"; readonly body: MapRequest }
  | { readonly op: "tick"; readonly body: TickRequest }
  | { readonly op: "disconnect"; readonly body: DisconnectRequest }
  | { readonly op: "undecoded"; readonly body: UndecodedCall }
  | { readonly op: "getSession" }
  | { readonly op: "grantAi"; readonly body: GrantRequest }
  | { readonly op: "revokeAi" }
  | { readonly op: "setMode"; readonly mode: "rule" | "llm" }
  | { readonly op: "getDebrief" }
  | { readonly op: "listDecisions"; readonly page: DecisionPageRequest }
  | { readonly op: "listCommands"; readonly page: CommandPageRequest }
  | { readonly op: "getDecision"; readonly decision_id: string }
  | { readonly op: "listMatches"; readonly page: MatchPageRequest }
  | { readonly op: "getMatch"; readonly mission_epoch: number }
  | { readonly op: "endMission"; readonly body: EndMissionRequest }
  | { readonly op: "rewriteDebrief"; readonly body: RewriteDebriefRequest }
  | { readonly op: "forgetSession" };

export interface SessionReplies {
  readonly connect: ConnectResponse;
  readonly map: Acknowledgement;
  readonly tick: TickResponse;
  readonly disconnect: Acknowledgement;
  readonly undecoded: Acknowledgement;
  readonly getSession: SessionDetail;
  readonly grantAi: SessionSummary;
  readonly revokeAi: SessionSummary;
  readonly setMode: SessionSummary;
  readonly getDebrief: Debrief;
  readonly listDecisions: DecisionPage;
  readonly listCommands: CommandPage;
  readonly getDecision: DecisionDetail;
  readonly listMatches: MatchPage;
  readonly getMatch: MatchDetail;
  readonly endMission: SessionSummary;
  readonly rewriteDebrief: Debrief;
  readonly forgetSession: ForgottenSession;
}

/** The contract's errors, as plain values that cross the object boundary. */
export type CallError =
  | { readonly code: "BAD_REQUEST"; readonly message: string }
  | { readonly code: "SESSION_NOT_FOUND"; readonly message: string }
  | { readonly code: "DECISION_NOT_FOUND"; readonly message: string }
  | { readonly code: "MATCH_NOT_FOUND"; readonly message: string }
  | { readonly code: "SESSION_CONNECTED"; readonly message: string }
  | { readonly code: "STALE_EPOCH" | "TICK_REPLAYED" | "GRANT_REQUIRED"; readonly message: string }
  | { readonly code: "INTERNAL"; readonly message: string };

export type CallResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: CallError };

export const toCallError = (error: EngineError): CallError => {
  switch (error._tag) {
    case "StaleEpoch":
      return { code: "STALE_EPOCH", message: error.message };
    case "TickReplayed":
      return { code: "TICK_REPLAYED", message: error.message };
    case "GrantRequired":
      return { code: "GRANT_REQUIRED", message: error.message };
    case "SessionNotFound":
      return { code: "SESSION_NOT_FOUND", message: error.message };
    case "DecisionNotFound":
      return { code: "DECISION_NOT_FOUND", message: error.message };
    case "MatchNotFound":
      return { code: "MATCH_NOT_FOUND", message: error.message };
    case "SessionConnected":
      return { code: "SESSION_CONNECTED", message: error.message };
    case "BadRequest":
      return { code: "BAD_REQUEST", message: error.message };
    case "StorageError":
      // Storage detail stays in the log; the caller only needs to retry.
      return { code: "INTERNAL", message: `storage failed during ${error.operation}` };
  }
};

/**
 * What an object answers a call for an operation its code does not have. The
 * Worker that sends the call can be newer than the object: a Durable Object
 * that a game keeps awake goes on with the code it has for up to five minutes
 * after a deployment (`AGENTS.md`, "Production deployment").
 */
export const unknownOperation = (op: unknown): CallResult<never> => ({
  ok: false,
  error: {
    code: "INTERNAL",
    message: `this object runs another version of the Commander, without the operation ${JSON.stringify(op)}; within five minutes of a deployment it restarts with the Worker's code`,
  },
});

/** Runs one call against an engine. Never fails: errors are values. */
export const runCall = (
  engine: SessionEngineShape,
  call: SessionCall,
): Effect.Effect<CallResult<unknown>> => {
  const run = (): Effect.Effect<unknown, EngineError> | null => {
    switch (call.op) {
      case "connect":
        return engine.connect(call.body);
      case "map":
        return engine.map(call.body);
      case "tick":
        return engine.tick(call.body);
      case "disconnect":
        return engine.disconnect(call.body);
      case "undecoded":
        return engine.undecoded(call.body.call);
      case "getSession":
        return engine.getSession;
      case "grantAi":
        return engine.grantAi(call.body);
      case "revokeAi":
        return engine.revokeAi;
      case "setMode":
        return engine.setMode(call.mode);
      case "getDebrief":
        return engine.getDebrief;
      case "listDecisions":
        return engine.listDecisions(call.page);
      case "listCommands":
        return engine.listCommands(call.page);
      case "getDecision":
        return engine.getDecision(call.decision_id);
      case "listMatches":
        return engine.listMatches(call.page);
      case "getMatch":
        return engine.getMatch(call.mission_epoch);
      case "endMission":
        return engine.endMission(call.body);
      case "rewriteDebrief":
        return engine.rewriteDebrief(call.body);
      case "forgetSession":
        return engine.forget;
      default:
        return null;
    }
  };
  const work = run();
  if (work === null) return Effect.succeed(unknownOperation(call.op));
  return work.pipe(
    Effect.map((value): CallResult<unknown> => ({ ok: true, value })),
    Effect.catch((error) =>
      Effect.succeed<CallResult<unknown>>({ ok: false, error: toCallError(error) }),
    ),
    Effect.catchDefect((defect) =>
      Effect.logError("commander session call died", defect).pipe(
        Effect.as<CallResult<unknown>>({
          ok: false,
          error: { code: "INTERNAL", message: "the session failed unexpectedly" },
        }),
      ),
    ),
  );
};

export interface SessionAddress {
  readonly session_id: string;
  readonly faction: string;
}

/**
 * A session is forgotten in two steps: what it `stored`, then its `row` in the
 * list, which answers whether there was one. A row whose session stored
 * nothing, as after a forget that got half way, goes too.
 */
export const forgetting = (
  address: SessionAddress,
  stored: Effect.Effect<unknown, CallError>,
  row: Effect.Effect<boolean, CallError>,
): Effect.Effect<ForgottenSession, CallError> => {
  const forgotten = { session_id: address.session_id, faction: address.faction };
  return stored.pipe(
    Effect.andThen(row),
    Effect.as(forgotten),
    Effect.catchIf(
      (error) => error.code === "SESSION_NOT_FOUND",
      (error) =>
        Effect.flatMap(row, (had) => (had ? Effect.succeed(forgotten) : Effect.fail(error))),
    ),
  );
};

/**
 * How the Worker reaches a session and the registry. Live, each session is a
 * Durable Object; in tests they are engines in the same process.
 */
export class Sessions extends Context.Service<
  Sessions,
  {
    readonly call: <Call extends SessionCall>(
      address: SessionAddress,
      call: Call,
    ) => Effect.Effect<SessionReplies[Call["op"]], CallError>;
    readonly list: Effect.Effect<SessionList, CallError>;
    /** The session forgets what it stored, then its row leaves the list. */
    readonly forget: (address: SessionAddress) => Effect.Effect<ForgottenSession, CallError>;
  }
>()("@stavka/commander/Sessions") {}
