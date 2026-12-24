import { Effect, Redacted, Stream } from "effect";
import { ChildProcess } from "effect/process";

import { failure, loginHint, NETWORK_HINT } from "./failure";
import type { CliSettings } from "./settings";

/** The header Cloudflare Access reads an application token from. */
export const ACCESS_TOKEN_HEADER = "cf-access-token";

/** Three base64url parts: what `cloudflared access token` prints and nothing else. */
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * What `cloudflared` says when its first request to the origin fails. It asks
 * the origin for its Access application before it looks for a token, so this
 * says nothing about the login.
 */
const ORIGIN_UNREACHABLE = "failed to get app info";

/**
 * The owner's Access token for the origin, from `cloudflared access token
 * -app=<origin>`. The CLI acts as the signed-in owner: it never reads a
 * service token, and it keeps the token in memory only, as a `Redacted`
 * value that no log or error prints. Neither stream of `cloudflared` is
 * relayed, so nothing it prints can reach the terminal or a log.
 */
export const accessToken = (settings: CliSettings) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(
      settings.cloudflared,
      ["access", "token", `-app=${settings.origin}`],
      { detached: false, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [printed, said] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
      ],
      { concurrency: 2 },
    );
    const exitCode = Number(yield* handle.exitCode);
    if (exitCode !== 0 && said.includes(ORIGIN_UNREACHABLE)) {
      return yield* failure(
        "failure",
        "SIGN_IN_UNREACHABLE",
        `The sign-in helper (cloudflared) could not reach the deployment at ${settings.origin}, so nothing was sent.`,
        NETWORK_HINT,
      );
    }
    const token = printed.trim();
    if (exitCode !== 0 || !JWT.test(token)) {
      return yield* failure(
        "unauthorized",
        "ACCESS_LOGIN_REQUIRED",
        `cloudflared has no Cloudflare Access token for ${settings.origin}.`,
        loginHint(settings.origin),
      );
    }
    return Redacted.make(token);
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        failure(
          "unauthorized",
          "CLOUDFLARED_MISSING",
          `Could not run ${settings.cloudflared} to get a Cloudflare Access token.`,
          "Install cloudflared and put it on PATH, or set STAVKA_CLOUDFLARED to its path.",
        ),
      ),
    ),
  );
