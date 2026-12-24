import type { DecisionEntry, DecisionOrderDetail, LoggedJson } from "@stavka/commander-api";
import type { ReactNode } from "react";

import { clock } from "../format";
import { usePolled } from "../hooks";
import { cn, label } from "../kit/cn";
import { Badge, FailureBanner } from "../kit/feedback";
import {
  answerText,
  noAnswerText,
  orderText,
  stateTone,
  verdictText,
  verdictTone,
} from "../session-view";

const heading = cn("m-0", label);
const code =
  "m-0 max-h-64 overflow-auto overscroll-contain rounded-sm border border-line bg-sunken p-2 font-mono text-xs whitespace-pre-wrap text-fg-muted";

/** A part of the record that is closed until it is asked for. */
function Folded(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <details>
      <summary className={cn("cursor-pointer hover:text-fg", label)}>{props.title}</summary>
      <div className="mt-1">{props.children}</div>
    </details>
  );
}

function Logged(props: { readonly title: string; readonly value: LoggedJson }) {
  return (
    <Folded
      title={`${props.title}${props.value.truncated ? " (cut short: the log holds more)" : ""}`}
    >
      <pre className={code}>{props.value.json}</pre>
    </Folded>
  );
}

function Order(props: { readonly order: DecisionOrderDetail }) {
  const { order } = props;
  const receipt = order.command;
  return (
    <li className="flex flex-col gap-1 rounded-sm border border-line bg-panel px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-medium text-fg">{order.type}</span>
        {order.group_id === null ? null : (
          <span className="font-mono text-fg-muted">{order.group_id}</span>
        )}
        <Badge tone={verdictTone[order.verdict]}>{order.verdict}</Badge>
      </div>
      <p className="m-0 text-sm">
        <span className="text-fg-subtle">Intent: </span>
        {order.intent === "" ? "none stated" : order.intent}
      </p>
      <p className="m-0 text-fg-muted">{verdictText(order)}</p>
      <details>
        <summary className="cursor-pointer text-fg-subtle hover:text-fg">
          Parameters the decider proposed
        </summary>
        <pre className={code}>{order.params.json}</pre>
      </details>
      {receipt === null ? (
        <p className="m-0 text-fg-muted">No command was sent for this order.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-fg-subtle">Command</span>
            <span className="font-mono">{receipt.command_id}</span>
            {receipt.order === undefined ? null : (
              <>
                <Badge tone={stateTone[receipt.order.state]}>{receipt.order.state}</Badge>
                <span>{orderText(receipt.order.command)}</span>
              </>
            )}
          </div>
          <p className="m-0 text-fg-muted">
            {answerText(receipt)}
            {receipt.sent_tick_id === null ? "" : ` · sent on tick ${receipt.sent_tick_id}`} ·
            updated {clock(receipt.updated_at_ms)}
          </p>
        </>
      )}
    </li>
  );
}

/**
 * One decision end to end, read from the Commander's log when the decision is
 * opened: first each order with the planner's verdict, the command it became
 * and its receipt; then, closed until asked for, the facts the decider was
 * given, the model's raw answer and the ids.
 * `fallback` is shown until the record is read, and when it cannot be.
 */
export function DecisionEndToEnd(props: {
  readonly sessionId: string;
  readonly faction: string;
  readonly decision: DecisionEntry;
  readonly fallback: ReactNode;
}) {
  const { decision } = props;
  const record = usePolled(
    `decision/${props.sessionId}/${props.faction}/${decision.id}`,
    (api) =>
      api.sessions.decision({
        params: { session_id: props.sessionId, faction: props.faction, decision_id: decision.id },
      }),
    // Receipts keep arriving after the decision; a pending one is still to be answered.
    5000,
  );
  if (record.data === undefined) {
    return (
      <>
        {props.fallback}
        {record.error === undefined ? (
          <p className="m-0 text-fg-muted" role="status">
            Reading the log record…
          </p>
        ) : (
          <FailureBanner title="The log record could not be read" error={record.error} />
        )}
      </>
    );
  }
  const detail = record.data;
  return (
    <div className="flex flex-col gap-3">
      {detail.note === null ? null : (
        <p className="m-0">
          <span className="text-fg-subtle">Note: </span>
          {detail.note}
        </p>
      )}
      <section className="flex flex-col gap-2">
        <h4 className={heading}>Orders and results</h4>
        {detail.orders.length === 0 ? (
          <p className="m-0 text-fg-muted">This decision issued no orders.</p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {detail.orders.map((order) => (
              <Order key={order.command_id} order={order} />
            ))}
          </ol>
        )}
      </section>
      <Logged title="Facts given" value={detail.input} />
      {detail.raw_output === null ? (
        <Folded title="Raw answer">
          <p className="m-0 text-fg-muted">{noAnswerText(detail.entry)}</p>
        </Folded>
      ) : (
        <Logged title="Raw answer" value={detail.raw_output} />
      )}
      <Folded title="Ids">
        <p className="m-0 font-mono text-fg-muted">
          Inference request {detail.request_id ?? "none"} · mission epoch {detail.mission_epoch}
        </p>
      </Folded>
    </div>
  );
}
