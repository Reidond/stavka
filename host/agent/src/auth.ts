import { createHash, timingSafeEqual } from "node:crypto";

import { HostAgentAuth } from "@stavka/host-api";
import { Effect, Layer, Redacted } from "effect";

const digest = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();

/**
 * Compare two secrets without leaking where they differ or how long they are:
 * both are hashed to 32 bytes first, then compared in constant time.
 */
export const sameSecret = (presented: string, expected: string): boolean =>
  timingSafeEqual(digest(presented), digest(expected));

/** The server side of the contract's bearer middleware. */
export const authLayer = (bearer: Redacted.Redacted<string>) =>
  Layer.succeed(HostAgentAuth, {
    bearer: (httpEffect, { credential }) =>
      sameSecret(Redacted.value(credential), Redacted.value(bearer))
        ? httpEffect
        : Effect.fail({
            code: "UNAUTHORIZED" as const,
            message: "missing or wrong machine bearer",
          }),
  });
