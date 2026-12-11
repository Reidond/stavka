// What the two mission-end models share: the owner's "End mission" and the
// newest decision the war room shows for an epoch.
import type { Call } from "../support/host.ts";
import { type Detail, sequence } from "../support/wire.ts";

export const end = (epoch: number): Call => ({
  as: "operator",
  method: "POST",
  path: "{session}/end",
  body: { mission_epoch: epoch },
});

export const isEnd = (call: Call): call is Extract<Call, { as: "operator" }> =>
  call.as === "operator" && call.path.endsWith("/end");

/** The number of the newest decision `d{epoch}-{n}` shown, or 0. */
export const lastDecision = (detail: Detail, epoch: number): number =>
  Math.max(
    0,
    ...detail.decisions
      .filter((decision) => decision.id.startsWith(`d${epoch}-`))
      .map((decision) => sequence(decision.id)),
  );
