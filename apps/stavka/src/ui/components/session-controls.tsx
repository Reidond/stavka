import type { SessionSummary } from "@stavka/commander-api";
import { type Ref, useId, useImperativeHandle, useState } from "react";

import { ago, dateTime, serverNow } from "../format";
import { useAction } from "../hooks";
import { Button } from "../kit/button";
import { Disclosure } from "../kit/disclosure";
import { Badge, Banner, Bar, FailureBanner } from "../kit/feedback";
import { Segmented, TextField } from "../kit/form";
import { ConfirmAction, Modal } from "../kit/overlay";
import { RouteLink } from "../router";
import {
  debriefPlan,
  disconnectedNotice,
  endMissionText,
  grantAcknowledgesSquads,
  grantActionLabel,
  grantDialog,
  grantEnding,
  grantHint,
  grantNotice,
  GRANT_REACH,
  type GrantReach,
  grantReachText,
  grantStanding,
  hqEnded,
  hqConstructionGrant,
  hqSquadsGrant,
  llmBlocked,
  nativeHqOf,
  outcomeText,
  pauseNotices,
  refusalNotice,
  REFUSED,
  revokeDialog,
  rulesDialog,
  timeLeft,
} from "../session-view";

export function ModeBadge(props: { readonly mode: SessionSummary["mode"] }) {
  if (props.mode === "llm") return <Badge tone="accent">AI</Badge>;
  if (props.mode === "degraded") return <Badge tone="orange">Degraded</Badge>;
  return <Badge tone="neutral">Rules</Badge>;
}

/**
 * Why no model, or not every model, plays the session: its game was refused, it
 * is degraded or its sergeants are suspended, each with the control that mends
 * it. `room` is the war room, which also says that the game server stopped
 * reporting and that the grant ran out; `onRenew` opens its grant dialog, from
 * the page's one main button while that notice stands. Elsewhere a notice is
 * its title and its control: on the Sessions page the alarm line has the
 * sentence. No alarm tells of a refusal, so that one is whole everywhere.
 * `compact` is one line per notice for a table cell; otherwise a
 * banner each.
 */
export function PauseNotices(props: {
  readonly summary: SessionSummary;
  readonly now: number;
  readonly compact?: boolean;
  readonly room?: boolean;
  readonly onRenew?: () => void;
}) {
  const notices = [
    refusalNotice(props.summary),
    ...(props.room === true
      ? [disconnectedNotice(props.summary, props.now), grantNotice(props.summary, props.now)]
      : []),
    ...pauseNotices(props.summary, props.now),
  ].filter((notice) => notice !== null);
  const retryAt = (untilMs: number | null) =>
    untilMs === null ? "" : ` Retry at ${dateTime(untilMs)}.`;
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
            title={`${notice.text}${retryAt(notice.until_ms)}`}
          >
            {notice.title}
          </span>
        ))}
      </>
    );
  }
  return (
    <div className="flex shrink-0 flex-col gap-2">
      {notices.map((notice) => {
        const whole = props.room === true || notice.kind === "refused";
        return (
          // The Commander's own word for the cause stays a hover away.
          <div key={notice.kind} title={notice.reason ?? undefined}>
            <Banner
              tone={notice.tone === "error" ? "error" : "warn"}
              title={notice.title}
              {...(whole ? { description: notice.lasting } : {})}
              ticking={whole ? `${notice.retry}${retryAt(notice.until_ms)}` : ""}
              action={
                notice.action.opens !== "grant" ? (
                  <RouteLink
                    to={`/${notice.action.opens}`}
                    className="font-medium text-fg underline underline-offset-2"
                  >
                    {notice.action.label}
                  </RouteLink>
                ) : (
                  <Button size="sm" variant="primary" onClick={() => props.onRenew?.()}>
                    {notice.action.label}
                  </Button>
                )
              }
            />
          </div>
        );
      })}
    </div>
  );
}

/** Marks a native-seat session (`hq_mode`), and one whose tasks squads carry out; nothing on a squad session. */
export function NativeHqBadge(props: {
  readonly summary: Pick<SessionSummary, "hq_mode" | "hq_squads" | "hq_construction">;
}) {
  const native = nativeHqOf(props.summary);
  return native === null ? null : <Badge tone="blue">{native.word}</Badge>;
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
  if (props.summary.refusal !== undefined) {
    return (
      <Badge tone="red" dot>
        {REFUSED}
      </Badge>
    );
  }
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
 * The AI grant: requests used of the budget, as numbers and a bar, the time it
 * has left, and the missions it covers. A grant that is spent, expired or about
 * to end is in the warning colour, and says which; the last is also read out
 * when it comes to that.
 */
export function GrantSummary(props: { readonly summary: SessionSummary; readonly now: number }) {
  const grant = props.summary.grant;
  if (grant === null) return <span className="text-fg-subtle">Not granted</span>;
  const standing = grantStanding(grant, props.now);
  const ending = grantEnding(props.summary, props.now);
  // Once the mission has ended nothing runs on a grant for it alone: its end is no news.
  const warn =
    standing !== "live" && (!props.summary.mission_ended || grant.later_missions === true);
  return (
    <span
      className={warn ? "flex min-w-36 flex-col gap-1 text-warn" : "flex min-w-36 flex-col gap-1"}
      title={`Granted by ${grant.granted_by} at ${dateTime(grant.granted_at_ms)}, until ${dateTime(grant.expires_at_ms)}`}
    >
      <span className="whitespace-nowrap">
        {grant.requests_used} / {grant.request_budget} requests
        {standing === "expired" || standing === "spent"
          ? `, ${standing}`
          : grant.ended === undefined
            ? ` · ${timeLeft(grant.expires_at_ms - props.now)} left`
            : ""}
      </span>
      <Bar
        share={grant.request_budget > 0 ? grant.requests_used / grant.request_budget : 0}
        tone={
          standing === "expired" || standing === "other_kind"
            ? "neutral"
            : standing === "spent"
              ? "red"
              : warn
                ? "orange"
                : "accent"
        }
      />
      <span className={warn ? "max-w-72 text-xs" : "max-w-72 text-xs text-fg-muted"}>
        <span role="status">{ending === null ? "" : `The grant is ${ending}. `}</span>
        {grantReachText(grant, props.now)}
      </span>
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
 * bounded: this mission epoch, or the later ones too when the owner says so in
 * the dialog, a request budget, and an expiry. The button that grants is the
 * main one while there is no grant or the grant ran out; where the page's
 * notice of that has it (`grantOpener`), it is not here a second time.
 */
export function SessionControls(props: {
  readonly summary: SessionSummary;
  readonly now: number;
  readonly onChanged: () => void;
  /** Receives what opens the grant dialog, for the notice of a grant that ran out. */
  readonly grantOpener?: Ref<() => void>;
  /** Hears whether the grant dialog is open: what the owner typed goes when these controls do. */
  readonly onAsking?: (open: boolean) => void;
}) {
  const { summary, onChanged, onAsking } = props;
  const ranOut = grantNotice(summary, props.now) !== null;
  const above = ranOut && props.grantOpener !== undefined;
  const params = { session_id: summary.session_id, faction: summary.faction };
  const [asked, ask] = useAsked(summary);
  const [reach, setReach] = useState<GrantReach>("this");
  const later = reach === "later";
  const squads = hqSquadsGrant(asked, later);
  const construction = hqConstructionGrant(asked, later);
  const [open, setOpened] = useState(false);
  const setOpen = (next: boolean) => {
    setOpened(next);
    onAsking?.(next);
  };
  const [budget, setBudget] = useState("500");
  const [minutes, setMinutes] = useState("120");
  const grant = useAction(
    (api, input: { readonly budget: number; readonly minutes: number }) =>
      api.sessions.grant({
        params,
        payload: {
          mission_epoch: asked.mission_epoch,
          request_budget: input.budget,
          expires_at_ms: serverNow() + input.minutes * 60_000,
          ...(later ? { later_missions: true as const } : {}),
          ...grantAcknowledgesSquads(asked),
        },
      }),
    () => {
      setOpen(false);
      onChanged();
    },
  );
  const revoke = useAction((api, _input: null) => api.sessions.revoke({ params }), onChanged);
  const setMode = useAction(
    (api, mode: "rule" | "llm") => api.sessions.setMode({ params, payload: { mode } }),
    onChanged,
  );
  const parsedBudget = positiveInteger(budget);
  const parsedMinutes = positiveInteger(minutes);
  /**
   * The controls have one line for what went wrong, and it is about the last
   * thing the owner did: what an earlier action left there goes as one starts.
   */
  const failure = revoke.error ?? setMode.error;
  const act = (start: () => Promise<boolean>) => {
    revoke.clear();
    setMode.clear();
    void start();
  };
  const dialog = revokeDialog(summary.session_id, summary.faction, summary, props.now);
  const rules = rulesDialog(summary.session_id, summary.faction, summary, props.now);
  // Of the button that switches to AI, while there is one.
  const blocked =
    hqEnded(summary) || summary.mode !== "rule" ? null : llmBlocked(summary, props.now);
  const whyOff = useId();
  const granting = grantDialog(
    asked.session_id,
    asked.faction,
    asked.mission_epoch,
    asked,
    later,
    props.now,
  );
  const busy = grant.pending || revoke.pending || setMode.pending;
  const openGrant = () => {
    grant.clear();
    ask();
    // Later missions are the owner's choice each time, never a remembered one.
    setReach("this");
    setOpen(true);
  };
  useImperativeHandle(props.grantOpener, () => openGrant);

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {above ? null : (
          <Button
            size="sm"
            variant={summary.grant === null || ranOut ? "primary" : "default"}
            disabled={busy}
            onClick={openGrant}
          >
            {summary.grant === null ? "Grant AI" : "Renew grant"}
          </Button>
        )}
        {hqEnded(summary) ? null : summary.mode === "rule" ? (
          <Button
            size="sm"
            disabled={busy || blocked !== null}
            // The keyboard reaches it all the same, and a screen reader reads the line that says why.
            focusableWhenDisabled={blocked !== null}
            aria-describedby={blocked === null ? undefined : whyOff}
            loading={setMode.pending}
            onClick={() => act(() => setMode.run("llm"))}
          >
            Switch to AI
          </Button>
        ) : rules !== null ? (
          <ConfirmAction
            label={rules.action}
            title={rules.title}
            description={rules.description}
            confirmLabel={rules.action}
            disabled={busy}
            pending={setMode.pending}
            onConfirm={() => act(() => setMode.run("rule"))}
          />
        ) : (
          <Button
            size="sm"
            disabled={busy}
            loading={setMode.pending}
            onClick={() => act(() => setMode.run("rule"))}
          >
            Switch to rules
          </Button>
        )}
        {summary.grant === null ? null : (
          <ConfirmAction
            label={dialog.action}
            title={dialog.title}
            description={dialog.description}
            confirmLabel={dialog.action}
            disabled={busy}
            pending={revoke.pending}
            onConfirm={() => act(() => revoke.run(null))}
          />
        )}
      </div>
      {blocked === null ? null : (
        <span id={whyOff} className="w-0 min-w-full text-right text-xs text-fg-muted">
          {blocked}
        </span>
      )}
      {failure === undefined ? null : (
        // No wider than the buttons, however long the sentence: it wraps under them.
        <span className="w-0 min-w-full text-right text-xs wrap-anywhere text-bad" role="alert">
          {failure.message} ({failure.code})
        </span>
      )}
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={granting.title}
        description={granting.lead}
        pending={grant.pending}
        action={
          <Button
            variant="primary"
            loading={grant.pending}
            disabled={parsedBudget === undefined || parsedMinutes === undefined}
            onClick={() => {
              if (parsedBudget !== undefined && parsedMinutes !== undefined) {
                act(() => grant.run({ budget: parsedBudget, minutes: parsedMinutes }));
              }
            }}
          >
            {grantActionLabel(asked, later)}
          </Button>
        }
      >
        <Segmented label="Covers" value={reach} options={GRANT_REACH} onChange={setReach} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
        </div>
        <p className="m-0 text-xs text-fg-muted">{grantHint(asked, props.now)}</p>
        {granting.renewal === null ? null : (
          <p className="m-0 text-sm text-fg-muted">{granting.renewal}</p>
        )}
        <Disclosure
          label="What this grant authorizes"
          hint={[squads, construction]
            .flatMap((section) => (section === null ? [] : [section.title]))
            .join(" · ")}
        >
          <p className="m-0">{granting.contract}</p>
          {[squads, construction].map((section) =>
            section === null ? null : (
              <p key={section.title} className="m-0">
                <strong className="block font-semibold text-fg">{section.title}</strong>
                {section.text}
              </p>
            ),
          )}
        </Disclosure>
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
  const now = serverNow();
  const plan = debriefPlan(asked, now);
  const end = useAction(
    (api, _input: null) =>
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
        description={endMissionText(
          asked.session_id,
          asked.faction,
          asked.mission_epoch,
          asked,
          now,
        )}
        pending={end.pending}
        action={
          <Button variant="danger-solid" loading={end.pending} onClick={() => void end.run(null)}>
            End mission and write the debrief
          </Button>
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
    <span className={stale ? "text-warn" : undefined}>
      {ago(at, props.now)}
      {id === null ? "" : ` (tick ${id})`}
    </span>
  );
}
