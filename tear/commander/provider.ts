// A model provider whose answers a test writes itself: which tier a call is
// for, and the body Cloudflare would send back (`support/ai-script.mjs`).
// `llm.ts` has the fixed answers the grant models share.
import { reply } from "@anomaly/tear/mbt";

import type { Call } from "../support/host.ts";
import { sequence } from "../support/wire.ts";
import type { OpenCall } from "./llm.ts";

/** `repair`: the one retry of an answer the inference service could not read. */
export type Tier = "general" | "repair" | "heavy" | "sergeant";

export const tierOf = (call: OpenCall): Tier => {
  const model = String(call.headers["cf-consn-model-id"] ?? "");
  if (model.startsWith("typesafe/jev")) return "sergeant";
  const inputs = (call.body as { inputs?: { messages?: { role?: string }[] } } | null)?.inputs;
  if ((inputs?.messages ?? []).some((message) => message.role === "assistant")) return "repair";
  return model.includes("opus") ? "heavy" : "general";
};

/** Every call that arrived, by its number. */
export type Arrived = Record<string, Tier>;

export const arrive = (seen: Arrived, open: ReadonlyArray<OpenCall>): void => {
  for (const call of open) seen[String(sequence(call.id))] ??= tierOf(call);
};

/** The calls seen before this step and those open now. */
export const arrived = (w: {
  readonly state: { readonly seen: Readonly<Arrived> };
  readonly calls: ReadonlyArray<OpenCall>;
}): Arrived => {
  const all = { ...w.state.seen };
  arrive(all, w.calls);
  return all;
};

/** The calls numbered after `since`. */
export const after = (seen: Arrived, since: number): Tier[] =>
  Object.entries(seen)
    .filter(([number]) => Number(number) > since)
    .map(([, tier]) => tier);

export const newest = (seen: Arrived): number => Math.max(0, ...Object.keys(seen).map(Number));

export interface Order {
  readonly action: string;
  readonly group_id?: string;
  readonly objective_id?: string;
  readonly position?: readonly [number, number];
}

export interface Standing {
  readonly group_id: string;
  readonly allowed: ReadonlyArray<string>;
  readonly anchor_objective_id?: string;
  readonly leash_m?: number;
}

const text = (value: unknown) =>
  reply.json(200, {
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 10 },
  });

/** A decision of the general. */
export const decision = (orders: ReadonlyArray<Order>, standing: ReadonlyArray<Standing> = []) =>
  text({
    intent: "Take the airport.",
    orders: orders.map((order) => ({
      ...order,
      intent: `${order.action} ${order.group_id ?? ""}`,
    })),
    standing_orders: standing,
  });

/** A decision for the native seat: one of the game's options, or none. */
export const seatDecision = (intent: string, optionId: string | null) =>
  text({ intent, ...(optionId === null ? {} : { option_id: optionId }) });

/** An answer that is not the JSON the general was asked for. */
export const prose = () => text("Certainly! Here is my plan: attack.");

export const debrief = (markdown = "# Debrief\n\nThe airport was attacked.") => text({ markdown });

/** The key is refused, or the provider is down. */
export const refusal = () =>
  reply.json(401, { success: false, errors: [{ code: 2009, message: "Unauthorized" }] });
export const outage = () =>
  reply.json(500, { success: false, errors: [{ code: 7000, message: "Internal error" }] });

interface Question {
  readonly type: "choice" | "noul" | "score";
}

interface Asked {
  readonly questions?: Readonly<Record<string, Question>>;
  readonly state?: { readonly groups?: Readonly<Record<string, { readonly group_id?: string }>> };
}

export const askedOf = (call: OpenCall): Asked =>
  (call.body as { inputs?: Asked } | null)?.inputs ?? {};

/** Every sergeant asked about chooses `action`; nothing else is urgent. */
export const chosen = (call: OpenCall, action: string, confidence: number) =>
  reply.json(200, {
    model: "jev-1.13.0",
    answers: Object.fromEntries(
      Object.entries(askedOf(call).questions ?? {}).map(([name, question]) => [
        name,
        question.type === "noul"
          ? { type: "noul", noul: 0.1 }
          : question.type === "choice"
            ? {
                type: "choice",
                choice: action,
                confidence,
                probabilities: { [action]: confidence },
              }
            : { type: "score", score: 0, confidence: 0.9, probabilities: {} },
      ]),
    ),
    usage: { input_tokens: 1, output_tokens: 0 },
  });

export const grant = (epoch: number, budget: number, expiresInMs = 600_000): Call => ({
  as: "operator",
  method: "PUT",
  path: "{session}/grant",
  body: { mission_epoch: epoch, request_budget: budget, expires_in_ms: expiresInMs },
});

export const isGrantCall = (call: Call): boolean =>
  call.as === "operator" && call.method === "PUT" && call.path.endsWith("/grant");
