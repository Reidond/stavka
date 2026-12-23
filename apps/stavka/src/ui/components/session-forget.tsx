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
 * goes with it. The page of a forgotten session shows nothing, so the owner is
 * taken to the list.
 */
export function ForgetSession(props: { readonly summary: SessionSummary }) {
  const { summary } = props;
  const [open, setOpen] = useState(false);
  const dialog = forgetDialog(summary.session_id, summary.faction);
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
        disabled={summary.connected || forget.pending}
        // The keyboard reaches it all the same: its title says why it is off.
        focusableWhenDisabled={summary.connected}
        title={summary.connected ? FORGET_CONNECTED : undefined}
        onClick={() => {
          forget.clear();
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
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="danger-solid"
              loading={forget.pending}
              disabled={forget.pending}
              onClick={() => void forget.run(null)}
            >
              {dialog.action}
            </Button>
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
