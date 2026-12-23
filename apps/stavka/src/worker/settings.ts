import { Config, ConfigProvider, Context, Data, Effect, Layer, Option, Redacted } from "effect";

/** The Zero Trust team that signs Access JWTs for `stavka.sands.red`. */
export const DEFAULT_ACCESS_TEAM_DOMAIN = "https://andriishafar.cloudflareaccess.com";

export interface AppSettings {
  /** Issuer of the Access JWT, without a trailing slash. */
  readonly teamDomain: string;
  /** The Access application's audience tag. */
  readonly audience: string;
  /** Lower-cased emails allowed on operator routes. Empty means nobody. */
  readonly ownerEmails: ReadonlySet<string>;
  /** The machine bearer the game server presents. Absent means ingress is closed. */
  readonly gameBearer: Option.Option<Redacted.Redacted<string>>;
  /** The bearer the host agent expects from the app. Absent means the host is not configured. */
  readonly hostAgentBearer: Option.Option<Redacted.Redacted<string>>;
}

const settingsConfig = Config.all({
  teamDomain: Config.NonEmptyString("ACCESS_TEAM_DOMAIN").pipe(
    Config.withDefault(DEFAULT_ACCESS_TEAM_DOMAIN),
  ),
  audience: Config.NonEmptyString("ACCESS_AUD"),
  ownerEmails: Config.String("OWNER_EMAILS").pipe(Config.withDefault("")),
  gameBearer: Config.option(Config.Redacted("GAME_BEARER")),
  hostAgentBearer: Config.option(Config.Redacted("HOST_AGENT_BEARER")),
});

export class Misconfigured extends Data.TaggedError("Misconfigured") {}

/**
 * Settings are read once. A deployment without `ACCESS_AUD` must not serve
 * anything, so the failure is kept and every request is answered 503 by the
 * Access gate instead of crashing the Worker at start.
 */
export class Settings extends Context.Service<
  Settings,
  { readonly get: Effect.Effect<AppSettings, Misconfigured> }
>()("stavka/app/Settings") {}

/**
 * A secret piped from a file often ends in a newline, which a header value
 * never does. One with nothing else in it is as good as unset.
 */
const trimmed = (
  secret: Option.Option<Redacted.Redacted<string>>,
): Option.Option<Redacted.Redacted<string>> =>
  secret.pipe(
    Option.map((value) => Redacted.value(value).trim()),
    Option.filter((value) => value !== ""),
    Option.map((value) => Redacted.make(value)),
  );

const parseEmails = (value: string): ReadonlySet<string> =>
  new Set(
    value
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );

export const SettingsLive = Layer.effect(
  Settings,
  Effect.gen(function* () {
    const loaded = yield* Effect.gen(function* () {
      const config = yield* settingsConfig;
      const settings: AppSettings = {
        teamDomain: config.teamDomain.replace(/\/+$/, ""),
        audience: config.audience,
        ownerEmails: parseEmails(config.ownerEmails),
        gameBearer: trimmed(config.gameBearer),
        hostAgentBearer: trimmed(config.hostAgentBearer),
      };
      return settings;
    }).pipe(
      // The error names the missing key; none of these keys can fail on a value.
      Effect.tapError((error) =>
        Effect.logError(`app configuration is incomplete: ${error.message}`),
      ),
      Effect.mapError(() => new Misconfigured()),
      Effect.result,
    );
    return { get: Effect.fromResult(loaded) };
  }),
);

/** Only string-valued entries of the Worker `env` are configuration; the rest are bindings. */
export const configProviderFromEnv = (env: object): ConfigProvider.ConfigProvider => {
  const strings: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") strings[key] = value;
  }
  return ConfigProvider.fromEnv({ env: strings });
};
