import {
  Command,
  CommanderMode,
  Doctrine,
  GroupState,
  HqState,
  isTrimmedByTheGame,
  KnownEnemy,
  MissionOutcome,
  MissionState,
  ObjectiveState,
  ReceiptStatus,
  Resources,
} from "@stavka/protocol";
import { Schema } from "effect";

/** It carries the game's own names back, so it takes every text the protocol does. */
const Text = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128), isTrimmedByTheGame);
const Finite = Schema.Number.check(Schema.isFinite());
const Natural = Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const PositiveInteger = Natural.check(Schema.isGreaterThan(0));
const NonNegative = Finite.check(Schema.isGreaterThanOrEqualTo(0));
const EpochMs = Natural;

/** A Commander Durable Object is addressed by session and faction. */
export const SessionParams = { session_id: Text, faction: Text };

/**
 * The owner's bounded authorization for model use: this session, this faction,
 * this mission epoch or also the later ones, a request budget and an expiry.
 * `granted_by` is the Access identity the app verified; the Commander trusts
 * the app for it.
 */
export const GrantRequest = Schema.Struct({
  mission_epoch: Natural,
  request_budget: PositiveInteger,
  expires_at_ms: EpochMs,
  granted_by: Text,
  /**
   * The grant also covers the missions that start after this one, with the same
   * expiry and one request budget over all of them. Absent, it ends with this
   * mission epoch.
   */
  later_missions: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The owner acknowledges that the game's AI squads carry out the native
   * tasks the model creates. Required, and only allowed, on a session whose
   * epoch connected with `hq_squads`.
   */
  hq_squads: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The owner acknowledges that the seat may create Establish tasks, built
   * and supplied by AI members with the game's resources. Required, and only
   * allowed, on a session whose epoch connected with `hq_construction`.
   */
  hq_construction: Schema.optionalKey(Schema.Literal(true)),
});
export type GrantRequest = typeof GrantRequest.Type;

/** How many missions a grant lists; the oldest leave the list first. */
export const GRANT_MISSION_LIMIT = 50;

/** One mission a grant for later missions covered, or covers now. */
export const GrantMission = Schema.Struct({
  mission_epoch: Natural,
  /** When the grant began to cover it: when it was given, or when the mission started. */
  since_ms: EpochMs,
  /** The requests charged for this mission, its debrief's included. */
  requests_used: Natural,
});
export type GrantMission = typeof GrantMission.Type;

/**
 * Why a grant for later missions did not go on to the next one: its time or its
 * budget had run out when that mission started, or the mission plays another
 * kind of session (squads or the native seat), or squads or construction the
 * grant does not acknowledge.
 */
export const GrantEnded = Schema.Literals(["expired", "spent", "other_kind"]);
export type GrantEnded = typeof GrantEnded.Type;

/**
 * The grant as it stands. `mission_epoch` is the mission it covers now: a
 * grant with `later_missions` moves on with every mission that starts while it
 * has time and budget. `requests_used` counts over all of them.
 */
export const AiGrant = Schema.Struct({
  ...GrantRequest.fields,
  granted_at_ms: EpochMs,
  requests_used: Natural,
  /** Only with `later_missions`: the missions covered so far, oldest first, at most `GRANT_MISSION_LIMIT`. */
  missions: Schema.optionalKey(Schema.Array(GrantMission)),
  /** The owner switched to the rules under this grant: later missions start with them, until a switch back to `llm`. */
  rules: Schema.optionalKey(Schema.Literal(true)),
  /** Set once a mission started that the grant does not cover: `mission_epoch` is the last one it did. */
  ended: Schema.optionalKey(GrantEnded),
});
export type AiGrant = typeof AiGrant.Type;

/**
 * The owner ends the mission for this session and faction: the Commander
 * decides nothing more in this `mission_epoch` and writes the debrief. Like a
 * grant it names the epoch, so a click on a stale page cannot end a mission
 * that has since restarted. `ended_by` is the Access identity the app verified.
 */
export const EndMissionRequest = Schema.Struct({ mission_epoch: Natural, ended_by: Text });
export type EndMissionRequest = typeof EndMissionRequest.Type;

/**
 * The owner has the model write a debrief that was written without one. It is
 * the owner's authorization of exactly one `stavka/heavy` call, outside any
 * grant, and works once per debrief. `requested_by` is the Access identity the
 * app verified.
 */
export const RewriteDebriefRequest = Schema.Struct({ mission_epoch: Natural, requested_by: Text });
export type RewriteDebriefRequest = typeof RewriteDebriefRequest.Type;

/** The session the owner had the Commander forget: nothing of it is stored any more. */
export const ForgottenSession = Schema.Struct({ session_id: Text, faction: Text });
export type ForgottenSession = typeof ForgottenSession.Type;

/** An operator chooses `rule` or `llm`; only the Commander enters `degraded`. */
export const ModeRequest = Schema.Struct({ mode: Schema.Literals(["rule", "llm"]) });
export type ModeRequest = typeof ModeRequest.Type;

/**
 * Why a model path is paused and when it is tried again. `until_ms` in the
 * past means the pause is over and the next model call decides: a success
 * clears it, a failure renews it for twice as long.
 */
export const ModelPause = Schema.Struct({
  /** The inference status or failure run that caused it, in the Commander's words. */
  reason: Schema.String,
  since_ms: EpochMs,
  /** When the path is tried again. */
  until_ms: EpochMs,
  /** True when inference answered `unauthenticated`: a key was rejected and the operator has to act. */
  flagged: Schema.Boolean,
});
export type ModelPause = typeof ModelPause.Type;

/** How many notes a session keeps. */
export const SESSION_NOTE_LIMIT = 50;

/** One line of the session's own log: a mode change, a grant, a disconnect. */
export const SessionNote = Schema.Struct({ at_ms: EpochMs, text: Schema.String });
export type SessionNote = typeof SessionNote.Type;

/** The four calls of protocol v1. */
export const GameCall = Schema.Literals(["connect", "map", "tick", "disconnect"]);
export type GameCall = typeof GameCall.Type;

/**
 * A game call that was refused. The addon stops its bridge on it for good, but
 * for a tick that is `undecoded`: that one it builds again; and for the map: it
 * goes on without one. `message` is the
 * Commander's own; nothing of the refused body is in it but the numbers the
 * Commander compared.
 */
export const Refusal = Schema.Struct({
  call: GameCall,
  status: Schema.Literals([400, 409]),
  /** The app could not decode it, so the Commander never had it (`UndecodedCall`). */
  undecoded: Schema.Boolean,
  message: Schema.String,
  refused_at_ms: EpochMs,
});
export type Refusal = typeof Refusal.Type;

/** A call that names a session but is not a message of protocol v1: the app could not decode it. */
export const UndecodedCall = Schema.Struct({
  ...SessionParams,
  /** Absent when the body has none that can be read. */
  mission_epoch: Schema.optionalKey(Natural),
  call: GameCall,
});
export type UndecodedCall = typeof UndecodedCall.Type;

export const SessionSummary = Schema.Struct({
  session_id: Text,
  faction: Text,
  mission_id: Text,
  mission_epoch: Natural,
  map_name: Text,
  doctrine: Doctrine,
  mode: CommanderMode,
  /** False after a disconnect or when ticks stopped arriving. */
  connected: Schema.Boolean,
  mission_ended: Schema.Boolean,
  last_tick_id: Schema.NullOr(Natural),
  last_tick_at_ms: Schema.NullOr(EpochMs),
  group_count: Natural,
  grant: Schema.NullOr(AiGrant),
  /**
   * Why the mode is `degraded`, or was until the retry now under way: the
   * general's tier was limited, unauthenticated or failing. `null` when the
   * general's path is healthy. Optional, like every key added after the first
   * release of this contract, so that an app built against it still reads a
   * Commander from before the key.
   */
  degraded: Schema.optionalKey(Schema.NullOr(ModelPause)),
  /**
   * Set while the sergeants are suspended: the `stavka/sergeant` tier was
   * limited, unauthenticated or failing. The session stays in `llm` and the
   * general keeps deciding. `null` when sergeants run. Optional as above.
   */
  sergeants_suspended: Schema.optionalKey(Schema.NullOr(ModelPause)),
  /**
   * `true` while the epoch plays the game's native commander seat
   * (`hq_mode`): the model only creates the native HQ tasks the game lists,
   * never a squad command. Absent otherwise.
   */
  hq_mode: Schema.optionalKey(Schema.Literal(true)),
  /**
   * `true` while the native seat's tasks are carried out by the game's own AI
   * squads (`hq_squads`, only with `hq_mode`): a grant then also lets those
   * squads act on what the model chooses, and needs the owner's explicit
   * acknowledgement (`AiGrantRequest.hq_squads`). Absent otherwise.
   */
  hq_squads: Schema.optionalKey(Schema.Literal(true)),
  /**
   * `true` while the seat may also create Establish tasks (`hq_construction`):
   * a grant needs its own acknowledgement (`GrantRequest.hq_construction`).
   */
  hq_construction: Schema.optionalKey(Schema.Literal(true)),
  /**
   * How the game itself ended the epoch, as the addon first reported it from
   * the engine's own end data, with when the Commander learnt it. Absent
   * until the game reports an end, from an addon that cannot, and from a
   * Commander that predates the key. Never inferred.
   */
  outcome: Schema.optionalKey(Schema.Struct({ ...MissionOutcome.fields, reported_at_ms: EpochMs })),
  /** The last refusal of a game call. Absent once a connect or a tick is accepted again. */
  refusal: Schema.optionalKey(Refusal),
});
export type SessionSummary = typeof SessionSummary.Type;

/** One match of a session, one mission epoch, in the list of those that are over. */
export const Match = Schema.Struct({
  mission_epoch: Natural,
  /** `null` for a match of which an older Commander kept only the debrief. */
  map_name: Schema.NullOr(Text),
  last_tick_at_ms: Schema.NullOr(EpochMs),
  /** As in `SessionSummary`: absent when the game reported no end. */
  outcome: SessionSummary.fields.outcome,
});
export type Match = typeof Match.Type;

export const SessionList = Schema.Struct({ sessions: Schema.Array(SessionSummary) });
export type SessionList = typeof SessionList.Type;

/** A session whose live grant "Stop all AI" ended. */
export const StoppedSession = Schema.Struct({
  /** The session after it: without a grant, in `rule`. */
  summary: SessionSummary,
  /**
   * The grant as it ended. `requests_used` counts a request still on its way
   * to a model, and one of a sergeants' round that the stop kept from leaving.
   */
  grant: AiGrant,
});
export type StoppedSession = typeof StoppedSession.Type;

/** A session that did not answer, or refused: its grant may still be live. */
export const UnstoppedSession = Schema.Struct({
  session_id: Text,
  faction: Text,
  /** The grant as the list of sessions last had it; `null` when the list shows none. */
  grant: Schema.NullOr(AiGrant),
  message: Schema.String,
});
export type UnstoppedSession = typeof UnstoppedSession.Type;

/** What "Stop all AI" did. Every session is asked on its own: one that fails keeps no other from stopping. */
export const StoppedAi = Schema.Struct({
  stopped: Schema.Array(StoppedSession),
  not_stopped: Schema.Array(UnstoppedSession),
});
export type StoppedAi = typeof StoppedAi.Type;

/** What happened to one order after the planner saw it. */
export const OrderOutcome = Schema.Literals([
  "rejected",
  "queued",
  "accepted",
  "completed",
  "failed",
]);
export type OrderOutcome = typeof OrderOutcome.Type;

export const DecisionOrder = Schema.Struct({
  command_id: Text,
  /** One of the eight protocol command types. */
  type: Text,
  group_id: Schema.NullOr(Text),
  /** The one-line stated intent of this order. */
  intent: Schema.String,
  outcome: OrderOutcome,
  /** Planner rejection reason or the addon's receipt reason. */
  reason: Schema.NullOr(Text),
});
export type DecisionOrder = typeof DecisionOrder.Type;

export const DecisionEntry = Schema.Struct({
  id: Text,
  actor: Schema.Literals(["general", "sergeant", "rule"]),
  /** The group a sergeant decided for; `null` for the general and the rules. */
  group_id: Schema.NullOr(Text),
  /** Why it ran: `alarm`, `heartbeat`, or the event id that triggered it. */
  trigger: Text,
  status: Schema.Literals(["pending", "applied", "discarded", "failed"]),
  /** The decision's overall stated intent. */
  intent: Schema.String,
  orders: Schema.Array(DecisionOrder),
  /** Exact model used; `null` for the rule commander. */
  model: Schema.NullOr(Text),
  /** The inference status, when a model was called. */
  inference_status: Schema.NullOr(Text),
  started_at_ms: EpochMs,
  latency_ms: Schema.NullOr(NonNegative),
  input_tokens: Schema.NullOr(Natural),
  output_tokens: Schema.NullOr(Natural),
});
export type DecisionEntry = typeof DecisionEntry.Type;

/**
 * Where a command stands, as the Commander tracks it. `queued`: checked by the
 * planner and waiting for a tick reply. `sent`: in a reply, no receipt yet.
 * `resent`: sent again because no receipt came within the resend interval.
 * `accepted`, `completed`, `failed`: the addon's own receipt. `expired`: the
 * Commander closed it without a terminal receipt, either after the last resend
 * (`receipt_timeout`), because the mission ended before any answer
 * (`mission_ended`), because a new mission epoch began (`epoch_ended`), or
 * because the owner changed who may decide before a native task's selection
 * was answered (`hq_grant_ended`). A receipt that comes after the first two
 * replaces them.
 */
export const CommandState = Schema.Literals([
  "queued",
  "sent",
  "resent",
  "accepted",
  "completed",
  "failed",
  "expired",
]);
export type CommandState = typeof CommandState.Type;

/** What the addon reported for a command, exactly as its receipt said it. */
export const ReceiptAnswer = Schema.Struct({
  status: ReceiptStatus,
  /** A failure reason, or the new group id on a `spawn_group` receipt. */
  reason: Schema.NullOr(Text),
});
export type ReceiptAnswer = typeof ReceiptAnswer.Type;

/** What was ordered and why, and how far it got. */
export const ReceiptOrder = Schema.Struct({
  /** The protocol command as it goes to the addon. */
  command: Command,
  /** The one-line stated intent of the order. */
  intent: Schema.String,
  group_id: Schema.NullOr(Text),
  objective_id: Schema.NullOr(Text),
  state: CommandState,
  /** How many tick replies have carried it. */
  attempts: Natural,
  queued_at_ms: EpochMs,
  /** When it was last put in a reply; `null` while `queued`. */
  sent_at_ms: Schema.NullOr(EpochMs),
  /** `null` until the addon reports, and for `expired`. */
  answer: Schema.NullOr(ReceiptAnswer),
});
export type ReceiptOrder = typeof ReceiptOrder.Type;

export const ReceiptEntry = Schema.Struct({
  command_id: Text,
  /** `pending` until the addon reports; then the addon's own status. */
  status: Schema.Literals(["pending", "accepted", "completed", "failed"]),
  reason: Schema.NullOr(Text),
  type: Text,
  decision_id: Schema.NullOr(Text),
  sent_tick_id: Schema.NullOr(Natural),
  updated_at_ms: EpochMs,
  /**
   * Always sent by a Commander that knows the field. Optional so that an app
   * built against this contract still reads a Commander from before it.
   */
  order: Schema.optionalKey(ReceiptOrder),
});
export type ReceiptEntry = typeof ReceiptEntry.Type;

/** One decision is named by session, faction and its id in the log. */
export const DecisionParams = { ...SessionParams, decision_id: Text };

/** The most characters of JSON text one logged value is sent with. */
export const DECISION_JSON_LIMIT = 200_000;

/**
 * A logged value as indented JSON text. Text, not a JSON value, so that the
 * Commander bounds its size: `truncated` says the log holds more than `json`.
 */
export const LoggedJson = Schema.Struct({
  json: Schema.String.check(Schema.isMaxLength(DECISION_JSON_LIMIT)),
  truncated: Schema.Boolean,
});
export type LoggedJson = typeof LoggedJson.Type;

/**
 * What the planner did with one order. `accepted`: it was queued. `rejected`:
 * refused when the decision was made, never queued. `dropped`: queued, then
 * refused or replaced before it could be sent (the group died, a newer order
 * superseded it, the mission ended).
 */
export const PlannerVerdict = Schema.Literals(["accepted", "rejected", "dropped"]);
export type PlannerVerdict = typeof PlannerVerdict.Type;

export const DecisionOrderDetail = Schema.Struct({
  ...DecisionOrder.fields,
  verdict: PlannerVerdict,
  /** Why the planner rejected or dropped it; `null` when `accepted`. */
  verdict_reason: Schema.NullOr(Text),
  /** The parameters the decider proposed, as the planner saw them. */
  params: LoggedJson,
  /**
   * The command the order became and the receipt it got. `null` when the
   * planner rejected or dropped it: no command reached the addon.
   */
  command: Schema.NullOr(ReceiptEntry),
});
export type DecisionOrderDetail = typeof DecisionOrderDetail.Type;

/**
 * One decision end to end, from the log of `PRODUCT.md` section 5.4: the facts
 * the decider was given, what the model answered before any validation, and
 * each order with the planner's verdict, the command it became and its receipt.
 */
export const DecisionDetail = Schema.Struct({
  /** The same entry `SessionDetail.decisions` lists. */
  entry: DecisionEntry,
  mission_epoch: Natural,
  /** The inference request, to find the call in the inference log. */
  request_id: Schema.NullOr(Schema.String),
  /** Why the decision was discarded or failed, in words. */
  note: Schema.NullOr(Schema.String),
  input: LoggedJson,
  /** `null` when no model answered: the rule commander, a pending or a failed call. */
  raw_output: Schema.NullOr(LoggedJson),
  orders: Schema.Array(DecisionOrderDetail),
});
export type DecisionDetail = typeof DecisionDetail.Type;

/**
 * How many unmatched receipts the Commander keeps per session and faction:
 * twice the 64 commands one tick reply may carry, so a full reply's worth of
 * foreign commands keeps both its `accepted` and its terminal receipt.
 */
export const UNMATCHED_RECEIPT_LIMIT = 128;

/**
 * A receipt the addon sent for a command id this session did not send in the
 * epoch the receipt came in. The Commander acts on none of them; they are kept
 * so the operator can see that something else is commanding the faction.
 */
export const UnmatchedReceipt = Schema.Struct({
  command_id: Text,
  /** The addon's status and `reason`, as sent. */
  status: ReceiptStatus,
  reason: Schema.NullOr(Text),
  mission_epoch: Natural,
  /** The tick that first carried it. */
  tick_id: Natural,
  received_at_ms: EpochMs,
});
export type UnmatchedReceipt = typeof UnmatchedReceipt.Type;

/**
 * How many decisions `SessionDetail.decisions` holds at most, per decider. The
 * limits are separate so that the sergeants, who log one entry per group per
 * question, cannot push the general's decisions out of the list.
 */
export const DECISION_LIST_LIMITS = { general: 200, rule: 100, sergeant: 100 } as const;

/** The most entries one page of `listDecisions` or `listCommands` holds, and how many it holds when not told. */
export const LIST_PAGE_LIMIT = 100;

/**
 * Where a page of decisions begins: only decisions made before this one. It
 * is a decision's own id, so any decision shown can be paged from.
 */
export const DecisionCursor = Schema.String.check(Schema.isPattern(/^d\d{1,15}-\d{1,15}$/));

/**
 * Where a page of commands begins. The Commander makes it; to a caller it
 * means only "after the last command of the page before".
 */
export const CommandCursor = Schema.String.check(Schema.isPattern(/^\d{1,15}-\d{1,15}$/));

const PageLimit = Schema.optionalKey(
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: LIST_PAGE_LIMIT }),
  ),
);

export const DecisionListQuery = {
  /** Only this decider's decisions. */
  actor: Schema.optionalKey(DecisionEntry.fields.actor),
  before: Schema.optionalKey(DecisionCursor),
  limit: PageLimit,
};

export const CommandListQuery = { before: Schema.optionalKey(CommandCursor), limit: PageLimit };

/** One page of a session's decisions, newest first, over every epoch the session has kept. */
export const DecisionPage = Schema.Struct({
  /** The session's epoch now: entries of an earlier one are told apart by their id. */
  mission_epoch: Natural,
  decisions: Schema.Array(DecisionEntry),
  /** The `before` of the next page, or `null` when nothing older is kept. */
  next: Schema.NullOr(DecisionCursor),
});
export type DecisionPage = typeof DecisionPage.Type;

/** One page of a session's commands, the last changed first, over every epoch. */
export const CommandPage = Schema.Struct({
  mission_epoch: Natural,
  receipts: Schema.Array(ReceiptEntry),
  next: Schema.NullOr(CommandCursor),
});
export type CommandPage = typeof CommandPage.Type;

/** The war room. Lists are newest first and bounded by the Commander. */
export const SessionDetail = Schema.Struct({
  summary: SessionSummary,
  mission: Schema.NullOr(MissionState),
  resources: Schema.NullOr(Resources),
  groups: Schema.Array(GroupState),
  objectives: Schema.Array(ObjectiveState),
  /** Fog of war: only what this faction's groups perceive. */
  contacts: Schema.Array(KnownEnemy),
  /** Newest first: the newest of each decider up to `DECISION_LIST_LIMITS`. */
  decisions: Schema.Array(DecisionEntry),
  receipts: Schema.Array(ReceiptEntry),
  /**
   * What the bounds left out of `decisions`, per decider, and of `receipts`:
   * the `before` that reads on where the list ends, or `null` when the list
   * holds everything. Optional for the same reason as `ReceiptEntry.order`.
   */
  older: Schema.optionalKey(
    Schema.Struct({
      decisions: Schema.Struct({
        general: Schema.NullOr(DecisionCursor),
        rule: Schema.NullOr(DecisionCursor),
        sergeant: Schema.NullOr(DecisionCursor),
      }),
      receipts: Schema.NullOr(CommandCursor),
    }),
  ),
  /**
   * Newest first, at most `UNMATCHED_RECEIPT_LIMIT`. Optional for the same
   * reason as `ReceiptEntry.order`.
   */
  unmatched_receipts: Schema.optionalKey(
    Schema.Array(UnmatchedReceipt).check(Schema.isMaxLength(UNMATCHED_RECEIPT_LIMIT)),
  ),
  /**
   * The session's own log, newest first, at most `SESSION_NOTE_LIMIT`: mode
   * changes with their cause, grants, disconnects. Of the current epoch only.
   * Optional as above.
   */
  notes: Schema.optionalKey(
    Schema.Array(SessionNote).check(Schema.isMaxLength(SESSION_NOTE_LIMIT)),
  ),
  /**
   * The native commander seat as the game last reported it: who holds it, the
   * options it allows now and Stavka's live tasks. Only in an `hq_mode` epoch
   * once a tick has carried it.
   */
  hq: Schema.optionalKey(HqState),
});
export type SessionDetail = typeof SessionDetail.Type;

/**
 * What made the Commander write a debrief. `mission_ended`: the addon said so
 * on disconnect. `operator`: the owner ended the mission. `disconnected` and
 * `timed_out`: a granted session that had made decisions went away without
 * saying the mission was over; that debrief is interim, and a later
 * `mission_ended` or `operator` end of the same epoch writes the final one.
 */
export const DebriefCause = Schema.Literals([
  "mission_ended",
  "operator",
  "disconnected",
  "timed_out",
]);
export type DebriefCause = typeof DebriefCause.Type;

/**
 * Why a debrief has no model's text. `no_grant`: the mission epoch has no AI
 * grant (none was given, or the owner revoked it). `budget_spent`: the grant's
 * request budget was used up. `grant_expired`: an interim debrief was due
 * after the grant's expiry (a final one may still use the model). `model_failed`:
 * `stavka/heavy` did not write one, or was refused; `model_error` says why.
 */
export const DebriefWithoutModel = Schema.Literals([
  "no_grant",
  "budget_spent",
  "grant_expired",
  "model_failed",
]);
export type DebriefWithoutModel = typeof DebriefWithoutModel.Type;

/**
 * The limit inference answered a debrief's call with. `spend_cap`: the daily
 * spend cap of `stavka/heavy`, where no model is asked at all. `reset_at_ms`:
 * when inference expects the limit to lift; `null` when it gave no time.
 */
export const DebriefModelLimit = Schema.Struct({
  reason: Schema.Literals(["rate_limit", "usage", "spend_cap"]),
  reset_at_ms: Schema.NullOr(EpochMs),
});
export type DebriefModelLimit = typeof DebriefModelLimit.Type;

export const Debrief = Schema.Struct({
  /** `unavailable` until a debrief is started; `failed` when `stavka/heavy` could not write it. */
  status: Schema.Literals(["unavailable", "writing", "ready", "failed"]),
  markdown: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Text),
  written_at_ms: Schema.NullOr(EpochMs),
  /**
   * Absent while `unavailable`, from a Commander that predates the key, and for
   * a match without a debrief that the owner had one written for afterwards.
   */
  cause: Schema.optionalKey(DebriefCause),
  /** Why the text was written from the decision log without a model, when one could have been asked. */
  without_model: Schema.optionalKey(DebriefWithoutModel),
  /** With `model_failed`: what inference answered. Absent from a Commander that predates the key. */
  model_error: Schema.optionalKey(Schema.String),
  /**
   * With `model_failed`, when what inference answered was a limit and no
   * failure. At `spend_cap` a rewrite is refused the same way until a higher
   * cap is saved or the limit lifts, and does not use up the owner's one.
   * Absent from a Commander that predates the key.
   */
  model_limit: Schema.optionalKey(DebriefModelLimit),
  /**
   * True when `rewriteDebrief` would be accepted: the match is over, no model
   * wrote its debrief and the owner has not asked for it yet. Also true of a
   * match that is `unavailable`, which nothing ended before the next one began.
   */
  rewritable: Schema.optionalKey(Schema.Boolean),
  /** The mission epoch the debrief is of, as `rewriteDebrief` takes it. Absent while `unavailable`. */
  mission_epoch: Schema.optionalKey(Natural),
  /**
   * The mission epoch the debrief is of, when that is not the session's current
   * one: the current mission has no debrief yet, and this is the last one there is.
   */
  earlier_mission_epoch: Schema.optionalKey(Natural),
});
export type Debrief = typeof Debrief.Type;

/** A mission epoch in a path or a query. */
const EpochParam = Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

/** `before`: only the matches with a lower mission epoch. */
export const MatchListQuery = { before: Schema.optionalKey(EpochParam), limit: PageLimit };

/**
 * One page of the matches of a session that are over, newest first: those
 * before the current mission epoch, and the current one once it has ended.
 */
export const MatchPage = Schema.Struct({
  /** The session's epoch now. */
  mission_epoch: Natural,
  matches: Schema.Array(Match),
  /** The `before` of the next page, or `null` when nothing older is kept. */
  next: Schema.NullOr(Natural),
});
export type MatchPage = typeof MatchPage.Type;

export const MatchParams = { ...SessionParams, mission_epoch: EpochParam };

/** Everything a session keeps of one match beside its log of decisions and commands. */
export const MatchDetail = Schema.Struct({
  ...Match.fields,
  /** The session's log of that match, newest first. */
  notes: Schema.Array(SessionNote).check(Schema.isMaxLength(SESSION_NOTE_LIMIT)),
  /**
   * What the game reported of it, oldest first: bases that changed hands,
   * squads lost, native tasks. Absent for a match played under a Commander
   * that did not keep it, and for one with no snapshot.
   */
  timeline: Schema.optionalKey(
    Schema.Struct({
      facts: Schema.Array(SessionNote),
      /** How many older facts are not in the list. */
      left_out: Natural,
    }),
  ),
  /** Its debrief. `earlier_mission_epoch` is absent: it is of this match. */
  debrief: Debrief,
});
export type MatchDetail = typeof MatchDetail.Type;
