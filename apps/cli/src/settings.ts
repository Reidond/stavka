import { Config, Effect } from "effect";

import { type CliFailure, failure } from "./failure";

/** The one public origin of the deployment. */
export const DEFAULT_ORIGIN = "https://stavka.sands.red";

export const ORIGIN_VARIABLE = "STAVKA_ORIGIN";
export const CLOUDFLARED_VARIABLE = "STAVKA_CLOUDFLARED";

export interface CliSettings {
  /** Scheme, host and port only: what Access issues the app token for. */
  readonly origin: string;
  /** The `cloudflared` executable that hands out the owner's Access token. */
  readonly cloudflared: string;
}

const config = Config.all({
  origin: Config.String(ORIGIN_VARIABLE).pipe(Config.withDefault(DEFAULT_ORIGIN)),
  cloudflared: Config.String(CLOUDFLARED_VARIABLE).pipe(Config.withDefault("cloudflared")),
});

/** The hosts of this computer itself, where a request leaves it on no network. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `https` only, except to this computer: every request carries the owner's Access token. */
const parseOrigin = (text: string): string | undefined => {
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname))
    ? url.origin
    : undefined;
};

/** Read from the environment once per run. */
export const readSettings: Effect.Effect<CliSettings, CliFailure> = Effect.gen(function* () {
  const { origin: stated, cloudflared } = yield* config.pipe(
    Effect.mapError(() =>
      failure(
        "usage",
        "BAD_SETTINGS",
        `${ORIGIN_VARIABLE} or ${CLOUDFLARED_VARIABLE} is not text.`,
      ),
    ),
  );
  const origin = parseOrigin(stated.trim());
  if (origin === undefined) {
    return yield* failure(
      "usage",
      "BAD_SETTINGS",
      `${ORIGIN_VARIABLE} is not an https:// origin: ${stated}`,
      `http:// is for this computer only (localhost): it would send your sign-in unencrypted. Unset it to use ${DEFAULT_ORIGIN}.`,
    );
  }
  return { origin, cloudflared: cloudflared.trim() === "" ? "cloudflared" : cloudflared.trim() };
});
