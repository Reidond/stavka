import type { ReceiptEntry, UnmatchedReceipt } from "@stavka/commander-api";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Empty } from "@cloudflare/kumo/components/empty";
import { cn } from "@cloudflare/kumo/utils";

import { clock } from "../format";
import {
  answerText,
  answerTone,
  orderText,
  stateTone,
  statusTone,
  UNMATCHED_EXPLANATION,
  UNMATCHED_TITLE,
  unmatchedText,
} from "../session-view";

const heading = "m-0 text-xs font-semibold text-kumo-subtle";

function CommandRow(props: {
  readonly receipt: ReceiptEntry;
  readonly onOpenDecision: (decisionId: string) => void;
}) {
  const { receipt } = props;
  const order = receipt.order;
  const decisionId = receipt.decision_id;
  return (
    <li className="flex flex-col gap-1 border-b border-kumo-hairline px-4 py-2 text-xs last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {order === undefined ? (
          <Badge variant={statusTone[receipt.status]}>{receipt.status}</Badge>
        ) : (
          <Badge variant={stateTone[order.state]}>{order.state}</Badge>
        )}
        <span className="text-sm font-medium">
          {order === undefined ? receipt.type : orderText(order.command)}
        </span>
        <span className="ml-auto text-kumo-subtle">
          {receipt.sent_tick_id === null ? "not sent yet" : `tick ${receipt.sent_tick_id}`} ·{" "}
          {clock(receipt.updated_at_ms)}
        </span>
      </div>
      {order === undefined ? null : (
        <p className="m-0 text-sm">
          <span className="text-kumo-subtle">Intent: </span>
          {order.intent === "" ? "none stated" : order.intent}
        </p>
      )}
      <p className="m-0 text-kumo-subtle">{answerText(receipt)}</p>
      <p className="m-0 font-mono text-kumo-subtle">
        {receipt.command_id} · {receipt.type}
        {decisionId === null ? null : (
          <>
            {" · "}
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent p-0 font-mono text-xs text-kumo-link underline-offset-2 hover:underline"
              onClick={() => props.onOpenDecision(decisionId)}
            >
              decision {decisionId}
            </button>
          </>
        )}
      </p>
    </li>
  );
}

function UnmatchedRow(props: { readonly receipt: UnmatchedReceipt; readonly epoch: number }) {
  const { receipt } = props;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-kumo-hairline px-4 py-2 text-xs last:border-b-0">
      <Badge variant={answerTone[receipt.status]}>{receipt.status}</Badge>
      <span className="font-mono text-sm">{receipt.command_id}</span>
      <span className="text-kumo-subtle">{unmatchedText(receipt)}</span>
      <span className="ml-auto text-kumo-subtle">
        {receipt.mission_epoch === props.epoch ? "" : `epoch ${receipt.mission_epoch} · `}
        tick {receipt.tick_id} · {clock(receipt.received_at_ms)}
      </span>
    </li>
  );
}

/**
 * The Commands tab of the war room: every command this Commander queued, with
 * what it ordered, why, where it stands and what the addon answered; and,
 * apart from them, the receipts the addon sent for commands it did not send.
 * Each list scrolls on its own, so neither pushes the other out of view.
 */
export function SessionCommands(props: {
  readonly receipts: ReadonlyArray<ReceiptEntry>;
  /** `undefined` when the Commander is too old to report them. */
  readonly unmatched: ReadonlyArray<UnmatchedReceipt> | undefined;
  readonly epoch: number;
  readonly onOpenDecision: (decisionId: string) => void;
}) {
  const { receipts, unmatched } = props;
  const some = unmatched !== undefined && unmatched.length > 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <section aria-label="Commands sent" className="flex min-h-0 flex-3 flex-col">
        {receipts.length === 0 ? (
          <Empty
            title="No commands sent"
            description="A command appears here when it is queued for the game, with its order and intent, and updates as the addon answers it."
          />
        ) : (
          <ol className="m-0 min-h-0 flex-1 list-none overflow-auto overscroll-contain p-0">
            {receipts.map((receipt) => (
              <CommandRow
                key={receipt.command_id}
                receipt={receipt}
                onOpenDecision={props.onOpenDecision}
              />
            ))}
          </ol>
        )}
      </section>
      <section
        aria-label={UNMATCHED_TITLE}
        className={cn(
          "flex min-h-0 flex-col border-t border-kumo-hairline bg-kumo-elevated",
          some ? "flex-2" : "shrink-0",
        )}
      >
        <header className="flex shrink-0 flex-col gap-1 px-4 py-2">
          <h3 className={heading}>
            {UNMATCHED_TITLE}
            {some ? ` (${unmatched.length})` : ""}
          </h3>
          <p className="m-0 text-xs text-kumo-subtle">
            {unmatched === undefined
              ? "This Commander version does not report them."
              : some
                ? UNMATCHED_EXPLANATION
                : "None. Every receipt so far answers a command this Commander sent."}
          </p>
        </header>
        {some ? (
          <ol className="m-0 min-h-0 flex-1 list-none overflow-auto overscroll-contain border-t border-kumo-hairline bg-kumo-base p-0">
            {unmatched.map((receipt) => (
              <UnmatchedRow
                key={`${receipt.mission_epoch}/${receipt.command_id}/${receipt.status}`}
                receipt={receipt}
                epoch={props.epoch}
              />
            ))}
          </ol>
        ) : null}
      </section>
    </div>
  );
}
