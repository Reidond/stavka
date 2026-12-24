import { SessionParams } from "@stavka/commander-api";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { OwnerGate, RefusedRequest } from "./operator-api";

/** One thing that keeps the models from commanding as the owner granted it. */
export const Trouble = Schema.Struct({
  /**
   * `commander`, `host`, `server`, `crash`, `bridge`, `scripts`, `disk`, `session`, `grant`,
   * `model` or `sergeants`.
   */
  name: Schema.String,
  /** The session it is about; `null` when it is about the server or a service. */
  session: Schema.NullOr(Schema.Struct(SessionParams)),
  message: Schema.String,
  /** How often it has happened, in words, where that is counted: it changes while the rest stays. */
  so_far: Schema.optionalKey(Schema.String),
  /** When it began, where that is known. */
  since_ms: Schema.NullOr(Schema.Finite),
});
export type Trouble = typeof Trouble.Type;

/**
 * Whether the evening goes as the owner granted it. A session is watched while
 * it has a grant that has not expired, unless the owner switched it to the
 * rules, and for 15 minutes more when the grant ran out in a match that still
 * runs; with none, nothing is watched, and only a crash of the server is told,
 * for 15 minutes after its game last sent something, because it ends a grant
 * for one mission. The Worker's schedule makes the same check, and a run that
 * finds a trouble fails, which is what an alert of the platform counts
 * (`apps/stavka/README.md`, "The alarm").
 */
export const Alarm = Schema.Struct({
  checked_at_ms: Schema.Finite,
  watched: Schema.Array(Schema.Struct(SessionParams)),
  troubles: Schema.Array(Trouble),
});
export type Alarm = typeof Alarm.Type;

export const AlarmGroup = HttpApiGroup.make("alarm")
  .add(HttpApiEndpoint.get("get", "/alarm", { success: Alarm }))
  .middleware(OwnerGate)
  .middleware(RefusedRequest)
  .prefix("/api/operator");
