import type { SessionSummary } from "@stavka/commander-api";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Banner } from "@cloudflare/kumo/components/banner";
import { Button } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { Input } from "@cloudflare/kumo/components/input";
import { useState } from "react";

import { ago, dateTime } from "../format";
import { useAction } from "../hooks";
import { debriefPlan, pauseNotices } from "../session-view";
import { FailureBanner } from "./page-state";

export function ModeBadge(props: { readonly mode: SessionSummary["mode"] }) {
  if (props.mode === "llm") return <Badge variant="green">LLM</Badge>;
  if (props.mode === "degraded") return <Badge variant="orange">Degraded</Badge>;
  return <Badge variant="neutral">Rules</Badge>;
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
                ? "block max-w-64 text-xs text-kumo-danger"
                : "block max-w-64 text-xs text-kumo-warning"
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
          variant={notice.tone}
          title={notice.title}
          description={`${notice.text} Retry at ${dateTime(notice.until_ms)}.`}
        />
      ))}
    </div>
  );
}

export function ConnectionBadge(props: { readonly summary: SessionSummary }) {
  if (props.summary.mission_ended) return <Badge variant="neutral">Mission ended</Badge>;
  return props.summary.connected ? (
    <Badge variant="green" appearance="dot">
      Connected
    </Badge>
  ) : (
    <Badge variant="red" appearance="dot">
      Disconnected
    </Badge>
  );
}

export function GrantSummary(props: { readonly summary: SessionSummary; readonly now: number }) {
  const grant = props.summary.grant;
  if (grant === null) return <span className="text-kumo-subtle">Not granted</span>;
  const expired = grant.expires_at_ms <= props.now;
  return (
    <span
      className={expired ? "text-kumo-warning" : "text-kumo-default"}
      title={`Granted by ${grant.granted_by} at ${dateTime(grant.granted_at_ms)}`}
    >
      {grant.requests_used} / {grant.request_budget} requests
      {expired ? ", expired" : `, until ${dateTime(grant.expires_at_ms)}`}
    </span>
  );
}

const positiveInteger = (value: string): number | undefined => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

/**
 * Grant or revoke AI and switch mode for one session and faction. A grant is
 * bounded: this mission epoch, a request budget, and an expiry.
 */
export function SessionControls(props: {
  readonly summary: SessionSummary;
  readonly onChanged: () => void;
}) {
  const { summary, onChanged } = props;
  const params = { session_id: summary.session_id, faction: summary.faction };
  const [open, setOpen] = useState(false);
  const [budget, setBudget] = useState("500");
  const [minutes, setMinutes] = useState("120");
  const grant = useAction(
    (api, input: { readonly budget: number; readonly minutes: number }) =>
      api.sessions.grant({
        params,
        payload: {
          mission_epoch: summary.mission_epoch,
          request_budget: input.budget,
          expires_at_ms: Date.now() + input.minutes * 60_000,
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
  const busy = grant.pending || revoke.pending || setMode.pending;

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {summary.grant === null ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => setOpen(true)}>
            Grant AI
          </Button>
        ) : (
          <>
            <Button size="sm" disabled={busy} onClick={() => setOpen(true)}>
              Renew grant
            </Button>
            <Button
              size="sm"
              variant="secondary-destructive"
              disabled={busy}
              loading={revoke.pending}
              onClick={() => void revoke.run(null)}
            >
              Revoke AI
            </Button>
          </>
        )}
        {summary.mode === "rule" ? (
          <Button
            size="sm"
            disabled={busy || summary.grant === null}
            loading={setMode.pending}
            title={summary.grant === null ? "Grant AI first" : undefined}
            onClick={() => void setMode.run("llm")}
          >
            Switch to LLM
          </Button>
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
        <span className="text-xs text-kumo-danger" role="alert">
          {failure.message} ({failure.code})
        </span>
      )}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog className="flex flex-col gap-4 p-6">
          <Dialog.Title className="m-0 text-lg font-semibold">Grant AI</Dialog.Title>
          <Dialog.Description className="m-0 text-sm text-kumo-subtle">
            Authorizes model use for {summary.session_id}, faction {summary.faction}, mission epoch{" "}
            {summary.mission_epoch} only. The grant ends when the budget is spent, at the expiry, or
            when the mission restarts.
          </Dialog.Description>
          <Input
            label="Request budget"
            inputMode="numeric"
            value={budget}
            onChange={(event) => setBudget(event.target.value)}
            {...(parsedBudget === undefined ? { error: "A whole number above 0" } : {})}
          />
          <Input
            label="Expires after (minutes)"
            inputMode="numeric"
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
            {...(parsedMinutes === undefined ? { error: "A whole number above 0" } : {})}
          />
          {grant.error === undefined ? null : (
            <FailureBanner title="The grant was not saved" error={grant.error} />
          )}
          <div className="flex justify-end gap-2">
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
              Grant
            </Button>
          </div>
        </Dialog>
      </Dialog.Root>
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
  const plan = debriefPlan(summary, Date.now());
  const end = useAction(
    (api, _: null) =>
      api.sessions.endMission({
        params: { session_id: summary.session_id, faction: summary.faction },
        payload: { mission_epoch: summary.mission_epoch },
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
        variant="secondary-destructive"
        disabled={summary.mission_ended || end.pending}
        title={summary.mission_ended ? "The mission has ended" : undefined}
        onClick={() => {
          end.clear();
          setOpen(true);
        }}
      >
        End mission
      </Button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog className="flex flex-col gap-4 p-6">
          <Dialog.Title className="m-0 text-lg font-semibold">End mission</Dialog.Title>
          <Dialog.Description className="m-0 text-sm text-kumo-subtle">
            Ends mission epoch {summary.mission_epoch} of {summary.session_id}, faction{" "}
            {summary.faction}, for the Commander. It issues no more orders in this epoch, orders
            that have not been sent are dropped, and the debrief is written. The game server is not
            stopped: groups keep their last orders. This cannot be undone for this epoch; the
            Commander decides again when the mission restarts or the server reconnects.
          </Dialog.Description>
          <Banner
            variant={plan.model ? "default" : "alert"}
            title={plan.model ? "Debrief by the model" : "Debrief without a model"}
            description={plan.text}
          />
          {end.error === undefined ? null : (
            <FailureBanner title="The mission was not ended" error={end.error} />
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="destructive"
              loading={end.pending}
              disabled={end.pending}
              onClick={() => void end.run(null)}
            >
              End mission and write the debrief
            </Button>
          </div>
        </Dialog>
      </Dialog.Root>
    </>
  );
}

export function TickAge(props: { readonly summary: SessionSummary; readonly now: number }) {
  const { last_tick_at_ms: at, last_tick_id: id } = props.summary;
  const stale = at !== null && props.now - at > 60_000;
  return (
    <span className={stale ? "text-kumo-warning" : "text-kumo-default"}>
      {ago(at, props.now)}
      {id === null ? "" : ` (tick ${id})`}
    </span>
  );
}
