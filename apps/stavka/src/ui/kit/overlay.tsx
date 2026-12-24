import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { type ReactNode, useState } from "react";

import { Button } from "./button";

/**
 * A modal dialog: a title, what will happen, optional fields, and the actions
 * with the main one last. Escape and a press outside close it.
 */
export function Modal(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: ReactNode;
  readonly children?: ReactNode;
  readonly actions: ReactNode;
}) {
  return (
    <Dialog open={props.open} onOpenChange={(next) => props.onOpenChange(next)}>
      <DialogBackdrop className="fixed inset-0 bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none" />
      <DialogContent className="fixed inset-0 m-auto flex h-fit max-h-[85dvh] w-110 max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-auto rounded-lg border border-line-strong bg-raised p-4 text-base text-fg shadow-overlay transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none">
        <DialogTitle className="m-0 text-lg font-semibold">{props.title}</DialogTitle>
        <DialogDescription className="m-0 text-sm text-fg-muted">
          {props.description}
        </DialogDescription>
        {props.children}
        <div className="flex flex-wrap justify-end gap-2 pt-1">{props.actions}</div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A button for an action that interrupts something: it opens a dialog that
 * says what will happen, and runs the action only after the second click.
 */
export function ConfirmAction(props: {
  readonly label: string;
  /** The button's accessible name where several have the same label: the label, and which one it is. */
  readonly name?: string;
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
        variant="danger"
        aria-label={props.name}
        disabled={props.disabled === true || props.pending}
        loading={props.pending}
        onClick={() => setOpen(true)}
      >
        {props.label}
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={props.title}
        description={props.description}
        actions={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="danger-solid"
              onClick={() => {
                setOpen(false);
                props.onConfirm();
              }}
            >
              {props.confirmLabel}
            </Button>
          </>
        }
      />
    </>
  );
}
