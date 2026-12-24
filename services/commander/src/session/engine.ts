import {
  type AiGrant,
  type CommandPage,
  type Debrief,
  type DebriefCause,
  type DebriefWithoutModel,
  DECISION_JSON_LIMIT,
  DECISION_LIST_LIMITS,
  type DecisionDetail,
  type DecisionEntry,
  type DecisionOrderDetail,
  type DecisionPage,
  type EndMissionRequest,
  type ForgottenSession,
  type GameCall,
  GRANT_MISSION_LIMIT,
  type GrantEnded,
  type GrantRequest,
  LIST_PAGE_LIMIT,
  type LoggedJson,
  type Match,
  type MatchDetail,
  type MatchPage,
  type ModelPause,
  type ReceiptEntry,
  type ReceiptOrder,
  type Refusal,
  type RewriteDebriefRequest,
  type SessionDetail,
  type SessionNote,
  type SessionSummary,
  type StoppedSession,
  type UndecodedCall,
  UNMATCHED_RECEIPT_LIMIT,
  type UnmatchedReceipt,
} from "@stavka/commander-api";
import {
  canonicalJson,
  type ClassifyRequest,
  type ClassifyResult,
  type DecideRequest,
  type DecideResult,
} from "@stavka/inference-api";
import {
  type Acknowledgement,
  type Command,
  type CommandReceipt,
  type ConnectRequest,
  type ConnectResponse,
  type DisconnectRequest,
  type Doctrine,
  type GameEvent,
  type HqState,
  type MissionOutcome,
  MAX_COMMANDS_PER_REPLY,
  type MapRequest,
  type TickRequest,
  type TickResponse,
} from "@stavka/protocol";
import { Context, Data, Effect, Exit, Layer, Schema, Semaphore } from "effect";

import {
  buildDebriefInput,
  DEBRIEF_INSTRUCTIONS,
  type DebriefInput,
  DEBRIEF_OUTPUT_SCHEMA,
  DebriefOutput,
  hqDebriefInstructions,
  ruleDebrief,
  withoutAddress,
} from "../brain/debrief";
import {
  buildSituation,
  GENERAL_INSTRUCTIONS,
  GENERAL_OUTPUT_SCHEMA,
  GeneralOutput,
  toPlan,
} from "../brain/general";
import { type DigestInput, situationDigest } from "../brain/general-digest";
import {
  buildHqSituation,
  checkSelection,
  playersLine,
  selectableOptions,
  HQ_INSTRUCTIONS,
  HQ_OUTPUT_SCHEMA,
  HqOutput,
  hqWatched,
  toHqPlan,
} from "../brain/hq";
import {
  ATTACK_STALL_MS,
  ATTACK_STALLED,
  currentOrders,
  isHeldUp,
  positionOf,
  STALL_RADIUS_METERS,
} from "../brain/orders";
import { checkGroup, checkOrder, type PlannerContext, planOrders } from "../brain/planner";
import { playersDebrief, storyAfterPlan, storyAfterTick } from "../brain/players-debrief";
import { withRoom } from "../brain/replacement";
import { type RuleInput, ruleOrders, stuckSetbacks, THREAT_RANGE_METERS } from "../brain/rules";
import { coolingDown, setbacksAfter, UNREACHABLE_COOLDOWN_MS } from "../brain/setbacks";
import {
  actionDraft,
  buildClassify,
  insideLeash,
  judge,
  type SergeantCase,
  sergeantCase,
  TRIAGE_QUESTION,
  triageFacts,
} from "../brain/sergeant";
import { stoodAt } from "../brain/standstill";
import { raiseDefenders, rememberDefenders } from "../brain/strength";
import {
  ENDED_TASKS_KEPT,
  ENDED_TASKS_LIMIT,
  newlyEnded,
  rememberEnds,
  rememberFacts,
} from "../brain/timeline";
import { CommanderConfig } from "../config";
import { Inference, refusedBeforeProvider } from "../inference/inference";
import { Alarm, Background, RegistrySink, Time, Transaction } from "../services";
import { epochAhead, unaddressable } from "./guard";
import {
  type Assignment,
  type CommandBody,
  type CommandRecord,
  type DebriefDoc,
  type DecisionRecord,
  type Degraded,
  emptyTactical,
  emptyWorld,
  type Forgotten,
  grantCanPay,
  groupIdOf,
  type GroupMemory,
  type KeptMatch,
  type LoggedOrder,
  type MatchOnRecord,
  type Meta,
  newGroupMemory,
  type OrderDraft,
  SCHEDULED_TRIGGER,
  shownTrigger,
  type Tactical,
  type UnmatchedReceiptRecord,
  type World,
} from "./model";
import { SessionRepository, type StorageError } from "./session-repository";
import { applyChanges, distance, fromSnapshot, indexMap, type MapIndex } from "./world";

export class StaleEpoch extends Data.TaggedError("StaleEpoch")<{ readonly message: string }> {}
export class TickReplayed extends Data.TaggedError("TickReplayed")<{ readonly message: string }> {}
export class GrantRequired extends Data.TaggedError("GrantRequired")<{
  readonly message: string;
}> {}
export class SessionNotFound extends Data.TaggedError("SessionNotFound")<{
  readonly message: string;
}> {}
export class DecisionNotFound extends Data.TaggedError("DecisionNotFound")<{
  readonly message: string;
}> {}
export class MatchNotFound extends Data.TaggedError("MatchNotFound")<{
  readonly message: string;
}> {}
export class BadRequest extends Data.TaggedError("BadRequest")<{ readonly message: string }> {}
export class SessionConnected extends Data.TaggedError("SessionConnected")<{
  readonly message: string;
}> {}

export type EngineError =
  | StaleEpoch
  | TickReplayed
  | GrantRequired
  | SessionNotFound
  | DecisionNotFound
  | MatchNotFound
  | BadRequest
  | SessionConnected
  | StorageError;

/** A page asked for, as `listDecisions` of the contract takes it. */
export interface DecisionPageRequest {
  readonly actor?: DecisionRecord["actor"];
  /** The id of the last decision of the page before. */
  readonly before?: string;
  readonly limit?: number;
}

export interface CommandPageRequest {
  /** What `commandCursor` made of the last command of the page before. */
  readonly before?: string;
  readonly limit?: number;
}

export interface MatchPageRequest {
  /** The mission epoch of the last match of the page before. */
  readonly before?: number;
  readonly limit?: number;
}

export interface SessionEngineShape {
  readonly connect: (body: ConnectRequest) => Effect.Effect<ConnectResponse, EngineError>;
  readonly map: (body: MapRequest) => Effect.Effect<Acknowledgement, EngineError>;
  readonly tick: (body: TickRequest) => Effect.Effect<TickResponse, EngineError>;
  readonly disconnect: (body: DisconnectRequest) => Effect.Effect<Acknowledgement, EngineError>;
  /** The app refused this call of the game: it is not a message of protocol v1. */
  readonly undecoded: (call: UndecodedCall) => Effect.Effect<Acknowledgement, EngineError>;
  readonly getSession: Effect.Effect<SessionDetail, EngineError>;
  readonly grantAi: (request: GrantRequest) => Effect.Effect<SessionSummary, EngineError>;
  readonly revokeAi: Effect.Effect<SessionSummary, EngineError>;
  /** "Stop all AI" for this session: a revoke, and `null` when there was no live grant to end. */
  readonly stopAi: Effect.Effect<StoppedSession | null, EngineError>;
  readonly setMode: (mode: "rule" | "llm") => Effect.Effect<SessionSummary, EngineError>;
  readonly getDebrief: Effect.Effect<Debrief, EngineError>;
  /** A page of the whole log of decisions, or of commands: `getSession` holds only the newest. */
  readonly listDecisions: (page: DecisionPageRequest) => Effect.Effect<DecisionPage, EngineError>;
  readonly listCommands: (page: CommandPageRequest) => Effect.Effect<CommandPage, EngineError>;
  /** One decision in full: what it was given, what the model said, what became of each order. */
  readonly getDecision: (decisionId: string) => Effect.Effect<DecisionDetail, EngineError>;
  /** The matches that are over, a page at a time. */
  readonly listMatches: (page: MatchPageRequest) => Effect.Effect<MatchPage, EngineError>;
  /** What is kept of the match of one mission epoch: result, timeline, notes and debrief. */
  readonly getMatch: (epoch: number) => Effect.Effect<MatchDetail, EngineError>;
  /** The owner ends the mission: nothing more is decided in this epoch and the debrief is written. */
  readonly endMission: (request: EndMissionRequest) => Effect.Effect<SessionSummary, EngineError>;
  /** The owner authorizes one `stavka/heavy` call to replace a debrief written without a model. */
  readonly rewriteDebrief: (request: RewriteDebriefRequest) => Effect.Effect<Debrief, EngineError>;
  /** The owner has the session forgotten: everything it stored goes. Not while its game is connected. */
  readonly forget: Effect.Effect<ForgottenSession, EngineError>;
  /** The Durable Object alarm: housekeeping, rules, sergeants, the general. */
  readonly alarm: Effect.Effect<void, StorageError>;
}

/** One session and faction: everything the Commander does for it. */
export class SessionEngine extends Context.Service<SessionEngine, SessionEngineShape>()(
  "@stavka/commander/SessionEngine",
) {}

const ACK: Acknowledgement = { protocol_version: 1, accepted: true };
const undecodedMessage = (call: GameCall): string =>
  `the ${call} is not a protocol v1 message this deployment knows`;
const OPEN: ReadonlyArray<CommandRecord["status"]> = ["queued", "sent", "accepted"];
const MISSION_ENDED = "mission_ended";
/** A debrief written because the session went away, not because the mission ended. */
const INTERIM_DEBRIEF: ReadonlySet<DebriefCause | undefined> = new Set<DebriefCause | undefined>([
  "disconnected",
  "timed_out",
]);
/** Reasons the Commander itself writes on a command it closes without a receipt. */
const RECEIPT_TIMEOUT = "receipt_timeout";
/** A selection the owner's grant, revoke or mode switch closed. */
const HQ_GRANT_ENDED = "hq_grant_ended";
const EPOCH_ENDED = "epoch_ended";

/** The note `startEpoch` writes first in a new epoch's notes. */
const epochStartNote = (epoch: number): string => `mission epoch ${epoch} started`;

/** A sent command that got no receipt before its group was gone, or lost to the Commander. */
const GROUP_GONE = "group_gone";
const GROUP_LOST = "group_lost";
const COMMANDER_CLOSED: ReadonlySet<string> = new Set([
  RECEIPT_TIMEOUT,
  HQ_GRANT_ENDED,
  EPOCH_ENDED,
  GROUP_GONE,
  GROUP_LOST,
  ATTACK_STALLED,
  MISSION_ENDED,
]);
/** Closed only for want of an answer: one that comes after all is the truth (`applyReceipts`). */
const UNANSWERED: ReadonlySet<string | null> = new Set([RECEIPT_TIMEOUT, MISSION_ENDED]);
/**
 * Before the last request of a grant's even pace, this many may be spent at
 * once: the first decisions of a grant, and a burst of fighting.
 */
const PACE_BURST = 6;
/** A native seat remembers this many situations its general answered with no choice. */
const ANSWERED_KEPT = 8;
/** How the note begins that says until when the rules command under a grant ahead of its pace. */
const PACED_NOTE = "the rules command for the general";
/** A round of the sergeants has this many requests open at a time; the rest wait their turn. */
const SERGEANTS_AT_ONCE = 2;
type Actor = DecisionRecord["actor"];
const ACTORS: ReadonlyArray<Actor> = ["general", "rule", "sergeant"];
/**
 * The decision lists are bounded per decider, newest first, so that the
 * sergeants (one entry per group per question, plus triage) cannot push the
 * general out. The war room shows the general's last 200 decisions: 150
 * minutes at its 45-second interval.
 */
const DETAIL_DECISIONS: Readonly<Record<Actor, number>> = DECISION_LIST_LIMITS;
const DETAIL_RECEIPTS = 200;

/** The rows of a list read one past its limit; `last` is the last of them when the list goes on. */
const pageOf = <Row>(rows: ReadonlyArray<Row>, limit: number) => ({
  rows: rows.slice(0, limit),
  last: rows.length > limit ? (rows[limit - 1] ?? null) : null,
});

/** `CommandCursor` of the contract: where a command stands in the list, which its id alone does not say. */
const commandCursor = (command: CommandRecord): string => `${command.updated_at_ms}-${command.seq}`;

/** The two numbers of a cursor; the contract has checked its form. */
const cursorNumbers = (cursor: string | undefined): readonly [number, number] | undefined => {
  if (cursor === undefined) return undefined;
  const at = cursor.indexOf("-");
  return [Number(cursor.slice(0, at).replace(/^d/, "")), Number(cursor.slice(at + 1))];
};

/**
 * How many of the general's newest decisions an object that starts looks
 * through for calls it lost: one is in flight at a time, and an earlier one
 * can still be open after a new epoch or a new grant.
 */
const LOST_CALLS_READ = 10;
/**
 * How long the log keeps a decision, a command or an event. A Durable Object
 * holds 10 GB and refuses every write once it is full; a session that plays day
 * and night with the general and its sergeants adds about 0.1 GB a day.
 */
const LOG_RETENTION_MS = 60 * 24 * 3_600_000;
/**
 * A match is kept as long as its log, and no more than this many are: sixteen
 * a day of that time. One takes 10 to 50 KB with its debrief, and never more
 * than the 2 MB SQLite allows a row.
 */
const MATCHES_KEPT = 1000;
/**
 * What the debrief reads of one epoch: five hours of the general or of the
 * rule commander at their 45-second interval, listed in full, and the newest
 * 2000 sergeant entries, which the debrief only counts.
 */
const DEBRIEF_DECISIONS: Readonly<Record<Actor, number>> = {
  general: 400,
  rule: 400,
  sergeant: 2000,
};
const MEMORY_DECISIONS = 6;

/** A protocol `Text`: 1–128 characters, trimmed, or `null` when nothing is left. */
const asText = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const text = value
    .replaceAll(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 128)
    .trim();
  return text.length === 0 ? null : text;
};

/** A logged value as bounded, indented JSON text. */
const loggedJson = (value: unknown): LoggedJson => {
  const json = JSON.stringify(value ?? null, null, 2) ?? "null";
  return json.length <= DECISION_JSON_LIMIT
    ? { json, truncated: false }
    : { json: json.slice(0, DECISION_JSON_LIMIT), truncated: true };
};

const fnv = (value: string, seed: number): string => {
  let hash = seed;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x0100_0193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};

/** Short and stable, so request ids stay unique across sessions and under 256 characters. */
const sessionKey = (meta: Pick<Meta, "session_id" | "faction">): string => {
  const name = `${meta.session_id}\n${meta.faction}`;
  return `${fnv(name, 0x811c_9dc5)}${fnv(name, 0x9e37_79b9)}`;
};

/** The game's outcome without when the Commander learnt it. */
const gameOutcomeOf = (outcome: MissionOutcome): MissionOutcome => ({
  winner_factions: outcome.winner_factions,
  end_reason: outcome.end_reason,
  own_result: outcome.own_result,
});

const sha256 = (text: string): Effect.Effect<string> =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

const bodyOf = (command: Command): CommandBody => {
  const { command_id: _id, ...body } = command;
  return body as CommandBody;
};

const chunk = <A>(items: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> => {
  const chunks: Array<ReadonlyArray<A>> = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

interface State {
  meta: Meta;
  world: World;
  tactical: Tactical;
  readonly now: number;
}

/** Which grant a request was charged to: its `granted_at_ms`, or `null` for none. */
type Charge = number | null;

/** What the connect of an epoch says it plays (`Meta`); all false on the squad path. */
type Seat = Required<Pick<Meta, "hq_mode" | "hq_squads" | "hq_construction">>;

/** Why a grant for later missions does not cover one, in the session's notes. */
const GRANT_ENDED: Readonly<Record<GrantEnded, string>> = {
  expired: "it had expired",
  spent: "its request budget was spent",
  other_kind: "the mission plays otherwise than the grant allows",
};

/** `grant` with `count` more requests used, in all and for the mission that made them. */
const charged = (grant: AiGrant, epoch: number, count: 1 | -1): AiGrant => ({
  ...grant,
  requests_used: grant.requests_used + count,
  ...(grant.missions === undefined
    ? {}
    : {
        missions: grant.missions.map((mission) =>
          mission.mission_epoch === epoch
            ? { ...mission, requests_used: mission.requests_used + count }
            : mission,
        ),
      }),
});

interface GeneralJob {
  readonly decisionId: string;
  /** `forgets` when the call was made. */
  readonly generation: number;
  /** `terms` when the call was made. */
  readonly term: number;
  readonly epoch: number;
  readonly request: DecideRequest;
  readonly charge: Charge;
  /** `Meta.general_seen` for this call's situation, kept if the decision is applied. */
  readonly seen: string;
  /** What `seen` was made of, on the squad path: the decision's own orders are no news either. */
  readonly situation?: DigestInput;
  /** An `hq_mode` call: the `hq` the model was shown. */
  readonly hq?: HqState;
}

interface DebriefJob {
  readonly generation: number;
  readonly epoch: number;
  readonly request: DecideRequest;
  readonly charge: Charge;
  /** The owner asked for this call directly; no grant pays for it. */
  readonly rewrite?: boolean;
}

interface SergeantJob {
  readonly generation: number;
  readonly term: number;
  readonly epoch: number;
  readonly batches: ReadonlyArray<{
    readonly decisionSeq: number;
    readonly request: ClassifyRequest;
    readonly cases: ReadonlyArray<SergeantCase>;
    readonly events: ReadonlyArray<GameEvent>;
    readonly charge: Charge;
  }>;
}

export const makeSessionEngine = Effect.gen(function* () {
  const repo = yield* SessionRepository;
  const inference = yield* Inference;
  const time = yield* Time;
  const alarm = yield* Alarm;
  const background = yield* Background;
  const registry = yield* RegistrySink;
  const transaction = yield* Transaction;
  const settings = yield* CommanderConfig;
  const lock = yield* Semaphore.make(1);

  let mapCache: MapIndex | null | undefined;
  /** The summary the operation that holds the lock wants in the registry. */
  let toPublish: SessionSummary | null = null;

  /**
   * One storage transaction, for the holder of the lock: an operation that
   * fails leaves storage, the alarm and what is held in memory of them as they
   * were. Nothing leaves the object from inside one: model calls happen outside
   * the lock, and the registry hears of an operation only once it is stored.
   */
  const stored = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.suspend(() => {
      toPublish = null;
      return transaction.run(effect);
    }).pipe(
      Effect.onError(() =>
        Effect.andThen(
          repo.reread,
          Effect.sync(() => {
            mapCache = undefined;
          }),
        ),
      ),
      Effect.tap(() =>
        toPublish === null ? Effect.void : background.run(registry.publish(toPublish)),
      ),
    );

  /** State changes are serialized, and each is one transaction. */
  const locked = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Semaphore.withPermit(lock)(stored(effect));

  /**
   * How many times this object forgot its session. A model call is awaited in
   * memory, so its answer finds the count it was made under changed: it is not
   * for the session that began afterwards.
   */
  let forgets = 0;
  /**
   * How many times the owner gave the models the command back, by a grant or a
   * switch to `llm` after a stop, a revoke, an expiry or a switch to rules. An
   * answer that was asked for before that is not carried out.
   */
  let terms = 0;
  /** A round of the sergeants is awaited (`onAlarm`); an eviction ends the wait too. */
  let sergeantsAsked = false;
  const loadMapIndex = Effect.gen(function* () {
    if (mapCache !== undefined) return mapCache;
    const stored = yield* repo.loadMap;
    mapCache = stored === null ? null : indexMap(stored);
    return mapCache;
  });

  // --- state ----------------------------------------------------------------

  const load = Effect.gen(function* () {
    const meta = yield* repo.loadMeta;
    if (meta === null) return null;
    const state: State = {
      meta: notesOfEpoch(meta),
      world: (yield* repo.loadWorld) ?? emptyWorld,
      tactical: (yield* repo.loadTactical) ?? emptyTactical,
      now: yield* time.now,
    };
    return state;
  });

  const requireState = Effect.gen(function* () {
    const state = yield* load;
    if (state === null) {
      return yield* new SessionNotFound({ message: "no such session and faction" });
    }
    return state;
  });

  /**
   * The notes are of the current epoch only. A session stored before
   * `startEpoch` cleared them still holds an earlier epoch's notes ahead of
   * this epoch's start note; they are dropped when it is read. Without that
   * note every note is this epoch's: the session began in it, or the note
   * was rotated out together with everything older.
   */
  const notesOfEpoch = (meta: Meta): Meta => {
    const start = epochStartNote(meta.mission_epoch);
    for (let at = meta.notes.length - 1; at > 0; at--) {
      const text = meta.notes[at]!.text;
      if (text === start || text.startsWith(`${start};`)) {
        return { ...meta, notes: meta.notes.slice(at) };
      }
    }
    return meta;
  };

  const newMeta = (
    identity: {
      readonly session_id: string;
      readonly faction: string;
      readonly mission_epoch: number;
    },
    mission: {
      readonly mission_id: string;
      readonly map_name: string;
      readonly doctrine: Doctrine;
    },
    now: number,
    /** `loadForgotten`: the session after a forgotten one goes on from its numbers. */
    forgotten: Forgotten | null,
  ): Meta => ({
    session_id: identity.session_id,
    faction: identity.faction,
    mission_id: mission.mission_id,
    mission_epoch: identity.mission_epoch,
    map_name: mission.map_name,
    doctrine: mission.doctrine,
    mode: "rule",
    connected: true,
    connected_at_ms: now,
    mission_ended: false,
    last_tick_id: null,
    last_tick_at_ms: null,
    baseline: false,
    grant: null,
    next_command: forgotten?.next_command ?? 1,
    next_decision: 1,
    next_request: forgotten?.next_request ?? 1,
    general_last_at_ms: null,
    general_inflight_since_ms: null,
    general_inflight_id: null,
    general_early: null,
    general_seen: null,
    general_answered: [],
    general_recalls: 0,
    general_quiet: null,
    general_failures: 0,
    sergeant_failures: 0,
    rule_last_at_ms: null,
    degraded: null,
    sergeants_suspended: null,
    alarm_at_ms: null,
    published_at_ms: null,
    notes: [],
  });

  /** The epoch plays the native commander seat: no squad command, ever. */
  const isHq = (meta: Meta): boolean => meta.hq_mode === true;
  /** The native seat's tasks are carried out by the game's AI squads (`hq_squads`). */
  const hqSquads = (meta: Meta): boolean => isHq(meta) && meta.hq_squads === true;
  /** The seat may also create Establish tasks (`hq_construction`). */
  const hqConstruction = (meta: Meta): boolean => hqSquads(meta) && meta.hq_construction === true;

  /**
   * An ended native seat decides nothing more and goes back to the game: it
   * reads `rule` to the addon and to the owner, whatever a grant or a mode
   * request did since. The grant itself stays: it still pays for the debrief.
   */
  const seatReleased = (meta: Meta): boolean => isHq(meta) && meta.mission_ended;

  /**
   * The general of a native seat is tried again after a `degraded` pause. The
   * addon takes the seat back on a reply in `llm`, and that cancels tasks of
   * the game's own AI, so the seat stays lent until the general has answered.
   */
  const seatOnTrial = (meta: Meta): boolean =>
    isHq(meta) && meta.mode === "llm" && meta.degraded !== null;

  /** The mode the addon and the owner are told. */
  const shownMode = (meta: Meta): Meta["mode"] =>
    seatReleased(meta) ? "rule" : seatOnTrial(meta) ? "degraded" : meta.mode;

  /** A lent seat lists no option, and its general is tried again all the same. */
  const nothingToChoose = (meta: Meta, hq: HqState): boolean =>
    selectableOptions(hq).length === 0 && !seatOnTrial(meta);

  /** What the map shows as the faction's now: `held` also remembers a base out of sight. */
  const shownHeld = ({ tactical, world }: State): ReadonlyArray<string> =>
    (tactical.held ?? []).filter((id) =>
      world.objectives.some(({ id: base, status }) => base === id && status !== "neutral"),
    );

  /** The seat's intent for its side's players, while the model decides in it. */
  const toldPlayers = ({ meta, world }: State): { readonly intent?: string } => {
    const told = meta.hq_intent;
    return isHq(meta) &&
      told != null &&
      told.granted_at_ms === meta.grant?.granted_at_ms &&
      shownMode(meta) === "llm" &&
      world.hq?.seat === "vacant"
      ? { intent: told.line }
      : {};
  };

  /** The faction's ground as its own map shows it now, with the game's clock. */
  const seatGround = (state: State) => ({
    bases: shownHeld(state).length,
    elapsedSeconds: Math.max(0, Math.round(state.world.mission?.time_elapsed_seconds ?? 0)),
  });

  /**
   * What the seat's model wanted, for the players of every side, once the game
   * itself has ended the match (`brain/players-debrief.ts`). Read from what
   * the session kept (`Tactical.seat_story`), so a tick the addon sends again
   * is answered the same.
   */
  const toldAfterEnd = (state: State): { readonly players_debrief?: ReadonlyArray<string> } => {
    const { outcome } = state.meta;
    if (!isHq(state.meta) || outcome == null) return {};
    const lines = playersDebrief({
      story: state.tactical.seat_story,
      basesHeld: shownHeld(state).length,
      outcome,
    });
    return lines === null ? {} : { players_debrief: lines };
  };

  /**
   * The grant still covers a selection already paid for: this epoch's, not
   * expired. A spent budget does not void it: the request that chose it was
   * the budget's last one and is paid. Revoke, a replacement grant and a
   * switch to rule void selections themselves (`voidSelections`).
   */
  const grantCovers = (meta: Meta, now: number): boolean =>
    meta.grant !== null &&
    meta.grant.mission_epoch === meta.mission_epoch &&
    meta.grant.expires_at_ms > now;

  /**
   * The owner changed who may decide (grant, replacement grant, revoke, mode
   * switch): on a native-seat session no selection made before may still go
   * out, and the decision in flight, if any, is void when it comes back.
   */
  const voidSelections = (state: State) =>
    Effect.gen(function* () {
      if (!isHq(state.meta)) return;
      for (const command of yield* repo.listCommands(state.meta.mission_epoch, OPEN)) {
        if (command.command.type !== "select_hq_task") continue;
        // A sent one is closed too and never resent; a receipt the addon
        // still sends for it is kept with the session's unmatched receipts.
        yield* repo.updateCommand(command.command_id, {
          status: command.status === "queued" ? "rejected" : "failed",
          reason: HQ_GRANT_ENDED,
          updated_at_ms: state.now,
        });
      }
      state.meta = { ...state.meta, general_inflight_id: null };
    });

  /** The owner lets the models command: a new term, unless they command already. */
  const beginTerm = (state: State): void => {
    if (state.meta.mode !== "llm") terms += 1;
  };

  const note = (state: State, text: string): void => {
    state.meta = {
      ...state.meta,
      notes: [...state.meta.notes, { at_ms: state.now, text }].slice(-50),
    };
  };

  /**
   * The general's next look is a call, whatever the situation digest says:
   * something happened that it has to answer (`PRODUCT.md` section 5.3). A
   * native seat has nobody else to act meanwhile (no rules, no sergeants), so
   * there that look also comes early: a refused selection is chosen again
   * after the minimum spacing, not a whole interval later.
   */
  const recall = (state: State): void => {
    state.meta = { ...state.meta, general_recalls: (state.meta.general_recalls ?? 0) + 1 };
    if (isHq(state.meta) && state.meta.mode === "llm") wakeGeneral(state, "hq:look", false);
  };

  /**
   * The native seat's general answered this situation with no choice, not
   * longer ago than it may stay silent. Options that left the game's list and
   * came back ask nothing new (`PRODUCT.md` section 5.3).
   */
  const answeredLately = (meta: Meta, seen: string, now: number): boolean =>
    (meta.general_answered ?? []).some(
      (answer) => answer.seen === seen && now - answer.at_ms < settings.generalMaxSilenceMs,
    );

  /** When the general last decided or last looked without a call; its interval runs from here. */
  const generalLookedAt = (meta: Meta): number | null => {
    const quiet = meta.general_quiet?.last_at_ms ?? null;
    if (meta.general_last_at_ms === null) return quiet;
    return quiet === null ? meta.general_last_at_ms : Math.max(meta.general_last_at_ms, quiet);
  };

  const isConnected = (meta: Meta, now: number): boolean =>
    meta.connected &&
    now - (meta.last_tick_at_ms ?? meta.connected_at_ms) <= settings.connectionTimeoutMs;

  const grantLive = (meta: Meta, now: number): boolean =>
    meta.grant !== null &&
    meta.grant.mission_epoch === meta.mission_epoch &&
    meta.grant.expires_at_ms > now &&
    meta.grant.requests_used < meta.grant.request_budget;

  /**
   * The requests a grant has paced out by now: `PACE_BURST`, then its budget
   * spread evenly from the grant to its expiry, never more than the budget.
   * Every model request but the general's answer to a hard event is made only
   * inside it, so no stretch of fighting spends a grant before it expires
   * (`PRODUCT.md` section 5.3).
   */
  const pacedAllowance = (meta: Meta, now: number): number => {
    const grant = meta.grant;
    if (grant === null) return 0;
    const span = grant.expires_at_ms - grant.granted_at_ms;
    const share = span <= 0 ? 1 : Math.min(1, Math.max(0, (now - grant.granted_at_ms) / span));
    return Math.min(grant.request_budget, PACE_BURST + grant.request_budget * share);
  };

  /**
   * How many requests the pace leaves for the sergeants now. While it binds
   * they leave one for the general, so a round of classify calls never takes
   * the general's next decision.
   */
  const sergeantRequestsPaced = (meta: Meta, now: number): number => {
    const grant = meta.grant;
    if (grant === null) return 0;
    const allowance = pacedAllowance(meta, now);
    const limit = allowance >= grant.request_budget ? grant.request_budget : allowance - 1;
    return Math.max(0, Math.floor(limit - grant.requests_used));
  };

  /** When the pace will have let out `count` requests in all. */
  const pacedBy = (meta: Meta, count: number): number => {
    const grant = meta.grant;
    if (grant === null || grant.request_budget === 0) return Number.POSITIVE_INFINITY;
    const span = Math.max(0, grant.expires_at_ms - grant.granted_at_ms);
    return grant.granted_at_ms + (Math.max(0, count - PACE_BURST) / grant.request_budget) * span;
  };

  /** The pending early trigger is a hard event. */
  const earlyIsHard = (meta: Meta): boolean =>
    meta.general_early !== null && meta.general_early_hard === true;

  /**
   * When the pace lets the general's next call out. Only a squad general's
   * answer to a hard event may run ahead of it. The alarm waits for the time
   * at which the call may start: one that came earlier would find nothing to
   * do and come again four times a second.
   */
  const generalPacedAt = (meta: Meta): number =>
    !isHq(meta) && earlyIsHard(meta)
      ? 0
      : Math.ceil(pacedBy(meta, (meta.grant?.requests_used ?? 0) + 1));

  /**
   * The pace lets the general's next call out more than one interval after
   * `at`: hard events ran ahead of it. Nobody would command the squads until
   * then, so the rules do (`rulesMeanwhile`). A native seat has no rules.
   */
  const outOfPace = (meta: Meta, at: number): boolean =>
    !isHq(meta) && generalPacedAt(meta) > at + settings.generalIntervalMs;

  /**
   * Wakes the general before its interval. A hard event (an own squad
   * destroyed, a held base lost) replaces a softer trigger that is waiting; any
   * other trigger is kept only when none is waiting.
   */
  const wakeGeneral = (state: State, trigger: string, hard: boolean): void => {
    if (hard ? earlyIsHard(state.meta) : state.meta.general_early !== null) return;
    state.meta = { ...state.meta, general_early: trigger, general_early_hard: hard };
  };

  /**
   * How long after its last call the general may be called early: under fire
   * `generalUnderFireMs` for anything but a hard event, else the minimum.
   */
  const generalSpacingMs = (state: State, hard: boolean): number =>
    hard || !anyGroupInContact(state)
      ? settings.generalMinSpacingMs
      : Math.max(settings.generalMinSpacingMs, settings.generalUnderFireMs);

  /**
   * The game does not know of the grant yet. It lists the sites of Establish
   * tasks only once it does, so its options are about to change.
   */
  const hqGrantUntold = (meta: Meta): boolean =>
    settings.hqQuietMs > 0 &&
    hqConstruction(meta) &&
    meta.grant !== null &&
    (meta.last_tick_at_ms ?? 0) <= meta.grant.granted_at_ms;

  /**
   * When the native seat's options have settled. They change in steps: a base
   * falls, its task ends, and the sites it opens follow over the next seconds.
   * A choice made at the first step comes back `hq_revision_stale` and is asked
   * for again, so the seat waits for the last one, `hqQuietMaxMs` at most.
   */
  const hqSettledAt = (meta: Meta): number => {
    if (hqGrantUntold(meta)) return Number.POSITIVE_INFINITY;
    const run = meta.hq_changing;
    return run === undefined
      ? 0
      : Math.min(run.last_at_ms + settings.hqQuietMs, run.since_ms + settings.hqQuietMaxMs);
  };

  const pauseOf = (pause: Degraded | null | undefined): ModelPause | null =>
    pause == null
      ? null
      : {
          reason: pause.reason,
          since_ms: Math.max(0, Math.round(pause.since_ms)),
          until_ms: Math.max(0, Math.round(pause.until_ms)),
          flagged: pause.flagged,
        };

  /** Suspended and not yet due for a retry: no classify may be sent. */
  const sergeantsHeld = (meta: Meta, now: number): boolean =>
    meta.sergeants_suspended != null && now < meta.sergeants_suspended.until_ms;

  const summaryOf = (state: State): SessionSummary => ({
    session_id: state.meta.session_id,
    faction: state.meta.faction,
    mission_id: state.meta.mission_id,
    mission_epoch: state.meta.mission_epoch,
    map_name: state.meta.map_name,
    doctrine: state.meta.doctrine,
    mode: shownMode(state.meta),
    connected: isConnected(state.meta, state.now),
    mission_ended: state.meta.mission_ended,
    last_tick_id: state.meta.last_tick_id,
    last_tick_at_ms: state.meta.last_tick_at_ms,
    group_count: state.world.groups.length,
    grant: state.meta.grant,
    degraded: pauseOf(state.meta.degraded),
    sergeants_suspended: pauseOf(state.meta.sergeants_suspended),
    ...(isHq(state.meta) ? { hq_mode: true as const } : {}),
    ...(hqSquads(state.meta) ? { hq_squads: true as const } : {}),
    ...(hqConstruction(state.meta) ? { hq_construction: true as const } : {}),
    ...(state.meta.outcome == null ? {} : { outcome: state.meta.outcome }),
    ...(state.meta.refusal == null ? {} : { refusal: state.meta.refusal }),
  });

  /**
   * Keeps the game's own outcome the first time the addon reports one in this
   * epoch. A later, different one changes nothing and is noted: the end is a
   * single event of the game, never revised by the Commander.
   */
  const adoptOutcome = (state: State, outcome: MissionOutcome | undefined, from: string): void => {
    if (outcome === undefined) return;
    const kept = state.meta.outcome;
    if (kept != null) {
      if (canonicalJson(gameOutcomeOf(kept)) !== canonicalJson(gameOutcomeOf(outcome))) {
        note(state, `the game reported a different outcome on ${from}; the first one is kept`);
      }
      return;
    }
    state.meta = {
      ...state.meta,
      outcome: { ...gameOutcomeOf(outcome), reported_at_ms: state.now },
    };
    note(
      state,
      `the game ended the mission (${from}): ${outcome.own_result}; winners ${
        outcome.winner_factions.length === 0 ? "none" : outcome.winner_factions.join(", ")
      }; ${outcome.end_reason}`,
    );
  };

  /** Nothing goes out after the mission's end, and an order the game has not answered waits no more. */
  const closeOrders = (state: State) =>
    Effect.gen(function* () {
      const open = yield* repo.listCommands(state.meta.mission_epoch, ["queued", "sent"]);
      for (const command of open) {
        yield* repo.updateCommand(command.command_id, {
          status: command.status === "queued" ? "rejected" : "failed",
          reason: MISSION_ENDED,
          updated_at_ms: state.now,
        });
      }
    });

  /**
   * The game's own end, reported on a tick (`mission.outcome`): the first one
   * ends the mission for the Commander in that very tick, as a `mission_ended`
   * disconnect would, so a lost disconnect cannot leave the seat deciding
   * after the end. Open orders are closed (`closeOrders`), the native seat reads
   * `rule`, and the final debrief is started once (a later disconnect or end
   * finds it written).
   */
  const endedByGame = (state: State, outcome: MissionOutcome, from: string) =>
    Effect.gen(function* () {
      const first = state.meta.outcome == null;
      adoptOutcome(state, outcome, from);
      if (!first) return null;
      if (!state.meta.mission_ended) {
        yield* closeOrders(state);
        state.meta = {
          ...state.meta,
          mission_ended: true,
          ...(isHq(state.meta) ? { mode: "rule" as const, degraded: null } : {}),
          general_early: null,
          alarm_at_ms: null,
        };
        state.tactical = { ...state.tactical, untriaged: [] };
        holdEnd(state);
      }
      return yield* startDebrief(state, "mission_ended");
    });

  /** Sent by `stored`, once the operation is. */
  const publish = (state: State) =>
    Effect.sync(() => {
      state.meta = { ...state.meta, published_at_ms: state.now };
      toPublish = summaryOf(state);
    });

  /** Lines of a log in the contract's terms. */
  const shownNotes = (notes: Meta["notes"]): ReadonlyArray<SessionNote> =>
    notes.map((entry) => ({ at_ms: Math.max(0, Math.round(entry.at_ms)), text: entry.text }));

  /**
   * Holds the world and the clock as they are when the mission first ends in
   * this epoch. Ticks that come afterwards still move the owner's map, not
   * what a debrief of this match is written from.
   */
  const holdEnd = (state: State): void => {
    if (state.tactical.at_end !== undefined) return;
    state.tactical = {
      ...state.tactical,
      at_end: {
        world: { ...state.world, contacts: [] },
        last_tick_at_ms: state.meta.last_tick_at_ms,
      },
    };
  };

  /** The running match, as it is kept when the next one begins. */
  const matchOf = (state: State, unanswered: ReadonlyArray<string> = []): MatchOnRecord => {
    const { meta, tactical, world } = state;
    const { mission_epoch, map_name, last_tick_at_ms, outcome } = summaryOf(state);
    return {
      mission_epoch,
      map_name,
      last_tick_at_ms,
      ...(outcome === undefined ? {} : { outcome }),
      notes: meta.notes,
      ...(tactical.timeline === undefined
        ? {}
        : { timeline: { facts: tactical.timeline.facts, left_out: tactical.timeline.left_out } }),
      source: {
        mission_id: meta.mission_id,
        map_name,
        faction: meta.faction,
        doctrine: meta.doctrine,
        ...(isHq(meta) ? { hq_mode: true } : {}),
        next_decision: meta.next_decision,
        // The game may have gone on after the end: the debrief is of the end.
        ...(tactical.at_end === undefined
          ? { world: { ...world, contacts: [] } }
          : tactical.at_end),
        ends_reported: tactical.ended_tasks !== undefined,
        unanswered,
      },
    };
  };

  /** Keeps the match that is over apart from the next one's, beside the debrief it has, if any. */
  const keepMatch = (state: State, unanswered: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const match = matchOf(state, unanswered);
      const { mission_epoch, last_tick_at_ms, outcome } = match;
      // A game that dies at every start must not push out the matches that were
      // played. Without a tick no model was asked, whatever the grant.
      if (
        last_tick_at_ms === null &&
        outcome === undefined &&
        (yield* repo.loadDebrief(mission_epoch)) === null
      ) {
        return;
      }
      yield* repo.keepMatch(match, last_tick_at_ms ?? state.now);
    });

  /**
   * The grant as the next epoch starts, and what the epoch's first note says of
   * it. One for this mission only ends here. One for later missions goes on
   * with the time and the budget it has left, unless the mission needs more
   * than the owner acknowledged; when it cannot, it stays as it ended, so that
   * the owner is told why.
   */
  const grantOfNextEpoch = (
    { meta, now }: State,
    epoch: number,
    seat: Seat,
  ): { readonly grant: AiGrant | null; readonly told: string } => {
    const { grant } = meta;
    if (grant === null) return { grant, told: "" };
    if (grant.later_missions !== true) {
      return { grant: null, told: "; the previous grant ended with its epoch" };
    }
    const ended =
      grant.ended ??
      (grant.expires_at_ms <= now
        ? "expired"
        : grant.requests_used >= grant.request_budget
          ? "spent"
          : isHq(meta) !== seat.hq_mode ||
              (seat.hq_squads && grant.hq_squads !== true) ||
              (seat.hq_construction && grant.hq_construction !== true)
            ? "other_kind"
            : null);
    if (ended !== null) {
      return {
        grant: { ...grant, ended },
        told: `; the grant for later missions does not cover it: ${GRANT_ENDED[ended]}`,
      };
    }
    return {
      grant: {
        ...grant,
        mission_epoch: epoch,
        missions: [
          ...(grant.missions ?? []),
          { mission_epoch: epoch, since_ms: now, requests_used: 0 },
        ].slice(-GRANT_MISSION_LIMIT),
      },
      told: `; ${grant.rules === true ? "rule" : "llm"} mode: the grant goes on with ${
        grant.request_budget - grant.requests_used
      } of ${grant.request_budget} request(s) left`,
    };
  };

  /** A new game process: nothing of the old epoch may leak into it but a grant for later missions. */
  const startEpoch = (state: State, epoch: number, seat: Seat) =>
    Effect.gen(function* () {
      const open = yield* repo.listCommands(state.meta.mission_epoch, OPEN);
      for (const command of open) {
        yield* repo.updateCommand(command.command_id, {
          status: command.status === "queued" ? "rejected" : "failed",
          reason: EPOCH_ENDED,
          updated_at_ms: state.now,
        });
      }
      yield* keepMatch(
        state,
        open.filter(({ status }) => status === "sent").map(({ command_id }) => command_id),
      );
      const { grant, told } = grantOfNextEpoch(state, epoch, seat);
      state.meta = {
        ...state.meta,
        ...seat,
        mission_epoch: epoch,
        mode: grant?.mission_epoch === epoch && grant.rules !== true ? "llm" : "rule",
        grant,
        degraded: null,
        sergeants_suspended: null,
        connected: true,
        connected_at_ms: state.now,
        mission_ended: false,
        last_tick_id: null,
        last_tick_at_ms: null,
        baseline: false,
        general_last_at_ms: null,
        general_inflight_since_ms: null,
        general_inflight_id: null,
        general_early: null,
        general_seen: null,
        general_answered: [],
        hq_intent: null,
        general_recalls: 0,
        general_quiet: null,
        general_failures: 0,
        sergeant_failures: 0,
        rule_last_at_ms: null,
        notes: [],
        outcome: null,
      };
      state.world = emptyWorld;
      state.tactical = emptyTactical;
      note(state, `${epochStartNote(epoch)}${told}`);
      yield* repo.pruneTickReplies(epoch, 0);
      yield* repo.pruneLog(state.now - LOG_RETENTION_MS, MATCHES_KEPT);
      // The next mission may be on another map, and the addon may not upload it.
      yield* repo.clearMap;
      mapCache = null;
    });

  const nextAlarmAt = (state: State, debriefWriting: boolean): number | null => {
    const { meta, now } = state;
    const candidates: Array<number> = [];
    if (debriefWriting) candidates.push(now + 30_000);
    if (isConnected(meta, now) && !meta.mission_ended) {
      // A native seat with nothing to choose (a player holds it, no option,
      // no budget left) waits for the tick that changes that: each tick
      // schedules again.
      const hqIdle =
        isHq(meta) &&
        (state.world.hq === undefined ||
          state.world.hq.seat !== "vacant" ||
          nothingToChoose(meta, state.world.hq) ||
          !grantLive(meta, now));
      if (meta.mode === "llm") {
        const settledAt = isHq(meta) ? hqSettledAt(meta) : 0;
        if (meta.general_inflight_since_ms !== null) {
          candidates.push(meta.general_inflight_since_ms + settings.generalDeadlineMs + 30_000);
        } else if (hqIdle || !meta.baseline) {
          // Nothing to ask the model now, or nothing to tell it: the first
          // full snapshot schedules again.
        } else {
          const last = meta.general_last_at_ms;
          const at =
            last === null
              ? now
              : meta.general_early !== null
                ? last + generalSpacingMs(state, earlyIsHard(meta))
                : Math.max(
                    (generalLookedAt(meta) ?? last) + settings.generalIntervalMs,
                    anyGroupInContact(state) ? last + settings.generalUnderFireMs : 0,
                  );
          candidates.push(Math.max(at, settledAt, generalPacedAt(meta)));
          const rules = Math.max(at, now, (meta.rule_last_at_ms ?? 0) + settings.ruleIntervalMs);
          if (outOfPace(meta, rules)) candidates.push(rules);
        }
        if (isHq(meta)) {
          // No sergeants on a native seat.
        } else if (sergeantsHeld(meta, now)) {
          // Nothing is asked until the retry; a waiting group or event does not
          // keep the alarm busy.
          if (state.world.contacts.length > 0) {
            candidates.push(meta.sergeants_suspended?.until_ms ?? now);
          }
        } else {
          const due =
            state.tactical.untriaged.length > 0 ||
            Object.values(state.tactical.groups).some((memory) => memory.sergeant_due !== null);
          // The next round waits for the session's spacing and for the pace.
          const round = Math.max(
            (meta.sergeant_round_at_ms ?? 0) + settings.sergeantRoundMs,
            sergeantRequestsPaced(meta, now) > 0
              ? 0
              : pacedBy(meta, (meta.grant?.requests_used ?? 0) + 2),
          );
          if (due) candidates.push(Math.max(now + 1_000, round));
          else if (state.world.contacts.length > 0) {
            candidates.push(Math.max(now + settings.sergeantPollMs, round));
          }
        }
        if (meta.grant !== null) candidates.push(meta.grant.expires_at_ms);
      } else {
        // Rules need a baseline: the first cycle follows the first full snapshot.
        // A native seat has no rules.
        if (meta.baseline && !isHq(meta)) {
          candidates.push(
            meta.rule_last_at_ms === null ? now : meta.rule_last_at_ms + settings.ruleIntervalMs,
          );
        }
        if (meta.degraded !== null) candidates.push(meta.degraded.until_ms);
      }
      candidates.push(
        (meta.last_tick_at_ms ?? meta.connected_at_ms) + settings.connectionTimeoutMs + 1_000,
      );
    }
    if (candidates.length === 0) return null;
    return Math.max(now + 250, Math.min(...candidates));
  };

  const schedule = (state: State) =>
    Effect.gen(function* () {
      const at = nextAlarmAt(state, (yield* repo.listWritingDebriefs).length > 0);
      if (at === null) return;
      const current = state.meta.alarm_at_ms;
      if (current !== null && current <= at && current >= state.now - 5_000) return;
      yield* alarm.set(at);
      state.meta = { ...state.meta, alarm_at_ms: at };
    });

  const commit = (state: State) =>
    Effect.gen(function* () {
      yield* schedule(state);
      yield* repo.saveWorld(state.world);
      yield* repo.saveTactical(state.tactical);
      yield* repo.saveMeta(state.meta);
    });

  /**
   * What is remembered of a squad, if anything. Its id is the game's text and
   * may be a name every object has (`constructor`, `toString`): only a row
   * the session put there counts.
   */
  const knownGroup = (state: State, groupId: string): GroupMemory | undefined =>
    Object.hasOwn(state.tactical.groups, groupId) ? state.tactical.groups[groupId] : undefined;

  const memoryOf = (state: State, groupId: string): GroupMemory =>
    knownGroup(state, groupId) ?? newGroupMemory();

  const remember = (state: State, groupId: string, patch: Partial<GroupMemory>): void => {
    state.tactical = {
      ...state.tactical,
      groups: { ...state.tactical.groups, [groupId]: { ...memoryOf(state, groupId), ...patch } },
    };
  };

  /**
   * Whether a spawn of this epoch made the group: the addon names it after the
   * command (`g-<command id>`, `StavkaGroups.Spawn`). A command that is not on
   * record is one of a session the owner forgot while its game went on: of
   * that only the numbers its commands had reached were kept.
   */
  const isOwnSpawn = (meta: Meta, groupId: string) =>
    Effect.gen(function* () {
      const [, commandId, epoch, seq] = /^g-(c(\d+)-(\d+))$/.exec(groupId) ?? [];
      if (commandId === undefined || Number(epoch) !== meta.mission_epoch) return false;
      const command = yield* repo.findCommand(commandId);
      return command === null
        ? Number(seq) < meta.next_command
        : command.command.type === "spawn_group";
    });

  /**
   * Memory follows the snapshot: new groups get a row, vanished groups lose
   * theirs, and each keeps the place it has stayed at (`stoodAt`). A new
   * group that a spawn of this epoch made (`isOwnSpawn`) is the Commander's
   * own, whether or not the spawn's receipt has arrived yet. Returns whether
   * there is one.
   */
  const reconcileGroups = (state: State) =>
    Effect.gen(function* () {
      const groups: Record<string, GroupMemory> = {};
      let raised = false;
      for (const group of state.world.groups) {
        const known = knownGroup(state, group.id);
        const stood = stoodAt(known?.stood, group.position, state.now);
        if (known !== undefined) {
          groups[group.id] = { ...known, stood };
          continue;
        }
        const spawned = yield* isOwnSpawn(state.meta, group.id);
        groups[group.id] = { ...newGroupMemory(), stood, spawned };
        raised ||= spawned;
      }
      state.tactical = { ...state.tactical, groups };
      reconcilePlayerControl(state);
      return raised;
    });

  /**
   * Folds the new world into what is remembered of the ground: the known
   * defenders of each objective not held (`rememberDefenders`) and which
   * objectives the faction holds. Returns the ids of held objectives known to
   * be lost since the last tick. `contested` is not taken yet, unless
   * its progress is 0: that is 1 on a base the faction holds and stays above 0
   * while the enemy captures it, so 0 is another owner's base, contested by
   * the faction's own soldiers. `neutral` is also how a base out of radio range
   * reads, the faction's own included: only one that can be taken now is in
   * range and nobody's, and any other keeps what was known of it.
   */
  const rememberGround = (state: State): ReadonlyArray<string> => {
    const held = new Set(state.tactical.held ?? []);
    const lost: Array<string> = [];
    for (const objective of state.world.objectives) {
      const { id, status, capture_progress: progress } = objective;
      if (status === "friendly" || progress === 1) held.add(id);
      else if (status === "neutral" && objective.capturable !== true) continue;
      else if ((status !== "contested" || progress === 0) && held.delete(id)) lost.push(id);
    }
    // One the snapshot no longer lists is not held, and was not lost in a fight.
    const listed = new Set(state.world.objectives.map((objective) => objective.id));
    for (const id of held) {
      if (!listed.has(id)) held.delete(id);
    }
    state.tactical = {
      ...state.tactical,
      held: [...held].sort(),
      defended: rememberDefenders(state.tactical.defended, state.world, state.now),
    };
    return lost.sort();
  };

  /**
   * A squad the addon reports with `controllable: false` is a player's: the
   * Commander stops ordering it (`uncontrollable`), and the general and the
   * war room are told once. When the row stops saying so the player has let
   * it go: it is the Commander's again, with no order. The addon's row is
   * the truth here; a `group_control_lost` event or a `control_lost` receipt
   * for the same takeover only repeats it.
   */
  const reconcilePlayerControl = (state: State): void => {
    for (const group of state.world.groups) {
      const memory = memoryOf(state, group.id);
      const held = group.controllable === false;
      if (held && memory.player_held !== true) {
        remember(state, group.id, {
          uncontrollable: true,
          player_held: true,
          assignment: memory.assignment === null ? null : { ...memory.assignment, active: false },
        });
        note(
          state,
          `${group.id}: a player took the squad; no orders to it until the player lets go`,
        );
        recall(state);
      } else if (!held && memory.player_held === true) {
        remember(state, group.id, { uncontrollable: false, player_held: false, assignment: null });
        note(state, `${group.id}: the player let the squad go; the Commander orders it again`);
        recall(state);
      }
    }
  };

  // --- commands ---------------------------------------------------------------

  const pendingSpawns = (state: State, open: ReadonlyArray<CommandRecord>): number =>
    open.filter(
      (command) =>
        command.command.type === "spawn_group" &&
        !state.world.groups.some((group) => group.id === `g-${command.command_id}`),
    ).length;

  const plannerContext = (state: State, open: ReadonlyArray<CommandRecord>, spawns: number) =>
    Effect.map(loadMapIndex, (map): PlannerContext => ({
      faction: state.meta.faction,
      world: state.world,
      map,
      groups: state.tactical.groups,
      pendingSpawns: spawns,
      reserveManpower: settings.reserveManpower,
      current: currentOrders(open),
      running: currentOrders(open.filter((command) => command.status !== "queued")),
      nowMs: state.now,
      ...(state.tactical.defended === undefined ? {} : { defended: state.tactical.defended }),
    }));

  const assignmentOf = (
    body: CommandBody,
    objectiveId: string | null,
    atMs: number,
  ): Assignment => ({
    command_type: body.type,
    objective_id: objectiveId,
    position: positionOf(body) ?? [0, 0, 0],
    at_ms: atMs,
    active: true,
  });

  /**
   * Plans drafts and queues the ones the planner accepts. Returns the log lines
   * for all of them: a rejected order is logged with its reason and never sent.
   * With `replace` a spent squad may go for the reinforcement ordered.
   */
  const enqueue = (
    state: State,
    drafts: ReadonlyArray<OrderDraft>,
    decisionId: string,
    replace = false,
  ) =>
    Effect.gen(function* () {
      const open = yield* repo.listCommands(state.meta.mission_epoch, OPEN);
      const context = yield* plannerContext(state, open, pendingSpawns(state, open));
      const logged: Array<LoggedOrder> = [];
      const wanted = replace ? withRoom(context, state.tactical, drafts) : drafts;
      for (const planned of planOrders(context, wanted)) {
        const { draft } = planned;
        const groupId = groupIdOf(draft.body);
        if (planned.keeps !== undefined && groupId !== null) {
          // The group goes on with an order it was sent: one that still waits
          // to leave would take it off again.
          const waiting = open.filter(
            (older) =>
              older.status === "queued" &&
              older.group_id === groupId &&
              older.command_id !== planned.keeps,
          );
          const kept = open.find((command) => command.command_id === planned.keeps);
          if (waiting.length > 0 && kept !== undefined) {
            for (const older of waiting) {
              yield* repo.updateCommand(older.command_id, {
                status: "rejected",
                reason: "superseded",
                updated_at_ms: state.now,
              });
            }
            remember(state, groupId, {
              assignment: assignmentOf(kept.command, kept.objective_id, kept.created_at_ms),
            });
          }
        }
        if (planned.rejection !== null) {
          logged.push({
            command_id: null,
            type: draft.body.type,
            group_id: groupId,
            intent: draft.intent,
            rejection: planned.rejection,
            params: draft.body.params,
          });
          continue;
        }
        const seq = state.meta.next_command;
        const commandId = `c${state.meta.mission_epoch}-${seq}`;
        state.meta = { ...state.meta, next_command: seq + 1 };
        if (groupId !== null) {
          // A newer order replaces one that has not left yet.
          for (const older of open) {
            if (older.status === "queued" && older.group_id === groupId) {
              yield* repo.updateCommand(older.command_id, {
                status: "rejected",
                reason: "superseded",
                updated_at_ms: state.now,
              });
            }
          }
          remember(state, groupId, {
            assignment: assignmentOf(draft.body, draft.objective_id, state.now),
          });
        }
        yield* repo.insertCommand({
          command_id: commandId,
          mission_epoch: state.meta.mission_epoch,
          seq,
          command: { ...draft.body, command_id: commandId } as Command,
          group_id: groupId,
          objective_id: draft.objective_id,
          intent: draft.intent,
          decision_id: decisionId,
          status: "queued",
          reason: null,
          sent_tick_id: null,
          sent_at_ms: null,
          attempts: 0,
          created_at_ms: state.now,
          updated_at_ms: state.now,
        });
        logged.push({
          command_id: commandId,
          type: draft.body.type,
          group_id: groupId,
          intent: draft.intent,
          rejection: null,
          params: draft.body.params,
        });
      }
      return logged;
    });

  const nextDecision = (state: State): { readonly id: string; readonly seq: number } => {
    const seq = state.meta.next_decision;
    state.meta = { ...state.meta, next_decision: seq + 1 };
    return { id: `d${state.meta.mission_epoch}-${seq}`, seq };
  };

  const nextRequestId = (state: State, kind: string): string => {
    const seq = state.meta.next_request;
    state.meta = { ...state.meta, next_request: seq + 1 };
    return `${sessionKey(state.meta)}:${state.meta.mission_epoch}:${kind}${seq}`;
  };

  /**
   * One model request against the grant's budget, charged when it is made so
   * that calls in flight can never exceed the budget.
   */
  const spend = (state: State): Charge => {
    if (state.meta.grant === null) return null;
    const grant = charged(state.meta.grant, state.meta.mission_epoch, 1);
    state.meta = { ...state.meta, grant };
    return grant.granted_at_ms;
  };

  /**
   * The budget counts calls that reached a provider (`PRODUCT.md` section
   * 5.3). A request inference refused before calling one, or one that was
   * never sent (`null`), gets its charge back, on the grant it was charged to
   * and no other, and for the mission that made it: its answer may come when
   * the next one has begun.
   */
  const settle = (
    state: State,
    charge: Charge,
    epoch: number,
    result: ClassifyResult | DecideResult | null,
  ): void => {
    const grant = state.meta.grant;
    if (charge === null || grant === null) return;
    if (result !== null && !refusedBeforeProvider(result)) return;
    if (grant.granted_at_ms !== charge || grant.requests_used === 0) return;
    state.meta = { ...state.meta, grant: charged(grant, epoch, -1) };
  };

  // --- rules ------------------------------------------------------------------

  const runRules = (state: State, trigger: string) =>
    Effect.gen(function* () {
      // A cycle without a baseline is not a cycle: the interval starts with the
      // first one that could see the world. The native HQ path has no rules, and
      // nobody decides once the mission has ended: a general's call can fail
      // after that.
      if (!state.meta.baseline || isHq(state.meta) || state.meta.mission_ended) return;
      state.meta = { ...state.meta, rule_last_at_ms: state.now };
      const open = yield* repo.listCommands(state.meta.mission_epoch, OPEN);
      const input: RuleInput = {
        world: state.world,
        groups: state.tactical.groups,
        current: currentOrders(open),
        doctrine: state.meta.doctrine,
        nowMs: state.now,
        pendingSpawns: pendingSpawns(state, open),
        reserveManpower: settings.reserveManpower,
        threatRangeMeters: THREAT_RANGE_METERS,
        contactRangeMeters: settings.contactRangeMeters,
        ...(state.tactical.defended === undefined ? {} : { defended: state.tactical.defended }),
        retiredAtMs: state.tactical.retired_at_ms,
      };
      for (const { group_id, objective_id, setbacks } of stuckSetbacks(input)) {
        remember(state, group_id, { setbacks });
        note(
          state,
          `${group_id} stands still on its way to ${objective_id}; the rules send it elsewhere for ${UNREACHABLE_COOLDOWN_MS / 60_000} min`,
        );
      }
      const drafts = ruleOrders({ ...input, groups: state.tactical.groups });
      if (drafts.length === 0) return;
      const decision = nextDecision(state);
      const orders = yield* enqueue(state, drafts, decision.id);
      const queued = orders.filter((order) => order.rejection === null).length;
      yield* repo.saveDecision({
        ...decision,
        mission_epoch: state.meta.mission_epoch,
        actor: "rule",
        group_id: null,
        trigger,
        status: "applied",
        intent: `Rule commander (${state.meta.doctrine}): ${queued} order(s).`,
        input: {
          groups: state.world.groups.length,
          objectives: state.world.objectives.map((objective) => ({
            id: objective.id,
            status: objective.status,
          })),
          contacts: state.world.contacts.length,
          manpower: state.world.resources?.manpower ?? null,
        },
        raw_output: null,
        orders,
        model: null,
        inference_status: null,
        request_id: null,
        started_at_ms: state.now,
        latency_ms: 0,
        input_tokens: null,
        output_tokens: null,
        note: null,
      });
    });

  // --- modes ------------------------------------------------------------------

  const enterDegraded = (
    state: State,
    reason: string,
    options: { readonly untilMs?: number | null; readonly flagged?: boolean } = {},
  ): void => {
    const previous = state.meta.degraded;
    const backoff =
      previous === null
        ? settings.degradedBackoffMs
        : Math.min(settings.degradedBackoffMaxMs, previous.backoff_ms * 2);
    const until =
      options.untilMs != null && options.untilMs > state.now
        ? options.untilMs
        : state.now + backoff;
    state.meta = {
      ...state.meta,
      mode: "degraded",
      degraded: {
        reason,
        since_ms: state.now,
        until_ms: until,
        backoff_ms: backoff,
        flagged: options.flagged === true,
      },
      general_failures: 0,
      sergeant_failures: 0,
      general_early: null,
    };
    note(
      state,
      `degraded: ${reason}; the rule commander has the session until the general's tier is retried`,
    );
  };

  /**
   * A failing sergeant tier takes only the sergeants out (`PRODUCT.md` section
   * 5.3): same backoff and probation as `degraded`, but the mode stays `llm`
   * and the general keeps deciding.
   */
  const suspendSergeants = (
    state: State,
    reason: string,
    options: { readonly untilMs?: number | null; readonly flagged?: boolean } = {},
  ): void => {
    const previous = state.meta.sergeants_suspended ?? null;
    // Several batches of one alarm fail together: that is one failure.
    if (previous !== null && previous.since_ms === state.now) return;
    const backoff =
      previous === null
        ? settings.degradedBackoffMs
        : Math.min(settings.degradedBackoffMaxMs, previous.backoff_ms * 2);
    const until =
      options.untilMs != null && options.untilMs > state.now
        ? options.untilMs
        : state.now + backoff;
    state.meta = {
      ...state.meta,
      sergeants_suspended: {
        reason,
        since_ms: state.now,
        until_ms: until,
        backoff_ms: backoff,
        flagged: options.flagged === true,
      },
      sergeant_failures: 0,
    };
    // Events waiting for triage will not get it; the general reads the world.
    state.tactical = { ...state.tactical, untriaged: [] };
    note(
      state,
      `sergeants suspended: ${reason}; the general keeps deciding and urgent events go to it directly until the sergeant tier is retried`,
    );
  };

  /**
   * When a limit is over, if anyone can say. The owner can raise the spend cap
   * at any time, so its reset at midnight is not waited for: the tier is tried
   * on the usual backoff, and a request over the cap reaches no provider.
   */
  const retryAt = (result: Extract<DecideResult, { readonly status: "limited" }>): number | null =>
    result.reason === "spend_cap" ? null : result.reset_at_ms;

  /** What an inference result that is not `ok` does to the mode. */
  const onModelFailure = (
    state: State,
    path: "general" | "sergeant",
    result: Exclude<ClassifyResult | DecideResult, { readonly status: "ok" }>,
  ): void => {
    if (state.meta.mode !== "llm") return;
    // The cap is not reached: other calls hold the rest of it until they end.
    if (
      result.status === "limited" &&
      result.reason === "spend_cap" &&
      result.reset_at_ms === null
    ) {
      return;
    }
    if (path === "sergeant") {
      if (result.status === "limited") {
        suspendSergeants(state, `limited (${result.reason})`, { untilMs: retryAt(result) });
      } else if (result.status === "unauthenticated") {
        suspendSergeants(state, "unauthenticated", { flagged: true });
      } else if (state.meta.sergeants_suspended != null) {
        // The retry after a suspension: one more failure is enough.
        suspendSergeants(state, `still failing (${result.status})`);
      } else {
        const failures = state.meta.sergeant_failures + 1;
        state.meta = { ...state.meta, sergeant_failures: failures };
        if (failures >= settings.sergeantFailureLimit) {
          suspendSergeants(state, `${failures} sergeant failures in a row (${result.status})`);
        }
      }
      return;
    }
    if (result.status === "limited") {
      enterDegraded(state, `limited (${result.reason})`, { untilMs: retryAt(result) });
      return;
    }
    if (result.status === "unauthenticated") {
      enterDegraded(state, "unauthenticated", { flagged: true });
      return;
    }
    // On probation after `degraded`, one more failure is enough.
    if (state.meta.degraded !== null) {
      enterDegraded(state, `still failing (${result.status})`);
      return;
    }
    const failures = state.meta.general_failures + 1;
    state.meta = { ...state.meta, general_failures: failures };
    if (failures >= settings.generalFailureLimit) {
      enterDegraded(state, `${failures} general failures in a row (${result.status})`);
    }
  };

  /** Each path answers for itself: a sergeant that works says nothing about the general's tier. */
  const onModelSuccess = (state: State, path: "general" | "sergeant"): void => {
    if (path === "sergeant") {
      if (state.meta.sergeants_suspended != null) {
        note(state, "sergeant tier recovered; sergeants are asked again");
      }
      state.meta = { ...state.meta, sergeants_suspended: null, sergeant_failures: 0 };
      return;
    }
    if (state.meta.degraded !== null && state.meta.mode === "llm") {
      note(state, "the general's tier recovered; back in llm mode");
    }
    state.meta = {
      ...state.meta,
      degraded: state.meta.mode === "llm" ? null : state.meta.degraded,
      general_failures: 0,
    };
  };

  /** Runs at every alarm and tick: a mode is only as good as its preconditions. */
  /**
   * A session whose budget's last request is still deciding, the general's or
   * the sergeants', stays in `llm` until it is answered: the request is paid,
   * and a decision that comes back to another mode is discarded. A native-seat
   * session also stays while its selection is not answered yet: the addon
   * releases the seat and refuses selections on a reply in `rule`. Only a spent
   * budget waits; a revoke or an expiry does not.
   */
  const spentBudgetHolds = (state: State) =>
    Effect.gen(function* () {
      const { meta, now } = state;
      if (meta.mode !== "llm" || !grantCovers(meta, now)) return false;
      if (sergeantsAsked) return true;
      if (meta.general_inflight_since_ms !== null && meta.general_inflight_id !== null) return true;
      if (!isHq(meta)) return false;
      const open = yield* repo.listCommands(meta.mission_epoch, OPEN);
      return open.some((command) => command.command.type === "select_hq_task");
    });

  const reviewMode = (state: State, hold = false): boolean => {
    const { meta, now } = state;
    if (
      (meta.mode === "llm" || meta.mode === "degraded") &&
      !grantLive(meta, now) &&
      !(hold && grantCovers(meta, now))
    ) {
      const why =
        meta.grant === null
          ? "no grant"
          : meta.grant.expires_at_ms <= now
            ? "the grant expired"
            : "the grant's request budget is spent";
      state.meta = { ...meta, mode: "rule", degraded: null, general_early: null };
      note(state, `rule mode: ${why}`);
      return true;
    }
    if (meta.mode === "degraded" && meta.degraded !== null && now >= meta.degraded.until_ms) {
      // Probation: `degraded` stays set until a model call succeeds.
      state.meta = { ...meta, mode: "llm" };
      recall(state);
      note(state, "retrying the general's tier");
      return true;
    }
    return false;
  };

  // --- the general ------------------------------------------------------------

  /**
   * A look that found nothing new: no request, no provider call, no decision
   * row. The run of such looks is one line in the session's notes, rewritten
   * at each look, so the operator sees when the general last looked.
   */
  const lookedWithoutCall = (state: State): void => {
    const previous = state.meta.general_quiet ?? null;
    const since = previous?.since_ms ?? state.now;
    const looks = (previous?.looks ?? 0) + 1;
    const text = `general: nothing new since its last decision, so no model call and no request spent; ${looks} look(s) since ${new Date(since).toISOString().slice(11, 19)} UTC. It is called when something changes, and after ${Math.round(settings.generalMaxSilenceMs / 1000)} s without a decision at the latest`;
    const kept =
      previous === null
        ? state.meta.notes
        : state.meta.notes.filter(
            (entry) => !(entry.at_ms === previous.last_at_ms && entry.text === previous.note),
          );
    state.meta = {
      ...state.meta,
      notes: [...kept, { at_ms: state.now, text }].slice(-50),
      general_quiet: { since_ms: since, last_at_ms: state.now, looks, note: text },
    };
  };

  /**
   * The rules' cycle while the grant's pace holds the general back. The mode
   * stays `llm`: a hard event still gets the general's answer at once. One
   * line of the session's notes says until when the rules command.
   */
  const rulesMeanwhile = (state: State) =>
    Effect.gen(function* () {
      const { meta, now } = state;
      if (meta.rule_last_at_ms !== null && now - meta.rule_last_at_ms < settings.ruleIntervalMs) {
        return;
      }
      const until = new Date(generalPacedAt(meta)).toISOString().slice(11, 19);
      const text = `${PACED_NOTE} until ${until} UTC: ${meta.grant?.requests_used} of ${meta.grant?.request_budget} request(s) are used, more than the grant's pace allows by now. Before that only a lost squad or base calls the general`;
      if (!meta.notes.some((entry) => entry.text === text)) {
        const notes = meta.notes.filter((entry) => !entry.text.startsWith(PACED_NOTE));
        state.meta = { ...meta, notes };
        note(state, text);
      }
      yield* runRules(state, "paced");
    });

  const startGeneral = (state: State) =>
    Effect.gen(function* () {
      if (isHq(state.meta)) return yield* startHq(state);
      const { meta, now } = state;
      if (
        meta.mode !== "llm" ||
        !isConnected(meta, now) ||
        meta.mission_ended ||
        !meta.baseline ||
        meta.general_inflight_since_ms !== null ||
        !grantLive(meta, now)
      ) {
        return null;
      }
      const since = meta.general_last_at_ms === null ? null : now - meta.general_last_at_ms;
      const hard = earlyIsHard(meta);
      const due =
        since === null ||
        (meta.general_early !== null
          ? since >= generalSpacingMs(state, hard)
          : now - (generalLookedAt(meta) ?? now) >= settings.generalIntervalMs &&
            (!anyGroupInContact(state) || since >= settings.generalUnderFireMs));
      if (!due) return null;
      const held = now < generalPacedAt(meta);
      if (held && !outOfPace(meta, now)) return null;
      const trigger = meta.general_early ?? SCHEDULED_TRIGGER;
      const open = yield* repo.listCommands(meta.mission_epoch, OPEN);
      const situation: DigestInput = {
        world: state.world,
        tactical: state.tactical,
        doctrine: meta.doctrine,
        current: currentOrders(open),
        reserveManpower: settings.reserveManpower,
        nowMs: now,
        recalls: meta.general_recalls ?? 0,
      };
      const seen = yield* sha256(situationDigest(situation));
      // An early trigger is always answered. On the interval the general is
      // asked only about a situation that differs from the one its last
      // applied decision was given, or after the longest allowed silence.
      if (
        trigger === SCHEDULED_TRIGGER &&
        since !== null &&
        since < settings.generalMaxSilenceMs &&
        meta.general_seen != null &&
        meta.general_seen === seen
      ) {
        lookedWithoutCall(state);
        return null;
      }
      if (held) {
        yield* rulesMeanwhile(state);
        return null;
      }
      const decisions = yield* repo.listDecisions(MEMORY_DECISIONS, "general");
      const commands = yield* repo.listCommandsOfDecisions(decisions.map((item) => item.id));
      const input = buildSituation({
        world: state.world,
        tactical: state.tactical,
        doctrine: meta.doctrine,
        trigger,
        pending: open,
        recent: decisions.map((decision) => ({
          decision,
          commands: commands.filter((command) => command.decision_id === decision.id),
        })),
        contactRangeMeters: settings.contactRangeMeters,
        reserveManpower: settings.reserveManpower,
        nowMs: now,
      });
      const decision = nextDecision(state);
      const request: DecideRequest = {
        request_id: nextRequestId(state, "g"),
        tier: "stavka/commander",
        instructions: GENERAL_INSTRUCTIONS,
        input: input as unknown as DecideRequest["input"],
        output_schema: GENERAL_OUTPUT_SCHEMA as unknown as DecideRequest["output_schema"],
        deadline_ms: settings.generalDeadlineMs,
      };
      const charge = spend(state);
      state.meta = {
        ...state.meta,
        general_inflight_since_ms: now,
        general_inflight_id: decision.id,
        general_early: null,
        general_early_hard: false,
        // Only an applied decision leaves a digest to compare against.
        general_seen: null,
        general_quiet: null,
      };
      yield* repo.saveDecision({
        ...decision,
        mission_epoch: meta.mission_epoch,
        actor: "general",
        group_id: null,
        trigger,
        status: "pending",
        intent: "",
        input,
        raw_output: null,
        orders: [],
        model: null,
        inference_status: null,
        request_id: request.request_id,
        started_at_ms: now,
        latency_ms: null,
        input_tokens: null,
        output_tokens: null,
        note: null,
      });
      const job: GeneralJob = {
        decisionId: decision.id,
        generation: forgets,
        term: terms,
        epoch: meta.mission_epoch,
        request,
        charge,
        seen,
        situation,
      };
      return job;
    });

  /**
   * The native HQ path's decision: one model call that may pick one of the
   * game's own legal options. Only while the seat is the AI's, an option is
   * listed (or the general is tried again, `seatOnTrial`) and no selection is
   * still open.
   */
  const startHq = (state: State) =>
    Effect.gen(function* () {
      const { meta, now } = state;
      const hq = state.world.hq;
      if (
        meta.mode !== "llm" ||
        !isConnected(meta, now) ||
        meta.mission_ended ||
        !meta.baseline ||
        meta.general_inflight_since_ms !== null ||
        !grantLive(meta, now) ||
        hq === undefined ||
        hq.seat !== "vacant" ||
        nothingToChoose(meta, hq) ||
        now < hqSettledAt(meta)
      ) {
        return null;
      }
      const open = yield* repo.listCommands(meta.mission_epoch, OPEN);
      if (open.length > 0) return null;
      const since = meta.general_last_at_ms === null ? null : now - meta.general_last_at_ms;
      const due =
        since === null ||
        (meta.general_early !== null
          ? since >= settings.generalMinSpacingMs
          : now - (generalLookedAt(meta) ?? now) >= settings.generalIntervalMs);
      if (!due || now < generalPacedAt(meta)) return null;
      const trigger = meta.general_early ?? SCHEDULED_TRIGGER;
      const seen = yield* sha256(
        canonicalJson({
          options: hq.options,
          // What a task is, not what its squads are doing this second: a
          // change of activity alone does not call the model again.
          tasks: (hq.tasks ?? []).map(({ activity: _activity, ...task }) => task),
          recalls: meta.general_recalls ?? 0,
          // Whether a new task would get a squad, and whether the win timer
          // runs: a "nothing" that waited for supplies is asked again at the
          // next look after they came in, not after the longest silence.
          ...hqWatched(hq),
        }),
      );
      const unchanged =
        trigger === SCHEDULED_TRIGGER &&
        since !== null &&
        since < settings.generalMaxSilenceMs &&
        meta.general_seen != null &&
        meta.general_seen === seen;
      // The game takes an option off its list while something is in its way
      // and lists it again seconds later. Both are new revisions, and the
      // second shows what the general has already answered. A trial after
      // `degraded` is a call whatever it shows.
      const answered =
        (trigger === SCHEDULED_TRIGGER || trigger.startsWith("hq:revision:")) &&
        !seatOnTrial(meta) &&
        answeredLately(meta, seen, now);
      if (unchanged || answered) {
        state.meta = { ...state.meta, general_early: null, general_early_hard: false };
        lookedWithoutCall(state);
        return null;
      }
      // Only this epoch's: an earlier game, squads and all, is not this seat's past.
      const decisions = (yield* repo.listDecisions(MEMORY_DECISIONS * 4, "general"))
        .filter((decision) => decision.mission_epoch === meta.mission_epoch)
        .slice(0, MEMORY_DECISIONS);
      const commands = yield* repo.listCommandsOfDecisions(decisions.map((item) => item.id));
      const input = buildHqSituation({
        world: state.world,
        hq,
        trigger: shownTrigger(trigger),
        held: shownHeld(state),
        ended: (state.tactical.ended_tasks ?? []).slice(-ENDED_TASKS_LIMIT),
        nowMs: now,
        pending: open,
        recent: decisions.map((decision) => ({
          decision,
          commands: commands.filter((command) => command.decision_id === decision.id),
        })),
      });
      const decision = nextDecision(state);
      const request: DecideRequest = {
        request_id: nextRequestId(state, "h"),
        tier: "stavka/commander",
        instructions: HQ_INSTRUCTIONS,
        input: input as unknown as DecideRequest["input"],
        output_schema: HQ_OUTPUT_SCHEMA as unknown as DecideRequest["output_schema"],
        deadline_ms: settings.generalDeadlineMs,
      };
      const charge = spend(state);
      state.meta = {
        ...state.meta,
        general_inflight_since_ms: now,
        general_inflight_id: decision.id,
        general_early: null,
        general_early_hard: false,
        general_seen: null,
        general_quiet: null,
      };
      yield* repo.saveDecision({
        ...decision,
        mission_epoch: meta.mission_epoch,
        actor: "general",
        group_id: null,
        trigger,
        status: "pending",
        intent: "",
        input,
        raw_output: null,
        orders: [],
        model: null,
        inference_status: null,
        request_id: request.request_id,
        started_at_ms: now,
        latency_ms: null,
        input_tokens: null,
        output_tokens: null,
        note: null,
      });
      const job: GeneralJob = {
        decisionId: decision.id,
        generation: forgets,
        term: terms,
        epoch: meta.mission_epoch,
        request,
        charge,
        seen,
        hq,
      };
      return job;
    });

  const decodeHq = Schema.decodeUnknownExit(HqOutput);

  /** Queues the one selection of an HQ decision; the planner knows only squads. */
  const enqueueSelection = (state: State, draft: OrderDraft, decisionId: string) =>
    Effect.gen(function* () {
      const seq = state.meta.next_command;
      const commandId = `c${state.meta.mission_epoch}-${seq}`;
      state.meta = { ...state.meta, next_command: seq + 1 };
      yield* repo.insertCommand({
        command_id: commandId,
        mission_epoch: state.meta.mission_epoch,
        seq,
        command: { ...draft.body, command_id: commandId } as Command,
        group_id: null,
        objective_id: draft.objective_id,
        intent: draft.intent,
        decision_id: decisionId,
        status: "queued",
        reason: null,
        sent_tick_id: null,
        sent_at_ms: null,
        attempts: 0,
        created_at_ms: state.now,
        updated_at_ms: state.now,
      });
      const logged: LoggedOrder = {
        command_id: commandId,
        type: draft.body.type,
        group_id: null,
        intent: draft.intent,
        rejection: null,
        params: draft.body.params,
      };
      return logged;
    });

  const finishHq = (
    state: State,
    job: GeneralJob & { readonly hq: HqState },
    base: DecisionRecord,
    result: DecideResult,
    stillOwned: boolean,
  ) =>
    Effect.gen(function* () {
      const decoded = result.status === "ok" ? decodeHq(result.output) : null;
      if (result.status === "ok" && decoded !== null && Exit.isSuccess(decoded)) {
        const output = decoded.value;
        // Not the mode: the budget's last request turns the session to rule
        // at the next tick, and its answer is still the owner's to have.
        const sameGrant =
          job.charge !== null &&
          state.meta.grant !== null &&
          state.meta.grant.granted_at_ms === job.charge &&
          grantCovers(state.meta, state.now);
        if (state.meta.mission_ended || !sameGrant || !stillOwned) {
          yield* repo.saveDecision({
            ...base,
            status: "discarded",
            intent: output.intent,
            note: state.meta.mission_ended
              ? "the mission ended while the general was deciding"
              : "the owner changed the grant or the mode, or the grant expired, while the general was deciding",
          });
          return;
        }
        onModelSuccess(state, "general");
        const plan = toHqPlan(output, job.hq, state.world.hq);
        const open = yield* repo.listCommands(state.meta.mission_epoch, OPEN);
        const orders: Array<LoggedOrder> = [];
        if (plan.draft !== null && open.length > 0) {
          orders.push({
            command_id: null,
            type: plan.draft.body.type,
            group_id: null,
            intent: plan.draft.intent,
            rejection: "hq_selection_pending",
            params: plan.draft.body.params,
          });
        } else if (plan.draft !== null) {
          orders.push(yield* enqueueSelection(state, plan.draft, job.decisionId));
        } else if (plan.rejection !== null) {
          orders.push({
            command_id: null,
            type: "select_hq_task",
            group_id: null,
            intent: output.intent,
            rejection: plan.rejection,
            params: { option_id: output.option_id ?? "" },
          });
        }
        state.meta = { ...state.meta, general_seen: job.seen };
        if (orders.length === 0) {
          // It chose nothing: the same options and tasks ask nothing new for a while.
          const kept = (state.meta.general_answered ?? []).filter(
            (answer) =>
              answer.seen !== job.seen && state.now - answer.at_ms < settings.generalMaxSilenceMs,
          );
          state.meta = {
            ...state.meta,
            general_answered: [...kept, { seen: job.seen, at_ms: state.now }].slice(-ANSWERED_KEPT),
          };
        }
        if (orders.some((order) => order.rejection !== null)) recall(state);
        else {
          // What the players read. Not of a choice that was not made: the
          // general is asked again at once, and the last one stands.
          const line = playersLine(output.intent);
          state.meta = {
            ...state.meta,
            hq_intent: line === null ? null : { granted_at_ms: job.charge, line },
          };
          // And what they read after the match: its first plan and its last.
          state.tactical = {
            ...state.tactical,
            seat_story: storyAfterPlan(state.tactical.seat_story, output.intent, seatGround(state)),
          };
        }
        yield* repo.saveDecision({
          ...base,
          status: "applied",
          intent: output.intent,
          orders,
          note: plan.reason === null ? null : plan.reason.slice(0, 400),
        });
        return;
      }
      const failure =
        result.status === "ok"
          ? {
              status: "invalid" as const,
              request_id: result.request_id,
              message: "the output did not match the HQ schema",
            }
          : result;
      yield* repo.saveDecision({
        ...base,
        inference_status: failure.status,
        status: "failed",
        note: failure.message.slice(0, 400),
      });
      // No fallback acts in the seat: a failed call selects nothing.
      onModelFailure(state, "general", failure);
    });

  const decodeGeneral = Schema.decodeUnknownExit(GeneralOutput);

  const finishGeneral = (job: GeneralJob, result: DecideResult) =>
    Effect.gen(function* () {
      const state = yield* load;
      // The session was forgotten while the general was deciding: the answer is
      // not for the session that began after it.
      if (state === null || job.generation !== forgets) return;
      const record = yield* repo.findDecision(job.decisionId);
      if (record === null) return;
      const latency = result.status === "ok" ? result.latency_ms : state.now - record.started_at_ms;
      const base: DecisionRecord = {
        ...record,
        inference_status: result.status,
        latency_ms: Math.max(0, latency),
        raw_output: result.status === "ok" ? result.output : null,
        model: result.status === "ok" ? result.model : null,
        input_tokens: result.status === "ok" ? result.usage.input_tokens : null,
        output_tokens: result.status === "ok" ? result.usage.output_tokens : null,
      };
      settle(state, job.charge, job.epoch, result);
      if (state.meta.mission_epoch !== job.epoch) {
        yield* repo.saveDecision({
          ...base,
          status: "discarded",
          note: "the mission epoch changed while the general was deciding",
        });
        yield* repo.saveMeta(state.meta);
        return;
      }
      const stillOwned = state.meta.general_inflight_id === job.decisionId;
      // The native seat has its own word for it (`voidSelections`, `finishHq`).
      const termOver = job.hq === undefined && job.term !== terms;
      // A call that was given up as lost is not the one in flight any more,
      // and the next one may be: its mark is not this answer's to clear.
      if (stillOwned || state.meta.general_inflight_id === null) {
        state.meta = {
          ...state.meta,
          general_inflight_since_ms: null,
          general_inflight_id: null,
          // An answer of a term that is over decided nothing: the general of
          // the new one does not wait an interval because of it.
          ...(termOver ? {} : { general_last_at_ms: state.now }),
        };
      }
      if (job.hq !== undefined) {
        const before = shownMode(state.meta);
        yield* finishHq(state, { ...job, hq: job.hq }, base, result, stillOwned);
        yield* publishIfModeChanged(state, before);
        yield* commit(state);
        return;
      }
      if (!stillOwned || termOver) {
        yield* repo.saveDecision({
          ...base,
          status: "discarded",
          note: termOver
            ? "the grant or llm mode it was asked under had ended, and a new one does not bring the answer back"
            : "the answer came after the call had been given up",
        });
        yield* commit(state);
        return;
      }
      const decoded = result.status === "ok" ? decodeGeneral(result.output) : null;
      if (result.status === "ok" && decoded !== null && Exit.isSuccess(decoded)) {
        const output = decoded.value;
        if (state.meta.mode !== "llm" || state.meta.mission_ended) {
          yield* repo.saveDecision({
            ...base,
            status: "discarded",
            intent: output.intent,
            note: state.meta.mission_ended
              ? "the mission ended while the general was deciding"
              : `the session left llm mode (${state.meta.mode}) while the general was deciding`,
          });
        } else {
          onModelSuccess(state, "general");
          const plan = toPlan(output, state.world);
          const orders = yield* enqueue(state, plan.drafts, job.decisionId, true);
          const own = currentOrders(yield* repo.listCommandsOfDecisions([job.decisionId]));
          const { situation } = job;
          const seen =
            situation === undefined
              ? job.seen
              : yield* sha256(
                  situationDigest({ ...situation, current: { ...situation.current, ...own } }),
                );
          state.meta = { ...state.meta, general_seen: seen };
          // A rejected order of its own changes nothing the digest sees: the
          // general is asked again at its next look.
          if (plan.unresolved.length > 0 || orders.some((order) => order.rejection !== null)) {
            recall(state);
          }
          for (const standing of plan.standing) {
            remember(state, standing.group_id, { standing: standing.order });
          }
          const memoryNote = asText(output.memory_note);
          if (memoryNote !== null) {
            state.tactical = {
              ...state.tactical,
              notes: [...state.tactical.notes, output.memory_note!.slice(0, 400)].slice(-5),
            };
          }
          yield* repo.saveDecision({
            ...base,
            status: "applied",
            intent: output.intent,
            orders: [
              ...orders,
              ...plan.unresolved.map((order) => ({
                command_id: null,
                type: order.type,
                group_id: order.group_id,
                intent: order.intent,
                rejection: order.reason,
                params: order.params,
              })),
            ],
          });
        }
      } else {
        const failure =
          result.status === "ok"
            ? {
                status: "invalid" as const,
                request_id: result.request_id,
                message: "the output did not match the order schema",
              }
            : result;
        yield* repo.saveDecision({
          ...base,
          inference_status: failure.status,
          status: "failed",
          note: failure.message.slice(0, 400),
        });
        onModelFailure(state, "general", failure);
        // Rules as the safety net: this cycle is theirs.
        yield* runRules(state, `fallback:${job.decisionId}`);
      }
      yield* publishIfModeChanged(state, "llm");
      yield* commit(state);
    });

  const publishIfModeChanged = (state: State, before: Meta["mode"]) =>
    shownMode(state.meta) === before ? Effect.void : publish(state);

  // --- sergeants and triage ---------------------------------------------------

  /** A group a sergeant could be asked about has a known enemy within range. */
  const anyGroupInContact = (state: State): boolean =>
    state.world.groups.some((group) => {
      if (group.status === "initializing" || memoryOf(state, group.id).uncontrollable) return false;
      return state.world.contacts.some(
        (enemy) =>
          distance(enemy.last_known_position, group.position) <= settings.contactRangeMeters,
      );
    });

  /**
   * Events that get no triage (sergeants suspended, or no group in contact):
   * an urgent one wakes the general itself, the rest wait for its interval.
   */
  const routeDirect = (state: State, events: ReadonlyArray<GameEvent>): boolean => {
    const urgent = events.find((event) => event.significance === "urgent");
    if (urgent === undefined) return false;
    wakeGeneral(state, `event:${urgent.id}`, false);
    return true;
  };

  const startSergeants = (state: State) =>
    Effect.gen(function* () {
      const { meta, now } = state;
      if (
        meta.mode !== "llm" ||
        isHq(meta) ||
        !isConnected(meta, now) ||
        meta.mission_ended ||
        !meta.baseline ||
        !grantLive(meta, now)
      ) {
        return null;
      }
      if (sergeantsHeld(meta, now)) return null;
      if (!anyGroupInContact(state)) {
        // No group has a contact in range: there is nothing to ask a sergeant
        // and no classify is sent for triage alone.
        routeDirect(state, state.tactical.untriaged);
        state.tactical = { ...state.tactical, untriaged: [] };
        for (const [groupId, memory] of Object.entries(state.tactical.groups)) {
          if (memory.sergeant_due !== null) remember(state, groupId, { sergeant_due: null });
        }
        return null;
      }
      // One classify round per `sergeantRoundMs`: what happens meanwhile waits
      // for the next one, events for triage included.
      const roundAt = meta.sergeant_round_at_ms ?? null;
      if (roundAt !== null && now - roundAt < settings.sergeantRoundMs) return null;
      const orders = currentOrders(yield* repo.listCommands(meta.mission_epoch, OPEN));
      const cases: Array<SergeantCase> = [];
      for (const group of state.world.groups) {
        const memory = memoryOf(state, group.id);
        if (memory.uncontrollable || group.status === "initializing") continue;
        const since = memory.sergeant_last_at_ms === null ? null : now - memory.sergeant_last_at_ms;
        const eventDue =
          memory.sergeant_due !== null &&
          (since === null || since >= settings.sergeantMinSpacingMs);
        const heartbeatDue = since === null || since >= settings.sergeantHeartbeatMs;
        if (!eventDue && !heartbeatDue) continue;
        const entry = sergeantCase(
          group,
          memory,
          orders[group.id],
          state.world,
          now,
          settings,
          eventDue ? (memory.sergeant_due ?? "heartbeat") : "heartbeat",
        );
        if (entry === null) {
          // Nothing in range to react to: the group keeps its order, unasked.
          if (memory.sergeant_due !== null) remember(state, group.id, { sergeant_due: null });
          continue;
        }
        cases.push(entry);
      }
      const events = state.tactical.untriaged;
      if (cases.length === 0 && events.length === 0) return null;
      const groups = chunk(cases, settings.sergeantBatchSize);
      const planned = groups.length === 0 ? [[] as ReadonlyArray<SergeantCase>] : groups;
      const budget = sergeantRequestsPaced(meta, now);
      const batches: Array<SergeantJob["batches"][number]> = [];
      for (const [index, batch] of planned.slice(0, budget).entries()) {
        const triage =
          index === 0 && events.length > 0
            ? triageFacts(
                events,
                state.world,
                meta.general_last_at_ms === null
                  ? null
                  : Math.round((now - meta.general_last_at_ms) / 1000),
              )
            : null;
        const { state: facts, questions } = buildClassify(batch, triage);
        const request: ClassifyRequest = {
          request_id: nextRequestId(state, "s"),
          tier: "stavka/sergeant",
          state: facts,
          questions,
          deadline_ms: settings.sergeantDeadlineMs,
        };
        const charge = spend(state);
        for (const entry of batch) {
          remember(state, entry.group.id, { sergeant_last_at_ms: now, sergeant_due: null });
        }
        // One log entry per group, plus one for triage when it rides along.
        const decisionSeq = state.meta.next_decision;
        state.meta = {
          ...state.meta,
          next_decision: decisionSeq + batch.length + (triage === null ? 0 : 1),
        };
        batches.push({
          decisionSeq,
          request,
          cases: batch,
          events: triage === null ? [] : events,
          charge,
        });
      }
      if (batches.length === 0) return null;
      state.tactical = { ...state.tactical, untriaged: [] };
      state.meta = { ...state.meta, sergeant_round_at_ms: now };
      const job: SergeantJob = {
        generation: forgets,
        term: terms,
        epoch: meta.mission_epoch,
        batches,
      };
      return job;
    });

  const finishSergeants = (
    job: SergeantJob,
    /** `null`: the request was not sent (`callSergeants`). */
    results: ReadonlyArray<{
      readonly result: ClassifyResult;
      readonly startedAt: number;
    } | null>,
  ) =>
    Effect.gen(function* () {
      const state = yield* load;
      if (state === null || job.generation !== forgets) return;
      for (const [index, batch] of job.batches.entries()) {
        const answer = results[index];
        if (answer !== undefined) settle(state, batch.charge, job.epoch, answer?.result ?? null);
      }
      if (state.meta.mission_epoch !== job.epoch) {
        yield* repo.saveMeta(state.meta);
        return;
      }
      const before = state.meta.mode;
      const heldBefore = state.meta.sergeants_suspended ?? null;
      for (const [index, batch] of job.batches.entries()) {
        const outcome = results[index];
        if (outcome == null) continue;
        const { result } = outcome;
        const shared = {
          mission_epoch: job.epoch,
          actor: "sergeant" as const,
          request_id: batch.request.request_id,
          inference_status: result.status,
          started_at_ms: outcome.startedAt,
          latency_ms: Math.max(
            0,
            result.status === "ok" ? result.latency_ms : state.now - outcome.startedAt,
          ),
          model: result.status === "ok" ? result.model : null,
        };
        const record = (
          offset: number,
          fields: Pick<
            DecisionRecord,
            | "group_id"
            | "trigger"
            | "status"
            | "intent"
            | "input"
            | "raw_output"
            | "orders"
            | "note"
          >,
        ) =>
          repo.saveDecision({
            ...shared,
            ...fields,
            id: `d${job.epoch}-${batch.decisionSeq + offset}`,
            seq: batch.decisionSeq + offset,
            // Usage belongs to the batch; it is recorded once, on its first entry.
            input_tokens: offset === 0 && result.status === "ok" ? result.usage.input_tokens : null,
            output_tokens:
              offset === 0 && result.status === "ok" ? result.usage.output_tokens : null,
          });
        if (result.status !== "ok") {
          onModelFailure(state, "sergeant", result);
          for (const [offset, entry] of batch.cases.entries()) {
            yield* record(offset, {
              group_id: entry.group.id,
              trigger: entry.trigger,
              status: "failed",
              intent: "",
              input: entry.facts,
              raw_output: null,
              orders: [],
              note: result.message.slice(0, 400),
            });
          }
          if (batch.events.length > 0) {
            yield* record(batch.cases.length, {
              group_id: null,
              trigger: batch.events[0]?.id ?? "triage",
              status: "failed",
              intent: "",
              input: batch.request.state["triage"] ?? null,
              raw_output: null,
              orders: [],
              note: result.message.slice(0, 400),
            });
          }
          continue;
        }
        onModelSuccess(state, "sergeant");
        const acting = state.meta.mode === "llm" && !state.meta.mission_ended && job.term === terms;
        for (const [offset, entry] of batch.cases.entries()) {
          const key = `g${offset}`;
          const groupId = entry.group.id;
          const verdict = judge(key, result.answers, memoryOf(state, groupId), state.now, settings);
          const answers = {
            action: result.answers[`${key}.action`] ?? null,
            threat: result.answers[`${key}.threat`] ?? null,
            urgency: result.answers[`${key}.urgency`] ?? null,
          };
          let orders: ReadonlyArray<LoggedOrder> = [];
          let reason = verdict.reason;
          let applied = false;
          if (!acting)
            reason = state.meta.mission_ended
              ? "mission_ended"
              : state.meta.mode === "llm"
                ? "asked_before_the_stop"
                : `mode_${state.meta.mode}`;
          else if (verdict.action !== null) {
            const draft = actionDraft(verdict.action, entry, state.world);
            const standing = memoryOf(state, groupId).standing;
            if (draft === null) {
              applied = verdict.action === "call_support";
              if (!applied) reason = "no_target";
            } else if (!insideLeash(draft, entry, standing.leash_m)) {
              reason = "outside_leash";
            } else {
              orders = yield* enqueue(
                state,
                [draft],
                `d${job.epoch}-${batch.decisionSeq + offset}`,
              );
              applied = orders.some((order) => order.rejection === null);
              if (!applied) reason = "rejected_by_planner";
            }
            if (applied) {
              remember(state, groupId, {
                sergeant_last_action: verdict.action,
                sergeant_last_action_at_ms: state.now,
              });
            }
          }
          if (acting && verdict.escalate) wakeGeneral(state, `sergeant:${groupId}`, false);
          yield* record(offset, {
            group_id: groupId,
            trigger: entry.trigger,
            status: applied ? "applied" : "discarded",
            intent: applied
              ? `${verdict.action}`
              : `keep order (${reason}${verdict.chosen === null ? "" : `: ${verdict.chosen}`})`,
            input: entry.facts,
            raw_output: answers,
            orders,
            note: applied ? null : reason,
          });
        }
        if (batch.events.length > 0) {
          const answer = result.answers[TRIAGE_QUESTION];
          const probability = answer?.type === "noul" ? answer.probability : null;
          const wake = acting && probability !== null && probability >= settings.triageThreshold;
          const first = batch.events[0]?.id ?? "triage";
          if (wake) wakeGeneral(state, `event:${first}`, false);
          yield* record(batch.cases.length, {
            group_id: null,
            trigger: first,
            status: wake ? "applied" : "discarded",
            intent: wake
              ? `triage: wake the general (${batch.events.length} event(s))`
              : `triage: routine (${batch.events.length} event(s))`,
            input: batch.request.state["triage"] ?? null,
            raw_output: answer ?? null,
            orders: [],
            note: null,
          });
        }
      }
      // The Sessions list reads the registry: a suspension has to reach it.
      if (state.meta.mode !== before || (state.meta.sergeants_suspended ?? null) !== heldBefore) {
        yield* publish(state);
      }
      yield* commit(state);
    });

  // --- debrief ----------------------------------------------------------------

  const newestDecisionFirst = (left: DecisionRecord, right: DecisionRecord) => right.seq - left.seq;

  /** The newest decisions of a match of each decider up to its own limit, merged newest first. */
  const listDecisionsOf = ({ mission_epoch, source }: MatchOnRecord) =>
    Effect.forEach(ACTORS, (actor) =>
      repo.listDecisions(DEBRIEF_DECISIONS[actor], actor, source.next_decision),
    ).pipe(
      Effect.map((lists) =>
        lists
          .flat()
          .filter((decision) => decision.mission_epoch === mission_epoch)
          .sort(newestDecisionFirst),
      ),
    );

  const debriefInput = (match: MatchOnRecord) =>
    Effect.gen(function* () {
      const { mission_epoch, source, timeline } = match;
      const decisions = yield* listDecisionsOf(match);
      const unanswered = new Set(source.unanswered);
      // An order the end closed is one the game never answered, or took and said
      // no more of; it is not one that failed.
      const asLeft = <A extends Pick<CommandRecord, "status" | "reason">>(
        command: A,
        answered: boolean,
      ): A => {
        const { status, reason } = command;
        if (status !== "failed" || (reason !== MISSION_ENDED && reason !== EPOCH_ENDED)) {
          return command;
        }
        const open = reason === EPOCH_ENDED && answered;
        return { ...command, status: open ? "accepted" : "sent", reason: null };
      };
      const read = decisions.map((decision) => decision.id);
      const commands = (yield* repo.listCommandsOfDecisions(read)).map((command) =>
        asLeft(command, !unanswered.has(command.command_id)),
      );
      const others = (yield* repo.countOtherCommands(mission_epoch, read, {
        reasons: ["superseded", MISSION_ENDED, EPOCH_ENDED],
        commandIds: source.unanswered,
      })).map(({ named, ...count }) => asLeft(count, !named));
      const input: DebriefInput = {
        meta: { ...match, ...source },
        world: source.world,
        ...(timeline === undefined ? {} : { timeline }),
        decisions: [...decisions].reverse(),
        commands,
        others,
        // A decider at its limit may have older entries the debrief did not read.
        capped: ACTORS.filter(
          (actor) =>
            decisions.filter((decision) => decision.actor === actor).length >=
            DEBRIEF_DECISIONS[actor],
        ),
      };
      return input;
    });

  const decodeDebrief = Schema.decodeUnknownExit(DebriefOutput);

  const finishDebrief = (job: DebriefJob, result: DecideResult) =>
    Effect.gen(function* () {
      const state = yield* load;
      if (job.generation !== forgets) return;
      const doc = yield* repo.loadDebrief(job.epoch);
      if (state !== null) {
        const before = state.meta.grant;
        settle(state, job.charge, job.epoch, result);
        if (state.meta.grant !== before) yield* repo.saveMeta(state.meta);
      }
      if (
        state === null ||
        doc === null ||
        doc.status !== "writing" ||
        // A final debrief was started while this interim one was being written.
        (doc.request_id != null && doc.request_id !== job.request.request_id)
      ) {
        return;
      }
      const decoded = result.status === "ok" ? decodeDebrief(result.output) : null;
      if (result.status === "ok" && decoded !== null && Exit.isSuccess(decoded)) {
        const { without_model: _, model_error: _error, model_limit: _limited, ...written } = doc;
        yield* repo.saveDebrief({
          ...written,
          status: "ready",
          markdown: decoded.value.markdown,
          model: result.model,
          written_at_ms: state.now,
        });
        return;
      }
      // The model could not write it; the log itself is kept as the text. A
      // rewrite that no model answered was not the owner's one call and may
      // be asked for again: inference refused it before any provider call, or
      // a limit answered it (the tier's spend cap, the provider's own rate or
      // usage limit).
      const { rewrite: _rewrite, ...kept } = doc;
      const unanswered = result.status === "limited" || refusedBeforeProvider(result);
      // What an earlier call was limited by says nothing of this one.
      const { model_limit: _limit, ...failed } = job.rewrite === true && unanswered ? kept : doc;
      yield* repo.saveDebrief({
        ...failed,
        status: "failed",
        written_at_ms: state.now,
        without_model: "model_failed",
        model_error: (result.status === "ok"
          ? "the output did not match the debrief schema"
          : result.message
        ).slice(0, 400),
        ...(result.status === "limited"
          ? { model_limit: { reason: result.reason, reset_at_ms: result.reset_at_ms } }
          : {}),
      });
    });

  /**
   * Whether `stavka/heavy` may write this debrief, and if not, why. Game-server
   * credentials never authorize model use: without a grant for the epoch there
   * is no model. A final debrief (`mission_ended`, `operator`) may make its one
   * call after the grant's expiry: the grant covered the mission the debrief
   * describes (`PRODUCT.md` section 5.3). A grant the owner revoked is gone,
   * and a spent budget stays spent. An interim debrief needs a live grant.
   */
  const debriefWithoutModel = (state: State, cause: DebriefCause): DebriefWithoutModel | null => {
    const grant = state.meta.grant;
    if (grant === null || grant.mission_epoch !== state.meta.mission_epoch) return "no_grant";
    if (grant.requests_used >= grant.request_budget) return "budget_spent";
    if (INTERIM_DEBRIEF.has(cause) && grant.expires_at_ms <= state.now) return "grant_expired";
    return null;
  };

  const debriefRequest = (
    state: State,
    { source }: MatchOnRecord,
    input: DebriefInput,
  ): DecideRequest => ({
    request_id: nextRequestId(state, "h"),
    tier: "stavka/heavy",
    instructions:
      source.hq_mode === true ? hqDebriefInstructions(source.ends_reported) : DEBRIEF_INSTRUCTIONS,
    input: buildDebriefInput(input) as unknown as DecideRequest["input"],
    output_schema: DEBRIEF_OUTPUT_SCHEMA as unknown as DecideRequest["output_schema"],
    deadline_ms: settings.debriefDeadlineMs,
  });

  /**
   * One debrief per epoch. `mission_ended` and `operator` always write it. A
   * session that only went away (`disconnected`, `timed_out`) gets one if it
   * was granted AI in this epoch and logged a decision, never otherwise; that
   * one is interim, and a later real end of the same epoch replaces it. Of a
   * match that is over without any the owner can still have one written
   * (`rewriteDebrief`).
   */
  const startDebrief = (state: State, cause: DebriefCause) =>
    Effect.gen(function* () {
      const epoch = state.meta.mission_epoch;
      const interim = INTERIM_DEBRIEF.has(cause);
      const existing = yield* repo.loadDebrief(epoch);
      if (existing !== null && (interim || !INTERIM_DEBRIEF.has(existing.cause))) return null;
      if (interim) {
        const granted = state.meta.grant !== null && state.meta.grant.mission_epoch === epoch;
        if (!granted) return null;
        const newest = yield* repo.listDecisions(1);
        if (newest[0]?.mission_epoch !== epoch) return null;
      }
      const match = matchOf(state);
      const input = yield* debriefInput(match);
      const doc: DebriefDoc = {
        mission_epoch: epoch,
        status: "writing",
        // What stays if the model fails: by then the next mission may have begun.
        markdown: ruleDebrief(input),
        model: null,
        started_at_ms: state.now,
        written_at_ms: null,
        cause,
        request_id: null,
      };
      const withoutModel = debriefWithoutModel(state, cause);
      if (withoutModel !== null) {
        yield* repo.saveDebrief({
          ...doc,
          status: "ready",
          written_at_ms: state.now,
          without_model: withoutModel,
        });
        return null;
      }
      const request = debriefRequest(state, match, input);
      const charge = spend(state);
      yield* repo.saveDebrief({ ...doc, request_id: request.request_id });
      const job: DebriefJob = {
        generation: forgets,
        epoch,
        request,
        charge,
      };
      return job;
    });

  // --- ticks ------------------------------------------------------------------

  const applyReceipts = (state: State, tickId: number, receipts: ReadonlyArray<CommandReceipt>) =>
    Effect.gen(function* () {
      const unmatched: Array<UnmatchedReceiptRecord> = [];
      for (const receipt of receipts) {
        const command = yield* repo.findCommand(receipt.command_id);
        // Not a command this session sent in this epoch: unknown, of an earlier
        // epoch, rejected by the planner before it reached the addon, or still
        // queued, never put in a reply. It changes nothing here, so a queued
        // command is still sent, and it is kept for the operator to see.
        if (
          command === null ||
          command.mission_epoch !== state.meta.mission_epoch ||
          command.status === "rejected" ||
          command.status === "queued"
        ) {
          unmatched.push({
            mission_epoch: state.meta.mission_epoch,
            command_id: receipt.command_id,
            status: receipt.status,
            reason: receipt.reason ?? null,
            tick_id: tickId,
            received_at_ms: state.now,
          });
          continue;
        }
        // A selection the owner closed may still have reached the game: what
        // the addon says of it is kept, not applied.
        if (
          command.status === "failed" &&
          command.reason === HQ_GRANT_ENDED &&
          command.command.type === "select_hq_task"
        ) {
          unmatched.push({
            mission_epoch: state.meta.mission_epoch,
            command_id: receipt.command_id,
            status: receipt.status,
            reason: receipt.reason ?? null,
            tick_id: tickId,
            received_at_ms: state.now,
          });
          continue;
        }
        // A terminal receipt is final; `accepted` never overwrites anything later.
        if (
          command.status === "completed" ||
          (command.status === "failed" && !UNANSWERED.has(command.reason))
        ) {
          continue;
        }
        if (receipt.status === "accepted" && command.status === "accepted") continue;
        // Not for an order a newer one replaced: the Commander gave that one too.
        if (receipt.status === "failed" && receipt.reason !== "superseded") recall(state);
        // Under a late answer the Commander's own reason goes, also when the answer gives none.
        const reason = receipt.reason ?? (UNANSWERED.has(command.reason) ? null : undefined);
        if (command.command.type === "spawn_group") {
          // A spawn is answered `accepted (<group>)`, then a bare `accepted`
          // for the squad's first order, then `completed (<group>)`
          // (`StavkaGroups.Refresh`). The group id is the receipt's `reason`;
          // a receipt without one keeps the id an earlier receipt gave, and
          // the addon's own naming stands in when none has given it yet.
          const failed = receipt.status === "failed";
          const earlier = command.status === "accepted" ? command.reason : null;
          const groupId = failed ? null : (receipt.reason ?? earlier ?? `g-${command.command_id}`);
          yield* repo.updateCommand(command.command_id, {
            status: receipt.status,
            reason: failed ? reason : groupId,
            updated_at_ms: state.now,
          });
          // Only a group the snapshot already shows has a memory row to mark;
          // one that appears later is recognised by `reconcileGroups`.
          if (groupId !== null && knownGroup(state, groupId) !== undefined) {
            remember(state, groupId, { spawned: true });
          }
          continue;
        }
        yield* repo.updateCommand(command.command_id, {
          status: receipt.status,
          reason,
          updated_at_ms: state.now,
        });
        if (receipt.status === "completed" && command.command.type === "despawn_group") {
          state.tactical = { ...state.tactical, retired_at_ms: state.now };
        }
        if (receipt.status === "accepted" || command.group_id === null) continue;
        const memory = knownGroup(state, command.group_id);
        if (memory === undefined) continue;
        // Whether the order got there, whichever order of the group it was:
        // the rules keep the group away from an objective it cannot reach.
        const position = state.world.groups.find((row) => row.id === command.group_id)?.position;
        const setbacks = setbacksAfter(
          memory.setbacks,
          {
            type: command.command.type,
            objective_id: command.objective_id,
            status: receipt.status,
            reason: receipt.reason ?? null,
          },
          state.now,
          position,
        );
        const reached = setbacks === undefined ? {} : { setbacks };
        if (receipt.status !== "failed") {
          if (setbacks !== undefined) remember(state, command.group_id, reached);
          continue;
        }
        const lost =
          receipt.reason === "group_not_controllable" || receipt.reason === "control_lost";
        // Only the failure of the order the group was last given frees it for
        // the same order again; an older order's late failure says nothing.
        const last = memory.assignment;
        remember(state, command.group_id, {
          ...(lost ? { uncontrollable: true } : {}),
          // Not for an order that came too late: the game never tried it, so the
          // squad may go at the next look. After a `script_error` it waits as after
          // a refusal, or the same squad would be tried every time and no other.
          ...(command.command.type === "despawn_group" && receipt.reason !== "order_too_old"
            ? { despawn_refused_at_ms: state.now }
            : {}),
          ...(receipt.reason !== "superseded" &&
          last !== null &&
          last.at_ms === command.created_at_ms
            ? { assignment: { ...last, active: false } }
            : {}),
          ...reached,
        });
        const objective = state.world.objectives.find(({ id }) => id === command.objective_id);
        if (
          setbacks !== undefined &&
          objective !== undefined &&
          !coolingDown(memory, objective, state.now, position) &&
          coolingDown({ setbacks }, objective, state.now)
        ) {
          note(
            state,
            `${command.group_id} cannot get to ${objective.id} (${receipt.reason ?? "failed"}); the rules send it elsewhere for ${UNREACHABLE_COOLDOWN_MS / 60_000} min`,
          );
        }
      }
      yield* repo.recordUnmatchedReceipts(unmatched, UNMATCHED_RECEIPT_LIMIT);
    });

  const applyEvents = (state: State, events: ReadonlyArray<GameEvent>) =>
    Effect.gen(function* () {
      let urgent = false;
      for (const event of events) {
        const fresh = yield* repo.recordEvent(state.meta.mission_epoch, event, state.now);
        if (!fresh) continue;
        const known = knownGroup(state, event.group_id) !== undefined;
        switch (event.type) {
          case "group_control_lost":
            if (known) remember(state, event.group_id, { uncontrollable: true });
            break;
          case "group_control_returned":
            // The addon says the squad takes orders again. The row of the
            // same tick normally cleared it already (`reconcilePlayerControl`).
            if (
              known &&
              state.world.groups.some((g) => g.id === event.group_id && g.controllable !== false)
            ) {
              remember(state, event.group_id, { uncontrollable: false, player_held: false });
            }
            break;
          case "casualty":
            if (known) {
              remember(state, event.group_id, {
                casualties_at_ms: [
                  ...memoryOf(state, event.group_id).casualties_at_ms,
                  state.now,
                ].slice(-16),
                sergeant_due: event.id,
              });
            }
            break;
          case "enemy_detected":
            if (known) remember(state, event.group_id, { sergeant_due: event.id });
            break;
          default:
            break;
        }
        if (state.meta.mode === "llm") {
          if (event.type === "group_destroyed") {
            // A hard event: no triage, the general is woken at its minimum
            // spacing even under fire. The squad is already gone from the
            // snapshot this event came with.
            wakeGeneral(state, `event:${event.id}`, true);
            urgent = true;
            continue;
          }
          if (sergeantsHeld(state.meta, state.now)) {
            // No triage while the sergeants are suspended.
            if (routeDirect(state, [event])) urgent = true;
            continue;
          }
          state.tactical = {
            ...state.tactical,
            untriaged: [...state.tactical.untriaged, event].slice(-32),
          };
          if (event.significance === "urgent") urgent = true;
        }
      }
      return urgent;
    });

  /** Queued commands leave here, checked once more against what is true now. */
  const dispatch = (state: State, tickId: number) =>
    Effect.gen(function* () {
      const open = yield* repo.listCommands(state.meta.mission_epoch, ["queued", "sent"]);
      const accepted: Array<CommandRecord> = [];
      const heldUpBefore = state.tactical.held_up ?? {};
      const heldUp: Record<string, number> = {};
      for (const command of yield* repo.listCommands(state.meta.mission_epoch, ["accepted"])) {
        const since = isHeldUp(command, state.world)
          ? (heldUpBefore[command.command_id] ?? state.now)
          : null;
        if (since === null || state.now - since < ATTACK_STALL_MS) {
          if (since !== null) heldUp[command.command_id] = since;
          accepted.push(command);
          continue;
        }
        // An attack under fire that brings no capture: the addon would keep
        // it to its own deadline, so the Commander ends it and decides again.
        yield* repo.updateCommand(command.command_id, {
          status: "failed",
          reason: ATTACK_STALLED,
          updated_at_ms: state.now,
        });
        recall(state);
        const memory = command.group_id === null ? undefined : knownGroup(state, command.group_id);
        if (
          command.group_id !== null &&
          memory?.assignment != null &&
          memory.assignment.at_ms === command.created_at_ms
        ) {
          remember(state, command.group_id, {
            assignment: { ...memory.assignment, active: false },
          });
        }
        const objective = state.world.objectives.find((o) => o.id === command.objective_id);
        if (objective !== undefined) {
          const there = state.world.groups
            .filter((g) => distance(g.position, objective.position) <= STALL_RADIUS_METERS)
            .reduce((sum, g) => sum + g.strength.current, 0);
          state.tactical = {
            ...state.tactical,
            defended: raiseDefenders(state.tactical.defended, objective.id, there, state.now),
          };
        }
        note(
          state,
          `attack by ${command.group_id ?? "?"} on ${command.objective_id ?? "?"} stalled`,
        );
      }
      if (Object.keys(heldUp).length > 0 || state.tactical.held_up !== undefined) {
        state.tactical = { ...state.tactical, held_up: heldUp };
      }
      const inFlight = [...open.filter((command) => command.status === "sent"), ...accepted];
      const context = yield* plannerContext(
        state,
        [...open, ...accepted],
        pendingSpawns(state, inFlight),
      );
      const commands: Array<Command> = [];
      let spawns = 0;
      let leaving = 0;
      for (const command of open) {
        if (command.status === "sent") {
          // A sent order with no receipt is checked against this tick before
          // it is sent again: its group may be gone or lost by now, and then
          // the order is closed, never repeated.
          if (command.command.type === "select_hq_task") {
            // A selection is resent only as it was made: once the game's
            // options moved on, or the grant ended, it is closed instead.
            const params = command.command.params;
            const stale =
              !isHq(state.meta) || state.meta.mode !== "llm" || !grantCovers(state.meta, state.now)
                ? HQ_GRANT_ENDED
                : checkSelection(state.world.hq, params.revision, params.option_id);
            if (
              stale !== null &&
              state.now - (command.sent_at_ms ?? state.now) >= settings.commandResendMs
            ) {
              yield* repo.updateCommand(command.command_id, {
                status: "failed",
                reason: stale,
                updated_at_ms: state.now,
              });
              recall(state);
              continue;
            }
          }
          const problem = command.group_id === null ? null : checkGroup(context, command.group_id);
          if (problem === "unknown_group" || problem === "group_not_controllable") {
            yield* repo.updateCommand(command.command_id, {
              status: "failed",
              reason: problem === "unknown_group" ? GROUP_GONE : GROUP_LOST,
              updated_at_ms: state.now,
            });
            recall(state);
            continue;
          }
          if (state.now - (command.sent_at_ms ?? state.now) < settings.commandResendMs) continue;
          if (command.attempts >= settings.commandMaxAttempts) {
            yield* repo.updateCommand(command.command_id, {
              status: "failed",
              reason: RECEIPT_TIMEOUT,
              updated_at_ms: state.now,
            });
            recall(state);
            continue;
          }
        } else {
          const replacement =
            command.command.type === "despawn_group"
              ? open.find(
                  (next) =>
                    next.status === "queued" &&
                    next.decision_id === command.decision_id &&
                    next.command.type === "spawn_group",
                )
              : undefined;
          const rejection =
            command.command.type === "select_hq_task"
              ? isHq(state.meta)
                ? state.meta.mission_ended ||
                  state.meta.mode !== "llm" ||
                  !grantCovers(state.meta, state.now)
                  ? HQ_GRANT_ENDED
                  : checkSelection(
                      state.world.hq,
                      command.command.params.revision,
                      command.command.params.option_id,
                    )
                : "hq_mode_off"
              : isHq(state.meta)
                ? "hq_mode_legacy_disabled"
                : (checkOrder(context, bodyOf(command.command), spawns, leaving) ??
                  // A squad that makes room goes only while the new one can still come.
                  (replacement === undefined
                    ? null
                    : checkOrder(context, bodyOf(replacement.command), spawns, leaving + 1)));
          if (rejection !== null) {
            yield* repo.updateCommand(command.command_id, {
              status: "rejected",
              reason: rejection,
              updated_at_ms: state.now,
            });
            recall(state);
            const memory =
              command.group_id === null ? undefined : knownGroup(state, command.group_id);
            if (command.group_id !== null && memory?.assignment != null) {
              remember(state, command.group_id, {
                assignment: { ...memory.assignment, active: false },
              });
            }
            continue;
          }
          if (command.command.type === "spawn_group") spawns += 1;
          if (command.command.type === "despawn_group") leaving += 1;
        }
        if (commands.length >= MAX_COMMANDS_PER_REPLY) continue;
        if (isHq(state.meta) && command.command.type !== "select_hq_task") continue;
        commands.push(command.command);
        yield* repo.updateCommand(command.command_id, {
          status: "sent",
          sent_tick_id: tickId,
          sent_at_ms: state.now,
          attempts: command.attempts + 1,
          updated_at_ms: state.now,
        });
      }
      return commands;
    });

  const tick = (body: TickRequest) =>
    Effect.gen(function* () {
      const bodyHash = yield* sha256(canonicalJson(body));
      const now = yield* time.now;
      const stored = yield* repo.loadMeta;
      const mission = body.type === "full" ? body.snapshot.mission : body.changes.mission;
      // A tick for a session this object has never seen: adopt it rather than
      // answer a 4xx the operator could do nothing about, unless a connect
      // could not have started it either (below). After a forget it is
      // the game of the forgotten session, which was only silent and connects
      // no second time: the session is the one it connected as in this epoch.
      const forgotten = stored === null ? yield* repo.loadForgotten : null;
      const asConnected =
        forgotten?.connect.mission_epoch === body.mission_epoch ? forgotten.connect : null;
      // That game uploaded its map once and does not send it again.
      if (asConnected !== null && forgotten?.map !== undefined) {
        yield* repo.saveMap(forgotten.map);
        mapCache = undefined;
      }
      const state: State =
        stored === null
          ? {
              meta: {
                ...newMeta(
                  body,
                  {
                    mission_id: mission.id,
                    map_name: mission.map,
                    doctrine: asConnected?.doctrine ?? "balanced",
                  },
                  now,
                  forgotten,
                ),
                ...(asConnected === null
                  ? {}
                  : {
                      hq_mode: asConnected.hq_mode,
                      hq_squads: asConnected.hq_squads,
                      hq_construction: asConnected.hq_construction,
                    }),
              },
              world: emptyWorld,
              tactical: emptyTactical,
              now,
            }
          : {
              meta: notesOfEpoch(stored),
              world: (yield* repo.loadWorld) ?? emptyWorld,
              tactical: (yield* repo.loadTactical) ?? emptyTactical,
              now,
            };
      // As in `connect`: a session that exists keeps its id, whatever it is.
      const refused =
        epochAhead(body.mission_epoch, now) ?? (stored === null ? unaddressable(body) : null);
      if (refused !== null) return yield* new BadRequest({ message: refused });
      if (body.mission_epoch < state.meta.mission_epoch) {
        return yield* new StaleEpoch({
          message: `tick is from mission epoch ${body.mission_epoch}; the session is at ${state.meta.mission_epoch}`,
        });
      }
      const hq = body.type === "full" ? body.snapshot.hq : body.changes.hq;
      if (body.mission_epoch > state.meta.mission_epoch) {
        // Only a connect turns the native HQ path on: an epoch a tick starts
        // is a squad epoch, and an `hq` tick is refused before it starts one,
        // so the refusal leaves the epoch that is running as it was.
        if (hq !== undefined) {
          return yield* new BadRequest({
            message: "hq is sent only in an epoch whose connect set hq_mode",
          });
        }
        yield* startEpoch(state, body.mission_epoch, {
          hq_mode: false,
          hq_squads: false,
          hq_construction: false,
        });
      }
      const epoch = state.meta.mission_epoch;
      const replay = yield* repo.findTickReply(epoch, body.tick_id);
      if (replay !== null) {
        if (replay.body_hash === bodyHash) {
          // The game that was refused goes on after all.
          if (state.meta.refusal != null) {
            state.meta = { ...state.meta, refusal: null };
            yield* publish(state);
            yield* commit(state);
          }
          return { reply: replay.reply, job: null };
        }
        return yield* new TickReplayed({
          message: `tick ${body.tick_id} was already answered for a different body in epoch ${epoch}`,
        });
      }
      if (state.meta.last_tick_id !== null && body.tick_id < state.meta.last_tick_id) {
        return yield* new TickReplayed({
          message: `tick ${body.tick_id} is older than tick ${state.meta.last_tick_id} and its reply is no longer stored`,
        });
      }

      if (isHq(state.meta) !== (hq !== undefined)) {
        return yield* new BadRequest({
          message: isHq(state.meta)
            ? "this epoch connected with hq_mode: every tick must carry hq"
            : "hq is sent only in an epoch whose connect set hq_mode",
        });
      }
      if (
        hq !== undefined &&
        !hqSquads(state.meta) &&
        [...hq.options, ...(hq.tasks ?? [])].some((item) => item.squads !== undefined)
      ) {
        return yield* new BadRequest({
          message: "hq squads is sent only in an epoch whose connect set hq_squads",
        });
      }
      if (
        hq !== undefined &&
        !hqSquads(state.meta) &&
        (hq.tasks ?? []).some((task) => task.activity !== undefined)
      ) {
        return yield* new BadRequest({
          message: "hq task activity is sent only in an epoch whose connect set hq_squads",
        });
      }
      if (
        hq !== undefined &&
        !hqSquads(state.meta) &&
        (hq.supplies !== undefined || hq.squads !== undefined)
      ) {
        return yield* new BadRequest({
          message: "hq supplies and squads are sent only in an epoch whose connect set hq_squads",
        });
      }
      if (
        hq !== undefined &&
        !hqConstruction(state.meta) &&
        [...hq.options, ...(hq.tasks ?? []), ...(hq.ended_tasks ?? [])].some(
          (item) => item.kind === "establish",
        )
      ) {
        return yield* new BadRequest({
          message: "establish is sent only in an epoch whose connect set hq_construction",
        });
      }
      const previousHq = state.world.hq;
      // Only a tick the Commander will apply is held to the revision rules: a
      // delta it cannot apply is answered with a request for a full snapshot.
      const applies =
        body.type === "full" ||
        (state.meta.baseline && body.since_tick === state.meta.last_tick_id);
      // Revisions only go forward within an epoch: an earlier one coming back
      // (with an option id now naming another site) would revive a selection
      // made against what it named before.
      if (
        applies &&
        hq !== undefined &&
        previousHq !== undefined &&
        hq.revision < previousHq.revision
      ) {
        return yield* new BadRequest({
          message: `hq revision ${hq.revision} is older than revision ${previousHq.revision} of this epoch; revisions only go forward`,
        });
      }
      // The revision names the seat and the options: the same revision with
      // other options would let a selection mean something it did not.
      if (
        applies &&
        hq !== undefined &&
        previousHq !== undefined &&
        hq.revision === previousHq.revision &&
        (hq.seat !== previousHq.seat ||
          canonicalJson(hq.options) !== canonicalJson(previousHq.options))
      ) {
        return yield* new BadRequest({
          message: `hq revision ${hq.revision} was resent with another seat or other options; any change needs a new revision`,
        });
      }

      const before = state.meta.mode;
      const worldBefore = state.world;
      const wasConnected = isConnected(state.meta, now);
      const wasRefused = state.meta.refusal != null;
      const firstTick = state.meta.last_tick_at_ms === null;
      const grantUntold = hqGrantUntold(state.meta);
      let requestFull = false;
      let raised = false;
      if (body.type === "full") {
        state.world = fromSnapshot(body.snapshot);
        state.meta = { ...state.meta, baseline: true };
        raised = yield* reconcileGroups(state);
      } else if (state.meta.baseline && body.since_tick === state.meta.last_tick_id) {
        state.world = applyChanges(state.world, body.changes);
        raised = yield* reconcileGroups(state);
      } else {
        requestFull = true;
        state.meta = { ...state.meta, baseline: false };
      }
      // The world never carries an outcome: the session's own, first one is
      // the only one shown (`summary.outcome`), whatever later ticks say.
      if (state.world.mission?.outcome !== undefined) {
        const { outcome: _outcome, ...mission } = state.world.mission;
        state.world = { ...state.world, mission };
      }
      // Nor does it carry how tasks ended: that is news once, kept apart.
      if (state.world.hq?.ended_tasks !== undefined) {
        const { ended_tasks: _ended, ...seat } = state.world.hq;
        state.world = { ...state.world, hq: seat };
      }
      const lost = requestFull ? [] : rememberGround(state);
      // The most bases the map showed since the model's first plan, for the
      // players' debrief: in any applied tick, not only when the model decided.
      if (!requestFull && state.tactical.seat_story !== undefined) {
        state.tactical = {
          ...state.tactical,
          seat_story: storyAfterTick(state.tactical.seat_story, seatGround(state)),
        };
      }
      // The addon sends an end until a tick is answered, applied or not.
      const { timeline, ended_tasks: kept = [] } = state.tactical;
      const news = newlyEnded(kept, hq, timeline, now);
      const endedTasks = [...kept, ...news].slice(-ENDED_TASKS_KEPT);
      if (news.length > 0) state.tactical = { ...state.tactical, ended_tasks: endedTasks };
      if (!requestFull && !state.meta.mission_ended) {
        state.tactical = {
          ...state.tactical,
          timeline: rememberFacts(timeline, worldBefore, state.world, now, endedTasks),
        };
      } else if (news.length > 0 && timeline !== undefined && !state.meta.mission_ended) {
        state.tactical = {
          ...state.tactical,
          timeline: rememberEnds(timeline, state.world, now, news),
        };
      }
      state.meta = {
        ...state.meta,
        connected: true,
        last_tick_id: body.tick_id,
        last_tick_at_ms: now,
        refusal: null,
      };
      // Ticks are back after a silence: the general looks at the world anew.
      if (!wasConnected) {
        recall(state);
        // Nobody saw what the attacks did meanwhile: their time starts again.
        state.tactical = { ...state.tactical, held_up: {} };
      }

      yield* applyReceipts(state, body.tick_id, body.command_results);
      if (raised) {
        // The new squad has the place of the one retired last, which may have
        // left in this very tick: the next may go.
        const { retired_at_ms: _retired, ...tactical } = state.tactical;
        state.tactical = tactical;
      }
      let urgent = yield* applyEvents(state, body.events);
      if (lost.length > 0) {
        note(state, `held objective lost: ${lost.join(", ")}`);
        recall(state);
        if (state.meta.mode === "llm") {
          // A hard event, like a squad destroyed.
          wakeGeneral(state, `lost:${lost[0]}`, true);
          urgent = true;
        }
      }
      // Only a tick the Commander applied may end the mission: an outcome on
      // a delta it could not apply comes again with the full snapshot asked for.
      // It ends after this tick's receipts and events, so the debrief reads them.
      const reported =
        body.type === "full" ? body.snapshot.mission.outcome : body.changes.mission.outcome;
      const unended = state.meta.outcome == null;
      const endJob =
        requestFull || reported === undefined
          ? null
          : yield* endedByGame(state, reported, `tick ${body.tick_id}`);
      const endedNow = unended && state.meta.outcome != null;
      if (
        hq !== undefined &&
        !requestFull &&
        state.meta.mode === "llm" &&
        previousHq?.revision !== hq.revision
      ) {
        wakeGeneral(state, `hq:revision:${hq.revision}`, false);
      }
      if (
        hq !== undefined &&
        !requestFull &&
        (previousHq?.revision !== hq.revision || grantUntold)
      ) {
        const run = state.meta.hq_changing;
        const goesOn = run !== undefined && now < run.last_at_ms + settings.hqQuietMs;
        state.meta = {
          ...state.meta,
          hq_changing: { since_ms: goesOn ? run.since_ms : now, last_at_ms: now },
        };
      }
      // A base taken leaves the options as they were, so the revision does not
      // say that the task on it is over and the seat has room for another.
      const ended = (previousHq?.tasks ?? []).find(
        (task) => !(hq?.tasks ?? []).some((live) => live.task_id === task.task_id),
      );
      if (ended !== undefined && !requestFull) {
        // Its end is news, also where the options and the tasks left are again
        // what the general answered before the task was there.
        state.meta = { ...state.meta, general_answered: [] };
        if (state.meta.mode === "llm") wakeGeneral(state, `hq:task_ended:${ended.task_id}`, false);
      }
      // Nor does an answer from before a squad became free or payable, or the
      // win timer started or stopped, answer the same options after it.
      if (
        previousHq !== undefined &&
        hq !== undefined &&
        canonicalJson(hqWatched(previousHq)) !== canonicalJson(hqWatched(hq))
      ) {
        state.meta = { ...state.meta, general_answered: [] };
      }
      reviewMode(state, yield* spentBudgetHolds(state));
      // After the mission's end, the game's own or the owner's, nothing more goes to the game.
      const commands =
        requestFull || state.meta.mission_ended ? [] : yield* dispatch(state, body.tick_id);

      // Only a tick that itself says the game is over is told what the seat
      // wanted: nothing of it leaves while a match runs.
      const afterEnd = requestFull || reported === undefined ? {} : toldAfterEnd(state);

      // Contact is a known enemy. A group's `engaged` status only says it holds
      // an attack or sweep order (`StavkaGroups.c`), enemy in sight or not.
      const active = state.world.contacts.length > 0;
      const reply: TickResponse = {
        protocol_version: 1,
        tick_id: body.tick_id,
        tick_rate_hint: active ? settings.tickRateActiveMs : settings.tickRateIdleMs,
        request_full_snapshot: requestFull,
        config_updates: isHq(state.meta)
          ? { report_outcome: true, report_ended_tasks: true, report_hq_facts: true }
          : { report_capturable: true, report_player_control: true },
        commander_status: {
          mode: shownMode(state.meta),
          connected: true,
          decision_pending: state.meta.general_inflight_since_ms !== null,
          active_groups: state.world.groups.length,
          doctrine: state.meta.doctrine,
          ...toldPlayers(state),
          ...afterEnd,
        },
        commands,
      };
      yield* repo.saveTickReply(epoch, body.tick_id, bodyHash, reply);
      yield* repo.pruneTickReplies(epoch, body.tick_id - settings.tickReplyWindow);

      if (urgent && state.meta.mode === "llm") {
        // Triage runs off the tick path, but soon.
        state.meta = { ...state.meta, alarm_at_ms: null };
      }
      const stale =
        state.meta.published_at_ms === null ||
        now - state.meta.published_at_ms >= settings.registryPublishMs;
      // The connect published the epoch without a tick and without groups.
      if (
        stale ||
        firstTick ||
        !wasConnected ||
        wasRefused ||
        state.meta.mode !== before ||
        endedNow
      ) {
        yield* publish(state);
      }
      yield* commit(state);
      return { reply, job: endJob };
    });

  // --- the other game calls ---------------------------------------------------

  const connect = (body: ConnectRequest) =>
    Effect.gen(function* () {
      const now = yield* time.now;
      const existing = yield* load;
      // A session that exists keeps its id, whatever it is.
      const refused =
        epochAhead(body.mission_epoch, now) ?? (existing === null ? unaddressable(body) : null);
      if (refused !== null) return yield* new BadRequest({ message: refused });
      const state: State = existing ?? {
        meta: newMeta(body, body, now, yield* repo.loadForgotten),
        world: emptyWorld,
        tactical: emptyTactical,
        now,
      };
      if (body.mission_epoch < state.meta.mission_epoch) {
        return yield* new StaleEpoch({
          message: `connect is from mission epoch ${body.mission_epoch}; the session is at ${state.meta.mission_epoch}`,
        });
      }
      const fresh = existing === null || body.mission_epoch > state.meta.mission_epoch;
      const hqMode = body.hq_mode === true;
      const squads = body.hq_squads === true;
      const construction = body.hq_construction === true;
      if (!fresh && isHq(state.meta) !== hqMode) {
        return yield* new BadRequest({
          message: `mission epoch ${body.mission_epoch} connected ${isHq(state.meta) ? "with" : "without"} hq_mode; a game process cannot change it`,
        });
      }
      if (!fresh && hqConstruction(state.meta) !== construction) {
        return yield* new BadRequest({
          message: `mission epoch ${body.mission_epoch} connected ${hqConstruction(state.meta) ? "with" : "without"} hq_construction; a game process cannot change it`,
        });
      }
      if (!fresh && hqSquads(state.meta) !== squads) {
        return yield* new BadRequest({
          message: `mission epoch ${body.mission_epoch} connected ${hqSquads(state.meta) ? "with" : "without"} hq_squads; a game process cannot change it`,
        });
      }
      const seat: Seat = {
        hq_mode: hqMode,
        hq_squads: hqMode && squads,
        hq_construction: hqMode && squads && construction,
      };
      if (body.mission_epoch > state.meta.mission_epoch)
        yield* startEpoch(state, body.mission_epoch, seat);
      state.meta = {
        ...state.meta,
        // Set for the whole epoch by its first connect; a later one must match.
        ...(fresh ? seat : {}),
        mission_id: body.mission_id,
        map_name: body.map_name,
        doctrine: body.doctrine,
        connected: true,
        connected_at_ms: now,
        // An ended mission stays ended for its epoch: a connect in the same
        // epoch, as the addon sends after a lost connection, does not revive
        // it (`PRODUCT.md` section 5.4). A new epoch has started afresh above.
        // Whatever the addon had acknowledged, it starts again from a full snapshot.
        baseline: false,
        refusal: null,
      };
      recall(state);
      yield* publish(state);
      yield* commit(state);
      const reply: ConnectResponse = {
        protocol_version: 1,
        accepted: true,
        request_full_snapshot: true,
        tick_rate_hint: settings.tickRateIdleMs,
      };
      return reply;
    });

  const map = (body: MapRequest) =>
    Effect.gen(function* () {
      const meta = yield* repo.loadMeta;
      if (meta !== null && body.mission_epoch < meta.mission_epoch) {
        return yield* new StaleEpoch({
          message: `map is from mission epoch ${body.mission_epoch}; the session is at ${meta.mission_epoch}`,
        });
      }
      const stored = yield* repo.loadMap;
      if (stored?.content_hash !== body.briefing.content_hash) {
        yield* repo.saveMap(body.briefing);
        mapCache = indexMap(body.briefing);
      }
      return ACK;
    });

  const disconnect = (body: DisconnectRequest) =>
    Effect.gen(function* () {
      const state = yield* load;
      // Best effort from the addon; an unknown session has nothing to close.
      if (state === null) return { ack: ACK, job: null };
      if (body.mission_epoch < state.meta.mission_epoch) {
        return yield* new StaleEpoch({
          message: `disconnect is from mission epoch ${body.mission_epoch}; the session is at ${state.meta.mission_epoch}`,
        });
      }
      if (body.mission_epoch > state.meta.mission_epoch) return { ack: ACK, job: null };
      const ended = body.reason === MISSION_ENDED;
      state.meta = {
        ...state.meta,
        connected: false,
        mission_ended: state.meta.mission_ended || ended,
        ...(ended && isHq(state.meta) ? { mode: "rule" as const, degraded: null } : {}),
      };
      note(state, `disconnected: ${body.reason}`);
      // The schema admits an outcome only on a `mission_ended` disconnect.
      if (ended) {
        holdEnd(state);
        adoptOutcome(state, body.outcome, "disconnect");
        yield* closeOrders(state);
      }
      const job = yield* startDebrief(state, ended ? "mission_ended" : "disconnected");
      yield* publish(state);
      yield* commit(state);
      return { ack: ACK, job };
    });

  /** `epoch` is that of the refused call; `null` when it had none that could be read. */
  const keepRefusal = (refusal: Omit<Refusal, "refused_at_ms">, epoch: number | null) =>
    Effect.gen(function* () {
      const state = yield* load;
      if (state === null) return;
      // Nothing says that it was the game that plays now: a straggler, as far as is known.
      const straggler = epoch === null || epoch < state.meta.mission_epoch;
      if (straggler && isConnected(state.meta, state.now)) return;
      state.meta = { ...state.meta, refusal: { ...refusal, refused_at_ms: state.now } };
      yield* publish(state);
      yield* commit(state);
    });

  /**
   * One call of the game. The addon stops its bridge for good on a refusal from
   * here, but of the map, so the owner has to learn of it: it is kept in a transaction of its
   * own, since the refused operation leaves nothing behind, and in the same turn
   * of the lock, so that a call accepted later is not shown as refused.
   */
  const game = <A>(call: GameCall, epoch: number, operation: Effect.Effect<A, EngineError>) =>
    Semaphore.withPermit(lock)(
      stored(operation).pipe(
        Effect.tapError((error) => {
          const status =
            error._tag === "BadRequest"
              ? 400
              : error._tag === "StaleEpoch" || error._tag === "TickReplayed"
                ? 409
                : null;
          return status === null
            ? Effect.void
            : quiet(
                stored(
                  keepRefusal({ call, status, undecoded: false, message: error.message }, epoch),
                ),
              );
        }),
      ),
    );

  // --- operator ---------------------------------------------------------------

  const outcomeOf = (status: CommandRecord["status"]): DecisionEntry["orders"][number]["outcome"] =>
    status === "queued" || status === "sent" ? "queued" : status;

  /** The order behind a receipt row, in the contract's terms. `rejected` never gets here. */
  const orderOf = (command: CommandRecord): ReceiptOrder => {
    // The Commander's own `failed`: no terminal receipt ever came.
    const gaveUp = command.status === "failed" && COMMANDER_CLOSED.has(command.reason ?? "");
    const state: ReceiptOrder["state"] =
      command.status === "sent"
        ? command.attempts > 1
          ? "resent"
          : "sent"
        : command.status === "failed"
          ? gaveUp
            ? "expired"
            : "failed"
          : command.status === "rejected"
            ? "queued"
            : command.status;
    return {
      command: command.command,
      intent: command.intent,
      group_id: asText(command.group_id),
      objective_id: asText(command.objective_id),
      state,
      attempts: command.attempts,
      queued_at_ms: command.created_at_ms,
      sent_at_ms: command.sent_at_ms,
      answer:
        state === "accepted" || state === "completed" || state === "failed"
          ? { status: state, reason: asText(command.reason) }
          : null,
    };
  };

  const receiptOf = (command: CommandRecord): ReceiptEntry => ({
    command_id: command.command_id,
    status:
      command.status === "queued" || command.status === "sent"
        ? "pending"
        : (command.status as ReceiptEntry["status"]),
    reason: asText(command.reason),
    type: command.command.type,
    decision_id: command.decision_id,
    sent_tick_id: command.sent_tick_id,
    updated_at_ms: command.updated_at_ms,
    order: orderOf(command),
  });

  const entryOf = (
    decision: DecisionRecord,
    byId: ReadonlyMap<string, CommandRecord>,
  ): DecisionEntry => ({
    id: decision.id,
    actor: decision.actor,
    group_id: asText(decision.group_id),
    trigger: asText(decision.trigger) ?? "unknown",
    status: decision.status,
    intent: decision.intent,
    orders: decision.orders.map((order, index) => {
      const command = order.command_id === null ? undefined : byId.get(order.command_id);
      return {
        command_id: order.command_id ?? `${decision.id}-r${index + 1}`,
        type: asText(order.type) ?? "unknown",
        group_id: asText(order.group_id),
        intent: order.intent,
        outcome: command === undefined ? "rejected" : outcomeOf(command.status),
        reason: asText(command === undefined ? order.rejection : command.reason),
      };
    }),
    model: asText(decision.model),
    inference_status: asText(decision.inference_status),
    started_at_ms: decision.started_at_ms,
    latency_ms: decision.latency_ms,
    input_tokens: decision.input_tokens,
    output_tokens: decision.output_tokens,
  });

  const decisionPage = (limit: number, actor?: Actor, before?: number) =>
    repo.listDecisions(limit + 1, actor, before).pipe(Effect.map((rows) => pageOf(rows, limit)));

  const commandPage = (limit: number, before?: Pick<CommandRecord, "updated_at_ms" | "seq">) =>
    repo.listRecentCommands(limit + 1, before).pipe(Effect.map((rows) => pageOf(rows, limit)));

  const entriesOf = (decisions: ReadonlyArray<DecisionRecord>) =>
    repo.listCommandsOfDecisions(decisions.map((item) => item.id)).pipe(
      Effect.map((commands) => {
        const byId = new Map(commands.map((command) => [command.command_id, command]));
        return decisions.map((decision) => entryOf(decision, byId));
      }),
    );

  const listDecisions = ({ actor, before, limit = LIST_PAGE_LIMIT }: DecisionPageRequest) =>
    Effect.gen(function* () {
      const state = yield* requireState;
      const { rows, last } = yield* decisionPage(limit, actor, cursorNumbers(before)?.[1]);
      const page: DecisionPage = {
        mission_epoch: state.meta.mission_epoch,
        decisions: yield* entriesOf(rows),
        next: last === null ? null : last.id,
      };
      return page;
    });

  const listCommands = ({ before, limit = LIST_PAGE_LIMIT }: CommandPageRequest) =>
    Effect.gen(function* () {
      const state = yield* requireState;
      const from = cursorNumbers(before);
      const { rows, last } = yield* commandPage(
        limit,
        from === undefined ? undefined : { updated_at_ms: from[0], seq: from[1] },
      );
      const page: CommandPage = {
        mission_epoch: state.meta.mission_epoch,
        receipts: rows.map(receiptOf),
        next: last === null ? null : commandCursor(last),
      };
      return page;
    });

  const getSession = Effect.gen(function* () {
    const state = yield* requireState;
    const byActor = {
      general: yield* decisionPage(DETAIL_DECISIONS.general, "general"),
      rule: yield* decisionPage(DETAIL_DECISIONS.rule, "rule"),
      sergeant: yield* decisionPage(DETAIL_DECISIONS.sergeant, "sergeant"),
    };
    const decisions = ACTORS.flatMap((actor) => byActor[actor].rows).sort(newestDecisionFirst);
    const recent = yield* commandPage(DETAIL_RECEIPTS);
    const unmatched = yield* repo.listUnmatchedReceipts(UNMATCHED_RECEIPT_LIMIT);
    const detail: SessionDetail = {
      summary: summaryOf(state),
      mission: state.world.mission,
      resources: state.world.resources,
      groups: state.world.groups,
      objectives: state.world.objectives,
      contacts: state.world.contacts,
      decisions: yield* entriesOf(decisions),
      receipts: recent.rows.map(receiptOf),
      older: {
        decisions: {
          general: byActor.general.last?.id ?? null,
          rule: byActor.rule.last?.id ?? null,
          sergeant: byActor.sergeant.last?.id ?? null,
        },
        receipts: recent.last === null ? null : commandCursor(recent.last),
      },
      unmatched_receipts: unmatched.map((receipt): UnmatchedReceipt => ({
        command_id: receipt.command_id,
        status: receipt.status,
        reason: asText(receipt.reason),
        mission_epoch: receipt.mission_epoch,
        tick_id: receipt.tick_id,
        received_at_ms: receipt.received_at_ms,
      })),
      notes: [...shownNotes(state.meta.notes)].reverse(),
      ...(isHq(state.meta) && state.world.hq !== undefined ? { hq: state.world.hq } : {}),
    };
    return detail;
  });

  const getDecision = (decisionId: string) =>
    Effect.gen(function* () {
      yield* requireState;
      const record = yield* repo.findDecision(decisionId);
      if (record === null) {
        return yield* new DecisionNotFound({
          message: `no decision ${decisionId} in this session's log`,
        });
      }
      const commands = yield* repo.listCommandsOfDecisions([record.id]);
      const byId = new Map(commands.map((command) => [command.command_id, command]));
      const entry = entryOf(record, byId);
      const detail: DecisionDetail = {
        entry,
        mission_epoch: record.mission_epoch,
        request_id: record.request_id,
        note: record.note,
        input: loggedJson(record.input),
        raw_output: record.raw_output == null ? null : loggedJson(record.raw_output),
        orders: record.orders.map((order, index): DecisionOrderDetail => {
          const command = order.command_id === null ? undefined : byId.get(order.command_id);
          const refused = command === undefined || order.rejection !== null;
          const dropped = !refused && command.status === "rejected";
          return {
            // Same order, same index: `entryOf` maps `record.orders` one to one.
            ...entry.orders[index]!,
            verdict: refused ? "rejected" : dropped ? "dropped" : "accepted",
            verdict_reason: refused
              ? asText(order.rejection)
              : dropped
                ? asText(command.reason)
                : null,
            params: loggedJson(order.params),
            command: refused || dropped ? null : receiptOf(command),
          };
        }),
      };
      return detail;
    });

  const grantAi = (request: GrantRequest) =>
    Effect.gen(function* () {
      const state = yield* requireState;
      if (request.mission_epoch !== state.meta.mission_epoch) {
        return yield* new StaleEpoch({
          message: `the grant names mission epoch ${request.mission_epoch}; the session is at ${state.meta.mission_epoch}`,
        });
      }
      if (request.expires_at_ms <= state.now) {
        return yield* new BadRequest({ message: "the grant has already expired" });
      }
      // Squads act on the model's choices only when the owner said so knowingly:
      // a grant that does not acknowledge them, from a page or CLI that did not
      // show them, is refused, and so is one acknowledging squads the epoch
      // does not run.
      if (hqSquads(state.meta) !== (request.hq_squads === true)) {
        return yield* new BadRequest({
          message: hqSquads(state.meta)
            ? "this epoch's native tasks are carried out by the game's AI squads; the grant must acknowledge it (hq_squads: true)"
            : "this epoch runs no squads on the native seat's tasks; the grant must not carry hq_squads",
        });
      }
      // Establish and logistics spend the game's resources on the model's
      // choice: a separate acknowledgement, as for squads.
      if (hqConstruction(state.meta) !== (request.hq_construction === true)) {
        return yield* new BadRequest({
          message: hqConstruction(state.meta)
            ? "this epoch's seat may create Establish tasks that AI squads build with the game's supplies; the grant must acknowledge it (hq_construction: true)"
            : "this epoch has no Establish tasks; the grant must not carry hq_construction",
        });
      }
      yield* voidSelections(state);
      beginTerm(state);
      const later = request.later_missions === true;
      state.meta = {
        ...state.meta,
        grant: {
          ...request,
          granted_at_ms: state.now,
          requests_used: 0,
          ...(later
            ? {
                missions: [
                  { mission_epoch: request.mission_epoch, since_ms: state.now, requests_used: 0 },
                ],
              }
            : {}),
        },
        // The grant is the owner's decision to let the models command; an ended
        // native seat keeps it only for the debrief and for later missions.
        mode: seatReleased(state.meta) ? "rule" : "llm",
        degraded: null,
        sergeants_suspended: null,
        general_failures: 0,
        sergeant_failures: 0,
        alarm_at_ms: null,
      };
      recall(state);
      note(
        state,
        seatReleased(state.meta)
          ? `granted by ${request.granted_by} for ${request.request_budget} request(s); the mission has ended, so the grant ${
              later ? "covers the missions that start later" : "only pays for the debrief"
            }`
          : `llm mode: granted by ${request.granted_by} for ${request.request_budget} request(s)${
              hqSquads(state.meta) ? ", squads on the seat's tasks acknowledged" : ""
            }${later ? ", for this mission and the ones that start later" : ""}`,
      );
      yield* publish(state);
      yield* commit(state);
      return summaryOf(state);
    });

  const endGrant = (state: State) =>
    Effect.gen(function* () {
      yield* voidSelections(state);
      state.meta = {
        ...state.meta,
        grant: null,
        mode: "rule",
        degraded: null,
        sergeants_suspended: null,
        general_early: null,
        alarm_at_ms: null,
      };
    });

  const revokeAi = Effect.gen(function* () {
    const state = yield* requireState;
    const had = state.meta.grant !== null;
    yield* endGrant(state);
    if (had) note(state, "rule mode: the grant was revoked");
    yield* publish(state);
    yield* commit(state);
    return summaryOf(state);
  });

  const stopAi = Effect.gen(function* () {
    const state = yield* requireState;
    const { grant, mission_ended } = state.meta;
    if (grant === null || !grantCanPay(grant, mission_ended, state.now)) return null;
    yield* endGrant(state);
    note(
      state,
      `rule mode: all AI was stopped; the grant had used ${grant.requests_used} of ${grant.request_budget} request(s)`,
    );
    // An expired grant could still pay for a debrief, so it ends too. The owner
    // saw no AI at work under it: it is not in the answer, and a session of
    // days ago does not go to the top of the list for it.
    const live = grant.expires_at_ms > state.now;
    if (live) yield* publish(state);
    yield* commit(state);
    const stopped: StoppedSession = { summary: summaryOf(state), grant };
    return live ? stopped : null;
  });

  const setMode = (mode: "rule" | "llm") =>
    Effect.gen(function* () {
      const state = yield* requireState;
      if (mode === "llm" && seatReleased(state.meta)) {
        return yield* new BadRequest({
          message: "the mission has ended: the native commander seat went back to the game",
        });
      }
      if (mode === "llm" && !grantLive(state.meta, state.now)) {
        return yield* new GrantRequired({
          message: "llm mode needs a live grant for this session, epoch and faction",
        });
      }
      // The missions a grant goes on to start as the owner last chose. Also with
      // the budget spent: an open call may still get its charge back (`settle`).
      const later =
        state.meta.grant?.later_missions === true &&
        state.meta.grant.ended === undefined &&
        state.meta.grant.expires_at_ms > state.now;
      const chosenBefore = state.meta.grant?.rules === true ? "rule" : "llm";
      if (later && state.meta.grant !== null) {
        const { rules: _, ...grant } = state.meta.grant;
        state.meta = {
          ...state.meta,
          grant: mode === "rule" ? { ...grant, rules: true } : grant,
        };
      }
      if (
        (later && chosenBefore !== mode) ||
        state.meta.mode !== mode ||
        state.meta.degraded !== null ||
        state.meta.sergeants_suspended != null
      ) {
        yield* voidSelections(state);
        if (mode === "llm") beginTerm(state);
        state.meta = {
          ...state.meta,
          mode,
          degraded: null,
          sergeants_suspended: null,
          general_failures: 0,
          sergeant_failures: 0,
          general_early: null,
          alarm_at_ms: null,
        };
        recall(state);
        note(
          state,
          `${mode} mode: set by the operator${
            later ? ", also for the missions that start later" : ""
          }`,
        );
      }
      yield* publish(state);
      yield* commit(state);
      return summaryOf(state);
    });

  /** What is on record of the match of one epoch: the running one as it is now, or a kept one. */
  const findMatch = (state: State, epoch: number) =>
    epoch === state.meta.mission_epoch ? Effect.succeed(matchOf(state)) : repo.findMatch(epoch);

  /**
   * An interim debrief of a match that is over and went on after that text
   * was started: it is not of the whole match, whoever wrote it.
   */
  const outlived = ({ meta }: State, doc: DebriefDoc, match: KeptMatch): boolean =>
    INTERIM_DEBRIEF.has(doc.cause) &&
    doc.mission_epoch !== meta.mission_epoch &&
    (match.last_tick_at_ms ?? 0) > doc.started_at_ms;

  /**
   * Why the owner cannot have a model write this debrief: only once, of a
   * match that is over and still on record, and only where no model's words
   * are, or where they are an interim text the match outlived (`outlived`).
   */
  const notRewritable = (
    state: State,
    doc: DebriefDoc | null,
    match: KeptMatch | null,
  ): string | null => {
    const { meta } = state;
    if (match === null) return "no match of this mission epoch is on record";
    if (doc === null && match.mission_epoch === meta.mission_epoch) {
      return "this mission epoch has no debrief yet";
    }
    if (doc?.status === "writing") return "the debrief is being written";
    if (doc !== null && doc.model !== null && !outlived(state, doc, match)) {
      return "the debrief was written by a model";
    }
    if (doc?.mission_epoch === meta.mission_epoch && INTERIM_DEBRIEF.has(doc.cause)) {
      return "the debrief is interim; ending the mission writes the final one";
    }
    if (doc?.rewrite !== undefined) return "the debrief was already rewritten once";
    return match.source === undefined ? "what a model would write it from was not kept" : null;
  };

  /** A debrief as the owner reads it. `match`: the match it is of. */
  const debriefOf = (state: State, doc: DebriefDoc | null, match: KeptMatch | null): Debrief =>
    doc === null
      ? {
          status: "unavailable",
          markdown: null,
          model: null,
          written_at_ms: null,
          ...(notRewritable(state, doc, match) === null ? { rewritable: true } : {}),
        }
      : {
          status: doc.status,
          // One written before the log left the address out still holds it.
          markdown: doc.markdown === null ? null : withoutAddress(doc.markdown),
          model: asText(doc.model),
          written_at_ms: doc.written_at_ms,
          ...(doc.cause === undefined ? {} : { cause: doc.cause }),
          ...(doc.without_model === undefined || doc.status === "writing"
            ? {}
            : { without_model: doc.without_model }),
          ...(doc.model_error === undefined || doc.status === "writing"
            ? {}
            : { model_error: doc.model_error }),
          ...(doc.model_limit === undefined || doc.status === "writing"
            ? {}
            : { model_limit: doc.model_limit }),
          rewritable: notRewritable(state, doc, match) === null,
          mission_epoch: doc.mission_epoch,
        };

  /** The debrief of this epoch, or until it has one that of the last mission that got one. */
  const getDebrief = Effect.gen(function* () {
    const state = yield* requireState;
    const epoch = state.meta.mission_epoch;
    const doc = yield* repo.loadLastDebrief;
    const of = doc?.mission_epoch ?? epoch;
    const debrief = debriefOf(state, doc, yield* findMatch(state, of));
    return of === epoch ? debrief : { ...debrief, earlier_mission_epoch: of };
  });

  const listMatches = ({ before, limit = LIST_PAGE_LIMIT }: MatchPageRequest) =>
    Effect.gen(function* () {
      const state = yield* requireState;
      const { mission_epoch, map_name, last_tick_at_ms, outcome } = summaryOf(state);
      const running: ReadonlyArray<Match> =
        state.meta.mission_ended && (before === undefined || mission_epoch < before)
          ? [
              {
                mission_epoch,
                map_name,
                last_tick_at_ms,
                ...(outcome === undefined ? {} : { outcome }),
              },
            ]
          : [];
      const kept = yield* repo.listMatches(limit + 1, before);
      const { rows, last } = pageOf([...running, ...kept], limit);
      const page: MatchPage = { mission_epoch, matches: rows, next: last?.mission_epoch ?? null };
      return page;
    });

  const getMatch = (epoch: number) =>
    Effect.gen(function* () {
      const state = yield* requireState;
      const match = yield* findMatch(state, epoch);
      if (match === null) {
        return yield* new MatchNotFound({
          message: `no match of mission epoch ${epoch} in this session's log`,
        });
      }
      const { mission_epoch, map_name, last_tick_at_ms, outcome, timeline } = match;
      const detail: MatchDetail = {
        mission_epoch,
        map_name,
        last_tick_at_ms,
        ...(outcome === undefined ? {} : { outcome }),
        notes: [...shownNotes(match.notes)].reverse(),
        ...(timeline === undefined
          ? {}
          : { timeline: { facts: shownNotes(timeline.facts), left_out: timeline.left_out } }),
        debrief: debriefOf(state, yield* repo.loadDebrief(epoch), match),
      };
      return detail;
    });

  /**
   * The owner's explicit authorization of one `stavka/heavy` call, outside any
   * grant and charged to none, for the debrief of the match it names. The text
   * without a model stays readable while the model writes, and comes back if it
   * fails; a match that had none gets one here.
   */
  const rewriteDebrief = (request: RewriteDebriefRequest) =>
    Effect.gen(function* () {
      const state = yield* requireState;
      const { mission_epoch: epoch } = request;
      const running = state.meta.mission_epoch;
      if (epoch > running) {
        return yield* new StaleEpoch({
          message: `the request names mission epoch ${epoch}; the session is at ${running}`,
        });
      }
      const doc = yield* repo.loadDebrief(epoch);
      const match = yield* findMatch(state, epoch);
      const why = notRewritable(state, doc, match);
      if (why !== null || match?.source === undefined) {
        return yield* new BadRequest({ message: `nothing to rewrite: ${why}` });
      }
      const onRecord = { ...match, source: match.source };
      const input = yield* debriefInput(onRecord);
      const job: DebriefJob = {
        generation: forgets,
        epoch,
        request: debriefRequest(state, onRecord, input),
        charge: null,
        rewrite: true,
      };
      const writing: DebriefDoc = {
        ...(doc ?? { mission_epoch: epoch, written_at_ms: null }),
        // A model's words are only in an interim text the match outlived, and
        // the log of the whole match takes their place below.
        model: null,
        status: "writing",
        // An interim text ends where the game went away; the match may have gone on.
        markdown:
          doc === null || INTERIM_DEBRIEF.has(doc.cause) ? ruleDebrief(input) : doc.markdown,
        started_at_ms: state.now,
        request_id: job.request.request_id,
        rewrite: { requested_by: request.requested_by, at_ms: state.now },
      };
      yield* repo.saveDebrief(writing);
      note(
        state,
        `debrief${epoch === running ? "" : ` of mission epoch ${epoch}`}: ${request.requested_by} authorized one stavka/heavy call to ${doc === null ? "write" : "rewrite"} it`,
      );
      yield* publish(state);
      yield* commit(state);
      return { debrief: debriefOf(state, writing, match), job };
    });

  const endMission = (request: EndMissionRequest) =>
    Effect.gen(function* () {
      const state = yield* requireState;
      const epoch = state.meta.mission_epoch;
      if (request.mission_epoch !== epoch) {
        return yield* new StaleEpoch({
          message: `the request names mission epoch ${request.mission_epoch}; the session is at ${epoch}`,
        });
      }
      if (!state.meta.mission_ended) {
        yield* closeOrders(state);
        state.meta = {
          ...state.meta,
          mission_ended: true,
          ...(isHq(state.meta) ? { mode: "rule" as const, degraded: null } : {}),
          general_early: null,
          alarm_at_ms: null,
        };
        state.tactical = { ...state.tactical, untriaged: [] };
        holdEnd(state);
        note(
          state,
          `mission ended by ${request.ended_by}: nothing more is decided in epoch ${epoch}`,
        );
      }
      const job = yield* startDebrief(state, "operator");
      yield* publish(state);
      yield* commit(state);
      return { summary: summaryOf(state), job };
    });

  const forget = Effect.gen(function* () {
    const state = yield* requireState;
    if (isConnected(state.meta, state.now)) {
      return yield* new SessionConnected({
        message:
          "the game of this session is connected; a session is forgotten once its game has stopped or has sent no tick for a minute",
      });
    }
    const terrain = yield* repo.loadMap;
    yield* repo.forget({
      next_command: state.meta.next_command,
      next_request: state.meta.next_request,
      connect: {
        mission_epoch: state.meta.mission_epoch,
        doctrine: state.meta.doctrine,
        hq_mode: isHq(state.meta),
        hq_squads: hqSquads(state.meta),
        hq_construction: hqConstruction(state.meta),
      },
      ...(terrain === null ? {} : { map: terrain }),
    });
    // A model call still out is dropped when it answers.
    forgets += 1;
    mapCache = undefined;
    const forgotten: ForgottenSession = {
      session_id: state.meta.session_id,
      faction: state.meta.faction,
    };
    return forgotten;
  });

  // --- the alarm --------------------------------------------------------------

  const housekeeping = Effect.gen(function* () {
    const state = yield* load;
    if (state === null) return null;
    const { now } = state;
    const before = state.meta.mode;
    state.meta = { ...state.meta, alarm_at_ms: null };
    let changed = false;
    let debriefJob: DebriefJob | null = null;
    if (state.meta.connected && !isConnected(state.meta, now)) {
      state.meta = { ...state.meta, connected: false };
      note(state, "ticks stopped arriving");
      changed = true;
      if (!state.meta.mission_ended) debriefJob = yield* startDebrief(state, "timed_out");
    }
    reviewMode(state, yield* spentBudgetHolds(state));
    const inflight = state.meta.general_inflight_since_ms;
    if (inflight !== null && now - inflight > settings.generalDeadlineMs + 30_000) {
      // The object was evicted or the call never came back.
      const lost =
        state.meta.general_inflight_id === null
          ? null
          : yield* repo.findDecision(state.meta.general_inflight_id);
      if (lost !== null && lost.status === "pending") {
        yield* repo.saveDecision({
          ...lost,
          status: "failed",
          inference_status: "timeout",
          note: "no result came back from inference",
        });
      }
      state.meta = {
        ...state.meta,
        general_inflight_since_ms: null,
        general_inflight_id: null,
        general_last_at_ms: now,
      };
      onModelFailure(state, "general", {
        status: "timeout",
        request_id: "lost",
        message: "no result came back from inference",
      });
    }
    for (const writing of yield* repo.listWritingDebriefs) {
      if (now - writing.started_at_ms <= settings.debriefDeadlineMs + 60_000) continue;
      // A debrief that has the owner's rewrite and is being written is that
      // rewrite (`notRewritable`). Its call was lost with the object, in a
      // deployment or a move, and answered nobody: it may be asked for again.
      const { model_limit: _limit, rewrite: _rewrite, ...debrief } = writing;
      yield* repo.saveDebrief({
        ...debrief,
        status: "failed",
        written_at_ms: now,
        without_model: "model_failed",
        model_error: "no result came back from inference",
      });
    }
    const live = isConnected(state.meta, now) && !state.meta.mission_ended;
    if (
      live &&
      state.meta.mode !== "llm" &&
      (state.meta.rule_last_at_ms === null ||
        now - state.meta.rule_last_at_ms >= settings.ruleIntervalMs)
    ) {
      yield* runRules(state, SCHEDULED_TRIGGER);
    }
    const sergeants = yield* startSergeants(state);
    if (changed || state.meta.mode !== before) yield* publish(state);
    yield* commit(state);
    sergeantsAsked = sergeants !== null;
    return { sergeants, debrief: debriefJob };
  });

  /**
   * Whether a request that waited for its turn in a round still leaves: only
   * while its answer would be acted on (`finishSergeants`), under the grant it
   * was charged to. The owner may have ended that since the round began (a
   * revoke, "Stop all AI", rule mode, a forget). A call that is open ends; no
   * new one starts.
   */
  const stillAsked = (job: SergeantJob, charge: Charge) =>
    Effect.gen(function* () {
      const meta = job.generation === forgets && job.term === terms ? yield* repo.loadMeta : null;
      if (meta === null || meta.mission_epoch !== job.epoch) return false;
      if (meta.mode !== "llm" || meta.mission_ended) return false;
      const grant = meta.grant;
      return (
        grant !== null && grant.granted_at_ms === charge && grant.expires_at_ms > (yield* time.now)
      );
    });

  const callSergeants = (job: SergeantJob) =>
    Effect.forEach(
      job.batches,
      (batch, index) =>
        Effect.gen(function* () {
          // The first ones leave with the round's own transaction just behind them.
          if (index >= SERGEANTS_AT_ONCE && !(yield* locked(stillAsked(job, batch.charge)))) {
            return null;
          }
          const startedAt = yield* time.now;
          const result = yield* inference.classify(batch.request);
          return { result, startedAt };
        }),
      { concurrency: SERGEANTS_AT_ONCE },
    );

  const generalStep = Effect.gen(function* () {
    const state = yield* load;
    if (state === null) return null;
    const job = yield* startGeneral(state);
    yield* commit(state);
    return job;
  });

  /** A storage failure off the request path has nowhere to go but the log. */
  const quiet = <A>(effect: Effect.Effect<A, StorageError>): Effect.Effect<void> =>
    effect.pipe(
      Effect.asVoid,
      Effect.catch((error) => Effect.logError("commander background work failed", error)),
    );

  /** The heavy tier can take two minutes; nothing waits for it. */
  const writeDebrief = (job: DebriefJob | null) =>
    job === null
      ? Effect.void
      : background.run(
          quiet(
            inference
              .decide(job.request)
              .pipe(Effect.flatMap((result) => locked(finishDebrief(job, result)))),
          ),
        );

  const onAlarm = Effect.gen(function* () {
    const kept = yield* locked(housekeeping);
    const sergeants = kept?.sergeants ?? null;
    yield* writeDebrief(kept?.debrief ?? null);
    if (sergeants !== null) {
      yield* callSergeants(sergeants).pipe(
        Effect.flatMap((results) => locked(finishSergeants(sergeants, results))),
        Effect.ensuring(
          Effect.sync(() => {
            sergeantsAsked = false;
          }),
        ),
      );
    }
    const job = yield* locked(generalStep);
    if (job !== null) {
      // The general can take a minute; nothing waits for it.
      yield* background.run(
        quiet(
          inference
            .decide(job.request)
            .pipe(Effect.flatMap((result) => locked(finishGeneral(job, result)))),
        ),
      );
    }
  });

  /**
   * A call to the general is awaited in memory, so one that was open when the
   * object was evicted (a deployment, a move to another machine) answers
   * nobody. The object that starts next closes its decision. `housekeeping`
   * closes only the call in flight, and only while the mission goes on: one of
   * a mission that ended or restarted would stay pending for good.
   */
  const closeLostCalls = Effect.gen(function* () {
    const meta = yield* repo.loadMeta;
    if (meta === null) return;
    for (const decision of yield* repo.listDecisions(LOST_CALLS_READ, "general")) {
      if (decision.status !== "pending") continue;
      yield* repo.saveDecision({
        ...decision,
        status: "failed",
        inference_status: "timeout",
        note: "no result came back from inference: the Commander was restarted meanwhile",
      });
    }
    if (meta.general_inflight_since_ms === null) return;
    yield* repo.saveMeta({
      ...meta,
      general_inflight_since_ms: null,
      general_inflight_id: null,
    });
  });
  yield* quiet(locked(closeLostCalls));

  const shape: SessionEngineShape = {
    connect: (body) => game("connect", body.mission_epoch, connect(body)),
    map: (body) => game("map", body.mission_epoch, map(body)),
    tick: (body) =>
      Effect.gen(function* () {
        const { reply, job } = yield* game("tick", body.mission_epoch, tick(body));
        yield* writeDebrief(job);
        return reply;
      }),
    disconnect: (body) =>
      Effect.gen(function* () {
        const { ack, job } = yield* game("disconnect", body.mission_epoch, disconnect(body));
        yield* writeDebrief(job);
        return ack;
      }),
    undecoded: ({ call, mission_epoch }) =>
      locked(
        keepRefusal(
          { call, status: 400, undecoded: true, message: undecodedMessage(call) },
          mission_epoch ?? null,
        ),
      ).pipe(Effect.as(ACK)),
    getSession: locked(getSession),
    grantAi: (request) => locked(grantAi(request)),
    revokeAi: locked(revokeAi),
    stopAi: locked(stopAi),
    setMode: (mode) => locked(setMode(mode)),
    getDebrief: locked(getDebrief),
    listMatches: (page) => locked(listMatches(page)),
    getMatch: (epoch) => locked(getMatch(epoch)),
    listDecisions: (page) => locked(listDecisions(page)),
    listCommands: (page) => locked(listCommands(page)),
    getDecision: (decisionId) => locked(getDecision(decisionId)),
    endMission: (request) =>
      Effect.gen(function* () {
        const { summary, job } = yield* locked(endMission(request));
        yield* writeDebrief(job);
        return summary;
      }),
    rewriteDebrief: (request) =>
      Effect.gen(function* () {
        const { debrief, job } = yield* locked(rewriteDebrief(request));
        yield* writeDebrief(job);
        return debrief;
      }),
    forget: locked(forget),
    alarm: onAlarm,
  };
  return shape;
});

export const SessionEngineLive = Layer.effect(SessionEngine, makeSessionEngine);
