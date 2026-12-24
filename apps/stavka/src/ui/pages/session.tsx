import { CaretDownIcon } from "@phosphor-icons/react";
import type {
  Debrief as DebriefRead,
  DecisionEntry,
  ReceiptEntry,
  SessionDetail,
  SessionNote,
} from "@stavka/commander-api";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Effect } from "effect";
import { Fragment, memo, type ReactNode, type Ref, useEffect, useRef, useState } from "react";

import { DecisionEndToEnd } from "../components/decision-detail";
import { Pager, pageText } from "../components/pager";
import { ReadFailure } from "../components/read-failure";
import { SessionCommands } from "../components/session-commands";
import {
  ConnectionBadge,
  EndMission,
  GrantSummary,
  NativeHqBadge,
  OutcomeBadge,
  PauseNotices,
  SessionControls,
  TickAge,
} from "../components/session-controls";
import { ForgetSession } from "../components/session-forget";
import { coordinates, type MapSelection, TacticalMap } from "../components/tactical-map";
import { ago, clock, count, dateTime, latency, span } from "../format";
import { useAction, useCaughtUp, useLatest, useNow, usePolled } from "../hooks";
import { Button } from "../kit/button";
import { cn, label, type Tone } from "../kit/cn";
import { Badge, Bar, Empty, FailureBanner, LoadingPane } from "../kit/feedback";
import { segment, Segmented } from "../kit/form";
import { PageHeader, Pane, Panel, SectionLabel, Table } from "../kit/layout";
import { Markdown } from "../kit/markdown";
import { RowButton, Rows } from "../kit/rows";
import { type LiveView, liveView } from "../live-view";
import { RouteLink } from "../router";
import {
  commandsTabLabel,
  debriefCauseText,
  debriefEmptyText,
  debriefWriterText,
  type Decider,
  decisionIntentText,
  decisionPageAt,
  decisionRuns,
  decisionsCutText,
  decisionsTabLabel,
  earlierEpoch,
  firstDecider,
  HQ_OPTION_COLUMNS,
  HQ_TASK_COLUMNS,
  hqOptionRows,
  HQ_LAST_TASKS,
  hqSeatParts,
  hqSeatText,
  hqVictoryText,
  grantGoesOn,
  hqControl,
  hqTaskRows,
  matchText,
  modeWord,
  HQ_EXECUTION_NOT_REPORTED,
  nativeHqOf,
  noDebriefText,
  olderDecisions,
  orderOutcomeText,
  playerHeldCount,
  playerHold,
  playersLine,
  REWRITE_INTERIM_TEXT,
  REWRITE_TEXT,
  rewriteAtCapText,
  squadControl,
  timelineGapText,
  triggerText,
} from "../session-view";

type Tab = "decisions" | "receipts" | "debrief" | "log" | "matches";

const outcomeTone: Record<DecisionEntry["orders"][number]["outcome"], Tone> = {
  rejected: "red",
  queued: "neutral",
  accepted: "blue",
  completed: "green",
  failed: "red",
};

const decisionTone: Record<DecisionEntry["status"], Tone> = {
  pending: "blue",
  applied: "green",
  discarded: "neutral",
  failed: "red",
};

const actorLabel = { general: "General", sergeant: "Sergeant", rule: "Rules" } as const;

/** The colour of the strip's headline, who holds control. */
const controlColour = {
  accent: "text-accent",
  plain: "text-fg",
  warn: "text-warn",
  muted: "text-fg-muted",
} as const;

function Decision(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly epoch: number;
  readonly decision: DecisionEntry;
  readonly receipts: ReadonlyArray<ReceiptEntry>;
  readonly objectives: SessionDetail["objectives"];
  /** When the list was read, for the newest decision, which says how old it is; `null` for the others. */
  readonly readAt: number | null;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** Set once: brings the row into view with the keyboard on it, and says that it has. */
  readonly onShown: (() => void) | null;
}) {
  const { decision, receipts, onShown } = props;
  const earlier = earlierEpoch(decision.id, props.epoch);
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (onShown === null) return;
    row.current?.focus();
    onShown();
  }, [onShown]);
  return (
    <li className="border-b border-line last:border-b-0">
      <RowButton
        ref={row}
        aria-expanded={props.open}
        onClick={props.onToggle}
        className={cn(
          "flex w-full cursor-pointer flex-col gap-1 border-0 px-3 py-2 text-left font-sans text-fg -outline-offset-2 hover:bg-hover",
          props.open ? "bg-raised" : "bg-transparent",
        )}
      >
        <span className="flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
          <span className="font-semibold text-fg">
            {actorLabel[decision.actor]}
            {decision.group_id === null ? "" : ` · ${decision.group_id}`}
          </span>
          <Badge tone={decisionTone[decision.status]}>{decision.status}</Badge>
          {earlier === null ? null : <span>epoch {earlier}</span>}
          <span className="font-mono" title={dateTime(decision.started_at_ms)}>
            {clock(decision.started_at_ms)}
          </span>
          {props.readAt === null ? null : <span>{ago(decision.started_at_ms, props.readAt)}</span>}
          <span title={`Trigger ${decision.trigger}`}>
            {triggerText(decision, props.objectives)}
          </span>
          {decision.status === "pending" ? null : (
            <span>
              {decision.orders.length} {decision.orders.length === 1 ? "order" : "orders"}
            </span>
          )}
        </span>
        <span className="text-sm">{decisionIntentText(decision)}</span>
      </RowButton>
      {props.open ? (
        <div className="flex flex-col gap-3 border-t border-line bg-raised px-3 py-2.5 text-xs">
          <dl className="m-0 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1">
            <dt className={label}>Decision</dt>
            <dd className="m-0 font-mono">{decision.id}</dd>
            <dt className={label}>Started</dt>
            <dd className="m-0">{dateTime(decision.started_at_ms)}</dd>
            <dt className={label}>Model</dt>
            <dd className="m-0">{decision.model ?? "none (rule commander)"}</dd>
            <dt className={label}>Inference</dt>
            <dd className="m-0">
              {decision.inference_status ?? "—"}
              {decision.latency_ms === null ? "" : `, ${latency(decision.latency_ms)}`}
              {decision.input_tokens === null || decision.output_tokens === null
                ? ""
                : `, ${count(decision.input_tokens)} in / ${count(decision.output_tokens)} out tokens`}
            </dd>
          </dl>
          <DecisionEndToEnd
            sessionId={props.sessionId}
            faction={props.faction}
            decision={decision}
            fallback={
              decision.orders.length === 0 ? (
                <p className="m-0 text-fg-muted">This decision issued no orders.</p>
              ) : (
                <ol className="m-0 flex list-none flex-col gap-2 p-0">
                  {decision.orders.map((order) => {
                    const receipt = receipts.find((entry) => entry.command_id === order.command_id);
                    // A decision on an older page is as old as the page; its receipt is not.
                    const outcome =
                      receipt === undefined
                        ? order.outcome
                        : receipt.status === "pending"
                          ? "queued"
                          : receipt.status;
                    const reason = receipt === undefined ? order.reason : receipt.reason;
                    return (
                      <li
                        key={order.command_id}
                        className="rounded-sm border border-line bg-panel px-2.5 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-medium text-fg">{order.type}</span>
                          {order.group_id === null ? null : (
                            <span className="font-mono text-fg-muted">{order.group_id}</span>
                          )}
                          <Badge tone={outcomeTone[outcome]}>{orderOutcomeText(outcome)}</Badge>
                          {reason === null ? null : <span className="text-fg-muted">{reason}</span>}
                        </div>
                        <p className="mx-0 mt-1 mb-0 text-sm">
                          {order.intent === "" ? "No stated intent" : order.intent}
                        </p>
                        <p className="mx-0 mt-1 mb-0 font-mono text-fg-subtle">
                          {order.command_id}
                          {receipt === undefined
                            ? ""
                            : ` · ${receipt.order?.state ?? receipt.status}${receipt.sent_tick_id === null ? "" : `, sent on tick ${receipt.sent_tick_id}`}, updated ${clock(receipt.updated_at_ms)}`}
                        </p>
                      </li>
                    );
                  })}
                </ol>
              )
            }
          />
        </div>
      ) : null}
    </li>
  );
}

/** Where the operator is in the session's decisions. */
interface DecisionPlace {
  readonly decider: Decider;
  /** The pages gone back from the newest, each by the `before` it was read with. */
  readonly trail: ReadonlyArray<string>;
  /**
   * The runs of sergeant checks and rule rounds that are unfolded, each by a
   * decision that was in it then: a run takes in newer decisions and a long
   * list drops its oldest, so neither end names it for long.
   */
  readonly runs: ReadonlyArray<string>;
  /** The decision that is unfolded. */
  readonly open: string | null;
  /** The decision another view asked for, until its row has been shown. */
  readonly show: string | null;
}

const deciders: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: "general", label: "General" },
  { value: "all", label: "Everything" },
  { value: "rule", label: "Rules" },
  { value: "sergeant", label: "Sergeants" },
];

/**
 * The Decisions tab: the session's newest decisions as every read brings
 * them, and behind them the whole log, a page at a time. A page of the log is
 * read once; a decision on it that is also in the live read is shown as that
 * has it, and what became of an order comes from the order's receipt. Among
 * every decider's, a run of sergeant checks or rule rounds is one line until it
 * is opened, or until a decision in it is asked for.
 */
function DecisionList(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly detail: SessionDetail;
  readonly readAt: number;
  readonly place: DecisionPlace;
  readonly onPlace: (change: Partial<DecisionPlace>) => void;
}) {
  const { detail, place, onPlace } = props;
  const { decider, trail } = place;
  const before = trail.at(-1);
  const page = usePolled(
    `decisions/${props.sessionId}/${props.faction}/${decider ?? "all"}/${before ?? ""}`,
    (api) =>
      before === undefined
        ? Effect.succeed(null)
        : api.sessions.decisions({
            params: { session_id: props.sessionId, faction: props.faction },
            query: { before, ...(decider === null ? {} : { actor: decider }) },
          }),
  );
  const paged = useLatest(page.data?.decisions, detail.decisions, (entry) => entry.id);
  // What became of a decision's orders is in the receipts.
  useCaughtUp(detail.receipts, page.refresh);
  if (detail.decisions.length === 0) {
    return (
      <Empty
        title="No decisions yet"
        description="Decisions appear here as the commander makes them, newest first, each with its stated intent."
      />
    );
  }
  const rows =
    before === undefined
      ? detail.decisions.filter((entry) => decider === null || entry.actor === decider)
      : paged;
  const older = before === undefined ? olderDecisions(detail, decider) : (page.data?.next ?? null);
  const cut = decisionsCutText(detail, decider);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex shrink-0 overflow-x-auto border-b border-line px-3 py-1.5">
        <Segmented
          label="Decisions of"
          labelHidden
          value={decider ?? "all"}
          options={deciders}
          onChange={(value) =>
            onPlace({
              decider: value === "all" ? null : (value as Exclude<Decider, null>),
              trail: [],
            })
          }
        />
      </div>
      {/* A new page starts at its top. */}
      <div
        key={before ?? "newest"}
        className="relative min-h-0 flex-1 overflow-auto overscroll-contain"
      >
        {rows === undefined ? (
          page.error === undefined ? (
            <LoadingPane />
          ) : (
            <div className="p-3">
              <ReadFailure title="These decisions could not be read" read={page} />
            </div>
          )
        ) : rows.length === 0 ? (
          <Empty
            title="None of these"
            description="No decision of this kind is in the session's log. They appear here as they are made."
          />
        ) : (
          <Rows label="Decisions">
            <ol className="m-0 list-none p-0">
              {(decider === null
                ? decisionRuns(rows)
                : rows.map((decision) => ({ key: decision.id, decisions: [decision], text: null }))
              ).map((run) => {
                const asked = run.decisions.some(
                  (decision) => decision.id === place.open || decision.id === place.show,
                );
                const opened = run.decisions.some((decision) => place.runs.includes(decision.id));
                const unfolded = run.text === null || asked || opened;
                // A run that was opened for one of its decisions stays open when that one is closed.
                const kept =
                  run.text === null || opened
                    ? place.runs
                    : [...place.runs, ...run.decisions.slice(0, 1).map((decision) => decision.id)];
                return (
                  <Fragment key={run.key}>
                    {run.text === null ? null : (
                      <li className="border-b border-line last:border-b-0">
                        <RowButton
                          aria-expanded={unfolded}
                          onClick={() =>
                            onPlace(
                              unfolded
                                ? {
                                    runs: place.runs.filter(
                                      (id) => !run.decisions.some((decision) => decision.id === id),
                                    ),
                                    ...(asked ? { open: null, show: null } : {}),
                                  }
                                : { runs: kept },
                            )
                          }
                          className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-1.5 text-left font-sans text-xs text-fg-muted -outline-offset-2 hover:bg-hover"
                        >
                          <CaretDownIcon
                            aria-hidden
                            className={unfolded ? "shrink-0 rotate-180" : "shrink-0"}
                          />
                          {run.text}
                        </RowButton>
                      </li>
                    )}
                    {(unfolded ? run.decisions : []).map((decision) => (
                      <Decision
                        key={decision.id}
                        sessionId={props.sessionId}
                        faction={props.faction}
                        epoch={detail.summary.mission_epoch}
                        decision={decision}
                        receipts={detail.receipts}
                        objectives={detail.objectives}
                        readAt={
                          before === undefined && decision.id === rows[0]?.id ? props.readAt : null
                        }
                        open={place.open === decision.id}
                        onToggle={() =>
                          onPlace({
                            open: place.open === decision.id ? null : decision.id,
                            runs: kept,
                          })
                        }
                        onShown={
                          place.show === decision.id
                            ? () => onPlace({ show: null, runs: kept })
                            : null
                        }
                      />
                    ))}
                  </Fragment>
                );
              })}
            </ol>
          </Rows>
        )}
      </div>
      {before === undefined && cut === null ? null : (
        <Pager
          of="decisions"
          text={
            before === undefined
              ? (cut ?? "")
              : rows === undefined
                ? "Reading older decisions."
                : pageText(
                    "decision",
                    rows.map((entry) => entry.started_at_ms),
                    older,
                  )
          }
          onNewest={before === undefined ? null : () => onPlace({ trail: [] })}
          onNewer={before === undefined ? null : () => onPlace({ trail: trail.slice(0, -1) })}
          onOlder={older === null ? null : () => onPlace({ trail: [...trail, older] })}
        />
      )}
    </div>
  );
}

/**
 * Who or what wrote a debrief that has text, and what the owner can do with
 * it: have the model rewrite it once, and export it. Both name the match the
 * debrief is of, which need not be the one the session is in by now.
 */
function DebriefBar(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly debrief: DebriefRead;
  /** The mission epoch of the match it is shown with; absent on the Debrief tab. */
  readonly match?: number;
  readonly onRewritten: () => void;
}) {
  const { debrief } = props;
  const { mission_epoch: epoch = props.match, model } = debrief;
  const none = debrief.status === "unavailable";
  // The owner's own authorization of one stavka/heavy call, outside any grant.
  const rewrite = useAction(
    (api, mission_epoch: number) =>
      api.sessions.rewriteDebrief({
        params: { session_id: props.sessionId, faction: props.faction },
        payload: { mission_epoch },
      }),
    props.onRewritten,
  );
  const cause = debriefCauseText(debrief, props.match !== undefined);
  // The Commander's own word: also for an interim text of a model that the match outlived.
  const rewritable = epoch !== undefined && debrief.rewritable === true;
  // Read again as time passes: what it says ends when the cap's day does.
  const atCap = rewriteAtCapText(debrief, useNow(10_000));
  const href = `/api/operator/sessions/${encodeURIComponent(props.sessionId)}/factions/${encodeURIComponent(props.faction)}/debrief/export${epoch === undefined ? "" : `?mission_epoch=${epoch}`}`;
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line px-3 py-2 text-xs text-fg-muted">
        <span>
          {none
            ? noDebriefText(debrief)
            : `${debriefWriterText(debrief)} Written ${dateTime(debrief.written_at_ms)}`}
          {cause === null ? "" : `. ${cause}`}
          {rewritable ? (
            <span className="mt-1 block">
              {none
                ? ""
                : `${model === null ? "" : `${REWRITE_INTERIM_TEXT} `}The model can rewrite it. `}
              {REWRITE_TEXT}
              {atCap === null ? "" : ` ${atCap}`}
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {rewritable ? (
            <Button
              size="sm"
              loading={rewrite.pending}
              disabled={rewrite.pending}
              onClick={() => void rewrite.run(epoch)}
            >
              {none ? "Write" : "Rewrite"} the debrief with the model
            </Button>
          ) : null}
          {debrief.status === "ready" ||
          (debrief.status === "failed" && debrief.markdown !== null) ? (
            <Button size="sm" render={<a href={href} download />}>
              Export Markdown
            </Button>
          ) : null}
        </span>
      </div>
      {rewrite.error === undefined ? null : (
        <div className="shrink-0 px-3 pt-2">
          <FailureBanner
            title={`The debrief was not ${none ? "written" : "rewritten"}`}
            error={rewrite.error}
          />
        </div>
      )}
    </>
  );
}

function Debrief(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly ended: boolean;
}) {
  const params = { session_id: props.sessionId, faction: props.faction };
  // A debrief can also be written while the mission is not over (the session
  // dropped), so the tab keeps checking either way.
  const debrief = usePolled(
    `debrief/${props.sessionId}/${props.faction}/${String(props.ended)}`,
    (api) => api.sessions.debrief({ params }),
    10_000,
  );
  if (debrief.loading) return <LoadingPane />;
  if (debrief.data === undefined) {
    return (
      <div className="p-3">
        {debrief.error === undefined ? null : (
          <FailureBanner title="The debrief could not be read" error={debrief.error} />
        )}
      </div>
    );
  }
  const { status, markdown } = debrief.data;
  // A failed debrief still has text: the decision log, laid out without a model.
  if ((status === "ready" || status === "failed") && markdown !== null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <DebriefBar
          sessionId={props.sessionId}
          faction={props.faction}
          debrief={debrief.data}
          onRewritten={debrief.refresh}
        />
        <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain p-3">
          <Markdown text={markdown} />
        </div>
      </div>
    );
  }
  const [title, text] = debriefEmptyText(debrief.data, "page");
  return (
    <Empty title={title} description={text}>
      <Button size="sm" onClick={debrief.refresh}>
        Check again
      </Button>
    </Empty>
  );
}

function Notes(props: { readonly notes: ReadonlyArray<SessionNote> }) {
  return (
    <ol className="m-0 list-none p-0">
      {props.notes.map((note, index) => (
        <li
          key={`${note.at_ms}-${index}`}
          className="flex gap-3 border-b border-line px-3 py-1.5 text-sm last:border-b-0"
        >
          <span className="shrink-0 font-mono text-xs text-fg-subtle" title={dateTime(note.at_ms)}>
            {clock(note.at_ms)}
          </span>
          <span>{note.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** The session's own notes on this match: mode changes with their cause, grants, disconnects. */
function SessionLog(props: { readonly notes: ReadonlyArray<SessionNote> }) {
  const { notes } = props;
  if (notes.length === 0) {
    return (
      <Empty
        title="Nothing logged yet"
        description="Mode changes with their cause, grants and disconnects appear here, newest first."
      />
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
      <Notes notes={notes} />
    </div>
  );
}

/** Where the operator is in the session's matches. */
interface MatchPlace {
  /** The pages gone back from the newest, each by the `before` it was read with. */
  readonly trail: ReadonlyArray<number>;
  /** The mission epoch of the match that is open. */
  readonly open: number | null;
  /** The match last opened: the keyboard goes back to its row. */
  readonly last: number | null;
}

/** One match that is over: its debrief, what the game reported of it, and its log. */
function MatchView(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly epoch: number;
  readonly onClose: () => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus(), []);
  // Its debrief can still be with the model, so the view keeps checking.
  const match = usePolled(
    `match/${props.sessionId}/${props.faction}/${props.epoch}`,
    (api) =>
      api.sessions.match({
        params: {
          session_id: props.sessionId,
          faction: props.faction,
          mission_epoch: props.epoch,
        },
      }),
    10_000,
  );
  const { data } = match;
  const gap = data === undefined ? null : timelineGapText(data);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line px-3 py-1.5">
        <Button ref={back} size="sm" onClick={props.onClose}>
          All matches
        </Button>
        <SectionLabel>{data === undefined ? `Epoch ${props.epoch}` : matchText(data)}</SectionLabel>
      </div>
      {data === undefined ? (
        match.error === undefined ? (
          <LoadingPane />
        ) : (
          <div className="p-3">
            <ReadFailure title="This match could not be read" read={match} />
          </div>
        )
      ) : (
        <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain">
          <section aria-label="Debrief">
            <DebriefBar
              sessionId={props.sessionId}
              faction={props.faction}
              debrief={data.debrief}
              match={data.mission_epoch}
              onRewritten={match.refresh}
            />
            {data.debrief.markdown === null ? null : (
              <div className="border-b border-line p-3">
                <Markdown text={data.debrief.markdown} />
              </div>
            )}
          </section>
          <section aria-label="What the game reported">
            <div className="border-b border-line px-3 py-2">
              <SectionLabel>What the game reported</SectionLabel>
              {gap === null ? null : <p className="mx-0 mt-1 mb-0 text-xs text-fg-muted">{gap}</p>}
            </div>
            <Notes notes={data.timeline?.facts ?? []} />
          </section>
          <section aria-label="Log">
            <div className="border-y border-line px-3 py-2">
              <SectionLabel>Log</SectionLabel>
            </div>
            <Notes notes={data.notes} />
          </section>
        </div>
      )}
    </div>
  );
}

/** The matches of the session that are over, newest first, a page at a time. */
function Matches(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly epoch: number;
  readonly ended: boolean;
  readonly place: MatchPlace;
  readonly onPlace: (change: Partial<MatchPlace>) => void;
}) {
  const { place, onPlace } = props;
  const { trail, last } = place;
  const before = trail.at(-1);
  // Read again when a match ends or the next one begins.
  const page = usePolled(
    `matches/${props.sessionId}/${props.faction}/${before ?? ""}/${props.epoch}/${String(props.ended)}`,
    (api) =>
      api.sessions.matches({
        params: { session_id: props.sessionId, faction: props.faction },
        query: before === undefined ? {} : { before },
      }),
  );
  const row = useRef<HTMLButtonElement>(null);
  const listed = page.data !== undefined;
  useEffect(() => {
    if (listed) row.current?.focus();
  }, [listed]);
  if (page.data === undefined) {
    return page.error === undefined ? (
      <LoadingPane />
    ) : (
      <div className="p-3">
        <ReadFailure title="The matches could not be read" read={page} />
      </div>
    );
  }
  const { matches, next } = page.data;
  if (matches.length === 0 && before === undefined) {
    return (
      <Empty
        title="No match is over yet"
        description="Each match of this session stays here once it is over: how it ended, its debrief, what the game reported and its log."
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain">
        <Rows label="Matches">
          <ol className="m-0 list-none p-0">
            {matches.map((match) => (
              <li key={match.mission_epoch} className="border-b border-line last:border-b-0">
                <RowButton
                  ref={match.mission_epoch === last ? row : undefined}
                  onClick={() => onPlace({ open: match.mission_epoch, last: match.mission_epoch })}
                  className="flex w-full cursor-pointer border-0 bg-transparent px-3 py-2 text-left font-sans text-sm text-fg -outline-offset-2 hover:bg-hover"
                >
                  {matchText(match)}
                </RowButton>
              </li>
            ))}
          </ol>
        </Rows>
      </div>
      {before === undefined && next === null ? null : (
        <Pager
          of="matches"
          text={next === null ? "Nothing older is kept." : "Older matches are on the next page."}
          onNewest={before === undefined ? null : () => onPlace({ trail: [] })}
          onNewer={before === undefined ? null : () => onPlace({ trail: trail.slice(0, -1) })}
          onOlder={next === null ? null : () => onPlace({ trail: [...trail, next] })}
        />
      )}
    </div>
  );
}

function Cell(props: {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-center gap-0.5 border-b border-line px-3.5 py-2 lg:min-w-min lg:border-b-0 lg:not-last:border-r",
        props.className,
      )}
    >
      <dt className={label}>{props.label}</dt>
      <dd className="m-0 text-sm text-fg">{props.children}</dd>
    </div>
  );
}

/**
 * Whether what the page shows is current: live, stale (a read is slow or one
 * failed) or disconnected (reads keep failing), with a button that reads now.
 */
function LiveCell(props: { readonly view: LiveView; readonly onReconnect: () => void }) {
  const { view } = props;
  return (
    <Cell label="View" className="lg:max-w-80">
      <span className="flex items-center gap-2">
        <Badge tone={view.tone} dot>
          {view.word}
        </Badge>
        {view.state === "stale" || view.state === "disconnected" ? (
          <Button size="sm" variant="ghost" onClick={props.onReconnect}>
            Reconnect now
          </Button>
        ) : null}
      </span>
      <span
        className={cn(
          "block text-xs",
          view.state === "disconnected"
            ? "text-bad"
            : view.state === "stale"
              ? "text-warn"
              : "text-fg-muted",
        )}
      >
        {view.text}
      </span>
    </Cell>
  );
}

/**
 * The strip over the war room: who holds control, whether the view is
 * current, the facts of the mission, the AI grant, and the controls that
 * change them.
 */
function ControlStrip(props: {
  readonly detail: SessionDetail;
  readonly readAt: number;
  readonly live: LiveView;
  readonly now: number;
  readonly onChanged: () => void;
  readonly grantOpener: Ref<() => void>;
}) {
  const { summary, mission, resources } = props.detail;
  const holder =
    summary.hq_mode === true ? hqControl(props.detail, props.readAt) : squadControl(summary);
  const mode = modeWord[summary.mode];
  // An ended mission whose grant pays for nothing any more has nothing left to steer.
  const over =
    summary.mission_ended && summary.hq_mode !== true && !grantGoesOn(summary.grant, props.now);
  return (
    <section
      aria-label="Control"
      className="flex shrink-0 flex-col overflow-hidden rounded-md border border-line bg-panel xl:flex-row"
    >
      {/* One row where the cells fit; below that a plain grid with horizontal rules only. */}
      <dl className="m-0 -mb-px grid min-w-0 flex-1 grid-cols-1 sm:grid-cols-2 lg:mb-0 lg:flex">
        <Cell label="In control" className="lg:max-w-72">
          <span
            // Control passes without anyone at the page: a screen reader says to whom.
            role="status"
            className={cn(
              "block font-mono text-xl font-semibold tracking-label",
              controlColour[holder.tone],
            )}
          >
            {holder.word}
          </span>
          <span className="block text-xs text-fg-muted" title={holder.detail ?? undefined}>
            {holder.word === mode.toUpperCase() || summary.mission_ended
              ? holder.text
              : `${holder.text} Mode: ${mode}.`}
          </span>
        </Cell>
        {/* While the view is current the header's "Updated" says so. */}
        {props.live.state === "stale" || props.live.state === "disconnected" ? (
          <LiveCell view={props.live} onReconnect={props.onChanged} />
        ) : null}
        <Cell label="Mission">
          <span
            className="wrap-anywhere"
            title={`${summary.map_name}, epoch ${summary.mission_epoch}, ${summary.doctrine}`}
          >
            {summary.mission_id}
          </span>
          <span className="block text-xs text-fg-muted">
            {mission === null
              ? ""
              : `${span(mission.time_elapsed_seconds)} · ${playersLine(mission.player_count)} · `}
            last tick <TickAge summary={summary} now={props.now} />
          </span>
          {/* A phone and the keyboard have no hover: which mission this is stands in words too. */}
          <span className="block text-xs text-fg-subtle">
            {summary.doctrine} doctrine · epoch {summary.mission_epoch}
          </span>
        </Cell>
        {summary.hq_mode === true ? (
          <Cell label="Commander seat">
            <span title={nativeHqOf(summary)!.text}>
              {summary.mission_ended || !summary.connected ? "Last: " : ""}
              {hqSeatParts(props.detail.hq, !summary.mission_ended && summary.connected).seat}
            </span>
            <span className="block text-xs text-fg-muted">
              {hqSeatParts(props.detail.hq, !summary.mission_ended && summary.connected).tasks}
            </span>
          </Cell>
        ) : (
          <Cell label="Manpower">
            {resources === null ? "—" : resources.manpower}
            <span className="block text-xs text-fg-muted">
              {resources === null ? "Cap unknown" : `Cap ${resources.max_active_units} groups`}
            </span>
          </Cell>
        )}
        <Cell label="AI grant">
          <GrantSummary summary={summary} now={props.now} />
        </Cell>
      </dl>
      <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-line px-3 py-2 xl:flex-col xl:items-end xl:justify-center xl:border-t-0 xl:border-l">
        {over ? null : (
          <SessionControls
            summary={summary}
            now={props.now}
            onChanged={props.onChanged}
            grantOpener={props.grantOpener}
          />
        )}
        {/* What ends the mission and what forgets it, apart from what steers the AI. */}
        <div className="flex gap-1.5">
          {over ? null : <EndMission summary={summary} onChanged={props.onChanged} />}
          <ForgetSession summary={summary} />
        </div>
      </div>
    </section>
  );
}

/** The faction's own groups as a table; a row and its marker on the map select each other. */
function Roster(props: {
  readonly groups: SessionDetail["groups"];
  readonly selection: MapSelection | null;
  readonly onSelect: (selection: MapSelection | null) => void;
}) {
  if (props.groups.length === 0) {
    return (
      <p className="m-0 px-3 py-2.5 text-sm text-fg-muted">
        No groups yet. They appear with the first full snapshot.
      </p>
    );
  }
  return (
    <Rows label="Groups" className="min-h-0 flex-1 overflow-auto overscroll-contain">
      <Table>
        <thead>
          <tr>
            <th>Group</th>
            <th>Template</th>
            <th>Strength</th>
            <th>Status</th>
            <th>Behaviour</th>
            <th>Control</th>
            <th>Position</th>
          </tr>
        </thead>
        <tbody>
          {props.groups.map((group) => {
            const chosen = props.selection?.kind === "group" && props.selection.id === group.id;
            const share = group.strength.max > 0 ? group.strength.current / group.strength.max : 0;
            const held = playerHold(group);
            return (
              <tr
                key={group.id}
                aria-selected={chosen}
                className="cursor-pointer hover:bg-hover"
                onClick={() => props.onSelect(chosen ? null : { kind: "group", id: group.id })}
              >
                <th scope="row">
                  <RowButton
                    aria-pressed={chosen}
                    className={cn(
                      "cursor-pointer border-0 bg-transparent p-0 font-mono text-sm font-medium whitespace-nowrap",
                      held === null ? "text-info" : "text-warn",
                    )}
                  >
                    {group.id}
                  </RowButton>
                </th>
                <td>{group.template}</td>
                <td>
                  <span className="flex w-24 flex-col gap-1 font-mono">
                    {group.strength.current} / {group.strength.max}
                    <Bar share={share} tone={share < 0.5 ? "orange" : "blue"} />
                  </span>
                </td>
                <td>{group.status}</td>
                <td>{group.behavior}</td>
                <td>
                  {held === null ? (
                    <span className="text-fg-muted">Commander</span>
                  ) : (
                    <span className="flex flex-col items-start gap-0.5" title={held.reason}>
                      <Badge tone="orange">{held.word}</Badge>
                      <span className="text-xs text-fg-muted">{held.short}</span>
                    </span>
                  )}
                </td>
                <td className="font-mono whitespace-nowrap text-fg-muted">
                  {coordinates(group.position)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Rows>
  );
}

/** The game's own commander seat on a native-seat session: who holds it, what it allows, what Stavka made. */
function HqSeat(props: { readonly detail: SessionDetail; readonly readAt: number }) {
  const hq = props.detail.hq;
  const tasks = hq === undefined ? [] : hqTaskRows(hq, props.detail.objectives);
  const control = hqControl(props.detail, props.readAt);
  const victory = hqVictoryText(
    hq,
    !props.detail.summary.mission_ended && props.detail.summary.connected,
  );
  return (
    <Panel
      title="Native commander seat"
      className="max-h-72 lg:min-h-40 lg:flex-1"
      aside={hq === undefined ? null : <span>Revision {hq.revision}</span>}
    >
      <div className="relative flex min-h-0 flex-col gap-2 overflow-auto overscroll-contain p-3 text-sm">
        <p className="m-0">
          {hqSeatText(hq, !props.detail.summary.mission_ended && props.detail.summary.connected)}
        </p>
        {victory === null ? null : <p className="m-0">{victory}</p>}
        {control.detail === null ? null : <p className="m-0 text-xs text-warn">{control.detail}</p>}
        {tasks.length === 0 ||
        (!props.detail.summary.mission_ended && props.detail.summary.connected) ? null : (
          <p className="m-0 text-xs text-fg-muted">{HQ_LAST_TASKS}</p>
        )}
        {tasks.length === 0 ? null : (
          <p className="m-0 text-xs text-fg-muted">{HQ_EXECUTION_NOT_REPORTED}</p>
        )}
        {tasks.length === 0 ? null : (
          <Table>
            <thead>
              <tr>
                {HQ_TASK_COLUMNS.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tasks.map((row) => (
                <tr key={row[1]}>
                  {row.map((cell, index) => (
                    <td key={index}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {hq === undefined ? null : hq.options.length === 0 ? (
          <p className="m-0 text-fg-muted">Options: none the game allows now.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                {HQ_OPTION_COLUMNS.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {hqOptionRows(hq).map((row) => (
                <tr key={row[1]}>
                  {row.map((cell, index) => (
                    <td key={index}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {tasks.length === 0 ? <p className="m-0 text-fg-muted">Live Stavka tasks: none.</p> : null}
      </div>
    </Panel>
  );
}

/**
 * What the operator works in under the strip: the map with the groups or the
 * native seat, and the command views. It is drawn again when a read brings a
 * new detail, not with the clock that counts the ages above it: a long session
 * lists hundreds of decisions. A mission that had ended when the page was
 * opened is there to be read: it opens on the debrief, which has the width,
 * and the map of its last state is a press away. One that ends while the page
 * is open keeps what the owner was looking at.
 */
const Workspace = memo(function Workspace(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly detail: SessionDetail;
  readonly readAt: number;
}) {
  const { detail } = props;
  const { summary } = detail;
  const [tab, setTab] = useState<Tab>(() => (summary.mission_ended ? "debrief" : "decisions"));
  const [map, setMap] = useState(() => !summary.mission_ended);
  // The next mission is watched again, and its end keeps the map like any other's.
  if (!summary.mission_ended && !map) setMap(true);
  const [place, setPlace] = useState<DecisionPlace>(() => ({
    decider: firstDecider(summary),
    trail: [],
    runs: [],
    open: null,
    show: null,
  }));
  const [commandTrail, setCommandTrail] = useState<ReadonlyArray<string>>([]);
  const [matchPlace, setMatchPlace] = useState<MatchPlace>({ trail: [], open: null, last: null });
  const [selection, setSelection] = useState<MapSelection | null>(null);
  const heldCount = playerHeldCount(detail.groups);
  const tabs: ReadonlyArray<{ readonly value: Tab; readonly label: string }> = [
    { value: "decisions", label: decisionsTabLabel(detail) },
    { value: "receipts", label: commandsTabLabel(detail) },
    { value: "debrief", label: "Debrief" },
    { value: "log", label: "Log" },
    { value: "matches", label: "Matches" },
  ];
  const panel = "flex min-h-0 flex-1 flex-col";

  return (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-2.5 lg:min-h-120 lg:flex-1",
        map && "lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:grid-rows-1",
      )}
    >
      {map ? (
        <div className="flex min-h-0 min-w-0 flex-col gap-2.5">
          <TacticalMap
            detail={detail}
            selection={selection}
            onSelect={setSelection}
            className="h-96 lg:h-auto lg:flex-3"
          />
          {summary.hq_mode === true ? (
            <HqSeat detail={detail} readAt={props.readAt} />
          ) : (
            <Panel
              title="Groups"
              className="max-h-64 lg:min-h-40 lg:flex-1"
              aside={
                <span>
                  {detail.groups.length} on the roster
                  {heldCount === null ? "" : `, ${heldCount}`}
                </span>
              }
            >
              <Roster groups={detail.groups} selection={selection} onSelect={setSelection} />
            </Panel>
          )}
        </div>
      ) : null}
      <Tabs<Tab>
        value={tab}
        onValueChange={(next) => {
          if (next !== null) setTab(next);
        }}
        className={cn(
          // Lower than the page's pane also on a phone and zoomed in: a finger or a wheel
          // finds the page beside it, whose controls are above, however long its list is.
          "flex h-[60dvh] min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-line bg-panel lg:h-auto",
          map ? null : "lg:mx-auto lg:w-full lg:max-w-5xl lg:flex-1",
        )}
      >
        <header className="flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line py-1 pr-2 pl-3">
          <h2 className="m-0 font-mono text-xs/none font-semibold tracking-label text-fg-muted uppercase">
            Command
          </h2>
          {map ? null : (
            <Button size="sm" onClick={() => setMap(true)}>
              Show the map
            </Button>
          )}
          <TabsList
            aria-label="Command views"
            className="ml-auto inline-flex h-7 max-w-full items-center gap-0.5 overflow-x-auto rounded-sm border border-line bg-sunken p-0.5"
          >
            {tabs.map((entry) => (
              <TabsTab key={entry.value} value={entry.value} className={segment}>
                {entry.label}
              </TabsTab>
            ))}
          </TabsList>
        </header>
        <TabsPanel value="decisions" className={panel}>
          <DecisionList
            sessionId={props.sessionId}
            faction={props.faction}
            detail={detail}
            readAt={props.readAt}
            place={place}
            onPlace={(change) => setPlace((now) => ({ ...now, ...change }))}
          />
        </TabsPanel>
        <TabsPanel value="receipts" className={panel}>
          <SessionCommands
            sessionId={props.sessionId}
            faction={props.faction}
            detail={detail}
            trail={commandTrail}
            onTrail={setCommandTrail}
            onOpenDecision={(id) => {
              const listed = detail.decisions.some((decision) => decision.id === id);
              setPlace((now) => ({
                decider: null,
                trail: listed ? [] : [decisionPageAt(id)],
                runs: now.runs,
                open: id,
                show: id,
              }));
              setTab("decisions");
            }}
          />
        </TabsPanel>
        <TabsPanel value="debrief" className={panel}>
          <Debrief
            sessionId={props.sessionId}
            faction={props.faction}
            ended={summary.mission_ended}
          />
        </TabsPanel>
        <TabsPanel value="log" className={panel}>
          <SessionLog notes={detail.notes ?? []} />
        </TabsPanel>
        <TabsPanel value="matches" className={panel}>
          {matchPlace.open === null ? (
            <Matches
              sessionId={props.sessionId}
              faction={props.faction}
              epoch={summary.mission_epoch}
              ended={summary.mission_ended}
              place={matchPlace}
              onPlace={(change) => setMatchPlace((now) => ({ ...now, ...change }))}
            />
          ) : (
            <MatchView
              sessionId={props.sessionId}
              faction={props.faction}
              epoch={matchPlace.open}
              onClose={() => setMatchPlace((now) => ({ ...now, open: null }))}
            />
          )}
        </TabsPanel>
      </Tabs>
    </div>
  );
});

/** How often the war room reads the session, and how long one read may take. */
const LIVE_INTERVAL_MS = 3000;
const LIVE_TIMEOUT_MS = 8000;
/** After failures the war room tries again after 1, 2, 4 and then every 8 seconds. */
const LIVE_MAX_BACKOFF_MS = 8000;

/**
 * The war room for one session and faction. It reads the whole `SessionDetail`
 * every 3 seconds: the map, the decisions with their intent and outcome (an
 * opened decision reads its full log record on its own), the
 * commands with their order, state and the addon's answer, the receipts for
 * commands this Commander did not send, and the debrief once the mission has
 * ended. Every read is a full read, so the first read after a gap (a tab in
 * the background, a dropped connection) brings the whole view up to date; the
 * control strip says when the view is stale or disconnected.
 */
export function SessionPage(props: { readonly sessionId: string; readonly faction: string }) {
  const params = { session_id: props.sessionId, faction: props.faction };
  const key = `session/${props.sessionId}/${props.faction}`;
  const detail = usePolled(key, (api) => api.sessions.get({ params }), LIVE_INTERVAL_MS, {
    timeoutMs: LIVE_TIMEOUT_MS,
    maxBackoffMs: LIVE_MAX_BACKOFF_MS,
  });
  const now = useNow();
  const openGrant = useRef<(() => void) | null>(null);
  const back = (
    <>
      <RouteLink to="/" className="text-fg-muted no-underline hover:text-fg">
        Sessions
      </RouteLink>
      <span aria-hidden className="text-fg-subtle">
        /
      </span>
    </>
  );
  const title = `${props.sessionId} · ${props.faction}`;

  if (detail.loading) {
    return (
      <>
        <PageHeader title={title} lead={back} />
        <LoadingPane />
      </>
    );
  }
  if (detail.data === undefined) {
    return (
      <>
        <PageHeader title={title} lead={back} />
        <Pane>
          <ReadFailure title="This session could not be read" read={detail} />
        </Pane>
      </>
    );
  }
  const data = detail.data;
  const readAt = detail.updatedAt ?? now;
  const { summary } = data;
  const live = liveView(
    {
      updatedAt: detail.updatedAt,
      failures: detail.failures,
      reading: detail.reading,
      nextAt: detail.nextAt,
      errorCode: detail.error?.code,
    },
    LIVE_INTERVAL_MS,
    now,
  );

  return (
    <>
      <PageHeader
        title={`${summary.map_name} · ${summary.faction}`}
        lead={back}
        aside={<span>Updated {ago(detail.updatedAt, now)}</span>}
      >
        <span className="font-mono text-xs wrap-anywhere text-fg-subtle">{summary.session_id}</span>
        <NativeHqBadge summary={summary} />
        {/* Who has control is the strip's first word; a link that is up is no news. */}
        {summary.mission_ended || !summary.connected ? <ConnectionBadge summary={summary} /> : null}
        <OutcomeBadge summary={summary} />
      </PageHeader>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-auto overscroll-contain p-2.5">
        {live.state !== "disconnected" || detail.error === undefined ? null : (
          <FailureBanner
            title={`Showing the last good read, from ${clock(detail.updatedAt)}`}
            error={detail.error}
          />
        )}
        <PauseNotices summary={summary} now={now} room onRenew={() => openGrant.current?.()} />
        <ControlStrip
          detail={data}
          readAt={readAt}
          live={live}
          now={now}
          onChanged={detail.refresh}
          grantOpener={openGrant}
        />
        <Workspace
          sessionId={props.sessionId}
          faction={props.faction}
          detail={data}
          readAt={readAt}
        />
      </div>
    </>
  );
}
