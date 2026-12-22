import type { SessionSummary } from "@stavka/commander-api";
import { useState } from "react";

import { ago, clock, dateTime } from "../format";
import { useAction } from "../hooks";
import { Button } from "../kit/button";
import { Badge, Banner, Bar, FailureBanner } from "../kit/feedback";
import { TextField } from "../kit/form";
import { ConfirmAction, Modal } from "../kit/overlay";
import { RouteLink } from "../router";
import {
  debriefPlan,
  endMissionText,
  grantAcknowledgesSquads,
  grantActionLabel,
  grantStanding,
  hqEnded,
  hqConstructionGrant,
  hqGrantNote,
  hqSquadsGrant,
  llmBlocked,
  nativeHqOf,
  outcomeText,
  pauseNotices,
  revokeDialog,
  rulesDialog,
  timeLeft,
} from "../session-view";

export function ModeBadge(props: { readonly mode: SessionSummary["mode"] }) {
  if (props.mode === "llm") return <Badge tone="accent">LLM</Badge>;
  if (props.mode === "degraded") return <Badge tone="orange">Degraded</Badge>;
  return <Badge tone="neutral">Rules</Badge>;
}

/**
 * Why the session is degraded or its sergeants are suspended. `compact` is one
 * line per notice for a table cell; otherwise a banner each.
 */
export function PauseNotices(props: {
  readonly summary: SessionSummary;
  readonly now: number;
  readonly compact?: boolean;
}) {
  const notices = pauseNotices(props.summary, props.now);
  if (notices.length === 0) return null;
  if (props.compact === true) {
    return (
      <>
        {notices.map((notice) => (
          <span
            key={notice.kind}
            className={
              notice.tone === "error"
                ? "mt-1 block max-w-64 text-xs text-bad"
                : "mt-1 block max-w-64 text-xs text-warn"
            }
            title={`${notice.text} Retry at ${dateTime(notice.until_ms)}.`}
          >
            {notice.title}
          </span>
        ))}
      </>
    );
  }
  return (
    <div className="flex shrink-0 flex-col gap-2">
      {notices.map((notice) => (
        <Banner
          key={notice.kind}
          tone={notice.tone === "error" ? "error" : "warn"}
          title={notice.title}
          description={notice.lasting}
          ticking={`${notice.retry} Retry at ${dateTime(notice.until_ms)}.`}
          action={
            <RouteLink to="/models" className="font-medium text-fg underline underline-offset-2">
              Open Models
            </RouteLink>
          }
        />
      ))}
    </div>
  );
}

/** Marks a native-seat session (`hq_mode`), and one whose tasks squads carry out; nothing on a squad session. */
export function NativeHqBadge(props: {
  readonly summary: Pick<SessionSummary, "hq_mode" | "hq_squads" | "hq_construction">;
}) {
  const native = nativeHqOf(props.summary);
  return native === null ? null : (
    <span title={native.text}>
      <Badge tone="blue">{native.word}</Badge>
    </span>
  );
}

/** How the game itself ended the mission; nothing while it runs and nothing was reported. */
export function OutcomeBadge(props: {
  readonly summary: Pick<SessionSummary, "mission_ended" | "outcome">;
}) {
  const text = outcomeText(props.summary);
  if (text === null) return null;
  const result = props.summary.outcome?.own_result;
  return (
    <Badge tone={result === "won" ? "green" : result === "lost" ? "red" : "neutral"}>{text}</Badge>
  );
}

export function ConnectionBadge(props: { readonly summary: SessionSummary }) {
  if (props.summary.mission_ended) return <Badge tone="neutral">Mission ended</Badge>;
  return props.summary.connected ? (
    <Badge tone="green" dot>
      Connected
    </Badge>
  ) : (
    <Badge tone="red" dot>
      Disconnected
    </Badge>
  );
}

/**
 * The AI grant: requests used of the budget, as numbers and a bar, and the
 * time it has left. A grant that is spent, expired or about to end is in the
 * warning colour, and says which.
 */
export function GrantSummary(props: { readonly summary: SessionSummary; readonly now: number }) {
  const grant = props.summary.grant;
  if (grant === null) return <span className="text-fg-subtle">Not granted</span>;
  const standing = grantStanding(grant, props.now);
  // Once the mission has ended nothing runs on the grant: its end is no news.
  const warn = standing !== "live" && !props.summary.mission_ended;
  return (
    <span
      className={warn ? "flex min-w-36 flex-col gap-1 text-warn" : "flex min-w-36 flex-col gap-1"}
      title={`Granted by ${grant.granted_by} at ${dateTime(grant.granted_at_ms)}, until ${dateTime(grant.expires_at_ms)}`}
    >
      <span className="whitespace-nowrap">
        {grant.requests_used} / {grant.request_budget} requests
        {standing === "expired" || standing === "spent" ? `, ${standing}` : ""}
      </span>
      <Bar
        share={grant.request_budget > 0 ? grant.requests_used / grant.request_budget : 0}
        tone={
          standing === "expired"
            ? "neutral"
            : standing === "spent"
              ? "red"
              : warn
                ? "orange"
                : "accent"
        }
      />
      {standing === "expired" ? null : (
        <span
          className={warn ? "text-xs whitespace-nowrap" : "text-xs whitespace-nowrap text-fg-muted"}
        >
          {timeLeft(grant.expires_at_ms - props.now)} left, until {clock(grant.expires_at_ms)}
        </span>
      )}
    </span>
  );
}

const positiveInteger = (value: string): number | undefined => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

/**
 * The session as a dialog is about it: kept up to date while its mission runs,
 * and held at the mission the dialog was opened for once another begins. The
 * owner confirmed that mission, so the request must name it; the Commander
 * refuses an epoch that is over.
 */
const useAsked = (summary: SessionSummary): readonly [SessionSummary, () => void] => {
  const [asked, setAsked] = useState(summary);
  return [asked.mission_epoch === summary.mission_epoch ? summary : asked, () => setAsked(summary)];
};

/**
 * Grant or revoke AI and switch mode for one session and faction. A grant is
 * bounded: this mission epoch, a request budget, and an expiry.
 */
export function SessionControls(props: {
  readonly summary: SessionSummary;
  readonly now: number;
  readonly onChanged: () => void;
}) {
  const { summary, onChanged } = props;
  const params = { session_id: summary.session_id, faction: summary.faction };
  const [asked, ask] = useAsked(summary);
  const squads = hqSquadsGrant(asked);
  const construction = hqConstructionGrant(asked);
  const [open, setOpen] = useState(false);
  const [budget, setBudget] = useState("500");
  const [minutes, setMinutes] = useState("120");
  const grant = useAction(
    (api, input: { readonly budget: number; readonly minutes: number }) =>
      api.sessions.grant({
        params,
        payload: {
          mission_epoch: asked.mission_epoch,
          request_budget: input.budget,
          expires_at_ms: Date.now() + input.minutes * 60_000,
          ...grantAcknowledgesSquads(asked),
        },
      }),
    () => {
      setOpen(false);
      onChanged();
    },
  );
  const revoke = useAction((api, _: null) => api.sessions.revoke({ params }), onChanged);
  const setMode = useAction(
    (api, mode: "rule" | "llm") => api.sessions.setMode({ params, payload: { mode } }),
    onChanged,
  );
  const parsedBudget = positiveInteger(budget);
  const parsedMinutes = positiveInteger(minutes);
  const failure = revoke.error ?? setMode.error;
  const dialog = revokeDialog(summary.session_id, summary.faction, summary);
  const rules = rulesDialog(summary.session_id, summary.faction, summary);
  const blocked = llmBlocked(summary, props.now);
  const renewing = asked.grant !== null;
  const busy = grant.pending || revoke.pending || setMode.pending;

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          size="sm"
          variant={summary.grant === null ? "primary" : "default"}
          disabled={busy}
          onClick={() => {
            grant.clear();
            ask();
            setOpen(true);
          }}
        >
          {summary.grant === null ? "Grant AI" : "Renew grant"}
        </Button>
        {summary.grant === null ? null : (
          <ConfirmAction
            label={dialog.action}
            title={dialog.title}
            description={dialog.description}
            confirmLabel={dialog.action}
            disabled={busy}
            pending={revoke.pending}
            onConfirm={() => void revoke.run(null)}
          />
        )}
        {hqEnded(summary) ? null : summary.mode === "rule" ? (
          <Button
            size="sm"
            disabled={busy || blocked !== null}
            loading={setMode.pending}
            title={blocked ?? undefined}
            onClick={() => void setMode.run("llm")}
          >
            Switch to LLM
          </Button>
        ) : rules !== null ? (
          <ConfirmAction
            label="Switch to rules"
            title={rules.title}
            description={rules.description}
            confirmLabel="Switch to rules"
            disabled={busy}
            pending={setMode.pending}
            onConfirm={() => void setMode.run("rule")}
          />
        ) : (
          <Button
            size="sm"
            disabled={busy}
            loading={setMode.pending}
            onClick={() => void setMode.run("rule")}
          >
            Switch to rules
          </Button>
        )}
      </div>
      {failure === undefined ? null : (
        <span className="text-xs text-bad" role="alert">
          {failure.message} ({failure.code})
        </span>
      )}
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={renewing ? "Renew the AI grant" : "Grant AI"}
        description={
          <>
            Authorizes model use for {asked.session_id}, faction {asked.faction}, mission epoch{" "}
            {asked.mission_epoch} only. The grant ends when the budget is spent, at the expiry, or
            when the mission restarts.
            {renewing
              ? " It replaces the current grant, and its count of requests starts at 0."
              : ""}{" "}
            {hqGrantNote(asked)}
            {squads === null ? null : (
              <span className="mt-3 block">
                <strong className="block text-sm font-semibold text-fg">{squads.title}</strong>
                {squads.text}
              </span>
            )}
            {construction === null ? null : (
              <span className="mt-3 block">
                <strong className="block text-sm font-semibold text-fg">
                  {construction.title}
                </strong>
                {construction.text}
              </span>
            )}
          </>
        }
        actions={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={grant.pending}
              disabled={parsedBudget === undefined || parsedMinutes === undefined || grant.pending}
              onClick={() => {
                if (parsedBudget !== undefined && parsedMinutes !== undefined) {
                  void grant.run({ budget: parsedBudget, minutes: parsedMinutes });
                }
              }}
            >
              {grantActionLabel(asked)}
            </Button>
          </>
        }
      >
        <TextField
          label="Request budget"
          inputMode="numeric"
          value={budget}
          onChange={setBudget}
          error={parsedBudget === undefined ? "A whole number above 0" : undefined}
        />
        <TextField
          label="Expires after (minutes)"
          inputMode="numeric"
          value={minutes}
          onChange={setMinutes}
          error={parsedMinutes === undefined ? "A whole number above 0" : undefined}
        />
        {grant.error === undefined ? null : (
          <FailureBanner title="The grant was not saved" error={grant.error} />
        )}
      </Modal>
    </div>
  );
}

/**
 * The owner ends the mission for this session and faction, after confirming:
 * the Commander stops deciding for the rest of this mission epoch and writes
 * the debrief. It cannot be taken back for the epoch.
 */
export function EndMission(props: {
  readonly summary: SessionSummary;
  readonly onChanged: () => void;
}) {
  const { summary, onChanged } = props;
  const [open, setOpen] = useState(false);
  const [asked, ask] = useAsked(summary);
  const plan = debriefPlan(asked, Date.now());
  const end = useAction(
    (api, _: null) =>
      api.sessions.endMission({
        params: { session_id: asked.session_id, faction: asked.faction },
        payload: { mission_epoch: asked.mission_epoch },
      }),
    () => {
      setOpen(false);
      onChanged();
    },
  );
  return (
    <>
      <Button
        size="sm"
        variant="danger"
        disabled={summary.mission_ended || end.pending}
        title={summary.mission_ended ? "The mission has ended" : undefined}
        onClick={() => {
          end.clear();
          ask();
          setOpen(true);
        }}
      >
        End mission
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="End mission"
        description={endMissionText(asked.session_id, asked.faction, asked.mission_epoch, asked)}
        actions={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="danger-solid"
              loading={end.pending}
              disabled={end.pending}
              onClick={() => void end.run(null)}
            >
              End mission and write the debrief
            </Button>
          </>
        }
      >
        <Banner
          tone={plan.model ? "neutral" : "warn"}
          title={plan.model ? "Debrief by the model" : "Debrief without a model"}
          description={plan.text}
        />
        {end.error === undefined ? null : (
          <FailureBanner title="The mission was not ended" error={end.error} />
        )}
      </Modal>
    </>
  );
}

export function TickAge(props: { readonly summary: SessionSummary; readonly now: number }) {
  const { last_tick_at_ms: at, last_tick_id: id } = props.summary;
  const stale = !props.summary.mission_ended && at !== null && props.now - at > 60_000;
  return (
    <span className={stale ? "text-warn" : "text-fg"}>
      {ago(at, props.now)}
      {id === null ? "" : ` (tick ${id})`}
    </span>
  );
}
