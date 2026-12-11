// The owner's actions on a session, as requests anyone can try. Shared by the
// models of who may command the Commander.
import type { Call } from "../support/host.ts";
import type { Bearer, Identity } from "../support/stack.ts";

export type OwnerAction =
  | "grant"
  | "revoke"
  | "mode"
  | "end"
  | "read"
  | "debrief"
  | "rewrite"
  | "tiers";

export const ACTIONS: ReadonlyArray<OwnerAction> = [
  "grant",
  "revoke",
  "mode",
  "end",
  "read",
  "debrief",
  "rewrite",
  "tiers",
];

export const BEARERS: ReadonlyArray<Bearer> = ["game", "none", "wrong"];

const request = (action: OwnerAction): Omit<Extract<Call, { as: "operator" }>, "as"> => {
  switch (action) {
    case "grant":
      return {
        method: "PUT",
        path: "{session}/grant",
        body: { mission_epoch: 1, request_budget: 3, expires_in_ms: 600_000 },
      };
    case "revoke":
      return { method: "DELETE", path: "{session}/grant" };
    case "mode":
      return { method: "PUT", path: "{session}/mode", body: { mode: "llm" } };
    case "end":
      return { method: "POST", path: "{session}/end", body: { mission_epoch: 1 } };
    case "read":
      return { method: "GET", path: "{session}" };
    case "debrief":
      return { method: "GET", path: "{session}/debrief" };
    case "rewrite":
      return { method: "POST", path: "{session}/debrief/rewrite" };
    case "tiers":
      return { method: "GET", path: "/models/tiers" };
  }
};

/** `action` on the trial's session in epoch 1, as `identity` with `bearer`. */
export const attempt = (action: OwnerAction, identity: Identity, bearer: Bearer): Call => ({
  as: "operator",
  ...request(action),
  identity,
  bearer,
});

export const refused = (answer: { readonly status: number }): boolean =>
  answer.status === 401 || answer.status === 403;
