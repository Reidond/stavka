import type { ReceiptEntry, SessionDetail, UnmatchedReceipt } from "@stavka/commander-api";
import { Effect } from "effect";

import { clock } from "../format";
import { useCaughtUp, useLatest, usePolled } from "../hooks";
import { cn } from "../kit/cn";
import { Badge, Empty, LoadingPane } from "../kit/feedback";
import { SectionLabel } from "../kit/layout";
import { RowButton, Rows } from "../kit/rows";
import {
  answerText,
  answerTone,
  commandsCutText,
  earlierEpoch,
  orderText,
  stateTone,
  statusTone,
  UNMATCHED_EXPLANATION,
  UNMATCHED_TITLE,
  unmatchedText,
} from "../session-view";
import { Pager, pageText } from "./pager";
import { ReadFailure } from "./read-failure";

function CommandRow(props: {
  readonly receipt: ReceiptEntry;
  readonly epoch: number;
  readonly onOpenDecision: (decisionId: string) => void;
}) {
  const { receipt } = props;
  const order = receipt.order;
  const decisionId = receipt.decision_id;
  const earlier = earlierEpoch(receipt.command_id, props.epoch);
  return (
    <li className="flex flex-col gap-1 border-b border-line px-3 py-2 text-xs last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {order === undefined ? (
          <Badge tone={statusTone[receipt.status]}>{receipt.status}</Badge>
        ) : (
          <Badge tone={stateTone[order.state]}>{order.state}</Badge>
        )}
        <span className="text-sm font-medium text-fg">
          {order === undefined ? receipt.type : orderText(order.command)}
        </span>
        <span className="ml-auto font-mono text-fg-subtle">
          {earlier === null ? "" : `epoch ${earlier} · `}
          {receipt.sent_tick_id === null ? "not sent yet" : `tick ${receipt.sent_tick_id}`} ·{" "}
          {clock(receipt.updated_at_ms)}
        </span>
      </div>
      {order === undefined ? null : (
        <p className="m-0 text-sm">
          <span className="text-fg-subtle">Intent: </span>
          {order.intent === "" ? "none stated" : order.intent}
        </p>
      )}
      <p className="m-0 text-fg-muted">{answerText(receipt)}</p>
      <p className="m-0 font-mono text-fg-subtle">
        {receipt.command_id} · {receipt.type}
        {decisionId === null ? null : (
          <>
            {" · "}
            <RowButton
              className="cursor-pointer border-0 bg-transparent p-0 font-mono text-xs text-info underline-offset-2 hover:underline"
              onClick={() => props.onOpenDecision(decisionId)}
            >
              decision {decisionId}
            </RowButton>
          </>
        )}
      </p>
    </li>
  );
}

function UnmatchedRow(props: { readonly receipt: UnmatchedReceipt; readonly epoch: number }) {
  const { receipt } = props;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2 text-xs last:border-b-0">
      <Badge tone={answerTone[receipt.status]}>{receipt.status}</Badge>
      <span className="font-mono text-sm text-fg">{receipt.command_id}</span>
      <span className="text-fg-muted">{unmatchedText(receipt)}</span>
      <span className="ml-auto font-mono text-fg-subtle">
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
 * Behind the session's own list is the whole log, a page at a time. The game
 * may still answer a command on such a page: its row then changes in place.
 */
export function SessionCommands(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly detail: SessionDetail;
  /** The pages gone back from the newest, each by the `before` it was read with. */
  readonly trail: ReadonlyArray<string>;
  readonly onTrail: (trail: ReadonlyArray<string>) => void;
  readonly onOpenDecision: (decisionId: string) => void;
}) {
  const { detail, trail, onTrail } = props;
  const epoch = detail.summary.mission_epoch;
  /** `undefined` when the Commander is too old to report them. */
  const unmatched = detail.unmatched_receipts;
  const some = unmatched !== undefined && unmatched.length > 0;
  const before = trail.at(-1);
  const page = usePolled(`commands/${props.sessionId}/${props.faction}/${before ?? ""}`, (api) =>
    before === undefined
      ? Effect.succeed(null)
      : api.sessions.commands({
          params: { session_id: props.sessionId, faction: props.faction },
          query: { before },
        }),
  );
  const paged = useLatest(page.data?.receipts, detail.receipts, (entry) => entry.command_id);
  useCaughtUp(detail.receipts, page.refresh);
  const receipts = before === undefined ? detail.receipts : paged;
  const older = before === undefined ? (detail.older?.receipts ?? null) : (page.data?.next ?? null);
  const cut = commandsCutText(detail);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <section aria-label="Commands sent" className="flex min-h-0 flex-3 flex-col">
        {receipts === undefined ? (
          page.error === undefined ? (
            <LoadingPane />
          ) : (
            <div className="min-h-0 flex-1 p-3">
              <ReadFailure title="These commands could not be read" read={page} />
            </div>
          )
        ) : receipts.length === 0 ? (
          <Empty
            title="No commands sent"
            description="A command appears here when it is queued for the game, with its order and intent, and updates as the addon answers it."
          />
        ) : (
          // A new page starts at its top.
          <Rows
            key={before ?? "newest"}
            label="The decision of each command"
            className="min-h-0 flex-1 overflow-auto overscroll-contain"
          >
            <ol className="m-0 list-none p-0">
              {receipts.map((receipt) => (
                <CommandRow
                  key={receipt.command_id}
                  receipt={receipt}
                  epoch={epoch}
                  onOpenDecision={props.onOpenDecision}
                />
              ))}
            </ol>
          </Rows>
        )}
        {before === undefined && cut === null ? null : (
          <Pager
            of="commands"
            text={
              before === undefined
                ? (cut ?? "")
                : page.data === undefined || page.data === null
                  ? "Reading older commands."
                  : // Where the page is in the log, whatever changed on it since.
                    pageText(
                      "command",
                      page.data.receipts.map((entry) => entry.updated_at_ms),
                      older,
                    )
            }
            onNewest={before === undefined ? null : () => onTrail([])}
            onNewer={before === undefined ? null : () => onTrail(trail.slice(0, -1))}
            onOlder={older === null ? null : () => onTrail([...trail, older])}
          />
        )}
      </section>
      <section
        aria-label={UNMATCHED_TITLE}
        className={cn(
          "flex min-h-0 flex-col border-t border-line bg-raised",
          some ? "flex-2" : "shrink-0",
        )}
      >
        <header className="flex shrink-0 flex-col gap-1 px-3 py-2">
          <SectionLabel>
            {UNMATCHED_TITLE}
            {some ? ` (${unmatched.length})` : ""}
          </SectionLabel>
          <p className="m-0 text-xs text-fg-muted">
            {unmatched === undefined
              ? "This Commander version does not report them."
              : some
                ? UNMATCHED_EXPLANATION
                : "None. Every receipt so far answers a command this Commander sent."}
          </p>
        </header>
        {some ? (
          <ol className="m-0 min-h-0 flex-1 list-none overflow-auto overscroll-contain border-t border-line bg-panel p-0">
            {unmatched.map((receipt) => (
              <UnmatchedRow
                key={`${receipt.mission_epoch}/${receipt.command_id}/${receipt.status}`}
                receipt={receipt}
                epoch={epoch}
              />
            ))}
          </ol>
        ) : null}
      </section>
    </div>
  );
}
