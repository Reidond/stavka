import type { SessionSummary } from "@stavka/commander-api";
import { useState } from "react";

import { useAction } from "../hooks";
import { Button } from "../kit/button";
import { FailureBanner } from "../kit/feedback";
import { Modal } from "../kit/overlay";
import { navigate } from "../router";
import { FORGET_CONNECTED, forgetDialog } from "../session-view";

/**
 * Removes a session whose game is not connected, after a dialog that says what
 * goes with it; while the game is connected the dialog says why not. The page
 * of a forgotten session shows nothing, so the owner is taken to the list.
 */
export function ForgetSession(props: { readonly summary: SessionSummary }) {
  const { summary } = props;
  const [open, setOpen] = useState(false);
  // As the dialog was opened: it does not turn into the other one under the owner's hand.
  const [connected, setConnected] = useState(false);
  const dialog = connected ? FORGET_CONNECTED : forgetDialog(summary.session_id, summary.faction);
  const forget = useAction(
    (api, _input: null) =>
      api.sessions.forget({
        params: { session_id: summary.session_id, faction: summary.faction },
      }),
    () => {
      setOpen(false);
      navigate("/");
    },
  );
  return (
    <>
      <Button
        size="sm"
        variant="danger"
        disabled={forget.pending}
        onClick={() => {
          forget.clear();
          setConnected(summary.connected);
          setOpen(true);
        }}
      >
        Forget session
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={dialog.title}
        description={dialog.description}
        actions={
          <>
            <Button onClick={() => setOpen(false)}>
              {dialog.action === null ? "Close" : "Cancel"}
            </Button>
            {dialog.action === null ? null : (
              <Button
                variant="danger-solid"
                loading={forget.pending}
                disabled={forget.pending}
                onClick={() => void forget.run(null)}
              >
                {dialog.action}
              </Button>
            )}
          </>
        }
      >
        {forget.error === undefined ? null : (
          <FailureBanner title="The session was not forgotten" error={forget.error} />
        )}
      </Modal>
    </>
  );
}
