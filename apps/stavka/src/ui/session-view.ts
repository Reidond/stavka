import {
  type CommandState,
  type Debrief,
  DECISION_LIST_LIMITS,
  type DecisionEntry,
  type DecisionOrderDetail,
  GRANT_MISSION_LIMIT,
  type GrantEnded,
  type Match,
  type MatchDetail,
  type ModelPause,
  type ReceiptEntry,
  type Refusal,
  type SessionDetail,
  type SessionSummary,
  type UnmatchedReceipt,
} from "@stavka/commander-api";
import type { Command, GroupState, HqState, ObjectiveState, Vector3 } from "@stavka/protocol";

import { clock, dateTime, duration, span } from "./format";
import { KEY_REJECTED_REASON, pauseCause, SPEND_CAP_REASON } from "./pause-view";

/** A disconnected mission may resume. Only an explicit mission end is final. */
export const sessionGroups = (rows: ReadonlyArray<SessionSummary>) => ({
  live: rows.filter((row) => row.connected && !row.mission_ended),
  disconnected: rows.filter((row) => !row.connected && !row.mission_ended),
  ended: rows.filter((row) => row.mission_ended),
});

export const filterSessions = (rows: ReadonlyArray<SessionSummary>, query: string) => {
  const needle = query.trim().toLowerCase();
  if (needle === "") return rows;
  return rows.filter((row) =>
    [row.session_id, row.faction, row.mission_id, row.map_name].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );
};

export const noMatchingSessions = "No matching sessions";

/** When a grant can still reach the seat in a native-seat epoch (`mods/Stavka/README.md`, "When the seat goes back to the game"). */
const HQ_GRANT_WINDOW =
  "A grant reaches the seat at any time of the mission, also after an earlier grant ended. Without a grant the game's own AI commander acts from 5 minutes after the bridge started, and a later grant takes the seat within a minute.";

/** While no model answers, the bridge lends the seat and keeps asking (the same section of `mods/Stavka/README.md`). */
const HQ_LENT =
  "The seat is lent to the game's AI commander: Stavka takes it back under the same grant once a model answers.";

/** What the addon does with a native seat when the Commander gives it nothing usable (the same section). */
const HQ_LENT_BY_ADDON =
  "The addon lends the seat to the game's AI commander after three failed requests, and takes it back under the same grant once the Commander answers it again.";

/**
 * A game that ticks every second or two and has been silent for this long has
 * most likely failed the three requests after which the addon lends the seat.
 */
const HQ_SILENT_MS = 15_000;

/** A native-seat session whose mission has ended: the seat is the game's, LLM mode is refused. */
export const hqEnded = (
  summary: Pick<SessionSummary, "hq_mode"> & Partial<Pick<SessionSummary, "mission_ended">>,
): boolean => summary.hq_mode === true && summary.mission_ended === true;

/** What a grant does once a native-seat mission has ended (the Commander keeps the mode at rule). */
export const HQ_DEBRIEF_ONLY =
  "The mission has ended and the commander seat is back with the game: this grant only pays for the debrief. AI mode is not available, and no task is created.";

/**
 * The End mission dialog, on the page and in `stavka session end`. A
 * native-seat session hands the seat back to the game; a squad session
 * leaves its groups with their last orders.
 */
export const endMissionText = (
  session: string,
  faction: string,
  epoch: number,
  summary: Pick<SessionSummary, "hq_mode" | "grant">,
  now: number,
): string =>
  `${endMissionConsequences(session, faction, epoch, summary)}${
    grantGoesOn(summary.grant, now)
      ? " The AI grant goes on to the next mission: revoke it to end it."
      : ""
  }`;

const endMissionConsequences = (
  session: string,
  faction: string,
  epoch: number,
  summary: Pick<SessionSummary, "hq_mode">,
): string =>
  summary.hq_mode === true
    ? `Ends mission epoch ${epoch} of ${session}, faction ${faction}, for the Commander. The commander seat goes back to the game's own AI commander, native tasks already created stay, selections not yet sent are dropped, and the debrief is written. The game server keeps running. This cannot be undone for this epoch; Stavka takes the seat again only in a new mission.`
    : `Ends mission epoch ${epoch} of ${session}, faction ${faction}, for the Commander. It issues no more orders in this epoch, orders that have not been sent are dropped, and the debrief is written. The game server is not stopped: groups keep their last orders. This cannot be undone for this epoch; the Commander decides again when the mission restarts or the server reconnects.`;

/**
 * The Forget session dialog, on the page and in `stavka session forget`: what
 * goes, and that the game is not touched.
 */
export const forgetDialog = (session: string, faction: string) => ({
  title: `Forget ${session} · ${faction}?`,
  description:
    "Removes everything the Commander stored of this session: its decisions, commands and receipts, its log, its debrief, its earlier matches, its map, its grant and its row in the list of sessions. Nothing is exported first, and this cannot be undone. The game server is not touched: when a game connects under this session id and faction again, a new session starts.",
  action: "Forget session",
});

/** Why a session whose game is connected is not forgotten, on the button. */
export const FORGET_CONNECTED =
  "The game of this session is connected. Stop the server, or wait a minute after its last tick, and forget the session then.";

export const revokeDialog = (
  session: string,
  faction: string,
  summary: Pick<SessionSummary, "hq_mode" | "grant" | "mission_ended">,
  now: number,
) => {
  const goesOn = grantGoesOn(summary.grant, now);
  return {
    title: `Revoke AI for ${session} · ${faction}?`,
    description:
      goesOn && summary.mission_ended
        ? "The grant ends immediately: no later mission is covered by it."
        : `${
            summary.hq_mode === true
              ? "The grant ends immediately and the commander seat goes back to the game's own AI commander. A new grant takes it again within a minute. Without a new grant, the mission debrief will use no model."
              : "The rule commander takes over and the grant ends immediately. Without a new grant, the mission debrief will use no model."
          }${goesOn ? " It ends for later missions too." : ""}`,
    action: "Revoke AI",
  };
};

/**
 * The dialog before a native seat is switched to rules, which hands the seat
 * to the game's own AI commander as a revoke does; `null` on a squad session,
 * where the rule commander takes over at once.
 */
export const rulesDialog = (
  session: string,
  faction: string,
  summary: Pick<SessionSummary, "hq_mode" | "grant">,
  now: number,
) =>
  summary.hq_mode === true
    ? {
        action: "Switch to rules",
        title: `Switch ${session} · ${faction} to rules?`,
        description: `The commander seat goes back to the game's own AI commander. Switching to AI again, or a new grant, takes it back within a minute.${
          grantGoesOn(summary.grant, now)
            ? " The later missions of this grant start with rules too, until you switch to AI in one."
            : ""
        }`,
      }
    : null;

/** A grant with this little time, or this share of its budget, left is about to end. */
const GRANT_ENDING_MS = 10 * 60_000;
const GRANT_ENDING_SHARE = 0.9;

type Grant = NonNullable<SessionSummary["grant"]>;

/**
 * Where a grant stands. `spent` and `expired` grants let no model decide, and
 * neither does one for later missions that did not reach this one, for one of
 * these reasons or because the mission is of another kind (`GrantEnded`);
 * `ending` still does, but the session goes to the rules within minutes or a
 * few requests unless the owner renews it.
 */
export const grantStanding = (grant: Grant, now: number): "live" | "ending" | GrantEnded =>
  grant.ended ??
  (grant.expires_at_ms <= now
    ? "expired"
    : grant.requests_used >= grant.request_budget
      ? "spent"
      : grant.expires_at_ms - now <= GRANT_ENDING_MS ||
          grant.requests_used >= grant.request_budget * GRANT_ENDING_SHARE
        ? "ending"
        : "live");

/** The grant also covers the next mission that starts, as it stands now. */
export const grantGoesOn = (grant: Grant | null, now: number): boolean =>
  grant?.later_missions === true && ["live", "ending"].includes(grantStanding(grant, now));

/**
 * What is said of a grant that is about to end, on the pages and in the CLI;
 * `null` for any other. Once the mission has ended nothing runs on a grant for
 * it alone, and its end is no news.
 */
export const grantEnding = (
  summary: Pick<SessionSummary, "grant" | "mission_ended">,
  now: number,
): string | null =>
  summary.grant !== null &&
  grantStanding(summary.grant, now) === "ending" &&
  (!summary.mission_ended || grantGoesOn(summary.grant, now))
    ? "about to end"
    : null;

/** The missions a grant covers: the choice of the grant dialog, and `--later-missions` of the CLI. */
export const GRANT_REACH = [
  { value: "this", label: "This mission only" },
  { value: "later", label: "Later missions too" },
] as const;
export type GrantReach = (typeof GRANT_REACH)[number]["value"];

/** How many missions of a grant are listed one by one. */
const GRANT_MISSIONS_SHOWN = 5;

/**
 * Which missions a grant covers, and once there was more than one, when each
 * began and what it used. Of a grant that did not reach this mission it says why.
 */
export const grantReachText = (grant: Grant, now: number): string => {
  if (grant.later_missions !== true) return "This mission only.";
  const standing = grantStanding(grant, now);
  const reach =
    grant.ended === undefined
      ? standing === "expired" || standing === "spent"
        ? "Later missions are not covered any more."
        : grant.rules === true
          ? "Later missions too; they start with rules, as you last chose."
          : "Later missions too."
      : `This mission is not covered: ${
          {
            expired: "the grant expired before it began.",
            spent: "the budget was spent before it began.",
            other_kind:
              "it plays otherwise than the grant allows (native seat, squads or construction).",
          }[grant.ended]
        }`;
  const missions = grant.missions ?? [];
  if (missions.length < 2 && grant.ended === undefined) return reach;
  const shown = missions.slice(-GRANT_MISSIONS_SHOWN);
  const before = missions.length - shown.length;
  const usedBefore = grant.requests_used - shown.reduce((sum, each) => sum + each.requests_used, 0);
  return `${reach} Covered: ${[
    ...(before === 0
      ? []
      : [
          `${missions.length < GRANT_MISSION_LIMIT ? "" : "at least "}${before} before, ${usedBefore} requests`,
        ]),
    ...shown.map((each) => `from ${clock(each.since_ms)}, ${each.requests_used} requests`),
  ].join("; ")}.`;
};

/** "under 1 min", "24 min", "1 h 12 min": the time a grant has left, never rounded up. */
export const timeLeft = (ms: number): string =>
  ms < 60_000 ? "under 1 min" : ms < 3_600_000 ? `${Math.floor(ms / 60_000)} min` : span(ms / 1000);

/** Why LLM mode cannot be switched on now, or `null` when it can: the Commander refuses it without a live grant. */
export const llmBlocked = (summary: Pick<SessionSummary, "grant">, now: number): string | null => {
  if (summary.grant === null) return "Grant AI first";
  const standing = grantStanding(summary.grant, now);
  return standing === "expired"
    ? "The grant has expired: renew it first"
    : standing === "spent"
      ? "The grant's budget is spent: renew it first"
      : standing === "other_kind"
        ? "The grant does not cover this mission: renew it first"
        : null;
};

/**
 * What a grant authorizes on a native-seat session (`hq_mode`), shown in the
 * grant dialog and by `stavka session grant`; `null` on a squad session.
 */
const hqGrantNote = (
  summary: Pick<SessionSummary, "hq_mode"> &
    Partial<Pick<SessionSummary, "mission_ended" | "hq_squads" | "hq_construction">>,
  later: boolean,
): string | null =>
  hqEnded(summary) && !later
    ? HQ_DEBRIEF_ONLY
    : summary.hq_mode === true
      ? `${
          hqEnded(summary)
            ? "The mission has ended and the commander seat is back with the game: the grant takes effect in the next one. "
            : ""
        }This session plays the game's own commander seat: the model only creates native HQ tasks the game lists as legal now (${
          summary.hq_squads === true && summary.hq_construction === true
            ? "seize a base, or establish a new one"
            : "seize a base"
        }), one at a time.${
          summary.hq_squads === true ? "" : " It sends no squad commands."
        } While a player holds the commander seat it selects nothing. ${HQ_GRANT_WINDOW}`
      : null;

/**
 * The grant dialog's construction section (`hq_construction`), and what
 * `stavka session grant` prints before it asks; `null` otherwise.
 */
export const hqConstructionGrant = (
  summary: Pick<SessionSummary, "hq_mode"> &
    Partial<Pick<SessionSummary, "mission_ended" | "hq_construction">>,
  later: boolean,
): { readonly title: string; readonly text: string } | null =>
  summary.hq_mode === true && summary.hq_construction === true && (later || !hqEnded(summary))
    ? { title: "Construction and logistics", text: HQ_CONSTRUCTION_GRANT }
    : null;

/**
 * The grant dialog's own section on a native seat with squads (`hq_squads`),
 * and what `stavka session grant` prints before it asks; `null` otherwise.
 */
export const hqSquadsGrant = (
  summary: Pick<SessionSummary, "hq_mode"> &
    Partial<Pick<SessionSummary, "mission_ended" | "hq_squads">>,
  later: boolean,
): { readonly title: string; readonly text: string } | null =>
  summary.hq_mode === true && summary.hq_squads === true && (later || !hqEnded(summary))
    ? { title: "AI squads", text: HQ_SQUADS_GRANT }
    : null;

/** What Establish tasks spend and build on a native seat with construction (`hq_construction`). */
export const HQ_CONSTRUCTION_GRANT =
  "Establish tasks use only the engineer truck the game gives your faction at the start, while no player is in it or owns it; Stavka never buys a vehicle. When it holds under 500 supplies, a squad loads it at a friendly base with the game's AI load action, which fills it up to its capacity from that base's supplies; with no base able to cover the shortfall, no site is offered. Each base costs 500 supplies from the truck at the catalog price and is built by the squad at the game's normal rate, one at a time. Taking the seat, revoking or the mission ending stops Stavka at once; the truck, its supplies and the buildings stay, and nothing spent or moved is refunded.";

/** What the game's AI squads do on a native seat with squads (`hq_squads`). */
export const HQ_SQUADS_GRANT =
  "Stavka recruits AI squads at catalog prices from the base's real supplies: at the HQ or a base with a barracks it holds, the nearest to the task that can pay. Squads follow Stavka's seize tasks under the game's capture rules; a base marked players only gets no squads and nothing is spent on it. A human commander or an ended grant stops their orders at once; they resume only if the seat returns to the AI under a live grant. Recruited squads remain; nothing is refunded.";

/**
 * The grant button's label, and the CLI confirmation's: what the grant lets
 * act. On an ended native seat only the debrief is left to pay for, unless
 * the grant covers later missions.
 */
export const grantActionLabel = (
  summary: Pick<SessionSummary, "hq_mode"> &
    Partial<Pick<SessionSummary, "mission_ended" | "hq_squads" | "hq_construction">>,
  later: boolean,
): string =>
  hqEnded(summary) && !later
    ? "Grant for the debrief"
    : hqConstructionGrant(summary, later) !== null
      ? "Grant AI, squads and construction"
      : hqSquadsGrant(summary, later) !== null
        ? "Grant AI and squads"
        : "Grant";

/**
 * The grant dialog's first line, and `stavka session grant`'s: what the grant
 * lets the model do, in which missions, and that its requests are paid for.
 * Whatever costs money or gives the model a power is said here; the contract
 * under it says how.
 */
const grantLead = (
  summary: Pick<SessionSummary, "hq_mode"> &
    Partial<Pick<SessionSummary, "mission_ended" | "hq_squads" | "hq_construction">>,
  later: boolean,
): string => {
  if (hqEnded(summary) && !later) {
    return "The mission has ended: this grant only pays for the model that writes the debrief.";
  }
  const missions = !later
    ? "in this mission"
    : hqEnded(summary)
      ? "in every later mission, without asking again"
      : "in this mission and every later one, without asking again";
  const squads = hqSquadsGrant(summary, later) !== null;
  const builds = hqConstructionGrant(summary, later) !== null;
  const does =
    summary.hq_mode === true
      ? `takes the commander seat ${missions}: it creates HQ tasks${
          squads && builds
            ? ", recruits AI squads and builds bases, both from your bases' supplies"
            : squads
              ? " and recruits AI squads from your bases' supplies"
              : builds
                ? " and builds bases from your bases' supplies"
                : ""
        }`
      : `commands this faction's squads ${missions}`;
  return `The model ${does}. Each request is a paid model call${
    later ? "; one budget covers every mission, debriefs included" : ""
  }.`;
};

/**
 * Under the grant dialog's fields: what a request is, how fast the current
 * grant went, and the other limit on spending.
 */
export const grantHint = (summary: Pick<SessionSummary, "grant">, now: number): string => {
  const { grant } = summary;
  return [
    "One request is one model call.",
    ...(grant === null || grant.requests_used === 0
      ? []
      : [
          `The current grant used ${grant.requests_used} of ${grant.request_budget} in ${duration(
            Math.min(now, grant.expires_at_ms) - grant.granted_at_ms,
          )}.`,
        ]),
    "Spending also stops at the tier's daily cap on Models.",
  ].join(" ");
};

/**
 * The grant dialog. `lead` says at once what the grant lets the model do and
 * that it costs money. `description` is the contract: what a grant authorizes,
 * for this mission only or for the `later` ones too, when it ends, and what a
 * renewal does to the grant before it. The page shows that last sentence
 * (`renewal`) beside the fields and the rest (`contract`) under "What this
 * grant authorizes". The squads and construction sections (`hqSquadsGrant`,
 * `hqConstructionGrant`) follow the contract.
 */
export const grantDialog = (
  session: string,
  faction: string,
  epoch: number,
  summary: Pick<SessionSummary, "grant" | "hq_mode"> &
    Partial<Pick<SessionSummary, "mission_ended" | "hq_squads" | "hq_construction">>,
  later: boolean,
  now: number,
) => {
  const authorizes = later
    ? `Authorizes model use for ${session}, faction ${faction}, in mission epoch ${epoch} and in every mission that starts after it, without asking again. One budget counts for all of them, debriefs included; a new mission does not refill it. The grant ends when the budget is spent, at the expiry, or when you revoke it. If you switch to rules, later missions start with rules.`
    : `Authorizes model use for ${session}, faction ${faction}, mission epoch ${epoch} only. The grant ends when the budget is spent, at the expiry, or when the next mission starts: a new match or a server restart.`;
  const renewal =
    summary.grant === null
      ? null
      : `It replaces the current grant${
          grantGoesOn(summary.grant, now) && !later ? ", which covers later missions too" : ""
        }, and its count of requests starts at 0.`;
  const seat = hqGrantNote(summary, later);
  const told = (lines: ReadonlyArray<string | null>): string =>
    lines.filter((line) => line !== null).join(" ");
  return {
    title: summary.grant === null ? `Grant AI for ${faction}` : `Renew the AI grant for ${faction}`,
    lead: grantLead(summary, later),
    renewal,
    contract: told([authorizes, seat]),
    description: told([authorizes, renewal, seat]),
  };
};

/** Whether a grant on this session must acknowledge squads (`GrantRequest.hq_squads`). */
export const grantAcknowledgesSquads = (
  summary: Pick<SessionSummary, "hq_mode"> &
    Partial<Pick<SessionSummary, "hq_squads" | "hq_construction">>,
): { readonly hq_squads?: true; readonly hq_construction?: true } =>
  summary.hq_mode === true && summary.hq_squads === true
    ? { hq_squads: true, ...(summary.hq_construction === true ? { hq_construction: true } : {}) }
    : {};

/**
 * How the game itself ended the epoch, from its own end data, or that Stavka
 * does not know: a game that crashed never said, and one whose services were
 * away at its end could not. `null` while the mission runs and nothing was
 * reported.
 */
export const outcomeText = (
  summary: Pick<SessionSummary, "mission_ended"> & Partial<Pick<SessionSummary, "outcome">>,
): string | null => {
  const outcome = summary.outcome;
  if (outcome === undefined) return summary.mission_ended ? "No result reached Stavka" : null;
  const result =
    outcome.own_result === "won" ? "Won" : outcome.own_result === "lost" ? "Lost" : "No winner";
  return outcome.winner_factions.length === 0
    ? `${result} · ${outcome.end_reason}`
    : `${result} · winner ${outcome.winner_factions.join(", ")} · ${outcome.end_reason}`;
};

/**
 * A match that is over, in one line: which one it was, and how it ended. Of a
 * match without a map an older Commander kept only the debrief, so nothing is
 * said of what the game reported.
 */
export const matchText = (match: Match): string =>
  match.map_name === null
    ? `Epoch ${match.mission_epoch} · only its debrief was kept`
    : `Epoch ${match.mission_epoch} · ${match.map_name} · last tick ${dateTime(match.last_tick_at_ms)} · ${outcomeText({ ...match, mission_ended: true })}`;

/** Above the native task table: a created task is not evidence that anyone carried it out. */
export const HQ_EXECUTION_NOT_REPORTED =
  "A task here says only that the game created it, and Activity only what the addon reports doing for it. A base is taken only when its objective reads friendly, and built only when the game reports the new base.";

const COMMANDER_ID = /^([dc])(\d+)-(\d+)$/;

/**
 * The mission epoch of a decision or command from before this one, or `null`
 * for this epoch's own: the session keeps earlier epochs' entries in its lists.
 */
export const earlierEpoch = (id: string, epoch: number): number | null => {
  const match = COMMANDER_ID.exec(id);
  return match === null || match[2] === String(epoch) ? null : Number(match[2]);
};

/**
 * Whether a decision (`d`) or command (`c`) id is the Commander's own for
 * this mission epoch: exactly `d<epoch>-<seq>` or `c<epoch>-<seq>`. Any other
 * id, including one from another epoch whose number shares a prefix, is not.
 */
export const isEpochId = (kind: "d" | "c", id: string, epoch: number): boolean => {
  const match = COMMANDER_ID.exec(id);
  return match !== null && match[1] === kind && match[2] === String(epoch);
};

/**
 * Whether this mission epoch has had a grant: one still listed for it, or a
 * decision or command the Commander made in it. The session keeps earlier
 * epochs' decisions and commands; they are no evidence about this one.
 */
export const hqEpochGranted = (detail: {
  readonly summary: Pick<SessionSummary, "grant" | "mission_epoch">;
  readonly decisions: ReadonlyArray<Pick<DecisionEntry, "id">>;
  readonly receipts: ReadonlyArray<Pick<ReceiptEntry, "command_id">>;
}): boolean => {
  const epoch = detail.summary.mission_epoch;
  return (
    detail.summary.grant?.mission_epoch === epoch ||
    detail.decisions.some((decision) => isEpochId("d", decision.id, epoch)) ||
    detail.receipts.some((receipt) => isEpochId("c", receipt.command_id, epoch))
  );
};

/**
 * Who holds control of a native-seat session, from what the Commander knows:
 * the mission state, the seat as last reported, the mode, and whether this
 * epoch had a grant (`hqEpochGranted`). A `degraded` session still has its
 * grant, and its seat is only lent. The mode is the owner's
 * authorization; it is shown beside this, never as it. Ended or disconnected
 * sessions never claim live control. A revoke clears the grant, so a seat
 * returned before any decision reads as waiting, with the window that limits it.
 */
export const hqControl = (
  detail: {
    readonly summary: Pick<
      SessionSummary,
      | "mode"
      | "grant"
      | "mission_ended"
      | "refusal"
      | "connected"
      | "mission_epoch"
      | "last_tick_at_ms"
    >;
    readonly hq?: HqState | undefined;
    readonly decisions: ReadonlyArray<Pick<DecisionEntry, "id">>;
    readonly receipts: ReadonlyArray<Pick<ReceiptEntry, "command_id">>;
  },
  /** When `detail` was read, against which its last tick is old or not. */
  readAt: number,
): {
  readonly word: string;
  readonly text: string;
  readonly detail: string | null;
  readonly tone: "accent" | "warn" | "muted";
} => {
  const { summary, hq } = detail;
  if (summary.mission_ended)
    return {
      word: "ENDED",
      text: "Mission ended.",
      detail: null,
      tone: "muted",
    };
  if (summary.refusal !== undefined)
    return isBuiltAgain(summary.refusal)
      ? { ...TICK_REFUSED_CONTROL, detail: HQ_LENT_BY_ADDON }
      : REFUSED_CONTROL;
  if (!summary.connected)
    return {
      word: "LAST KNOWN",
      text: "Disconnected; not live.",
      detail: null,
      tone: "muted",
    };
  if (hq?.seat === "player")
    return {
      word: "PLAYER",
      text: "A human holds the seat; Stavka selects nothing.",
      detail: null,
      tone: "warn",
    };
  const silent =
    summary.last_tick_at_ms !== null && readAt - summary.last_tick_at_ms >= HQ_SILENT_MS;
  if (summary.mode === "llm" && silent)
    return {
      word: "SILENT",
      text: "The game sends no ticks: its own AI commander may have the seat.",
      detail: HQ_LENT_BY_ADDON,
      tone: "warn",
    };
  if (summary.mode === "llm")
    return {
      word: "AI",
      text: "Stavka can create HQ tasks.",
      detail: null,
      tone: "accent",
    };
  if (summary.mode === "degraded")
    return {
      word: "GAME AI",
      text: "The game's AI commander has the seat while no model answers.",
      detail: HQ_LENT,
      tone: "warn",
    };
  // A mission that began with rules under its grant has not had a model yet: its seat is still open to one.
  if (
    summary.grant?.rules === true &&
    summary.grant.mission_epoch === summary.mission_epoch &&
    summary.grant.missions?.[0]?.mission_epoch !== summary.mission_epoch &&
    !hqEpochGranted({ ...detail, summary: { ...summary, grant: null } })
  )
    return {
      word: "WAITING",
      text: "The mission started with rules, as you last chose; nothing is selected.",
      detail: "Switch to AI to let the model take the seat.",
      tone: "muted",
    };
  if (hqEpochGranted(detail))
    return {
      word: "GAME AI",
      text: "The game's AI commander has the seat again.",
      detail:
        "The game has the seat since the grant ended or the session was switched to rules. A new grant takes it back within a minute.",
      tone: "muted",
    };
  return {
    word: "WAITING",
    text:
      summary.grant === null
        ? "No grant yet; nothing is selected."
        : "The grant does not cover this mission; nothing is selected.",
    detail: HQ_GRANT_WINDOW,
    tone: "muted",
  };
};

/**
 * A tick the app could not read does not stop the addon: it builds the tick again. Nor does a
 * refused map, but the next tick, a few seconds later, clears that refusal.
 */
const isBuiltAgain = (refusal: Refusal): boolean => refusal.undecoded && refusal.call === "tick";

/** Who commands a game that was refused: nobody, its addon has stopped. */
const REFUSED_CONTROL = {
  word: "REFUSED",
  text: "The game was refused and its addon has stopped.",
  detail: null,
  tone: "warn",
} as const;

/** The same while the addon still tries: nobody until a tick is accepted. */
const TICK_REFUSED_CONTROL = {
  word: "TICK REFUSED",
  text: "The game's last tick was refused; it gets no new orders until one is accepted.",
  detail: null,
  tone: "warn",
} as const;

/**
 * Who holds control of a squad session: the mode while it is live. An ended,
 * refused or disconnected session never claims live control, as in `hqControl`.
 */
export const squadControl = (
  summary: Pick<SessionSummary, "mode" | "mission_ended" | "refusal" | "connected">,
): {
  readonly word: string;
  readonly text: string;
  readonly detail: null;
  readonly tone: "accent" | "plain" | "warn" | "muted";
} => {
  if (summary.mission_ended)
    return { word: "ENDED", text: "Mission ended.", detail: null, tone: "muted" };
  if (summary.refusal !== undefined)
    return isBuiltAgain(summary.refusal) ? TICK_REFUSED_CONTROL : REFUSED_CONTROL;
  if (!summary.connected)
    return { word: "LAST KNOWN", text: "Disconnected; not live.", detail: null, tone: "muted" };
  switch (summary.mode) {
    case "llm":
      return { word: "AI", text: "The model general commands.", detail: null, tone: "accent" };
    case "rule":
      return { word: "RULES", text: "The rule commander commands.", detail: null, tone: "plain" };
    case "degraded":
      return {
        word: "DEGRADED",
        text: "The rule commander commands while the general's tier is unavailable.",
        detail: null,
        tone: "warn",
      };
  }
};

/**
 * How many people play, as far as the game says: it knows its own side, and
 * reports 0 for the other only because the protocol wants a number
 * (`mods/Stavka/README.md`, "What it reads").
 */
export const playersText = (count: { readonly friendly: number; readonly enemy: number }): string =>
  `${count.friendly} friendly${count.enemy === 0 ? "" : `, ${count.enemy} enemy`}`;

/** The same where no label says what is counted: "3 friendly players", and nobody as words. */
export const playersLine = (count: { readonly friendly: number; readonly enemy: number }): string =>
  count.friendly === 0 && count.enemy === 0
    ? "no friendly players"
    : `${playersText(count)} ${count.friendly + count.enemy === 1 ? "player" : "players"}`;

/** The owner's mode in words, shown beside who holds a native seat. */
export const modeWord = { llm: "AI", rule: "Rules", degraded: "Degraded" } as const;

/**
 * The commander seat in words; `live` false (ended, disconnected) reads it as
 * last reported. What Stavka may do with it depends on the grant: `hqControl`
 * says that.
 */
export const hqSeatText = (hq: HqState | undefined, live = true): string =>
  hq === undefined
    ? live
      ? "Not reported yet: it comes with the next tick."
      : "Never reported."
    : !live
      ? `Last reported: ${hq.seat === "player" ? "a player held the commander seat" : "the game's AI commander slot held the seat"}.`
      : hq.seat === "player"
        ? "A player holds the commander seat: the model selects nothing."
        : "No player holds the commander seat.";

/**
 * The game's win rule and where the faction stands in it, as the addon last
 * said; `null` when it does not say (an addon that was not asked, or does not
 * know `report_hq_facts`).
 */
export const hqVictoryText = (hq: HqState | undefined, live = true): string | null => {
  const victory = hq?.victory;
  if (victory === undefined) return null;
  const left =
    victory.seconds_left === undefined ? "" : ` ${span(victory.seconds_left)} of that are left.`;
  return `${live ? "" : "Last reported: "}${victory.held} of the ${victory.needed} control points a win needs are held (${victory.total} on the map). A win takes holding ${victory.needed} for ${span(victory.hold_seconds)}.${left}`;
};

/**
 * A native-seat session (`hq_mode`) by name, wherever a session is shown: the
 * Sessions page, the war room and the CLI. Such a session plays the game's own
 * commander seat, so the squad roster, manpower and group cap do not apply.
 */
export const NATIVE_HQ = {
  word: "Native HQ",
  text: "This session plays the game's own commander seat. Stavka only creates the native tasks the game lists; it spawns and commands no groups, so the squad roster, manpower and group cap do not apply.",
  groups: "None: native HQ",
} as const;

/** A native seat whose tasks the game's AI squads carry out (`hq_squads`). */
export const NATIVE_HQ_SQUADS = {
  word: "Native HQ + squads",
  text: "This session plays the game's own commander seat, and under a grant the game's AI squads carry out the seize tasks it creates. Stavka sends only task choices; the addon raises and moves squads with the game's own catalog, supplies and limits. Manpower and the group cap shown elsewhere are not game state here.",
  groups: "Not reported",
} as const;

/** A native seat that may also create Establish tasks (`hq_construction`). */
export const NATIVE_HQ_CONSTRUCTION = {
  word: "Native HQ + squads + construction",
  text: "This session plays the game's own commander seat; under a grant the game's AI squads carry out its tasks, and it may create Establish tasks that squads build with an engineer truck and the game's own supplies.",
  groups: "Not reported",
} as const;

/** The native-seat name and text for a session, or `null` on a squad session. */
export const nativeHqOf = (
  summary: Pick<SessionSummary, "hq_mode"> &
    Partial<Pick<SessionSummary, "hq_squads" | "hq_construction">>,
): typeof NATIVE_HQ | typeof NATIVE_HQ_SQUADS | typeof NATIVE_HQ_CONSTRUCTION | null =>
  summary.hq_mode !== true
    ? null
    : summary.hq_squads !== true
      ? NATIVE_HQ
      : summary.hq_construction === true
        ? NATIVE_HQ_CONSTRUCTION
        : NATIVE_HQ_SQUADS;

/** What a session card and the CLI show under Groups: the count, or that a native-seat session has none. */
export const groupCountText = (
  summary: Pick<SessionSummary, "hq_mode" | "group_count"> &
    Partial<Pick<SessionSummary, "hq_squads">>,
): string => nativeHqOf(summary)?.groups ?? String(summary.group_count);

/** The commander seat and Stavka's live tasks in a few words, for the control strip. */
export const hqSeatParts = (
  hq: HqState | undefined,
  live = true,
): { readonly seat: string; readonly tasks: string } => {
  if (hq === undefined)
    return { seat: "Not reported", tasks: live ? "Comes with the next tick" : "No tasks reported" };
  const count = (hq.tasks ?? []).length;
  const plural = count === 1 ? "" : "s";
  return {
    seat: hq.seat === "player" ? "Player seat" : "AI seat",
    tasks: live ? `${count} live task${plural}` : `${count} task${plural} last reported`,
  };
};

/** Above a native seat's task table once the session is no longer live. */
export const HQ_LAST_TASKS =
  "Tasks as last reported. They stay in the game after the mission end; the game may have changed them since.";

export const hqSeatShort = (hq: HqState | undefined, live = true): string => {
  const parts = hqSeatParts(hq, live);
  return `${parts.seat}, ${parts.tasks.toLowerCase()}`;
};

/** The objectives a live native task targets, so the map can mark and label them first. */
export const hqTargetIds = (hq: HqState | undefined): ReadonlySet<string> =>
  new Set(
    (hq?.tasks ?? []).flatMap((task) => (task.target_id === undefined ? [] : [task.target_id])),
  );

const kindWord: Record<HqState["options"][number]["kind"], string> = {
  seize: "Seize",
  establish: "Establish base toward",
};

/**
 * A native task by the game's own name for its objective ("Seize Halcyon
 * Strait Wharf"), or by its kind and target id when the objective is not known.
 */
export const hqTaskName = (
  task: NonNullable<HqState["tasks"]>[number],
  objectives: ReadonlyArray<Pick<ObjectiveState, "id" | "name">>,
): string => {
  const objective = objectives.find((candidate) => candidate.id === task.target_id);
  return `${kindWord[task.kind]} ${objective?.name ?? task.target_id ?? "an unnamed target"}`;
};

/** Whether the game's AI squads can take a task's base (`hq_squads` epochs); empty when unknown. */
const squadsText = (reach: "can_capture" | "cannot_capture" | undefined): string =>
  reach === undefined ? "" : reach === "can_capture" ? "Can capture" : "Players only";

export const HQ_OPTION_COLUMNS = ["Option", "Id", "Target", "Site", "AI squads"] as const;

/** Where an Establish option builds, as world x and z in metres; empty when the option has no site. */
export const siteText = (position: HqState["options"][number]["position"]): string =>
  position === undefined ? "" : `${Math.round(position[0])}, ${Math.round(position[2])}`;

/**
 * The rows of the options table: the game's label, the option id, the target
 * objective id, the site of an Establish option and whether squads can take it.
 */
export const hqOptionRows = (hq: HqState): ReadonlyArray<ReadonlyArray<string>> =>
  hq.options.map((option) => [
    option.label,
    option.option_id,
    option.target_id ?? "",
    siteText(option.position),
    squadsText(option.squads),
  ]);

export const HQ_TASK_COLUMNS = ["Task", "Id", "Target", "State", "AI squads", "Activity"] as const;

/**
 * What the addon reports doing for a task now, in a few words; "Not
 * reported" when it sends nothing. Never a claim that the task succeeded.
 */
export const activityText = (activity: NonNullable<HqState["tasks"]>[number]["activity"]) => {
  if (activity === undefined) return "Not reported";
  const parts = [
    `${activity.groups} squad${activity.groups === 1 ? "" : "s"}, ${activity.members_alive} alive`,
    ...(activity.stage === undefined ? [] : [activity.stage.replace("_", " ")]),
    ...(activity.supplies === undefined
      ? []
      : [
          `supplies ${activity.supplies.delivered}${activity.supplies.required === undefined ? "" : ` / ${activity.supplies.required}`}`,
        ]),
    ...(activity.vehicles === undefined
      ? []
      : [`${activity.vehicles} vehicle${activity.vehicles === 1 ? "" : "s"}`]),
    ...(activity.build === undefined
      ? []
      : [`build ${activity.build.value} / ${activity.build.required}`]),
  ];
  return parts.join(" · ");
};

/** The rows of the live tasks table: the task by name, the game's task id, the target objective id, the state. */
export const hqTaskRows = (
  hq: HqState,
  objectives: ReadonlyArray<Pick<ObjectiveState, "id" | "name">>,
): ReadonlyArray<ReadonlyArray<string>> =>
  (hq.tasks ?? []).map((task) => [
    hqTaskName(task, objectives),
    task.task_id,
    task.target_id ?? "",
    task.state,
    squadsText(task.squads),
    activityText(task.activity),
  ]);

export const noLiveSessions =
  "A session appears here when a game server with the Stavka addon connects. AI stays off until you grant it.";

/** The Sessions page without a live session while the game server's container has failed. */
export const SERVER_FAILED = {
  title: "The game server failed",
  description:
    "No session is live because the server is not running. The Host page has its log and starts it again.",
  link: "Open Host",
} as const;

/**
 * The live sessions in the order the Sessions page lists them: first those the
 * page has a notice for (a game that was refused, a session that waits for its
 * model, or whose sergeants are suspended), then the others, each group as the
 * Commander lists it.
 */
export const troubleFirst = (
  rows: ReadonlyArray<SessionSummary>,
  now: number,
): ReadonlyArray<SessionSummary> => {
  const noticed = (row: SessionSummary) =>
    row.refusal !== undefined || pauseNotices(row, now).length > 0;
  return [...rows.filter(noticed), ...rows.filter((row) => !noticed(row))];
};

type Tone = "green" | "red" | "orange" | "blue" | "neutral";

/**
 * The trigger the Commander stores for a decision its own timer started: the
 * Durable Object alarm that runs it. The session detail keeps this value.
 */
export const SCHEDULED_TRIGGER = "alarm";

/**
 * Why a decision ran, in the words the war room and the CLI show; the stored
 * trigger is a code of the Commander's engine. A decision the session's timer
 * started is the regular look on the interval, not an alert, so it reads
 * `scheduled`, as the general's situation and the debrief say. A sergeant
 * looks at its squad on a heartbeat or after an event of that squad, which the
 * trigger names by its id only. `objectives` gives a lost base its name. A
 * trigger this does not know is shown as stored.
 */
export const triggerText = (
  decision: Pick<DecisionEntry, "actor" | "trigger">,
  objectives: ReadonlyArray<Pick<ObjectiveState, "id" | "name">> = [],
): string => {
  const { trigger } = decision;
  const after = (prefix: string): string | null =>
    trigger.startsWith(prefix) ? trigger.slice(prefix.length) : null;
  if (trigger === SCHEDULED_TRIGGER) return "scheduled";
  if (trigger === "heartbeat") return "regular check";
  if (trigger === "hq:look") return "fresh look";
  if (after("hq:revision:") !== null) return "options changed";
  if (after("hq:task_ended:") !== null) return "task ended";
  if (after("fallback:") !== null) return "the general failed";
  if (after("event:") !== null) return "squad event";
  const squad = after("sergeant:");
  if (squad !== null) return `sergeant of ${squad}`;
  const lost = after("lost:");
  if (lost !== null) {
    return `lost ${objectives.find((objective) => objective.id === lost)?.name ?? lost}`;
  }
  return decision.actor === "sergeant" ? "squad event" : trigger;
};

/** The line of a decision in the list: its intent, or why it has none. */
export const decisionIntentText = (
  decision: Pick<DecisionEntry, "intent" | "status" | "inference_status">,
): string => {
  if (decision.intent !== "") return decision.intent;
  if (decision.status === "pending") return "Deciding…";
  if (decision.status === "failed")
    return `No decision: ${decision.inference_status === null ? "the call failed" : `the model call ended as ${decision.inference_status}`}.`;
  return "No stated intent";
};

/** `null`: the decisions of every decider. */
export type Decider = DecisionEntry["actor"] | null;

/**
 * The list a war room opens on: the general's own decisions while it commands,
 * which the sergeants' checks and the rule rounds would bury; every decider's
 * otherwise, when the rules' orders are the ones that are carried out.
 */
export const firstDecider = (summary: Pick<SessionSummary, "mode">): Decider =>
  summary.mode === "llm" ? "general" : null;

/** From this many sergeant or rule decisions in a row on, they are one line among every decider's. */
const DECISION_RUN = 3;

/** A place in the list of every decider's decisions. */
export interface DecisionRun {
  /** The oldest decision of the run. */
  readonly key: string;
  /** Newest first. */
  readonly decisions: ReadonlyArray<DecisionEntry>;
  /** "5 rule rounds · 12 orders · 20:49:02 to 20:50:50"; `null` for a decision that stands on its own. */
  readonly text: string | null;
}

/**
 * The decisions of every decider, newest first, with each run of sergeant
 * checks and each run of rule rounds as one place. The general's decisions
 * stand on their own, and so does one that failed or is not answered yet. A
 * run ends where the mission does.
 */
export const decisionRuns = (rows: ReadonlyArray<DecisionEntry>): ReadonlyArray<DecisionRun> => {
  const folds = (row: DecisionEntry) =>
    row.actor !== "general" && (row.status === "applied" || row.status === "discarded");
  const mission = (row: DecisionEntry) => COMMANDER_ID.exec(row.id)?.[2];
  const runs: Array<Array<DecisionEntry>> = [];
  for (const row of rows) {
    const last = runs.at(-1);
    const first = last?.[0];
    if (
      last !== undefined &&
      first !== undefined &&
      folds(row) &&
      folds(first) &&
      first.actor === row.actor &&
      mission(first) === mission(row)
    ) {
      last.push(row);
    } else {
      runs.push([row]);
    }
  }
  return runs.flatMap((run): ReadonlyArray<DecisionRun> => {
    const newest = run[0];
    const oldest = run.at(-1);
    if (newest === undefined || oldest === undefined || run.length < DECISION_RUN) {
      return run.map((decision) => ({ key: decision.id, decisions: [decision], text: null }));
    }
    const orders = run.reduce((sum, decision) => sum + decision.orders.length, 0);
    return [
      {
        key: oldest.id,
        decisions: run,
        text: `${run.length} ${newest.actor === "sergeant" ? "sergeant checks" : "rule rounds"} · ${orders} ${
          orders === 1 ? "order" : "orders"
        } · ${clock(oldest.started_at_ms)} to ${clock(newest.started_at_ms)}`,
      },
    ];
  });
};

const decisionNumber = (id: string): number => Number(COMMANDER_ID.exec(id)?.[3] ?? 0);

/**
 * Where to read on after a session's own list of decisions, or `null` when it
 * holds every one. The list ends at another place for each decider: without
 * one, the log goes on from the newest of these, so that nothing is passed over.
 */
export const olderDecisions = (
  detail: Pick<SessionDetail, "older">,
  decider: Decider,
): string | null => {
  const cut = detail.older?.decisions;
  if (cut === undefined) return null;
  if (decider !== null) return cut[decider];
  return [cut.general, cut.rule, cut.sergeant].reduce(
    (newest, id) =>
      newest === null || (id !== null && decisionNumber(id) > decisionNumber(newest)) ? id : newest,
    null,
  );
};

/** The place in the log where a page begins with this decision. */
export const decisionPageAt = (id: string): string =>
  id.replace(/\d+$/, (number) => String(Number(number) + 1));

/** Said with a list of decisions that is cut, so that its end is not taken for the start of the mission. */
export const decisionsCutText = (
  detail: Pick<SessionDetail, "older">,
  decider: Decider,
): string | null =>
  olderDecisions(detail, decider) === null
    ? null
    : `Older decisions are not listed: the list keeps the newest ${DECISION_LIST_LIMITS.general} of the general, ${DECISION_LIST_LIMITS.rule} of the rules and ${DECISION_LIST_LIMITS.sergeant} of the sergeants.`;

/** The same for a session's own list of commands. */
export const commandsCutText = (detail: Pick<SessionDetail, "older" | "receipts">): string | null =>
  (detail.older?.receipts ?? null) === null
    ? null
    : `Older commands are not listed: the list keeps the ${detail.receipts.length} that changed last.`;

/**
 * Whether a player has taken a squad, as the addon reports it on the group's
 * row (`controllable: false`), and what that means for the Commander. `null`
 * when the Commander commands it: the key is absent or `true`.
 */
export interface PlayerHold {
  /** The short word for a badge or a table cell. */
  readonly word: string;
  /** What it means for the Commander, in a few words. */
  readonly short: string;
  /** Why the Commander does not order it, in sentences. */
  readonly reason: string;
}

export const PLAYER_HELD: PlayerHold = {
  word: "player-held",
  short: "No orders until the player lets go",
  reason:
    "A player has taken this squad: a player is in it or controls one of its soldiers. The Commander gives it no orders until the player lets it go.",
};

export const playerHold = (group: Pick<GroupState, "controllable">): PlayerHold | null =>
  group.controllable === false ? PLAYER_HELD : null;

/** "3 player-held" for a count line, or `null` when the Commander commands every squad. */
export const playerHeldCount = (
  groups: ReadonlyArray<Pick<GroupState, "controllable">>,
): string | null => {
  const held = groups.filter((group) => playerHold(group) !== null).length;
  return held === 0 ? null : `${held} ${PLAYER_HELD.word}`;
};

/** The Commander's own states for a command, in the colours the page uses. */
export const stateTone: Record<CommandState, Tone> = {
  queued: "neutral",
  sent: "neutral",
  resent: "orange",
  accepted: "blue",
  completed: "green",
  failed: "red",
  expired: "orange",
};

/** A Commander from before `order` reports only the older four statuses. */
export const statusTone: Record<ReceiptEntry["status"], Tone> = {
  pending: "neutral",
  accepted: "blue",
  completed: "green",
  failed: "red",
};

export const answerTone: Record<UnmatchedReceipt["status"], Tone> = {
  accepted: "blue",
  completed: "green",
  failed: "red",
};

/** Map coordinates as the tactical map reads them: east (x) and north (z), whole metres. */
const place = (position: Vector3): string =>
  `${Math.round(position[0])}, ${Math.round(position[2])}`;

/** One line that says what a command tells the game to do. */
export const orderText = (command: Command): string => {
  switch (command.type) {
    case "spawn_group": {
      const { template, position, target_objective: target } = command.params;
      return `Spawn ${template} at ${place(position)}${target === undefined ? "" : `, bound for ${target}`}`;
    }
    case "despawn_group":
      return `Despawn ${command.params.group_id}`;
    case "move_group":
      return `Move ${command.params.group_id} to ${place(command.params.destination)}`;
    case "attack_group":
      return `${command.params.group_id} attacks ${place(command.params.destination)}`;
    case "sweep_group":
      return `${command.params.group_id} sweeps toward ${place(command.params.destination)}`;
    case "defend_group": {
      const { group_id: group, position, radius } = command.params;
      return `${group} defends ${place(position)}${radius === undefined ? "" : `, ${radius} m radius`}`;
    }
    case "patrol_group": {
      const { group_id: group, position, radius } = command.params;
      return `${group} patrols ${place(position)}, ${radius} m radius`;
    }
    case "select_hq_task":
      return `Create native HQ task ${command.params.option_id} (options revision ${command.params.revision})`;
    case "set_objective": {
      const params = command.params;
      switch (params.action) {
        case "create":
          return `Create objective ${params.objective_id} at ${place(params.position)}${params.status === undefined ? "" : `, ${params.status}`}`;
        case "update": {
          const changes = [
            params.position === undefined ? null : `at ${place(params.position)}`,
            params.status === undefined ? null : params.status,
          ].filter((change) => change !== null);
          return `Update objective ${params.objective_id}: ${changes.join(", ")}`;
        }
        case "remove":
          return `Remove objective ${params.objective_id}`;
        case "assign":
          return `Assign ${params.assignee_group_id} to objective ${params.objective_id}`;
      }
    }
  }
};

const times = (count: number): string => (count === 1 ? "once" : `${count} times`);

/**
 * What the game answered for a command, in words. A `spawn_group` receipt
 * carries the new group's id in `reason`; on any other command a reason is
 * why the order failed or ended.
 */
export const answerText = (receipt: ReceiptEntry): string => {
  const order = receipt.order;
  if (order === undefined) {
    // An older Commander: only the merged status is known.
    if (receipt.status === "pending") return "No answer from the addon yet";
    return `${receipt.status}${receipt.reason === null ? "" : `: ${receipt.reason}`}`;
  }
  if (order.answer !== null) {
    const { status, reason } = order.answer;
    if (reason === null) return `Addon answered ${status}`;
    if (order.command.type === "select_hq_task" && status === "completed") {
      return `The game created native task ${reason}`;
    }
    return order.command.type === "spawn_group" && status !== "failed"
      ? `Addon answered ${status}, group ${reason}`
      : `Addon answered ${status}: ${reason}`;
  }
  switch (order.state) {
    case "queued":
      return "Not sent yet: it goes out with the next tick reply";
    case "sent":
      return "Sent once, no answer from the addon yet";
    case "resent":
      return `Sent ${times(order.attempts)}, no answer from the addon yet`;
    case "expired":
      return receipt.reason === "epoch_ended"
        ? "No final answer before the mission restarted; the Commander closed it"
        : receipt.reason === "hq_grant_ended"
          ? "No final answer before the grant or the mode changed; the Commander closed it"
          : `No answer after being sent ${times(order.attempts)}; the Commander stopped waiting`;
    default:
      return "No answer from the addon yet";
  }
};

/** What an unmatched receipt said, in the addon's own words. */
export const unmatchedText = (receipt: UnmatchedReceipt): string =>
  receipt.reason === null ? "no reason given" : receipt.reason;

/** "Decisions 5", and "Decisions 400+" when the session has more than it lists. */
export const decisionsTabLabel = (detail: Pick<SessionDetail, "older" | "decisions">): string =>
  `Decisions ${detail.decisions.length}${olderDecisions(detail, null) === null ? "" : "+"}`;

/** "Commands 5", "Commands 200+", and "Commands 5 · 13 unmatched" when the addon reported on foreign ids. */
export const commandsTabLabel = (
  detail: Pick<SessionDetail, "older" | "receipts" | "unmatched_receipts">,
): string => {
  const { receipts, unmatched_receipts: unmatched } = detail;
  const commands = `Commands ${receipts.length}${commandsCutText(detail) === null ? "" : "+"}`;
  return unmatched === undefined || unmatched.length === 0
    ? commands
    : `${commands} · ${unmatched.length} unmatched`;
};

export const UNMATCHED_TITLE = "Receipts for commands this Commander did not send";

export const UNMATCHED_EXPLANATION =
  "The addon reported on these command ids, but this Commander has no record of sending them. That usually means a previous Commander instance, a restart, or another controller is commanding this faction. The Commander does not act on them.";

/** One thing the owner should know about why no model, or not every model, is playing. */
export interface PauseNotice {
  readonly kind: "refused" | "disconnected" | "grant" | "degraded" | "sergeants";
  /** `error` when a key was rejected, or the game: nothing recovers until the operator acts. */
  readonly tone: "alert" | "error";
  readonly title: string;
  /** The Commander's own word for the cause, where the title says it in other words. */
  readonly reason: string | null;
  /** The whole notice: `lasting` and `retry` in sentences. */
  readonly text: string;
  /** What holds while the notice stands. */
  readonly lasting: string;
  /**
   * What changes while it stands: when the paused path is tried again, counted
   * down, or when the last tick or refusal came. Empty when nothing does.
   */
  readonly retry: string;
  /** When the paused path is tried again, for a tooltip with the wall-clock time; `null` when no time decides. */
  readonly until_ms: number | null;
  /** What the owner does about it: the control's words, and the page or the dialog it opens. */
  readonly action: { readonly label: string; readonly opens: "models" | "host" | "grant" };
}

const KEY_REJECTED =
  "Inference rejected the key for this tier. Retries will keep failing until the credential is fixed: check the tier on the Models page.";

/** When a tier at its daily spend cap is asked again: the pause's words, and a refused rewrite's. */
const UNTIL_CAP_LIFTS = "until 00:00 UTC or until a higher cap is saved on the Models page";

const CAP_REACHED = `Calls to this tier are refused ${UNTIL_CAP_LIFTS}. After saving one, renew the grant to go on at once.`;

/** What the operator can do about it; `null` when only time helps. */
const adviceOf = (pause: ModelPause): string | null =>
  pause.flagged ? KEY_REJECTED : pause.reason === SPEND_CAP_REASON ? CAP_REACHED : null;

const retry = (pause: ModelPause, now: number, what: string): string =>
  pause.until_ms > now
    ? `${what} is tried again in ${duration(pause.until_ms - now)}.`
    : `${what} is being retried: its next call decides.`;

/**
 * Why no model plays a running mission although a grant was given, for the
 * war room and `stavka session show`: the grant ran out, or does not cover
 * this mission. `null` while a model may decide, without a grant (the strip's
 * own state), and for a session that is not live or was refused.
 */
export const grantNotice = (summary: SessionSummary, now: number): PauseNotice | null => {
  const { grant } = summary;
  if (grant === null || summary.mode !== "rule" || !modeIsNow(summary)) return null;
  const standing = grantStanding(grant, now);
  if (standing === "live" || standing === "ending") return null;
  const lasting =
    summary.hq_mode === true
      ? "The game's AI commander has the seat. Renew the grant and Stavka takes it back within a minute."
      : "The rule commander has the session. Renew the grant and the model commands again.";
  return {
    kind: "grant",
    tone: "alert",
    title: `The AI is not playing: ${
      standing === "spent"
        ? `the grant's ${grant.request_budget} requests are spent`
        : standing === "expired"
          ? `the grant expired at ${clock(grant.expires_at_ms)}`
          : "the grant does not cover this mission"
    }`,
    reason: null,
    text: lasting,
    lasting,
    retry: "",
    until_ms: null,
    action: { label: "Renew grant", opens: "grant" },
  };
};

/**
 * That the last call of the game was refused, and what the owner does about it,
 * by whether the addon has stopped on it. `null` while the game is accepted.
 */
export const refusalNotice = (summary: Pick<SessionSummary, "refusal">): PauseNotice | null => {
  const { refusal } = summary;
  if (refusal === undefined) return null;
  const lasting = `The Commander answered its ${refusal.call} with HTTP ${refusal.status}: ${refusal.message}. ${
    isBuiltAgain(refusal)
      ? "The addon builds the tick again by itself, at least once a minute. A refusal that stays means a script error on the game server, or a build of the addon that does not fit this deployment: look at the server's log first. If nothing changes within a few minutes, restart the game server; that ends the running match."
      : `The addon stops on that and does not connect again by itself. Restart the game server; that ends the running match. ${
          refusal.status === 409
            ? "If it is refused again, another server plays under this session id, or the clock of the host went back."
            : "If it is refused again, install the build of the addon that fits this deployment."
        }`
  }`;
  // The addon builds a tick again, and every refusal of it has a new time.
  const last = `The game was last refused at ${dateTime(refusal.refused_at_ms)}.`;
  return {
    kind: "refused",
    tone: "error",
    title: "The game was refused",
    reason: null,
    text: `${lasting} ${last}`,
    lasting,
    retry: last,
    until_ms: null,
    action: { label: "Open Host", opens: "host" },
  };
};

/**
 * That the game server of a running mission stopped reporting, for the war
 * room and `stavka session show`: everything they show is then its last
 * report. `null` for a live session, for an ended mission, and for a game that
 * was refused: that server did report.
 */
export const disconnectedNotice = (summary: SessionSummary, now: number): PauseNotice | null => {
  if (summary.connected || summary.mission_ended || summary.refusal !== undefined) return null;
  const lasting = "This is the last state it reported. The Host page says whether the server runs.";
  const since =
    summary.last_tick_at_ms === null
      ? ""
      : `Its last tick came ${duration(now - summary.last_tick_at_ms)} ago.`;
  return {
    kind: "disconnected",
    tone: "alert",
    title: "The game server stopped sending ticks",
    reason: null,
    text: [lasting, ...(since === "" ? [] : [since])].join(" "),
    lasting,
    retry: since,
    until_ms: null,
    action: { label: "Open Host", opens: "host" },
  };
};

/**
 * Why no model, or not every model, plays a session, in words: it is
 * `degraded`, or its sergeants are suspended. Empty when every model path is
 * healthy, and for a Commander from before these keys.
 */
export const pauseNotices = (summary: SessionSummary, now: number): ReadonlyArray<PauseNotice> => {
  const notices: Array<PauseNotice> = [];
  const { degraded, sergeants_suspended: sergeants } = summary;
  const words = (lasting: string, again: string, advice: string | null) => ({
    text: [lasting, again, ...(advice === null ? [] : [advice])].join(" "),
    lasting: advice === null ? lasting : `${lasting} ${advice}`,
    retry: again,
  });
  const mends = (pause: ModelPause) =>
    ({
      label: pause.reason === SPEND_CAP_REASON ? "Raise the cap" : "Open Models",
      opens: "models",
    }) as const;
  if (degraded != null) {
    const waiting = summary.mode === "degraded";
    const cause = pauseCause(degraded, "commander");
    // A sentence of its own while the session waits for the owner.
    const plain = !waiting
      ? null
      : degraded.reason === SPEND_CAP_REASON
        ? `The model is out of money for today: ${cause}`
        : degraded.reason === KEY_REJECTED_REASON
          ? `${cause.charAt(0).toUpperCase()}${cause.slice(1)}`
          : null;
    notices.push({
      kind: "degraded",
      tone: degraded.flagged ? "error" : "alert",
      title: plain ?? (waiting ? `Degraded: ${cause}` : `Retrying after degraded: ${cause}`),
      reason: plain === null ? null : degraded.reason,
      ...words(
        waiting
          ? summary.hq_mode === true
            ? HQ_LENT
            : "The rule commander has the session."
          : "The session is back in AI mode on probation.",
        retry(degraded, now, "The general's tier"),
        adviceOf(degraded),
      ),
      until_ms: degraded.until_ms,
      action: mends(degraded),
    });
  }
  if (sergeants != null) {
    notices.push({
      kind: "sergeants",
      tone: sergeants.flagged ? "error" : "alert",
      title: `Sergeants suspended: ${pauseCause(sergeants, "sergeant")}`,
      reason: sergeants.reason === KEY_REJECTED_REASON ? sergeants.reason : null,
      ...words(
        "The general keeps deciding and urgent events go to it directly.",
        retry(sergeants, now, "The sergeant tier"),
        adviceOf(sergeants),
      ),
      until_ms: sergeants.until_ms,
      action: mends(sergeants),
    });
  }
  return notices;
};

/** The link of a session whose last game call was refused, whatever else is known of it. */
export const REFUSED = "Refused";

/** Whether the mode is who commands now, and not who did last. */
export const modeIsNow = (
  summary: Pick<SessionSummary, "mission_ended" | "connected" | "refusal">,
): boolean => summary.connected && !summary.mission_ended && summary.refusal === undefined;

/** Under the title of a match's timeline: what of it is not there; `null` when all of it is. */
export const timelineGapText = ({ timeline }: Pick<MatchDetail, "timeline">): string | null =>
  timeline === undefined
    ? "Not kept for this match."
    : timeline.facts.length === 0
      ? "The game reported nothing."
      : timeline.left_out === 0
        ? null
        : `${timeline.left_out} older ${timeline.left_out === 1 ? "entry is" : "entries are"} left out.`;

/** Of a match without a debrief: why, and whether the model can still write one. */
export const noDebriefText = ({ rewritable }: Pick<Debrief, "rewritable">): string =>
  rewritable === true
    ? "No debrief: the game never ended this match, and it went away without an AI grant or a decision. The model can write one from the log."
    : "No debrief: the match is still being played, or what one is written from was not kept.";

const DEBRIEF_CAUSES = {
  mission_ended: "Written when the game reported the end of the mission.",
  operator: "Written when the owner ended the mission.",
  disconnected: "Interim: written when the server disconnected without ending the mission.",
  timed_out: "Interim: written when ticks stopped arriving.",
} as const;

/**
 * Which mission a debrief is of, why it was written, and whether a later one
 * will replace it. `opened`: it is shown with the match it is of.
 */
export const debriefCauseText = (
  debrief: Pick<Debrief, "cause" | "earlier_mission_epoch">,
  opened = false,
): string | null => {
  const { cause, earlier_mission_epoch: earlier } = debrief;
  const interim = cause === "disconnected" || cause === "timed_out";
  const parts = [
    earlier === undefined
      ? null
      : `Of an earlier mission, epoch ${earlier}: the current one has no debrief yet.`,
    cause === undefined ? null : DEBRIEF_CAUSES[cause],
    interim && earlier === undefined && !opened
      ? "Ending the mission writes the final debrief."
      : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(" ");
};

/**
 * Whether `stavka/heavy` will write the debrief if the mission ends now, in
 * the words the "End mission" dialog shows. It mirrors the Commander's rule
 * (`PRODUCT.md` section 5.3): a final debrief needs a grant for this mission
 * epoch with budget left; the grant may have expired by time.
 */
export const debriefPlan = (
  summary: Pick<SessionSummary, "grant" | "mission_epoch">,
  now: number,
): { readonly model: boolean; readonly text: string } => {
  const grant = summary.grant;
  const last =
    grant !== null && grantGoesOn(grant, now) && grant.requests_used + 1 >= grant.request_budget
      ? " It is the last request of the grant: later missions get no model."
      : "";
  const later = "You can have the model rewrite it afterwards from the Debrief tab.";
  if (grant === null || grant.mission_epoch !== summary.mission_epoch) {
    return {
      model: false,
      text: `No model will be used: this mission has no AI grant. The debrief is laid out from the decision log. ${later}`,
    };
  }
  if (grant.requests_used >= grant.request_budget) {
    return {
      model: false,
      text: `No model will be used: the AI grant's request budget is spent (${grant.requests_used} of ${grant.request_budget}). The debrief is laid out from the decision log. ${later}`,
    };
  }
  return {
    model: true,
    text:
      grant.expires_at_ms <= now
        ? "The model (stavka/heavy) will write the debrief from the decision log, as one request on the AI grant. The grant has expired, but it covered this mission."
        : `The model (stavka/heavy) will write the debrief from the decision log, as one request on the AI grant.${last}`,
  };
};

/** Whether a model wrote the debrief, and when none did, why not. */
export const debriefWriterText = (
  debrief: Pick<Debrief, "model" | "without_model" | "model_error" | "status">,
): string => {
  if (debrief.status === "writing") return "The model (stavka/heavy) is writing it.";
  if (debrief.model !== null) return `Written by the model ${debrief.model}.`;
  switch (debrief.without_model) {
    case "no_grant":
      return "No model was used: the mission had no AI grant when the debrief was written (none was given, it was revoked, or it had ended before the mission). This is the decision log.";
    case "budget_spent":
      return "No model was used: the AI grant's request budget was spent. This is the decision log.";
    case "grant_expired":
      return "No model was used: the AI grant had expired when the session went away. This is the decision log.";
    case "model_failed":
      return `The model (stavka/heavy) did not write it${debrief.model_error === undefined ? "" : `: ${debrief.model_error}`}. This is the decision log.`;
    default:
      return "No model was used. This is the decision log.";
  }
};

/**
 * Before the offer to rewrite a debrief that a model wrote. The Commander
 * offers it (`rewritable`) for one kind only: an interim text of a match that
 * is over and went on after it was written.
 */
export const REWRITE_INTERIM_TEXT =
  "The match went on after this interim debrief was written; a rewrite is of the whole match.";

/**
 * What the owner authorizes by having the model write or rewrite a debrief. A
 * call that a limit answered (the tier's spend cap, the provider's rate or
 * usage limit) or that the Commander lost in a restart leaves the offer
 * (`rewritable`); any other answer uses it up.
 */
export const REWRITE_TEXT =
  "Authorizes one stavka/heavy call for this debrief, outside any AI grant. It can be done once: a call that a limit refused, or that no result came back from, does not count.";

/**
 * How long calls that were being made when a debrief was refused can still hold
 * the cap. A call holds it until it ends, a call ends by its deadline, and no
 * request to inference carries a deadline longer than 10 minutes (`DeadlineMs`
 * of `@stavka/inference-api`; the Commander's own longest is the debrief's 2
 * minutes).
 */
const CAP_HELD_MS = 600_000;

/**
 * What stands in the way of the rewrite a debrief offers at `now`, or `null`. A
 * call the daily spend cap of the tier refused was made to no model, and the
 * next is refused the same way while the cap stands: in the words of the pause
 * (`CAP_REACHED`). Inference gives a time only for a cap that is reached, and
 * past that time nothing is said: the day the cap counted has ended. Without a
 * time the cap was held by calls still being made when the debrief was written
 * (`written_at_ms`: a failed debrief is written when it fails), which is said
 * for as long as such a call can last (`CAP_HELD_MS`). A rewrite refused after
 * either leaves a debrief that says so again. The offer itself stays: the cap
 * can have been raised since.
 */
export const rewriteAtCapText = (
  debrief: Pick<Debrief, "without_model" | "model_limit" | "written_at_ms">,
  now: number,
): string | null => {
  if (debrief.without_model !== "model_failed" || debrief.model_limit?.reason !== "spend_cap") {
    return null;
  }
  const { reset_at_ms: lifts } = debrief.model_limit;
  if (lifts !== null) {
    return now < lifts
      ? `At the daily spend cap a rewrite is refused ${UNTIL_CAP_LIFTS}. A refused rewrite is not used up.`
      : null;
  }
  const refused = debrief.written_at_ms;
  return refused !== null && now - refused < CAP_HELD_MS
    ? "With the daily spend cap held by the calls being made now, a rewrite is refused until they have ended or until a higher cap is saved on the Models page. A refused rewrite is not used up."
    : null;
};

const END_IT = { page: "here", cli: "with `stavka session end`" } as const;
const READ_AGAIN = {
  page: "This page checks again every 10 seconds.",
  cli: "Read it again in a few seconds.",
} as const;

/**
 * The Debrief tab with no text to show, on the page and in `stavka session
 * debrief`: a title and a sentence. A failed debrief keeps the decision log as
 * its text, so one without text is a row an older Commander left in `writing`;
 * what is said of it holds whether the model was asked or not.
 */
export const debriefEmptyText = (
  debrief: Pick<Debrief, "status" | "model_error">,
  on: "page" | "cli",
): readonly [title: string, text: string] => {
  switch (debrief.status) {
    case "unavailable":
      return [
        "No debrief yet",
        `The debrief is written when the mission ends: when the game reports it, or when you end the mission ${END_IT[on]}.`,
      ];
    case "writing":
      return [
        "Writing the debrief",
        `The heavy tier is writing it from the decision log. ${READ_AGAIN[on]}`,
      ];
    case "failed":
      return [
        "The debrief could not be written",
        `The model (stavka/heavy) did not write it${debrief.model_error === undefined ? "" : `: ${debrief.model_error}`}. No text of it was kept.`,
      ];
    case "ready":
      return ["No debrief text", "The debrief is marked ready but has no text."];
  }
};

export const verdictTone: Record<DecisionOrderDetail["verdict"], Tone> = {
  accepted: "green",
  rejected: "red",
  dropped: "orange",
};

/**
 * What became of an order, in the list of decisions. The contract's `queued`
 * also covers a command that was sent: the Commands list says which.
 */
export const orderOutcomeText = (outcome: DecisionEntry["orders"][number]["outcome"]): string =>
  outcome === "queued" ? "no answer yet" : outcome;

/** What the planner did with an order, and why, in a sentence. */
export const verdictText = (
  order: Pick<DecisionOrderDetail, "verdict" | "verdict_reason">,
): string => {
  const reason = order.verdict_reason ?? "no reason logged";
  switch (order.verdict) {
    case "accepted":
      return "The planner accepted it and queued a command.";
    case "rejected":
      return `The planner rejected it, so no command was queued: ${reason}.`;
    case "dropped":
      return `The planner accepted it, then dropped the command before it was sent: ${reason}.`;
  }
};

/** Why a decision has no raw model answer in the log. */
export const noAnswerText = (
  entry: Pick<DecisionEntry, "actor" | "status" | "inference_status">,
): string => {
  if (entry.actor === "rule") return "None: the rule commander decides in code, without a model.";
  if (entry.status === "pending") return "None yet: the model has not answered.";
  return `None: no answer was kept (inference status ${entry.inference_status ?? "unknown"}).`;
};
