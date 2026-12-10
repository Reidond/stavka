import { Button } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { type ReactNode, useState } from "react";

/**
 * A button for an action that interrupts something: it opens a dialog that
 * says what will happen, and runs the action only after the second click.
 */
export function ConfirmAction(props: {
  readonly label: string;
  readonly title: string;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly disabled?: boolean;
  readonly pending: boolean;
  readonly onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="secondary-destructive"
        disabled={props.disabled === true || props.pending}
        loading={props.pending}
        onClick={() => setOpen(true)}
      >
        {props.label}
      </Button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog className="flex flex-col gap-4 p-6">
          <Dialog.Title className="m-0 text-lg font-semibold">{props.title}</Dialog.Title>
          <Dialog.Description className="m-0 text-sm text-kumo-subtle">
            {props.description}
          </Dialog.Description>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                props.onConfirm();
              }}
            >
              {props.confirmLabel}
            </Button>
          </div>
        </Dialog>
      </Dialog.Root>
    </>
  );
}
