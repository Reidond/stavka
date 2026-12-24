import {
  AiGrant,
  DebriefCause,
  DebriefModelLimit,
  DebriefWithoutModel,
  Match,
  Refusal,
} from "@stavka/commander-api";
import {
  type Command,
  CommanderMode,
  type CommandType,
  Doctrine,
  GameEvent,
  GroupState,
  HqEndedTask,
  HqState,
  KnownEnemy,
  MapBriefing,
  MissionOutcome,
  MissionState,
  ObjectiveState,
  PlayersLine,
  type ReceiptStatus,
  Resources,
} from "@stavka/protocol";
import { Schema } from "effect";

/**
 * Whether a grant can still have a model called: until it expires, and after
 * that while the mission goes on whose debrief it pays for (`PRODUCT.md`
 * section 5.3). One that ended before the running mission never can.
 */
export const grantCanPay = (grant: AiGrant, missionEnded: boolean, now: number): boolean =>
  grant.ended === undefined && (grant.expires_at_ms > now || !missionEnded);

const Nat = Schema.Number;
const NullableNumber = Schema.NullOr(Schema.Number);

/** What bounds a group's sergeant, set by the general. */
export const SergeantAction = Schema.Literals([
  "press",
  "hold",
  "fall_back",
  "flank",
  "call_support",
]);
export type SergeantAction = typeof SergeantAction.Type;

export const StandingOrder = Schema.Struct({
  allowed: Schema.Array(SergeantAction),
  /** The objective the group is tied to, if any. */
  anchor_objective_id: Schema.NullOr(Schema.String),
  /** How far from the anchor (or its own position) the sergeant may send it. */
  leash_m: Schema.Number,
  /** `general` once the general has spoken; `default` before that. */
  source: Schema.Literals(["default", "general"]),
});
export type StandingOrder = typeof StandingOrder.Type;

/** Without a word from the general a sergeant may not flank or leave 400 m. */
export const DEFAULT_STANDING_ORDER: StandingOrder = {
  allowed: ["press", "hold", "fall_back", "call_support"],
  anchor_objective_id: null,
  leash_m: 400,
  source: "default",
};

export const Assignment = Schema.Struct({
  command_type: Schema.String,
  objective_id: Schema.NullOr(Schema.String),
  position: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number]),
  at_ms: Nat,
  /** Cleared when the addon reports the order failed, so it can be reissued. */
  active: Schema.Boolean,
});
export type Assignment = typeof Assignment.Type;

/**
 * What the rule commander remembers of a group's orders to one objective that
 * did not get it there (`brain/setbacks.ts`).
 */
export const Setback = Schema.Struct({
  objective_id: Schema.String,
  /** Orders to it in a row that the addon ended `order_timeout`. */
  timeouts: Nat,
  /** The rule commander sends the group there again from this time on; `null`: it may now. */
  until_ms: NullableNumber,
  /** Where the group stood when the wait began. Optional: one stored before the key existed has none. */
  from: Schema.optionalKey(Schema.Tuple([Schema.Number, Schema.Number, Schema.Number])),
});
export type Setback = typeof Setback.Type;

/** What the Commander remembers about one group beyond its snapshot row. */
export const GroupMemory = Schema.Struct({
  /** Lost to a player or reported `group_not_controllable`. */
  uncontrollable: Schema.Boolean,
  /**
   * The addon says a player has the squad now (`controllable: false` on its
   * row). Cleared, with `uncontrollable`, when the addon stops saying so.
   * Optional: a session stored before the key existed has none.
   */
  player_held: Schema.optionalKey(Schema.Boolean),
  /** Spawned by this Commander, so it may be despawned. */
  spawned: Schema.Boolean,
  standing: StandingOrder,
  assignment: Schema.NullOr(Assignment),
  /**
   * Objectives the group's orders did not reach lately, at most
   * `SETBACK_LIMIT`, the newest last (`brain/setbacks.ts`). Optional: a
   * session stored before the key existed has none, and the key is written
   * only once an order of the group has failed so.
   */
  setbacks: Schema.optionalKey(Schema.Array(Setback)),
  sergeant_last_at_ms: NullableNumber,
  /** Why the sergeant is due before its heartbeat; an event id. */
  sergeant_due: Schema.NullOr(Schema.String),
  sergeant_last_action: Schema.NullOr(SergeantAction),
  sergeant_last_action_at_ms: NullableNumber,
  /** Times of recent casualties, newest last, at most 16. */
  casualties_at_ms: Schema.Array(Nat),
  /**
   * The place the group has stayed at, and since when (`brain/standstill.ts`).
   * Optional: a session stored before the key existed has none.
   */
  stood: Schema.optionalKey(
    Schema.Struct({
      position: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number]),
      since_ms: Nat,
    }),
  ),
  /** When the game last refused to remove the group, or failed at it (`RETIRE_AGAIN_MS`). */
  despawn_refused_at_ms: Schema.optionalKey(Nat),
});
export type GroupMemory = typeof GroupMemory.Type;

export const newGroupMemory = (): GroupMemory => ({
  uncontrollable: false,
  spawned: false,
  standing: DEFAULT_STANDING_ORDER,
  assignment: null,
  sergeant_last_at_ms: null,
  sergeant_due: null,
  sergeant_last_action: null,
  sergeant_last_action_at_ms: null,
  casualties_at_ms: [],
});

export const Note = Schema.Struct({ at_ms: Nat, text: Schema.String });

export const World = Schema.Struct({
  mission: Schema.NullOr(MissionState),
  resources: Schema.NullOr(Resources),
  groups: Schema.Array(GroupState),
  objectives: Schema.Array(ObjectiveState),
  contacts: Schema.Array(KnownEnemy),
  /** The latest `hq` of an `hq_mode` epoch. */
  hq: Schema.optionalKey(HqState),
});
export type World = typeof World.Type;

/** Working memory that is not in a snapshot. */
export const Tactical = Schema.Struct({
  groups: Schema.Record(Schema.String, GroupMemory),
  /** Events waiting for triage, oldest first, at most 32. */
  untriaged: Schema.Array(GameEvent),
  /** The general's own notes to itself, newest last, at most 5. */
  notes: Schema.Array(Schema.String),
  /**
   * Known defenders of each objective the faction does not hold
   * (`brain/strength.ts`). Optional: a session stored before the key existed
   * has none.
   */
  defended: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Struct({ count: Nat, at_ms: Nat })),
  ),
  /**
   * The objectives the faction holds, by id: `friendly` adds one, `enemy` or a
   * `neutral` that can be taken now takes it out (it was lost), `contested` and
   * any other `neutral` (out of radio range) change nothing. Optional for the
   * same reason.
   */
  held: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * Since when each accepted attack or sweep, by command id, has been held up
   * at its objective without a break (`brain/orders.ts` `isHeldUp`). Optional
   * for the same reason.
   */
  held_up: Schema.optionalKey(Schema.Record(Schema.String, Nat)),
  /**
   * When the rules' last retired squad left, until a new squad has appeared
   * (`brain/rules.ts` `RETIRE_AGAIN_MS`).
   */
  retired_at_ms: Schema.optionalKey(Nat),
  /**
   * What the game reported since the mission began, for the debrief
   * (`brain/timeline.ts`): the facts, how many older ones were left out, who
   * held each base when last known, and the native tasks still live. Optional
   * for the same reason.
   */
  timeline: Schema.optionalKey(
    Schema.Struct({
      facts: Schema.Array(Note),
      left_out: Nat,
      holders: Schema.Record(
        Schema.String,
        Schema.Literals(["friendly", "enemy", "neutral", "unknown"]),
      ),
      tasks: Schema.Record(
        Schema.String,
        Schema.Struct({ since_ms: Nat, most_men: Nat, stages: Schema.Array(Schema.String) }),
      ),
    }),
  ),
  /**
   * How the last native tasks ended (`hq.ended_tasks`), oldest first, at most
   * `ENDED_TASKS_KEPT`; `at_ms` is when the tick came. Absent until the addon
   * reports one, so always for an addon that does not know the key.
   */
  ended_tasks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ ...HqEndedTask.fields, at_ms: Nat })),
  ),
  /**
   * What the players of both sides read once the game has ended
   * (`brain/players-debrief.ts`): the first and the last plan the model stated
   * in the native seat in this epoch, in its own words, the bases the
   * faction's map showed at the first plan, and the most it showed in any tick
   * since, with the game's clock then. Absent until the model's first applied
   * choice, so always in a match it decided nothing in.
   */
  seat_story: Schema.optionalKey(
    Schema.Struct({
      first: Schema.String,
      last: Schema.String,
      bases_at_first: Nat,
      most: Schema.Struct({ bases: Nat, elapsed_seconds: Nat }),
    }),
  ),
  /**
   * The world, without its contacts, and the time of the last tick when the
   * mission first ended in this epoch. The game may go on reporting after the
   * owner's "End mission" or its own end; a debrief, also one written later,
   * is of the match as it ended (`matchOf`). Absent until the end and in a
   * session that ended before the key.
   */
  at_end: Schema.optionalKey(Schema.Struct({ world: World, last_tick_at_ms: NullableNumber })),
});
export type Tactical = typeof Tactical.Type;

export const emptyTactical: Tactical = { groups: {}, untriaged: [], notes: [] };

export const Degraded = Schema.Struct({
  /** The inference status or failure run that caused it. */
  reason: Schema.String,
  since_ms: Nat,
  /** When the model path is tried again. */
  until_ms: Nat,
  /** The backoff that produced `until_ms`; doubled when the retry fails too. */
  backoff_ms: Nat,
  /** True for `unauthenticated`: the operator has to act. */
  flagged: Schema.Boolean,
});
export type Degraded = typeof Degraded.Type;

/** The session row: identity, fencing, mode, grant and scheduling. */
export const Meta = Schema.Struct({
  session_id: Schema.String,
  faction: Schema.String,
  mission_id: Schema.String,
  mission_epoch: Nat,
  map_name: Schema.String,
  doctrine: Doctrine,
  mode: CommanderMode,
  connected: Schema.Boolean,
  /** When the last connect arrived; stands in for a tick until one does. */
  connected_at_ms: Nat,
  mission_ended: Schema.Boolean,
  last_tick_id: NullableNumber,
  last_tick_at_ms: NullableNumber,
  /** False until a full snapshot arrived in this epoch; deltas need it. */
  baseline: Schema.Boolean,
  grant: Schema.NullOr(AiGrant),
  next_command: Nat,
  next_decision: Nat,
  next_request: Nat,
  general_last_at_ms: NullableNumber,
  general_inflight_since_ms: NullableNumber,
  /** The pending decision log entry of the call in flight. */
  general_inflight_id: Schema.NullOr(Schema.String),
  /** Set by triage or a sergeant: decide before the interval is up. */
  general_early: Schema.NullOr(Schema.String),
  /**
   * The early trigger is a hard event (an own squad destroyed, a held base
   * lost): it is answered `generalMinSpacingMs` after the last call even
   * under fire. Optional: a session stored before the key existed has none.
   */
  general_early_hard: Schema.optionalKey(Schema.Boolean),
  /**
   * The native seat's options changed last at `last_at_ms`, the latest of a
   * run of changes that began at `since_ms` (`hqSettledAt`). Optional, as above.
   */
  hq_changing: Schema.optionalKey(Schema.Struct({ since_ms: Nat, last_at_ms: Nat })),
  /**
   * The native seat's last applied intent, as its side's players read it, and
   * the grant it was decided under: another grant does not show it. Optional,
   * as above.
   */
  hq_intent: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ granted_at_ms: Nat, line: PlayersLine })),
  ),
  /**
   * When the session's last classify round was sent; the next waits
   * `sergeantRoundMs`. Optional, as above.
   */
  sergeant_round_at_ms: Schema.optionalKey(Schema.NullOr(Nat)),
  /**
   * sha256 of the situation digest (`brain/general-digest.ts`) the general's
   * last applied decision was given, with that decision's own orders in it.
   * `null` or absent: the next look is a call. Optional, like the two keys
   * below: a session stored before they existed has none.
   */
  general_seen: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /**
   * Of a native seat: the situations (as `general_seen`) its general answered
   * with no choice, and when. One that comes back within
   * `generalMaxSilenceMs` is not asked about again. Optional, as above.
   */
  general_answered: Schema.optionalKey(
    Schema.Array(Schema.Struct({ seen: Schema.String, at_ms: Nat })),
  ),
  /**
   * Counts what a call must answer whatever the world looks like (a grant, a
   * mode change, a reconnect, an order that failed or was rejected). It is
   * part of the digest, so one that happens while a call is in flight is not
   * hidden by that call's result.
   */
  general_recalls: Schema.optionalKey(Nat),
  /** The run of looks that found nothing new since the last decision, and its line in the notes. */
  general_quiet: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({ since_ms: Nat, last_at_ms: Nat, looks: Nat, note: Schema.String }),
    ),
  ),
  general_failures: Nat,
  sergeant_failures: Nat,
  rule_last_at_ms: NullableNumber,
  degraded: Schema.NullOr(Degraded),
  /**
   * Set while the sergeants are suspended: their tier was limited,
   * unauthenticated or failing. The mode is not touched. Past `until_ms` the
   * next classify is the retry. Optional: a session stored before the key
   * existed has none.
   */
  sergeants_suspended: Schema.optionalKey(Schema.NullOr(Degraded)),
  alarm_at_ms: NullableNumber,
  published_at_ms: NullableNumber,
  /** Mode changes and other things the debrief should know, at most 50. */
  notes: Schema.Array(Note),
  /**
   * The epoch's `connect` set `hq_mode`: the Commander only selects native HQ
   * tasks and sends no squad command. Absent on sessions stored before it.
   */
  hq_mode: Schema.optionalKey(Schema.Boolean),
  /**
   * The epoch's `connect` set `hq_squads` (only with `hq_mode`): the game's
   * own AI squads carry out the tasks Stavka creates. A grant needs the
   * owner's explicit acknowledgement. Absent on sessions stored before it.
   */
  hq_squads: Schema.optionalKey(Schema.Boolean),
  /**
   * The epoch's `connect` set `hq_construction` (only with `hq_squads`): the
   * seat may create Establish tasks. A grant needs its own acknowledgement.
   */
  hq_construction: Schema.optionalKey(Schema.Boolean),
  /**
   * How the game itself ended this epoch: the first outcome the addon reported
   * (`mission.outcome` on a tick after the end, or the `mission_ended`
   * disconnect), kept as it was first seen. Absent until then and on sessions
   * stored before the key.
   */
  outcome: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ ...MissionOutcome.fields, reported_at_ms: Nat })),
  ),
  /** The last refused game call, until a connect or a tick is accepted again. Optional, as above. */
  refusal: Schema.optionalKey(Schema.NullOr(Refusal)),
});
export type Meta = typeof Meta.Type;

/**
 * What stays of a forgotten session. The numbers its commands and its model
 * requests had reached: the game keeps a receipt for every command id and the
 * inference service an answer for every request id, so the session that
 * begins afterwards goes on from them. And what its game connected with in
 * its mission epoch: a game that was only silent connects no second time, so
 * the session that its next tick begins is the one it connected as.
 */
export const Forgotten = Schema.Struct({
  next_command: Nat,
  next_request: Nat,
  connect: Schema.Struct({
    mission_epoch: Nat,
    doctrine: Doctrine,
    hq_mode: Schema.Boolean,
    hq_squads: Schema.Boolean,
    hq_construction: Schema.Boolean,
  }),
  /**
   * The map that game uploaded. Its process sends it once, so the session its
   * next tick begins gets it back. Absent when the game sent none, and on a
   * forget stored before the key.
   */
  map: Schema.optionalKey(MapBriefing),
});
export type Forgotten = typeof Forgotten.Type;

export const emptyWorld: World = {
  mission: null,
  resources: null,
  groups: [],
  objectives: [],
  contacts: [],
};

export const StoredMap = MapBriefing;
export type StoredMap = typeof StoredMap.Type;

/**
 * What a session keeps of a match once the next one has begun. The decisions
 * and commands stay in the log beside it for as long.
 */
export const KeptMatch = Schema.Struct({
  ...Match.fields,
  /** `Meta.notes` as the match left them: oldest first. */
  notes: Schema.Array(Note),
  /** `Tactical.timeline` without what only goes on being added to. */
  timeline: Schema.optionalKey(Schema.Struct({ facts: Schema.Array(Note), left_out: Nat })),
  /**
   * What else a debrief is written from, so that the owner can have the model
   * write one afterwards. Absent from a match stored before the key existed.
   */
  source: Schema.optionalKey(
    Schema.Struct({
      mission_id: Meta.fields.mission_id,
      map_name: Meta.fields.map_name,
      faction: Meta.fields.faction,
      doctrine: Meta.fields.doctrine,
      hq_mode: Meta.fields.hq_mode,
      /** The match's decisions are below this one. */
      next_decision: Meta.fields.next_decision,
      /** The one of the mission's first end, or the last one; without the contacts: no debrief reads them. */
      world: World,
      /**
       * The last tick before the mission's first end, when the game went on
       * reporting after it: `world` is of that moment, and a debrief counts
       * its clock from there, not from the match's own last tick.
       */
      last_tick_at_ms: Schema.optionalKey(NullableNumber),
      /** The addon said how native tasks ended (`Tactical.ended_tasks`). */
      ends_reported: Schema.Boolean,
      /**
       * The commands sent and not answered when the next match began. The log
       * closes them like those the addon had accepted.
       */
      unanswered: Schema.Array(Schema.String),
    }),
  ),
});
export type KeptMatch = typeof KeptMatch.Type;
/** One a debrief can be written of. */
export type MatchOnRecord = KeptMatch & Required<Pick<KeptMatch, "source">>;

export const DebriefDoc = Schema.Struct({
  mission_epoch: Nat,
  status: Schema.Literals(["writing", "ready", "failed"]),
  markdown: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  started_at_ms: Nat,
  written_at_ms: NullableNumber,
  /** Why it was written. Optional: a debrief stored before the key has none and is final. */
  cause: Schema.optionalKey(DebriefCause),
  /** The heavy request that is writing it, so a superseded call cannot fill it in. */
  request_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Why the text has no model's words; absent when a model wrote it or is writing it. */
  without_model: Schema.optionalKey(DebriefWithoutModel),
  /** What inference answered when the model did not write it. */
  model_error: Schema.optionalKey(Schema.String),
  /** The limit inference answered with, when that is why the model did not write it. */
  model_limit: Schema.optionalKey(DebriefModelLimit),
  /**
   * The owner's one authorization to have the model write a model-less debrief
   * again. Taken away again when no model answered that call: a limit did, or
   * inference refused it before any provider, or it was lost with the object.
   */
  rewrite: Schema.optionalKey(Schema.Struct({ requested_by: Schema.String, at_ms: Nat })),
});
export type DebriefDoc = typeof DebriefDoc.Type;

// --- commands ---------------------------------------------------------------

/** A command without its id: what a decider proposes and the planner checks. */
export type CommandBody = {
  [Type in CommandType]: Omit<Extract<Command, { type: Type }>, "command_id">;
}[CommandType];

export interface OrderDraft {
  readonly body: CommandBody;
  /** The one-line stated intent of this order. */
  readonly intent: string;
  /** The objective the order is about, for the group's assignment. */
  readonly objective_id: string | null;
}

/**
 * `queued` has never been sent. `sent` is in a reply and has no receipt yet.
 * `rejected` was dropped by the planner when it was about to be sent and never
 * reached the addon. The rest are the addon's own statuses.
 */
export type CommandStatus = "queued" | "sent" | "accepted" | "completed" | "failed" | "rejected";

export interface CommandRecord {
  readonly command_id: string;
  readonly mission_epoch: number;
  readonly seq: number;
  readonly command: Command;
  readonly group_id: string | null;
  readonly objective_id: string | null;
  readonly intent: string;
  readonly decision_id: string | null;
  readonly status: CommandStatus;
  readonly reason: string | null;
  readonly sent_tick_id: number | null;
  readonly sent_at_ms: number | null;
  readonly attempts: number;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

/** How many commands ended the same way. */
export interface CommandCount extends Pick<CommandRecord, "status" | "reason"> {
  readonly times: number;
}

/**
 * A receipt for a command id this session did not send in the receipt's epoch:
 * no such command, one of an earlier epoch, or one the planner rejected before
 * it reached the addon. Kept for the operator; nothing acts on it.
 */
export interface UnmatchedReceiptRecord {
  readonly mission_epoch: number;
  readonly command_id: string;
  readonly status: ReceiptStatus;
  /** The addon's `reason`; `null` when the receipt had none. */
  readonly reason: string | null;
  /** The tick that first carried it. */
  readonly tick_id: number;
  readonly received_at_ms: number;
}

// --- decision log -----------------------------------------------------------

export interface LoggedOrder {
  /** `null` when the planner rejected the order: it never got an id on the wire. */
  readonly command_id: string | null;
  readonly type: string;
  readonly group_id: string | null;
  readonly intent: string;
  /** Planner rejection reason; `null` when the order was queued. */
  readonly rejection: string | null;
  readonly params: unknown;
}

/** The full record of `PRODUCT.md` section 5.4. */
export interface DecisionRecord {
  readonly id: string;
  readonly seq: number;
  readonly mission_epoch: number;
  readonly actor: "general" | "sergeant" | "rule";
  readonly group_id: string | null;
  readonly trigger: string;
  readonly status: "pending" | "applied" | "discarded" | "failed";
  readonly intent: string;
  /** What the decider was given. */
  readonly input: unknown;
  /** What the model returned, before any validation. */
  readonly raw_output: unknown;
  readonly orders: ReadonlyArray<LoggedOrder>;
  readonly model: string | null;
  readonly inference_status: string | null;
  readonly request_id: string | null;
  readonly started_at_ms: number;
  readonly latency_ms: number | null;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  /** Why a decision was discarded or failed, in words. */
  readonly note: string | null;
}

/**
 * The stored trigger of a decision the session's timer started is `alarm`,
 * after the Durable Object alarm that runs it. It is the regular look on the
 * interval, not an alert, so what a model reads (the general's situation, the
 * debrief's digest and its fallback text) says `scheduled`. Stored rows and
 * the session detail of `@stavka/commander-api` keep `alarm`; the app maps it
 * where it shows it.
 */
export const SCHEDULED_TRIGGER = "alarm";
export const shownTrigger = (trigger: string): string =>
  trigger === SCHEDULED_TRIGGER ? "scheduled" : trigger;

export const groupIdOf = (body: CommandBody): string | null => {
  switch (body.type) {
    case "spawn_group":
    case "select_hq_task":
      return null;
    case "set_objective":
      return body.params.action === "assign" ? body.params.assignee_group_id : null;
    default:
      return body.params.group_id;
  }
};
