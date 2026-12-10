import {
  CommanderMode,
  Doctrine,
  GroupState,
  KnownEnemy,
  MissionState,
  ObjectiveState,
  Resources,
} from "@stavka/protocol";
import { Schema } from "effect";

const Text = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128), Schema.isTrimmed());
const Finite = Schema.Number.check(Schema.isFinite());
const Natural = Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const PositiveInteger = Natural.check(Schema.isGreaterThan(0));
const NonNegative = Finite.check(Schema.isGreaterThanOrEqualTo(0));
const EpochMs = Natural;

/** A Commander Durable Object is addressed by session and faction. */
export const SessionParams = { session_id: Text, faction: Text };

/**
 * The owner's bounded authorization for model use: this session, this faction,
 * this mission epoch, a request budget and an expiry. `granted_by` is the
 * Access identity the app verified; the Commander trusts the app for it.
 */
export const GrantRequest = Schema.Struct({
  mission_epoch: Natural,
  request_budget: PositiveInteger,
  expires_at_ms: EpochMs,
  granted_by: Text,
});
export type GrantRequest = typeof GrantRequest.Type;

export const AiGrant = Schema.Struct({
  ...GrantRequest.fields,
  granted_at_ms: EpochMs,
  requests_used: Natural,
});
export type AiGrant = typeof AiGrant.Type;

/** An operator chooses `rule` or `llm`; only the Commander enters `degraded`. */
export const ModeRequest = Schema.Struct({ mode: Schema.Literals(["rule", "llm"]) });
export type ModeRequest = typeof ModeRequest.Type;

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
});
export type SessionSummary = typeof SessionSummary.Type;

export const SessionList = Schema.Struct({ sessions: Schema.Array(SessionSummary) });
export type SessionList = typeof SessionList.Type;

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

export const ReceiptEntry = Schema.Struct({
  command_id: Text,
  /** `pending` until the addon reports; then the addon's own status. */
  status: Schema.Literals(["pending", "accepted", "completed", "failed"]),
  reason: Schema.NullOr(Text),
  type: Text,
  decision_id: Schema.NullOr(Text),
  sent_tick_id: Schema.NullOr(Natural),
  updated_at_ms: EpochMs,
});
export type ReceiptEntry = typeof ReceiptEntry.Type;

/** The war room. Lists are newest first and bounded by the Commander. */
export const SessionDetail = Schema.Struct({
  summary: SessionSummary,
  mission: Schema.NullOr(MissionState),
  resources: Schema.NullOr(Resources),
  groups: Schema.Array(GroupState),
  objectives: Schema.Array(ObjectiveState),
  /** Fog of war: only what this faction's groups perceive. */
  contacts: Schema.Array(KnownEnemy),
  decisions: Schema.Array(DecisionEntry),
  receipts: Schema.Array(ReceiptEntry),
});
export type SessionDetail = typeof SessionDetail.Type;

export const Debrief = Schema.Struct({
  /** `unavailable` until the mission ends; `failed` when `stavka/heavy` could not write it. */
  status: Schema.Literals(["unavailable", "writing", "ready", "failed"]),
  markdown: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Text),
  written_at_ms: Schema.NullOr(EpochMs),
});
export type Debrief = typeof Debrief.Type;
