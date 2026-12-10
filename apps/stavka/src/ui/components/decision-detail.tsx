import type { DecisionEntry, DecisionOrderDetail, LoggedJson } from "@stavka/commander-api";
import { Badge } from "@cloudflare/kumo/components/badge";
import type { ReactNode } from "react";

import { clock } from "../format";
import { usePolled } from "../hooks";
import {
  answerText,
  noAnswerText,
  orderText,
  stateTone,
  verdictText,
  verdictTone,
} from "../session-view";
import { FailureBanner } from "./page-state";

const heading = "m-0 text-xs font-semibold text-kumo-subtle";
const code =
  "m-0 max-h-64 overflow-auto overscroll-contain rounded-md border border-kumo-hairline bg-kumo-base p-2 font-mono text-xs whitespace-pre-wrap";

function Logged(props: { readonly title: string; readonly value: LoggedJson }) {
  return (
    <section className="flex flex-col gap-1">
      <h4 className={heading}>
        {props.title}
        {props.value.truncated ? " (cut short: the log holds more)" : ""}
      </h4>
      <pre className={code}>{props.value.json}</pre>
    </section>
  );
}

function Order(props: { readonly order: DecisionOrderDetail }) {
  const { order } = props;
  const receipt = order.command;
  return (
    <li className="flex flex-col gap-1 rounded-md border border-kumo-hairline bg-kumo-base px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{order.type}</span>
        {order.group_id === null ? null : (
          <span className="text-kumo-subtle">{order.group_id}</span>
        )}
        <Badge variant={verdictTone[order.verdict]}>{order.verdict}</Badge>
      </div>
      <p className="m-0 text-sm">
        <span className="text-kumo-subtle">Intent: </span>
        {order.intent === "" ? "none stated" : order.intent}
      </p>
      <p className="m-0 text-kumo-subtle">{verdictText(order)}</p>
      <details>
        <summary className="cursor-pointer text-kumo-subtle">
          Parameters the decider proposed
        </summary>
        <pre className={code}>{order.params.json}</pre>
      </details>
      {receipt === null ? (
        <p className="m-0 text-kumo-subtle">No command was sent for this order.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-kumo-subtle">Command</span>
            <span className="font-mono">{receipt.command_id}</span>
            {receipt.order === undefined ? null : (
              <>
                <Badge variant={stateTone[receipt.order.state]}>{receipt.order.state}</Badge>
                <span>{orderText(receipt.order.command)}</span>
              </>
            )}
          </div>
          <p className="m-0 text-kumo-subtle">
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
 * opened: the facts the decider was given, the model's raw answer, and each
 * order with the planner's verdict, the command it became and its receipt.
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
          <p className="m-0 text-kumo-subtle" role="status">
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
          <span className="text-kumo-subtle">Note: </span>
          {detail.note}
        </p>
      )}
      <p className="m-0 text-kumo-subtle">
        Inference request {detail.request_id ?? "none"} · mission epoch {detail.mission_epoch}
      </p>
      <Logged title="Facts given" value={detail.input} />
      {detail.raw_output === null ? (
        <section className="flex flex-col gap-1">
          <h4 className={heading}>Raw answer</h4>
          <p className="m-0 text-kumo-subtle">{noAnswerText(detail.entry)}</p>
        </section>
      ) : (
        <Logged title="Raw answer" value={detail.raw_output} />
      )}
      <section className="flex flex-col gap-2">
        <h4 className={heading}>Orders, the planner's verdict, and what became of them</h4>
        {detail.orders.length === 0 ? (
          <p className="m-0 text-kumo-subtle">This decision issued no orders.</p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {detail.orders.map((order) => (
              <Order key={order.command_id} order={order} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
