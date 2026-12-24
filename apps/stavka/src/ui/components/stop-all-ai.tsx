import type { SessionList, StoppedAi } from "@stavka/commander-api";
import { useEffect, useRef, useState } from "react";

import { type Polled, useAction } from "../hooks";
import { Button } from "../kit/button";
import { Banner, FailureBanner } from "../kit/feedback";
import { Modal } from "../kit/overlay";
import { grantedSessions, STOP_ALL_AI, STOP_FAILED, STOPPED_NEXT, stoppedView } from "../stop-view";

function Lines(props: { readonly lines: ReadonlyArray<string> }) {
  return props.lines.map((line) => (
    <span key={line} className="block pt-1">
      {line}
    </span>
  ));
}

function Result(props: { readonly result: StoppedAi | null }) {
  const { failed, done } =
    props.result === null ? { failed: null, done: null } : stoppedView(props.result);
  return (
    <>
      {failed === null ? null : (
        <Banner
          tone="error"
          title={failed.title}
          description={<Lines lines={[...failed.lines, STOP_FAILED]} />}
        />
      )}
      {/* There before what it says; empty, it takes back the dialog's gap. */}
      <div role="status" className="empty:-mt-3">
        {done === null ? null : (
          <Banner
            tone="ok"
            title={done.title}
            description={<Lines lines={done.lines} />}
            inRegion
          />
        )}
      </div>
    </>
  );
}

/**
 * "Stop all AI": ends the grants of every session, after a dialog that says
 * what goes on. It is there while a grant is live, and when the last read of
 * the sessions failed: one may have been given since the read before. Its
 * dialog stays open with what was stopped, though the button behind it has gone.
 */
export function StopAllAi(props: { readonly sessions: Polled<SessionList>; readonly now: number }) {
  const { sessions, now } = props;
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<StoppedAi | null>(null);
  const stop = useAction(
    (api, _input: null) => api.sessions.stopAll(),
    (value) => {
      setResult(value);
      sessions.refresh();
    },
  );
  const wanted =
    sessions.error !== undefined || grantedSessions(sessions.data?.sessions ?? [], now).length > 0;
  const shown = wanted || open;

  const before = useRef(shown);
  useEffect(() => {
    // The button that had the focus, or got it back from the dialog, is gone.
    if (before.current && !shown && document.activeElement === document.body) {
      document.querySelector("main")?.focus();
    }
    before.current = shown;
  }, [shown]);

  if (!shown) return null;
  const again = result === null || result.not_stopped.length > 0;
  return (
    <>
      <Button
        size="sm"
        variant="danger"
        onClick={() => {
          stop.clear();
          setResult(null);
          setOpen(true);
        }}
      >
        {STOP_ALL_AI.action}
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={result === null ? STOP_ALL_AI.title : STOP_ALL_AI.action}
        description={result === null ? <Lines lines={STOP_ALL_AI.description} /> : STOPPED_NEXT}
        actions={
          <>
            {again ? (
              <Button onClick={() => setOpen(false)}>{result === null ? "Cancel" : "Close"}</Button>
            ) : null}
            {/* One button throughout, so that the keyboard's focus stays on it. */}
            <Button
              variant={again ? "danger-solid" : "default"}
              loading={stop.pending}
              onClick={() => {
                if (again) void stop.run(null);
                else setOpen(false);
              }}
            >
              {!again ? "Close" : result === null ? STOP_ALL_AI.action : "Try again"}
            </Button>
          </>
        }
      >
        {stop.error === undefined ? null : (
          <>
            <FailureBanner title="AI was not stopped" error={stop.error} />
            <p className="m-0 text-sm text-fg-muted">{STOP_FAILED}</p>
          </>
        )}
        <Result result={stop.error === undefined ? result : null} />
      </Modal>
    </>
  );
}
