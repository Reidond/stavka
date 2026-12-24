import { unreachableAdvice } from "@stavka/app/view/host";
import { DEPLOYMENT_DOWN, OUTAGE_NEXT, outageText } from "@stavka/app/view/outage";
import { operatorErrorStatus } from "@stavka/operator-api";
import { Data, Runtime, Schema } from "effect";
import { HttpClientError, type HttpClientRequest } from "effect/http";

/**
 * How a command ended when it did not succeed.
 *
 * - `failure`: the origin, a service behind it or the game host did not do it.
 * - `usage`: the command line was wrong; nothing was sent.
 * - `unauthorized`: no Access token, an expired one, or not the owner.
 * - `not_found`: the session, decision, run or build does not exist.
 * - `refused`: the contract said no (a conflict, a rejected probe, a bad
 *   request), or a destructive action was not confirmed.
 */
export type FailureKind = "failure" | "usage" | "unauthorized" | "not_found" | "refused";

/** The process exit code of each kind. `0` is success. */
export const EXIT_CODES = {
  failure: 1,
  usage: 2,
  unauthorized: 3,
  not_found: 4,
  refused: 5,
} as const satisfies Record<FailureKind, number>;

export class CliFailure extends Data.TaggedError("CliFailure")<{
  readonly kind: FailureKind;
  /** The contract's error code, or one of the CLI's own. */
  readonly code: string;
  readonly message: string;
  /** What to do about it, when the CLI knows. */
  readonly hint?: string;
  /** More of the answer, for `--json`: the probes of a rejected save. */
  readonly detail?: unknown;
}> {
  override readonly [Runtime.errorExitCode]: number = EXIT_CODES[this.kind];
  // `main` prints it, in words or as JSON; the runtime must not print it again.
  override readonly [Runtime.errorReported] = false;
}

export const failure = (
  kind: FailureKind,
  code: string,
  message: string,
  hint?: string,
): CliFailure =>
  new CliFailure(hint === undefined ? { kind, code, message } : { kind, code, message, hint });

const kindOfStatus = (status: number): FailureKind => {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 400 || status === 409) return "refused";
  return "failure";
};

const Envelope = Schema.Struct({
  error: Schema.Struct({ code: Schema.String, message: Schema.String }),
});
const isEnvelope = Schema.is(Envelope);

export const loginHint = (origin: string): string =>
  `Sign in once with: cloudflared access login ${origin}`;

export const NETWORK_HINT = "Check the network and the origin (STAVKA_ORIGIN).";

/** What to do next about a declared error, by its code. */
const NEXT_STEP: Readonly<Record<string, string>> = {
  SESSION_NOT_FOUND: "Session ids and factions are exact. List them with: stavka sessions list",
  DECISION_NOT_FOUND: "List the decision ids with: stavka session decisions <session> <faction>",
  MATCH_NOT_FOUND: "List the matches with: stavka session matches <session> <faction>",
  BUILD_NOT_FOUND: "List the build ids with: stavka host builds",
  RUN_NOT_FOUND: "List the run ids with: stavka host checks",
  GRANT_REQUIRED: "Grant AI first: stavka session grant <session> <faction>",
  MAPPING_CHANGED: "Run the command again: it starts from the mapping as it is saved now.",
  ...unreachableAdvice,
};

/** The command that shows whether a write was done, by the path it was sent to; the first that fits. */
const SHOWN_BY: ReadonlyArray<readonly [path: RegExp, command: string]> = [
  [/\/debrief\/rewrite$/, "stavka session match <session> <faction> <epoch>"],
  [/\/(grant|mode|end)$/, "stavka session show <session> <faction>"],
  [/\/sessions\//, "stavka sessions list"],
  [/\/host\/server\/addon/, "stavka host install-status"],
  [/\/host\/checks$/, "stavka host checks"],
  [/\/host\//, "stavka host status"],
  [/\/models\//, "stavka models tiers"],
];

/** What to do about a request that got no answer. Anything but a read may have been carried out all the same. */
const unansweredHint = ({ method, url }: HttpClientRequest.HttpClientRequest): string => {
  if (method === "GET") return NETWORK_HINT;
  const command = SHOWN_BY.find(([path]) => path.test(url))?.[1];
  return `What you asked may still have been done: look before you repeat it${command === undefined ? "" : `, with \`${command}\``}. ${NETWORK_HINT}`;
};

/**
 * Whether the same read may succeed a moment later: the network, Cloudflare or
 * a service behind the app did not answer it. A reply outside the contract
 * stays wrong however often it is read.
 */
export const isTransient = (error: CliFailure): boolean =>
  error.kind === "failure" && error.code !== "BAD_REPLY";

/**
 * One failed operator API call as a `CliFailure`. A declared error keeps its
 * code and message, and its kind follows the HTTP status the contract gives
 * that error. Anything else is the network, Cloudflare or its Access answering
 * instead of the app, or a reply outside the contract.
 */
export const fromCallError =
  (origin: string) =>
  (error: unknown): CliFailure => {
    if (error instanceof CliFailure) return error;
    if (isEnvelope(error)) {
      const { code, message } = error.error;
      const kind = kindOfStatus(operatorErrorStatus(error) ?? 500);
      const hint =
        kind === "unauthorized" && code === "ACCESS_REQUIRED" ? loginHint(origin) : NEXT_STEP[code];
      return new CliFailure({
        kind,
        code,
        message,
        ...(hint === undefined ? {} : { hint }),
        ...("probes" in error.error ? { detail: { probes: error.error.probes } } : {}),
      });
    }
    if (HttpClientError.isHttpClientError(error)) {
      const status = error.response?.status;
      if (status === undefined) {
        return failure(
          "failure",
          "REQUEST_FAILED",
          `The request to ${origin} did not complete.`,
          unansweredHint(error.request),
        );
      }
      // Access answers before the app does: a redirect to its login page, or
      // its own 401/403, for a token it does not accept.
      if ((status >= 300 && status < 400) || status === 401 || status === 403) {
        return failure(
          "unauthorized",
          "ACCESS_REQUIRED",
          `Cloudflare Access did not accept the token for ${origin} (HTTP ${status}).`,
          loginHint(origin),
        );
      }
      const outage = outageText(status);
      if (outage !== null) {
        const next =
          error.request.method === "GET"
            ? "Try again in a minute."
            : "What you asked may still have been done: look before you repeat it.";
        return failure("failure", DEPLOYMENT_DOWN, outage, `${next} ${OUTAGE_NEXT}`);
      }
      return failure(
        kindOfStatus(status),
        "UNEXPECTED_STATUS",
        `${origin} answered HTTP ${status}, which the operator API does not declare for this call.`,
      );
    }
    if (Schema.isSchemaError(error)) {
      return failure(
        "failure",
        "BAD_REPLY",
        `${origin} answered outside the operator API's contract.`,
        "This CLI and the deployment may be built from different commits: compare `stavka revision` with this checkout.",
      );
    }
    return failure("failure", "REQUEST_FAILED", `The request to ${origin} did not complete.`);
  };
