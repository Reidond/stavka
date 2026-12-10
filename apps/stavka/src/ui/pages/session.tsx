import type { DecisionEntry, ReceiptEntry, SessionDetail } from "@stavka/commander-api";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Button } from "@cloudflare/kumo/components/button";
import { Empty } from "@cloudflare/kumo/components/empty";
import { Tabs } from "@cloudflare/kumo/components/tabs";
import { cn } from "@cloudflare/kumo/utils";
import { useState } from "react";

import { DecisionEndToEnd } from "../components/decision-detail";
import { FailureBanner, LoadingPane, Pane, Panel } from "../components/page-state";
import { SessionCommands } from "../components/session-commands";
import {
  ConnectionBadge,
  EndMission,
  GrantSummary,
  ModeBadge,
  PauseNotices,
  SessionControls,
  TickAge,
} from "../components/session-controls";
import { TacticalMap } from "../components/tactical-map";
import { ago, clock, count, dateTime, duration } from "../format";
import { useAction, useNow, usePolled } from "../hooks";
import { commandsTabLabel, debriefCauseText, debriefWriterText } from "../session-view";

type Tab = "decisions" | "receipts" | "debrief" | "log";

const outcomeVariant = {
  rejected: "red",
  queued: "neutral",
  accepted: "blue",
  completed: "green",
  failed: "red",
} as const;

const decisionVariant = {
  pending: "blue",
  applied: "green",
  discarded: "neutral",
  failed: "red",
} as const;

const actorLabel = { general: "General", sergeant: "Sergeant", rule: "Rules" } as const;

function Decision(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly decision: DecisionEntry;
  readonly receipts: ReadonlyArray<ReceiptEntry>;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const { decision, receipts } = props;
  return (
    <li className="border-b border-kumo-hairline last:border-b-0">
      <button
        type="button"
        aria-expanded={props.open}
        onClick={props.onToggle}
        className={cn(
          "flex w-full cursor-pointer flex-col gap-1 border-0 bg-transparent px-4 py-3 text-left text-kumo-default hover:bg-kumo-tint",
          props.open && "bg-kumo-tint",
        )}
      >
        <span className="flex flex-wrap items-center gap-2 text-xs text-kumo-subtle">
          <span className="font-medium text-kumo-default">
            {actorLabel[decision.actor]}
            {decision.group_id === null ? "" : ` · ${decision.group_id}`}
          </span>
          <Badge variant={decisionVariant[decision.status]}>{decision.status}</Badge>
          <span>{clock(decision.started_at_ms)}</span>
          <span>trigger {decision.trigger}</span>
          <span>
            {decision.orders.length} {decision.orders.length === 1 ? "order" : "orders"}
          </span>
        </span>
        <span className="text-sm">
          {decision.intent === "" ? "No stated intent" : decision.intent}
        </span>
      </button>
      {props.open ? (
        <div className="flex flex-col gap-3 bg-kumo-elevated px-4 py-3 text-xs">
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-kumo-subtle">Decision</dt>
            <dd className="m-0 font-mono">{decision.id}</dd>
            <dt className="text-kumo-subtle">Started</dt>
            <dd className="m-0">{dateTime(decision.started_at_ms)}</dd>
            <dt className="text-kumo-subtle">Model</dt>
            <dd className="m-0">{decision.model ?? "none (rule commander)"}</dd>
            <dt className="text-kumo-subtle">Inference</dt>
            <dd className="m-0">
              {decision.inference_status ?? "—"}
              {decision.latency_ms === null ? "" : `, ${duration(decision.latency_ms)}`}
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
                <p className="m-0 text-kumo-subtle">This decision issued no orders.</p>
              ) : (
                <ol className="m-0 flex list-none flex-col gap-2 p-0">
                  {decision.orders.map((order) => {
                    const receipt = receipts.find((entry) => entry.command_id === order.command_id);
                    return (
                      <li
                        key={order.command_id}
                        className="rounded-md border border-kumo-hairline bg-kumo-base px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{order.type}</span>
                          {order.group_id === null ? null : (
                            <span className="text-kumo-subtle">{order.group_id}</span>
                          )}
                          <Badge variant={outcomeVariant[order.outcome]}>{order.outcome}</Badge>
                          {order.reason === null ? null : (
                            <span className="text-kumo-subtle">{order.reason}</span>
                          )}
                        </div>
                        <p className="mx-0 mt-1 mb-0 text-sm">
                          {order.intent === "" ? "No stated intent" : order.intent}
                        </p>
                        <p className="mx-0 mt-1 mb-0 font-mono text-kumo-subtle">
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

function Debrief(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly epoch: number;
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
  // The owner's own authorization of one stavka/heavy call, outside any grant.
  const rewrite = useAction(
    (api, _: null) =>
      api.sessions.rewriteDebrief({ params, payload: { mission_epoch: props.epoch } }),
    debrief.refresh,
  );
  if (debrief.loading) return <LoadingPane />;
  if (debrief.data === undefined) {
    return (
      <div className="p-4">
        {debrief.error === undefined ? null : (
          <FailureBanner title="The debrief could not be read" error={debrief.error} />
        )}
      </div>
    );
  }
  const { status, markdown, model, written_at_ms: writtenAt } = debrief.data;
  const cause = debriefCauseText(debrief.data.cause);
  // A failed debrief still has text: the decision log, laid out without a model.
  if ((status === "ready" || status === "failed") && markdown !== null) {
    const href = `/api/operator/sessions/${encodeURIComponent(props.sessionId)}/factions/${encodeURIComponent(props.faction)}/debrief/export`;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-kumo-hairline px-4 py-2 text-xs text-kumo-subtle">
          <span>
            {debriefWriterText(debrief.data)} Written {dateTime(writtenAt)}
            {cause === null ? "" : `. ${cause}`}
          </span>
          <span className="flex shrink-0 items-center gap-3">
            {model === null && debrief.data.rewritable === true ? (
              <Button
                size="sm"
                loading={rewrite.pending}
                disabled={rewrite.pending}
                title="Authorizes one stavka/heavy call for this debrief, outside any AI grant. It can be done once."
                onClick={() => void rewrite.run(null)}
              >
                Rewrite the debrief with the model
              </Button>
            ) : null}
            {status === "ready" ? (
              <a
                href={href}
                download
                className="font-medium text-kumo-link underline-offset-2 hover:underline"
              >
                Export Markdown
              </a>
            ) : null}
          </span>
        </div>
        {rewrite.error === undefined ? null : (
          <div className="shrink-0 px-4 pt-2">
            <FailureBanner title="The debrief was not rewritten" error={rewrite.error} />
          </div>
        )}
        <pre className="m-0 min-h-0 flex-1 overflow-auto overscroll-contain p-4 font-sans text-sm whitespace-pre-wrap">
          {markdown}
        </pre>
      </div>
    );
  }
  const text = {
    unavailable: [
      "No debrief yet",
      "The debrief is written when the mission ends: when the game reports it, or when you end the mission here.",
    ],
    writing: [
      "Writing the debrief",
      "The heavy tier is writing it from the decision log. This page checks again every 10 seconds.",
    ],
    failed: [
      "The debrief could not be written",
      "The heavy tier did not return a debrief for this mission. The decision log itself is kept as its text.",
    ],
    ready: ["No debrief text", "The debrief is marked ready but has no text."],
  }[status] as [string, string];
  return (
    <Empty
      title={text[0]}
      description={text[1]}
      contents={
        <Button size="sm" onClick={debrief.refresh}>
          Check again
        </Button>
      }
    />
  );
}

/** The session's own notes: mode changes with their cause, grants, disconnects. */
function SessionLog(props: { readonly notes: SessionDetail["notes"] }) {
  const notes = props.notes;
  if (notes === undefined || notes.length === 0) {
    return (
      <Empty
        title="Nothing logged yet"
        description="Mode changes with their cause, grants and disconnects appear here, newest first."
      />
    );
  }
  return (
    <ol className="m-0 min-h-0 flex-1 list-none overflow-auto overscroll-contain p-0">
      {notes.map((note, index) => (
        <li
          key={`${note.at_ms}-${index}`}
          className="flex gap-3 border-b border-kumo-hairline px-4 py-2 text-sm last:border-b-0"
        >
          <span className="shrink-0 text-xs text-kumo-subtle" title={dateTime(note.at_ms)}>
            {clock(note.at_ms)}
          </span>
          <span>{note.text}</span>
        </li>
      ))}
    </ol>
  );
}

function Facts(props: { readonly detail: SessionDetail; readonly now: number }) {
  const { summary, mission, resources } = props.detail;
  const items: Array<[string, React.ReactNode]> = [
    ["Mission", `${summary.mission_id}, ${summary.map_name}, epoch ${summary.mission_epoch}`],
    ["Doctrine", summary.doctrine],
    ["Last tick", <TickAge key="tick" summary={summary} now={props.now} />],
    ["Elapsed", mission === null ? "—" : duration(mission.time_elapsed_seconds * 1000)],
    [
      "Players",
      mission === null
        ? "—"
        : `${mission.player_count.friendly} friendly, ${mission.player_count.enemy} enemy`,
    ],
    [
      "Manpower",
      resources === null ? "—" : `${resources.manpower}, cap ${resources.max_active_units} groups`,
    ],
    ["AI grant", <GrantSummary key="grant" summary={summary} now={props.now} />],
  ];
  return (
    <dl className="m-0 flex flex-wrap gap-x-6 gap-y-2 text-xs">
      {items.map(([label, value]) => (
        <div key={label} className="flex flex-col gap-0.5">
          <dt className="text-kumo-subtle">{label}</dt>
          <dd className="m-0 text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The war room for one session and faction. It reads the whole `SessionDetail`
 * every 3 seconds: the map, the decisions with their intent and outcome (an
 * opened decision reads its full log record on its own), the
 * commands with their order, state and the addon's answer, the receipts for
 * commands this Commander did not send, and the debrief once the mission has
 * ended.
 */
export function SessionPage(props: { readonly sessionId: string; readonly faction: string }) {
  const params = { session_id: props.sessionId, faction: props.faction };
  const key = `session/${props.sessionId}/${props.faction}`;
  const detail = usePolled(key, (api) => api.sessions.get({ params }), 3000);
  const now = useNow();
  const [tab, setTab] = useState<Tab>("decisions");
  const [openDecision, setOpenDecision] = useState<string | null>(null);

  if (detail.loading) return <LoadingPane />;
  if (detail.data === undefined) {
    return (
      <Pane>
        {detail.error === undefined ? null : (
          <FailureBanner title="This session could not be read" error={detail.error} />
        )}
      </Pane>
    );
  }
  const data = detail.data;
  const { summary, decisions, receipts, unmatched_receipts: unmatched } = data;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 p-4">
      {detail.error === undefined ? null : (
        <FailureBanner
          title={`Showing the last good read, from ${ago(detail.updatedAt, now)}`}
          error={detail.error}
        />
      )}
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-4 rounded-lg border border-kumo-hairline bg-kumo-base px-4 py-3">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-base font-semibold">
              {summary.session_id} · {summary.faction}
            </h2>
            <ModeBadge mode={summary.mode} />
            <ConnectionBadge summary={summary} />
          </div>
          <Facts detail={data} now={now} />
        </div>
        <div className="flex flex-col items-end gap-2">
          <SessionControls summary={summary} onChanged={detail.refresh} />
          <EndMission summary={summary} onChanged={detail.refresh} />
        </div>
      </header>
      <PauseNotices summary={summary} now={now} />
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-2 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:grid-rows-1">
        <Panel title="Map" aside={<span>Updated {ago(detail.updatedAt, now)}</span>}>
          <TacticalMap detail={data} />
        </Panel>
        <Panel
          title="Command"
          aside={
            <Tabs
              size="sm"
              value={tab}
              onValueChange={(value) => setTab(value as Tab)}
              tabs={[
                { value: "decisions", label: `Decisions ${decisions.length}` },
                { value: "receipts", label: commandsTabLabel(receipts.length, unmatched) },
                { value: "debrief", label: "Debrief" },
                { value: "log", label: "Log" },
              ]}
            />
          }
        >
          {tab === "decisions" ? (
            decisions.length === 0 ? (
              <Empty
                title="No decisions yet"
                description="Decisions appear here as the commander makes them, newest first, each with its stated intent."
              />
            ) : (
              <ol className="m-0 min-h-0 flex-1 list-none overflow-auto overscroll-contain p-0">
                {decisions.map((decision) => (
                  <Decision
                    key={decision.id}
                    sessionId={props.sessionId}
                    faction={props.faction}
                    decision={decision}
                    receipts={receipts}
                    open={openDecision === decision.id}
                    onToggle={() =>
                      setOpenDecision(openDecision === decision.id ? null : decision.id)
                    }
                  />
                ))}
              </ol>
            )
          ) : null}
          {tab === "receipts" ? (
            <SessionCommands
              receipts={receipts}
              unmatched={unmatched}
              epoch={summary.mission_epoch}
              onOpenDecision={(decisionId) => {
                setOpenDecision(decisionId);
                setTab("decisions");
              }}
            />
          ) : null}
          {tab === "debrief" ? (
            <Debrief
              sessionId={props.sessionId}
              faction={props.faction}
              epoch={summary.mission_epoch}
              ended={summary.mission_ended}
            />
          ) : null}
          {tab === "log" ? <SessionLog notes={data.notes} /> : null}
        </Panel>
      </div>
    </div>
  );
}
