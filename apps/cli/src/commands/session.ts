import {
  ago,
  clock,
  count,
  dateTime,
  duration,
  latency,
  serverNow,
  span,
} from "@stavka/app/view/format";
import {
  answerText,
  commandsCutText,
  commandsTabLabel,
  debriefCauseText,
  debriefPlan,
  debriefWriterText,
  decisionIntentText,
  decisionsCutText,
  decisionsTabLabel,
  earlierEpoch,
  endMissionText,
  forgetDialog,
  HQ_OPTION_COLUMNS,
  HQ_TASK_COLUMNS,
  grantAcknowledgesSquads,
  grantActionLabel,
  grantDialog,
  GRANT_FOR_NOTHING,
  grantGoesOn,
  HQ_EXECUTION_NOT_REPORTED,
  hqConstructionGrant,
  hqSquadsGrant,
  hqOptionRows,
  HQ_LAST_TASKS,
  hqSeatShort,
  hqSeatText,
  hqControl,
  hqTaskRows,
  matchText,
  modeWord,
  nativeHqOf,
  noAnswerText,
  noDebriefText,
  olderDecisions,
  orderOutcomeText,
  outcomeText,
  orderText,
  PLAYER_HELD,
  playerHeldCount,
  playerHold,
  playersText,
  revokeDialog,
  REWRITE_TEXT,
  rulesDialog,
  squadControl,
  timelineGapText,
  triggerText,
  UNMATCHED_EXPLANATION,
  UNMATCHED_TITLE,
  unmatchedText,
  verdictText,
} from "@stavka/app/view/session";
import {
  CommandCursor,
  type Debrief,
  DecisionCursor,
  type DecisionDetail,
  type DecisionEntry,
  DecisionParams,
  LIST_PAGE_LIMIT,
  type LoggedJson,
  type MatchDetail,
  MatchParams,
  type ReceiptEntry,
  type SessionDetail,
  type SessionNote,
  SessionParams,
  type SessionSummary,
  type UnmatchedReceipt,
} from "@stavka/commander-api";
import type { Vector3 } from "@stavka/protocol";
import { Duration, Effect, FileSystem, Option, Path, type Schema } from "effect";
import { Argument, Flag } from "effect/cli";

import { Operator } from "../client";
import { define } from "../command";
import { failure } from "../failure";
import { followRead } from "../follow";
import { confirm, emit, emitNext, explain, Json, outputClosed } from "../output";
import { blocks, facts, indent, section, table } from "../text";
import {
  grantCovers,
  grantText,
  linkText,
  noticeLines,
  summaryLine,
  tickText,
} from "./session-text";

const session = {
  session: Argument.String("session").pipe(
    Argument.withSchema(SessionParams.session_id),
    Argument.withDescription("The session id, as `stavka sessions list` prints it"),
  ),
  faction: Argument.String("faction").pipe(
    Argument.withSchema(SessionParams.faction),
    Argument.withDescription("The faction the Commander plays in that session"),
  ),
};

const paramsOf = (input: { readonly session: string; readonly faction: string }) => ({
  session_id: input.session,
  faction: input.faction,
});

const epochFlag = Flag.Int("epoch").pipe(
  Flag.withDescription(
    "The mission epoch to act on. Default: the session's current epoch, read first, as the page sends the one it shows",
  ),
  Flag.optional,
);

const readDetail = (input: { readonly session: string; readonly faction: string }) =>
  Effect.gen(function* () {
    const operator = yield* Operator;
    return yield* operator.call((api) => api.sessions.get({ params: paramsOf(input) }));
  });

/** Map coordinates as the tactical map reads them: east (x) and north (z), whole metres. */
const place = (position: Vector3): string =>
  `${Math.round(position[0])}, ${Math.round(position[2])}`;

// --- the war room ------------------------------------------------------------------

/** Who commands, as the strip shows it: by the mode, or on a native-seat session by the seat; nobody once the mission has ended. */
const controlOf = (
  detail: SessionDetail,
  now: number,
): { readonly word: string; readonly text: string } => {
  const { summary } = detail;
  if (summary.hq_mode !== true) return squadControl(summary);
  const native = hqControl(detail, now);
  return {
    word: native.word,
    text: [
      native.text,
      native.detail,
      native.word === modeWord[summary.mode].toUpperCase()
        ? null
        : `Mode: ${modeWord[summary.mode]}.`,
    ]
      .filter((part) => part !== null)
      .join(" "),
  };
};

const stripText = (detail: SessionDetail, now: number): string => {
  const { summary, mission, resources } = detail;
  const control = controlOf(detail, now);
  const grant = summary.grant;
  return facts([
    ["Control", `${control.word}. ${control.text}`],
    ["Link", linkText(summary)],
    [
      "Mission",
      `${summary.mission_id} (${summary.map_name}, epoch ${summary.mission_epoch}, ${summary.doctrine})`,
    ],
    ["Last tick", tickText(summary, now)],
    ["Elapsed", mission === null ? "unknown" : span(mission.time_elapsed_seconds)],
    ["Players", mission === null ? "unknown" : playersText(mission.player_count)],
    ["Result", outcomeText(summary)],
    summary.hq_mode === true
      ? [
          nativeHqOf(summary)!.word,
          `${summary.mission_ended || !summary.connected ? "last reported: " : ""}${hqSeatShort(detail.hq, !summary.mission_ended && summary.connected)}`,
        ]
      : [
          "Manpower",
          resources === null
            ? "unknown"
            : `${resources.manpower}, cap ${resources.max_active_units} groups, vehicle pool ${resources.vehicle_pool}, reinforcement cooldown ${duration(resources.reinforcement_cooldown_seconds * 1000)}`,
        ],
    ["AI grant", grantText(summary, now)],
    ["Grant covers", grantCovers(summary, now)],
    [
      "Granted",
      grant === null ? null : `by ${grant.granted_by} at ${dateTime(grant.granted_at_ms)}`,
    ],
  ]);
};

const showText = (detail: SessionDetail): string => {
  const now = serverNow();
  const { summary, groups, objectives, contacts } = detail;
  const notices = noticeLines(summary, now);
  const held = playerHeldCount(groups);
  return blocks(
    section(`${summary.session_id} / ${summary.faction}`, stripText(detail, now)),
    notices.length === 0 ? null : notices.join("\n"),
    summary.hq_mode === true && groups.length === 0
      ? null
      : section(
          `Groups (${groups.length}${held === null ? "" : `, ${held}`})`,
          groups.length === 0
            ? "No groups yet. They appear with the first full snapshot."
            : blocks(
                table(
                  [
                    "Group",
                    "Template",
                    "Status",
                    "Behavior",
                    "Strength",
                    "Control",
                    "Position (east, north)",
                  ],
                  groups.map((group) => {
                    const hold = playerHold(group);
                    return [
                      group.id,
                      group.template,
                      group.status,
                      group.behavior,
                      `${group.strength.current} / ${group.strength.max}`,
                      hold === null ? "Commander" : `${hold.word}: ${hold.short.toLowerCase()}`,
                      place(group.position),
                    ];
                  }),
                ),
                held === null ? null : `${PLAYER_HELD.word}: ${PLAYER_HELD.reason}`,
              ),
        ),
    summary.hq_mode === true
      ? section(
          `Native commander seat${detail.hq === undefined ? "" : ` (revision ${detail.hq.revision})`}`,
          blocks(
            nativeHqOf(summary)!.text,
            hqSeatText(detail.hq, !summary.mission_ended && summary.connected),
            detail.hq === undefined || (detail.hq.tasks ?? []).length === 0
              ? null
              : blocks(
                  !summary.mission_ended && summary.connected ? null : HQ_LAST_TASKS,
                  HQ_EXECUTION_NOT_REPORTED,
                  table(HQ_TASK_COLUMNS, hqTaskRows(detail.hq, objectives)),
                ),
            detail.hq === undefined
              ? null
              : detail.hq.options.length === 0
                ? "Options: none the game allows now."
                : table(HQ_OPTION_COLUMNS, hqOptionRows(detail.hq)),
            detail.hq === undefined || (detail.hq.tasks ?? []).length === 0
              ? "Live Stavka tasks: none."
              : null,
          ),
        )
      : null,
    section(
      `Objectives (${objectives.length})`,
      objectives.length === 0
        ? "None."
        : table(
            ["Objective", "Name", "Status", "Capture", "Capturable", "Position (east, north)"],
            objectives.map((objective) => [
              objective.id,
              objective.name,
              objective.status,
              `${Math.round(objective.capture_progress * 100)}%`,
              objective.capturable === undefined ? "" : objective.capturable ? "yes" : "no",
              place(objective.position),
            ]),
          ),
    ),
    section(
      `Contacts (${contacts.length}), only what this faction's groups perceive`,
      contacts.length === 0
        ? "None."
        : table(
            [
              "Contact",
              "Type",
              "Count",
              "Confidence",
              "Age",
              "Reported by",
              "Position (east, north)",
            ],
            contacts.map((contact) => [
              contact.id,
              contact.type,
              String(contact.estimated_count),
              contact.confidence,
              duration(contact.age_seconds * 1000),
              contact.reported_by,
              place(contact.last_known_position),
            ]),
          ),
    ),
    `Tabs: ${decisionsTabLabel(detail)}, ${commandsTabLabel(detail)}, Log ${detail.notes?.length ?? 0}. Read them with \`stavka session decisions\`, \`commands\`, \`log\` and \`debrief\`, and the matches that are over with \`stavka session matches\`.`,
  );
};

export const sessionShow = define({
  path: ["session", "show"],
  page: "Session",
  control: "the control strip, the tactical map and the roster",
  summary: "The war room: control, mission, grant, groups, objectives and contacts",
  details: [
    "The map is printed as three tables with positions in metres east and north.",
    "A squad a player has taken reads player-held in the Control column, as on the map and the roster; the Commander gives it no orders.",
    "A native-seat session (hq_mode) reads Native HQ: it shows the commander seat, the options the game allows now and Stavka's live tasks by the game's objective names with their ids, as the war room's Native commander seat panel does, and no roster or manpower, which do not apply to it.",
    "With --json, the whole SessionDetail, including decisions, commands and the log.",
  ],
  config: session,
  run: (input) =>
    Effect.gen(function* () {
      const detail = yield* readDetail(input);
      yield* emit(detail, showText);
    }),
});

// --- the two lists that go on: decisions and commands ----------------------------------

const limitFlag = (rows: string) =>
  Flag.Int("limit").pipe(
    Flag.withDescription(`At most this many ${rows}, the newest`),
    Flag.filter(
      (value) => value > 0,
      (value) => `--limit must be a whole number above 0, not ${value}`,
    ),
    Flag.optional,
  );

const beforeFlag = <A extends string>(rows: string, cursor: Schema.Codec<A, string>) =>
  Flag.String("before").pipe(
    Flag.withSchema(cursor),
    Flag.withDescription(
      `Only ${rows} older than this place, as the end of a list prints it; ${LIST_PAGE_LIMIT} without --limit`,
    ),
    Flag.optional,
  );

/** The newest rows from a place on, read page by page until there are as many as asked for. */
const readPages = <
  Cursor extends string | number,
  Page extends { readonly next: Cursor | null; readonly mission_epoch: number },
  Row,
  E,
  R,
>(
  input: { readonly limit: Option.Option<number>; readonly before: Option.Option<Cursor> },
  read: (query: { readonly before?: Cursor; readonly limit: number }) => Effect.Effect<Page, E, R>,
  rowsOf: (page: Page) => ReadonlyArray<Row>,
) =>
  Effect.gen(function* () {
    const wanted = Option.getOrElse(input.limit, () => LIST_PAGE_LIMIT);
    const rows: Array<Row> = [];
    let before = Option.getOrUndefined(input.before);
    while (true) {
      const page = yield* read({
        ...(before === undefined ? {} : { before }),
        limit: Math.min(LIST_PAGE_LIMIT, wanted - rows.length),
      });
      rows.push(...rowsOf(page));
      if (page.next === null || rows.length >= wanted) {
        return { rows, next: page.next, epoch: page.mission_epoch };
      }
      before = page.next;
    }
  });

/** The last lines of a list that goes on: that it is cut, and the command that reads on. */
const goesOn = (
  what: "decisions" | "commands" | "matches",
  input: { readonly session: string; readonly faction: string },
  next: string | number | null,
  cut: string | null = null,
  filter = "",
): string | null =>
  next === null
    ? null
    : [
        ...(cut === null ? [] : [cut]),
        `Older ${what}: stavka session ${what} ${input.session} ${input.faction}${filter} --before ${next}`,
      ].join("\n");

// --- decisions -----------------------------------------------------------------------

const actorLabel = { general: "General", sergeant: "Sergeant", rule: "Rules" } as const;

/** `epoch` is the session's now: a decision of an earlier mission names its own, as in the tab. */
const decisionBlock = (decision: DecisionEntry, epoch: number, withOrders = true): string => {
  const earlier = earlierEpoch(decision.id, epoch);
  const who = `${actorLabel[decision.actor]}${decision.group_id === null ? "" : ` · ${decision.group_id}`}`;
  const model =
    decision.model === null
      ? null
      : `${decision.model}${decision.latency_ms === null ? "" : `, ${latency(decision.latency_ms)}`}${
          decision.input_tokens === null || decision.output_tokens === null
            ? ""
            : `, ${count(decision.input_tokens)} in / ${count(decision.output_tokens)} out`
        }${decision.inference_status === null ? "" : `, inference ${decision.inference_status}`}`;
  const head = [
    clock(decision.started_at_ms),
    decision.id,
    who,
    decision.status,
    ...(earlier === null ? [] : [`epoch ${earlier}`]),
    `trigger ${triggerText(decision.trigger)}`,
    `${decision.orders.length} ${decision.orders.length === 1 ? "order" : "orders"}`,
  ].join("  ");
  return [
    head,
    indent(decisionIntentText(decision)),
    ...(model === null ? [] : [indent(model)]),
    ...(withOrders ? decision.orders : []).map((order) =>
      indent(
        `${orderOutcomeText(order.outcome)}  ${order.type}${order.group_id === null ? "" : ` ${order.group_id}`}  ${order.intent}${
          order.reason === null ? "" : ` (${order.reason})`
        }  [${order.command_id}]`,
        "    ",
      ),
    ),
  ].join("\n");
};

/** The war room reads as often. */
const DECISIONS_POLL = Duration.seconds(3);

/**
 * The Decisions tab as it changes: `shown` first, oldest on top, then every
 * decision that is new or has changed since the last read (its status, or what
 * became of an order), until the mission ends.
 */
const followDecisions = (
  input: { readonly session: string; readonly faction: string },
  first: SessionDetail,
  shown: ReadonlyArray<DecisionEntry>,
  wanted: (decision: DecisionEntry) => boolean,
) =>
  Effect.gen(function* () {
    const known = new Map(first.decisions.map((entry) => [entry.id, JSON.stringify(entry)]));
    let detail = first;
    let news = shown;
    let standing = "";
    while (true) {
      for (const decision of [...news].reverse()) {
        yield* emitNext(
          decision,
          (entry) => `${decisionBlock(entry, detail.summary.mission_epoch)}\n`,
        );
      }
      const { summary } = detail;
      const control = controlOf(detail, serverNow());
      const stands = `${control.word} ${control.text} ${linkText(summary)}`;
      if (stands !== standing) {
        yield* explain(
          summaryLine(summary, serverNow(), control.word),
          // The word of a native seat does not say what it means for Stavka.
          ...(summary.hq_mode === true ? [control.text] : []),
        );
      }
      standing = stands;
      if (summary.mission_ended || outputClosed()) return;
      yield* Effect.sleep(DECISIONS_POLL);
      detail = yield* followRead(readDetail(input), { every: DECISIONS_POLL });
      news = detail.decisions.filter(
        (entry) => wanted(entry) && known.get(entry.id) !== JSON.stringify(entry),
      );
      for (const entry of detail.decisions) known.set(entry.id, JSON.stringify(entry));
    }
  });

export const sessionDecisions = define({
  path: ["session", "decisions"],
  page: "Session",
  control: "the Decisions tab",
  summary: "Live decisions with their intent, orders and outcomes, newest first",
  details: [
    "The first column after the time is the decision id `stavka session decision` takes.",
    "A decision of an earlier mission says its epoch.",
    "Where the list is cut, the text says so and prints the command that reads on from there. With --json, `next` is that place, or null at the end. It need not be the last id: without --limit the list is cut for each decider apart.",
    "A decision the session's timer started reads `trigger scheduled`, as in the war room; --json keeps the stored value, `alarm`.",
    "--follow prints the same decisions oldest first, then each new one and each one that changed, read every 3 s. With --json, one decision per line. It ends when the mission ends (exit 0), and says on stderr who commands when that changes.",
  ],
  config: {
    ...session,
    actor: Flag.Literals("actor", ["general", "sergeant", "rule"]).pipe(
      Flag.withDescription("Only decisions of this decider"),
      Flag.optional,
    ),
    limit: limitFlag("decisions"),
    before: beforeFlag("decisions", DecisionCursor),
    follow: Flag.Boolean("follow").pipe(
      Flag.withDescription("Keep reading and print decisions as they are made and as they change"),
      Flag.withDefault(false),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const actor = Option.getOrUndefined(input.actor);
      const print = (
        decisions: ReadonlyArray<DecisionEntry>,
        epoch: number,
        next: string | null,
        cut: string | null = null,
      ) =>
        emit({ decisions, next }, (value) =>
          value.decisions.length === 0
            ? Option.isSome(input.before)
              ? "No older decisions."
              : actor === undefined
                ? "No decisions yet. They appear here as the Commander decides, newest first."
                : `No decisions of the ${actor} in this list.`
            : blocks(
                ...value.decisions.map((row) => decisionBlock(row, epoch)),
                goesOn(
                  "decisions",
                  input,
                  value.next,
                  cut,
                  actor === undefined ? "" : ` --actor ${actor}`,
                ),
              ),
        );
      if (input.follow) {
        if (Option.isSome(input.before)) {
          return yield* failure(
            "usage",
            "FOLLOW_AND_BEFORE",
            "--follow prints new decisions and --before older ones: use one of them.",
          );
        }
        const detail = yield* readDetail(input);
        const wanted = (decision: DecisionEntry) => actor === undefined || decision.actor === actor;
        const listed = detail.decisions.filter(wanted);
        const decisions = listed.slice(0, Option.getOrUndefined(input.limit));
        // Where --limit ends the list, the owner did, not the session.
        const cut =
          decisions.length < listed.length ? null : decisionsCutText(detail, actor ?? null);
        // The oldest is on top here, so this stands above it.
        if (cut !== null && !(yield* Json)) yield* explain(cut);
        return yield* followDecisions(input, detail, decisions, wanted);
      }
      if (Option.isSome(input.limit) || Option.isSome(input.before)) {
        const { rows, next, epoch } = yield* readPages(
          input,
          (query) =>
            operator.call((api) =>
              api.sessions.decisions({
                params: paramsOf(input),
                query: { ...query, ...(actor === undefined ? {} : { actor }) },
              }),
            ),
          (page) => page.decisions,
        );
        return yield* print(rows, epoch, next);
      }
      const detail = yield* readDetail(input);
      yield* print(
        detail.decisions.filter((decision) => actor === undefined || decision.actor === actor),
        detail.summary.mission_epoch,
        olderDecisions(detail, actor ?? null),
        decisionsCutText(detail, actor ?? null),
      );
    }),
});

const logged = (title: string, value: LoggedJson): string =>
  section(`${title}${value.truncated ? " (cut short: the log holds more)" : ""}`, value.json);

const decisionText = (detail: DecisionDetail): string => {
  const { entry } = detail;
  return blocks(
    decisionBlock(entry, detail.mission_epoch, false),
    facts([
      ["Mission epoch", String(detail.mission_epoch)],
      ["Inference request", detail.request_id],
      ["Note", detail.note],
    ]),
    logged("Facts given", detail.input),
    detail.raw_output === null
      ? section("Raw answer", noAnswerText(entry))
      : logged("Raw answer", detail.raw_output),
    section(
      "Orders, the planner's verdict, and what became of them",
      detail.orders.length === 0
        ? "This decision issued no orders."
        : detail.orders
            .map((order) =>
              [
                `${order.type}${order.group_id === null ? "" : ` ${order.group_id}`}  ${order.verdict}  [${order.command_id}]`,
                indent(`Intent: ${order.intent}`),
                indent(verdictText(order)),
                indent(
                  order.command === null
                    ? "No command was sent for this order."
                    : `Command: ${
                        order.command.order === undefined
                          ? order.command.type
                          : orderText(order.command.order.command)
                      }. ${answerText(order.command)}`,
                ),
                indent(logged("Parameters proposed", order.params)),
              ].join("\n"),
            )
            .join("\n\n"),
    ),
  );
};

export const sessionDecision = define({
  path: ["session", "decision"],
  page: "Session",
  control: "a decision opened in the Decisions tab (end to end)",
  summary: "One decision end to end: facts given, raw answer, orders, verdicts, receipts",
  config: {
    ...session,
    decision: Argument.String("decision").pipe(
      Argument.withSchema(DecisionParams.decision_id),
      Argument.withDescription("The decision id, as `stavka session decisions` prints it"),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const detail = yield* operator.call((api) =>
        api.sessions.decision({ params: { ...paramsOf(input), decision_id: input.decision } }),
      );
      yield* emit(detail, decisionText);
    }),
});

// --- commands and receipts -----------------------------------------------------------

/** `epoch` is the session's now: a command of an earlier mission names its own before the tick. */
const commandsTable = (receipts: ReadonlyArray<ReceiptEntry>, epoch: number, now: number): string =>
  table(
    ["Command", "State", "Order", "Answer", "Decision", "Tick", "Updated"],
    receipts.map((receipt) => {
      const earlier = earlierEpoch(receipt.command_id, epoch);
      return [
        receipt.command_id,
        receipt.order?.state ?? receipt.status,
        receipt.order === undefined
          ? receipt.type
          : `${orderText(receipt.order.command)}${receipt.order.intent === "" ? "" : ` (${receipt.order.intent})`}`,
        answerText(receipt),
        receipt.decision_id ?? "",
        [earlier === null ? null : `epoch ${earlier}`, receipt.sent_tick_id]
          .filter((part) => part !== null)
          .join(" · "),
        ago(receipt.updated_at_ms, now),
      ];
    }),
  );

const unmatchedBlock = (receipts: ReadonlyArray<UnmatchedReceipt>, now: number): string =>
  section(
    `${UNMATCHED_TITLE} (${receipts.length})`,
    blocks(
      UNMATCHED_EXPLANATION,
      table(
        ["Command", "Answer", "Reason", "Epoch", "Tick", "Received"],
        receipts.map((receipt) => [
          receipt.command_id,
          receipt.status,
          unmatchedText(receipt),
          String(receipt.mission_epoch),
          String(receipt.tick_id),
          ago(receipt.received_at_ms, now),
        ]),
      ),
    ),
  );

const NO_COMMANDS =
  "No commands sent. A command appears here when it is queued for the game, with its order and intent, and updates as the addon answers it.";

export const sessionCommands = define({
  path: ["session", "commands"],
  page: "Session",
  control: "the Commands tab",
  summary: "Commands sent to the game with their order, state and the addon's answer",
  details: [
    "The command that changed last is on top.",
    "Unmatched receipts follow the table when there are any, as in the tab; not with --limit or --before.",
    "Where the list is cut, the text says so and prints the command that reads on from there. With --json, `next` is that place, or null at the end.",
  ],
  config: {
    ...session,
    limit: limitFlag("commands"),
    before: beforeFlag("commands", CommandCursor),
  },
  run: (input) =>
    Effect.gen(function* () {
      if (Option.isSome(input.limit) || Option.isSome(input.before)) {
        const operator = yield* Operator;
        const { rows, next, epoch } = yield* readPages(
          input,
          (query) =>
            operator.call((api) => api.sessions.commands({ params: paramsOf(input), query })),
          (page) => page.receipts,
        );
        return yield* emit({ receipts: rows, next }, (value) =>
          value.receipts.length === 0
            ? Option.isSome(input.before)
              ? "No older commands."
              : NO_COMMANDS
            : blocks(
                commandsTable(value.receipts, epoch, serverNow()),
                goesOn("commands", input, value.next),
              ),
        );
      }
      const detail = yield* readDetail(input);
      const answer = {
        receipts: detail.receipts,
        unmatched_receipts: detail.unmatched_receipts ?? [],
        next: detail.older?.receipts ?? null,
      };
      yield* emit(answer, (value) => {
        const now = serverNow();
        return blocks(
          value.receipts.length === 0
            ? NO_COMMANDS
            : section(
                commandsTabLabel(detail),
                blocks(
                  commandsTable(value.receipts, detail.summary.mission_epoch, now),
                  goesOn("commands", input, value.next, commandsCutText(detail)),
                ),
              ),
          value.unmatched_receipts.length === 0
            ? null
            : unmatchedBlock(value.unmatched_receipts, now),
        );
      });
    }),
});

export const sessionUnmatched = define({
  path: ["session", "unmatched"],
  page: "Session",
  control: "the unmatched receipts under the Commands tab",
  summary: "Receipts the addon sent for commands this Commander did not send",
  config: session,
  run: (input) =>
    Effect.gen(function* () {
      const detail = yield* readDetail(input);
      yield* emit(detail.unmatched_receipts ?? [], (receipts) =>
        receipts.length === 0
          ? "No unmatched receipts: the addon reported only on commands this Commander sent."
          : unmatchedBlock(receipts, serverNow()),
      );
    }),
});

const noteLines = (notes: ReadonlyArray<SessionNote>): string =>
  notes.map((note) => `${dateTime(note.at_ms)}  ${note.text}`).join("\n");

export const sessionLog = define({
  path: ["session", "log"],
  page: "Session",
  control: "the Log tab",
  summary: "The session's own notes: mode changes with their cause, grants, disconnects",
  config: session,
  run: (input) =>
    Effect.gen(function* () {
      const detail = yield* readDetail(input);
      yield* emit(detail.notes ?? [], (notes) =>
        notes.length === 0
          ? "Nothing logged yet. Mode changes with their cause, grants and disconnects appear here, newest first."
          : noteLines(notes),
      );
    }),
});

export const sessionMatches = define({
  path: ["session", "matches"],
  page: "Session",
  control: "the Matches tab",
  summary: "The matches of the session that are over, and how each ended",
  details: [
    "The newest is on top. `stavka session match` opens one by its epoch.",
    "Where the list is cut, the text says so and prints the command that reads on from there. With --json, `next` is that place, or null at the end.",
  ],
  config: {
    ...session,
    limit: limitFlag("matches"),
    before: Flag.Int("before").pipe(
      Flag.withDescription(
        `Only matches before this mission epoch; ${LIST_PAGE_LIMIT} without --limit`,
      ),
      Flag.optional,
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const { rows, next } = yield* readPages(
        input,
        (query) => operator.call((api) => api.sessions.matches({ params: paramsOf(input), query })),
        (page) => page.matches,
      );
      yield* emit({ matches: rows, next }, (value) =>
        value.matches.length === 0
          ? Option.isSome(input.before)
            ? "No older matches."
            : "No match is over yet. Each one stays here once it is over, newest first."
          : blocks(value.matches.map(matchText).join("\n"), goesOn("matches", input, value.next)),
      );
    }),
});

// --- the debrief ---------------------------------------------------------------------

const debriefEmpty: Record<Debrief["status"], readonly [string, string]> = {
  unavailable: [
    "No debrief yet",
    "The debrief is written when the mission ends: when the game reports it, or when you end the mission with `stavka session end`.",
  ],
  writing: [
    "Writing the debrief",
    "The heavy tier is writing it from the decision log. Read it again in a few seconds.",
  ],
  failed: [
    "The debrief could not be written",
    "The heavy tier did not return a debrief for this mission. The decision log itself is kept as its text.",
  ],
  ready: ["No debrief text", "The debrief is marked ready but has no text."],
};

/** `match`: the mission epoch of the match it is shown with. */
const debriefText = (debrief: Debrief, match?: number): string => {
  const { status, markdown, mission_epoch: epoch = match } = debrief;
  const rewrite = (word: "write" | "rewrite"): string | null =>
    debrief.model === null && debrief.rewritable === true
      ? `The model can ${word} it once: \`stavka session rewrite${epoch === undefined ? "" : ` --epoch ${epoch}`}\`. ${REWRITE_TEXT}`
      : null;
  if ((status === "ready" || status === "failed") && markdown !== null) {
    const cause = debriefCauseText(debrief, match !== undefined);
    return blocks(
      `${debriefWriterText(debrief)} Written ${dateTime(debrief.written_at_ms)}${cause === null ? "" : `. ${cause}`}`,
      rewrite("rewrite"),
      markdown,
    );
  }
  if (status === "unavailable" && match !== undefined) {
    return blocks(noDebriefText(debrief), rewrite("write"));
  }
  const [title, text] = debriefEmpty[status];
  return `${title}. ${text}`;
};

export const sessionDebrief = define({
  path: ["session", "debrief"],
  page: "Session",
  control: "the Debrief tab",
  summary: "The debrief, who or what wrote it, and why",
  config: session,
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const debrief = yield* operator.call((api) =>
        api.sessions.debrief({ params: paramsOf(input) }),
      );
      yield* emit(debrief, (value) => debriefText(value));
    }),
});

const matchDetailText = (match: MatchDetail): string =>
  blocks(
    matchText(match),
    section("Debrief", debriefText(match.debrief, match.mission_epoch)),
    section(
      "What the game reported",
      [timelineGapText(match), noteLines(match.timeline?.facts ?? [])]
        .filter((part) => part !== null && part !== "")
        .join("\n"),
    ),
    section("Log", match.notes.length === 0 ? "None." : noteLines(match.notes)),
  );

export const sessionMatch = define({
  path: ["session", "match"],
  page: "Session",
  control: "a match opened in the Matches tab",
  summary: "One match that is over: its result, its debrief, what the game reported and its log",
  config: {
    ...session,
    epoch: Argument.String("epoch").pipe(
      Argument.withSchema(MatchParams.mission_epoch),
      Argument.withDescription("The match's mission epoch, as `stavka session matches` prints it"),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const match = yield* operator.call((api) =>
        api.sessions.match({ params: { ...paramsOf(input), mission_epoch: input.epoch } }),
      );
      yield* emit(match, matchDetailText);
    }),
});

export const sessionExport = define({
  path: ["session", "export"],
  page: "Session",
  control: "the Export Markdown button of the Debrief tab and of a match",
  summary: "The debrief as Markdown, on stdout or into a file",
  details: [
    "Refused with DEBRIEF_NOT_READY until the debrief is ready, as the button is absent until then.",
  ],
  config: {
    ...session,
    epoch: Flag.Int("epoch").pipe(
      Flag.withDescription(
        "The mission epoch whose debrief to export. Default: the one `stavka session debrief` prints",
      ),
      Flag.optional,
    ),
    out: Flag.String("out").pipe(
      Flag.withDescription("Write the Markdown to this file instead of stdout"),
      Flag.optional,
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const markdown = yield* operator.call((api) =>
        api.sessions.exportDebrief({
          params: paramsOf(input),
          query: Option.match(input.epoch, {
            onNone: () => ({}),
            onSome: (mission_epoch) => ({ mission_epoch }),
          }),
        }),
      );
      const out = Option.getOrUndefined(input.out);
      if (out === undefined) {
        return yield* emit({ markdown }, (value) => value.markdown);
      }
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // A relative path is the caller's: where pnpm was started, else the working directory.
      const target = path.resolve(process.env["INIT_CWD"] ?? process.cwd(), out);
      yield* files
        .writeFileString(target, markdown)
        .pipe(
          Effect.mapError(() =>
            failure("failure", "WRITE_FAILED", `The debrief could not be written to ${target}.`),
          ),
        );
      yield* emit(
        { path: target, bytes: Buffer.byteLength(markdown) },
        (value) => `Wrote the debrief to ${value.path} (${value.bytes} bytes).`,
      );
    }),
});

export const sessionForget = define({
  path: ["session", "forget"],
  page: "Session",
  control: "the Forget session button and its dialog",
  summary: "Remove a session whose game is not connected, with all that is stored of it",
  details: [
    "Prints the dialog's text, which says what goes, then asks for confirmation unless --yes.",
    "Refused with SESSION_CONNECTED while the game is connected. It cannot be undone.",
  ],
  confirms: true,
  config: session,
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const dialog = forgetDialog(input.session, input.faction);
      yield* confirm({
        title: dialog.title,
        description: [dialog.description],
        action: dialog.action,
      });
      const forgotten = yield* operator.call((api) =>
        api.sessions.forget({ params: paramsOf(input) }),
      );
      yield* emit(forgotten, (value) => `Forgot ${value.session_id}, faction ${value.faction}.`);
    }),
});

/** The epoch a write names: the flag, or the one the session shows now. */
const epochOf = (flag: Option.Option<number>, summary: SessionSummary): number =>
  Option.getOrElse(flag, () => summary.mission_epoch);

export const sessionRewrite = define({
  path: ["session", "rewrite"],
  page: "Session",
  control: "the Rewrite the debrief with the model button of the Debrief tab and of a match",
  summary:
    "Have the model (stavka/heavy) write the debrief of a match that has none, or rewrite one written without a model",
  details: [
    REWRITE_TEXT,
    "Asks for confirmation unless --yes: it authorizes a model call outside any grant.",
  ],
  confirms: true,
  config: { ...session, epoch: epochFlag },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const detail = yield* readDetail(input);
      const epoch = epochOf(input.epoch, detail.summary);
      yield* confirm({
        title: `Rewrite the debrief of ${input.session}, faction ${input.faction}, mission epoch ${epoch}, with the model`,
        description: [REWRITE_TEXT],
        action: "Rewrite the debrief with the model",
      });
      const debrief = yield* operator.call((api) =>
        api.sessions.rewriteDebrief({
          params: paramsOf(input),
          payload: { mission_epoch: epoch },
        }),
      );
      yield* emit(debrief, (value) => debriefText(value));
    }),
});

// --- control -------------------------------------------------------------------------

const positive = (name: string, description: string, fallback: number) =>
  Flag.Int(name).pipe(
    Flag.withDescription(description),
    Flag.filter(
      (value) => value > 0,
      (value) => `--${name} must be a whole number above 0, not ${value}`,
    ),
    Flag.withDefault(fallback),
  );

const grantConfig = {
  ...session,
  budget: positive("budget", "Request budget: how many model requests the grant covers", 500),
  minutes: positive("minutes", "Expires after this many minutes", 120),
  laterMissions: Flag.Boolean("later-missions").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Cover the missions that start later too, on the same budget and until the same expiry; without it, this mission only",
    ),
  ),
  epoch: epochFlag,
};

const grant = (
  input: {
    readonly session: string;
    readonly faction: string;
    readonly budget: number;
    readonly minutes: number;
    readonly laterMissions: boolean;
    readonly epoch: Option.Option<number>;
  },
  renew: boolean,
) =>
  Effect.gen(function* () {
    const operator = yield* Operator;
    const { summary } = yield* readDetail(input);
    if (renew && summary.grant === null) {
      return yield* failure(
        "refused",
        "NO_GRANT",
        `${input.session}, faction ${input.faction}, has no AI grant to renew.`,
        "Grant AI first: stavka session grant.",
      );
    }
    const epoch = epochOf(input.epoch, summary);
    // As the page's dialog opens: a renewal does not end the evening unasked.
    const later = input.laterMissions || (renew && grantGoesOn(summary.grant, serverNow()));
    if (summary.mission_ended && !later) {
      return yield* failure(
        "refused",
        "MISSION_ENDED",
        GRANT_FOR_NOTHING.replace("from the Debrief tab", "with `stavka session rewrite`"),
        "To cover later missions, add --later-missions.",
      );
    }
    const dialog = grantDialog(input.session, input.faction, epoch, summary, later, serverNow());
    const description = [
      dialog.lead,
      dialog.description,
      `Request budget ${input.budget}; expires after ${input.minutes} minutes.`,
    ];
    const squads = grantAcknowledgesSquads(summary);
    const squadsNote = hqSquadsGrant(summary);
    const constructionNote = hqConstructionGrant(summary);
    // Squads act on the model's choices: the owner confirms that knowingly,
    // as in the page's dialog, unless --yes.
    if (squads.hq_squads === true && squadsNote !== null) {
      yield* confirm({
        title: dialog.title,
        description: [
          ...description,
          `${squadsNote.title}: ${squadsNote.text}`,
          ...(constructionNote === null
            ? []
            : [`${constructionNote.title}: ${constructionNote.text}`]),
        ],
        action: grantActionLabel(summary),
      });
    } else {
      yield* explain(dialog.title, ...description);
    }
    const granted = yield* operator.call((api) =>
      api.sessions.grant({
        params: paramsOf(input),
        payload: {
          mission_epoch: epoch,
          request_budget: input.budget,
          expires_at_ms: serverNow() + input.minutes * 60_000,
          ...(later ? { later_missions: true as const } : {}),
          ...squads,
        },
      }),
    );
    yield* emit(granted, (value) => summaryLine(value, serverNow()));
  });

export const sessionGrant = define({
  path: ["session", "grant"],
  page: "Session",
  control: "the Grant AI button and its dialog (also on the Sessions page)",
  summary: "Grant AI: a request budget and an expiry, for this mission or the later ones too",
  details: [
    "The dialog's fields are --budget (default 500), --minutes (default 120) and --later-missions (default: this mission only).",
    "With --later-missions the grant goes on when the next mission starts, with what is left of its budget and time; revoking it ends it for all of them.",
    "The grantor is the Access identity the deployment verified; the CLI cannot choose it.",
    "On a native seat with squads it prints what the squads do (and, with construction, what Establish tasks spend) and asks for confirmation unless --yes; the grant then acknowledges them.",
    "Refused without --later-missions once the mission has ended: the debrief is then a matter of `stavka session rewrite`, which needs no grant.",
  ],
  confirms: "on a native seat with squads",
  config: grantConfig,
  run: (input) => grant(input, false),
});

export const sessionRenew = define({
  path: ["session", "renew"],
  page: "Session",
  control: "the Renew grant button and its dialog (also on the Sessions page)",
  summary: "Renew the AI grant with a new budget and expiry",
  details: [
    "The same request as `stavka session grant`, but a grant for later missions that still runs is renewed for them without --later-missions, as the dialog opens on its reach; refused here when the session has no grant, as the button is absent then.",
  ],
  confirms: "on a native seat with squads",
  config: grantConfig,
  run: (input) => grant(input, true),
});

export const sessionRevoke = define({
  path: ["session", "revoke"],
  page: "Session",
  control: "the Revoke AI button (also on the Sessions page)",
  summary: "Revoke the AI grant",
  details: ["Asks for confirmation unless --yes."],
  confirms: true,
  config: session,
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const current = yield* readDetail(input);
      const dialog = revokeDialog(input.session, input.faction, current.summary, serverNow());
      yield* confirm({ ...dialog, description: [dialog.description] });
      const summary = yield* operator.call((api) =>
        api.sessions.revoke({ params: paramsOf(input) }),
      );
      yield* emit(summary, (value) => summaryLine(value, serverNow()));
    }),
});

export const sessionMode = define({
  path: ["session", "mode"],
  page: "Session",
  control: "the Switch to LLM and Switch to rules buttons (also on the Sessions page)",
  summary: "Switch who commands: the model general (llm) or the rule commander (rule)",
  details: [
    'Switching to llm needs an AI grant: without one the answer is GRANT_REQUIRED, as the button is disabled with "Grant AI first".',
    "Only the Commander enters degraded mode; it cannot be chosen.",
    "On a native seat, switching to rule gives the seat to the game's own AI commander until llm mode or a new grant takes it back: it asks for confirmation unless --yes.",
    "On a native HQ session whose mission has ended, llm is refused (BAD_REQUEST): the seat is back with the game. The war room shows no mode switch then.",
    "Under a grant for later missions the choice also holds for the missions that start later.",
  ],
  confirms: "to rules on a native seat",
  config: {
    ...session,
    mode: Argument.Literals("mode", ["rule", "llm"]).pipe(
      Argument.withDescription("rule: the rule commander. llm: the model general"),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      if (input.mode === "rule") {
        const { summary: current } = yield* readDetail(input);
        const dialog = rulesDialog(input.session, input.faction, current, serverNow());
        // The page has no such button once the seat is back with the game.
        if (dialog !== null && current.mode !== "rule" && !current.mission_ended) {
          yield* confirm({ ...dialog, description: [dialog.description] });
        }
      }
      const summary = yield* operator.call((api) =>
        api.sessions.setMode({ params: paramsOf(input), payload: { mode: input.mode } }),
      );
      yield* emit(summary, (value) => summaryLine(value, serverNow()));
    }),
});

export const sessionEnd = define({
  path: ["session", "end"],
  page: "Session",
  control: "the End mission button and its dialog",
  summary: "End the mission for the Commander and write the debrief",
  details: [
    "Prints the dialog's text and whether the debrief will use a model, then asks for confirmation unless --yes.",
    "It cannot be undone for the mission epoch.",
  ],
  confirms: true,
  config: { ...session, epoch: epochFlag },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const { summary } = yield* readDetail(input);
      if (summary.mission_ended) {
        return yield* failure(
          "refused",
          "MISSION_ENDED",
          `The mission of ${input.session}, faction ${input.faction}, has ended.`,
          "Read the debrief with: stavka session debrief.",
        );
      }
      const epoch = epochOf(input.epoch, summary);
      const plan = debriefPlan(summary, serverNow());
      yield* confirm({
        title: "End mission",
        description: [
          endMissionText(input.session, input.faction, epoch, summary, serverNow()),
          `${plan.model ? "Debrief by the model" : "Debrief without a model"}. ${plan.text.replace(
            "from the Debrief tab",
            "with `stavka session rewrite`",
          )}`,
        ],
        action: "End mission and write the debrief",
      });
      const ended = yield* operator.call((api) =>
        api.sessions.endMission({ params: paramsOf(input), payload: { mission_epoch: epoch } }),
      );
      yield* emit(ended, (value) => summaryLine(value, serverNow()));
    }),
});
