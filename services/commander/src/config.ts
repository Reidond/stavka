import { Config, Context, Effect, Layer } from "effect";

/**
 * Every interval and threshold the Commander uses. Each can be overridden by a
 * Worker variable of the same name; the defaults are the values chosen for
 * release 0.1 and listed in the pull request that introduced them.
 */
export interface CommanderSettings {
  /** The general decides about this often (`PRODUCT.md` section 5.3). */
  readonly generalIntervalMs: number;
  /**
   * Two general decisions are never closer than this. Under fire it holds
   * only for a hard event (an own squad destroyed, a held base lost); every
   * other call waits for `generalUnderFireMs`.
   */
  readonly generalMinSpacingMs: number;
  /**
   * While any squad has a known enemy within `contactRangeMeters`, the general
   * is called at most this often, whatever triage, a sergeant or its interval
   * says, unless a hard event wakes it (`PRODUCT.md` section 5.3).
   */
  readonly generalUnderFireMs: number;
  /**
   * On its interval the general is called only when the situation changed
   * since its last applied decision; after this long without a decision it is
   * called anyway, so a change the digest does not see cannot freeze it. At or
   * below the interval, every look is a call.
   */
  readonly generalMaxSilenceMs: number;
  readonly generalDeadlineMs: number;
  /** Consecutive `invalid`, `timeout` or `failed` results before `degraded`. */
  readonly generalFailureLimit: number;
  /**
   * A native seat is asked once its options have stood still this long: a
   * little more than an idle tick, so a change seen on every tick is one run.
   */
  readonly hqQuietMs: number;
  /** Options that keep changing are asked about after this long all the same. */
  readonly hqQuietMaxMs: number;
  readonly ruleIntervalMs: number;
  /** A group is asked again on its heartbeat only while a contact is this close. */
  readonly sergeantHeartbeatMs: number;
  /** Minimum time between two questions about the same group. */
  readonly sergeantMinSpacingMs: number;
  /**
   * Minimum time between two classify rounds of the session: every group due
   * by then, and the events waiting for triage, go into the next round.
   */
  readonly sergeantRoundMs: number;
  readonly sergeantDeadlineMs: number;
  readonly sergeantBatchSize: number;
  /** Consecutive failed classify calls before the sergeants, not the session, are suspended. */
  readonly sergeantFailureLimit: number;
  /** A sergeant answer is acted on only at or above this confidence. */
  readonly sergeantConfidence: number;
  /** Probability at which triage wakes the general early. */
  readonly triageThreshold: number;
  /** Contacts farther than this are not a group's business. */
  readonly contactRangeMeters: number;
  /** While the model path is polled for due sergeants. */
  readonly sergeantPollMs: number;
  /** `degraded`, or a sergeant suspension, lasts this long when inference gives no reset time. */
  readonly degradedBackoffMs: number;
  readonly degradedBackoffMaxMs: number;
  readonly tickRateIdleMs: number;
  readonly tickRateActiveMs: number;
  /** No tick for this long means the session is not connected. */
  readonly connectionTimeoutMs: number;
  /** A sent command with no receipt is sent again after this long. */
  readonly commandResendMs: number;
  readonly commandMaxAttempts: number;
  /** Stored tick replies kept behind the newest tick for idempotent retries. */
  readonly tickReplyWindow: number;
  readonly registryPublishMs: number;
  readonly debriefDeadlineMs: number;
  /**
   * Manpower no spawn takes the faction below: the rule commander does not
   * propose one, and the planner refuses one from any decider.
   */
  readonly reserveManpower: number;
}

export const defaultSettings: CommanderSettings = {
  generalIntervalMs: 45_000,
  generalMinSpacingMs: 10_000,
  generalUnderFireMs: 90_000,
  generalMaxSilenceMs: 300_000,
  generalDeadlineMs: 60_000,
  generalFailureLimit: 3,
  hqQuietMs: 2_250,
  hqQuietMaxMs: 8_000,
  ruleIntervalMs: 45_000,
  sergeantHeartbeatMs: 60_000,
  sergeantMinSpacingMs: 10_000,
  sergeantRoundMs: 60_000,
  sergeantDeadlineMs: 2_000,
  sergeantBatchSize: 6,
  sergeantFailureLimit: 5,
  sergeantConfidence: 0.6,
  triageThreshold: 0.6,
  contactRangeMeters: 600,
  sergeantPollMs: 5_000,
  degradedBackoffMs: 120_000,
  degradedBackoffMaxMs: 900_000,
  tickRateIdleMs: 2_000,
  tickRateActiveMs: 1_000,
  connectionTimeoutMs: 60_000,
  commandResendMs: 15_000,
  commandMaxAttempts: 3,
  tickReplyWindow: 64,
  registryPublishMs: 10_000,
  debriefDeadlineMs: 120_000,
  reserveManpower: 12,
};

export class CommanderConfig extends Context.Service<CommanderConfig, CommanderSettings>()(
  "@stavka/commander/CommanderConfig",
) {}

const seconds = (name: string, fallbackMs: number, floorSeconds = 0.1) =>
  Config.number(name).pipe(
    Config.withDefault(fallbackMs / 1000),
    Config.map((value) => Math.max(floorSeconds, value) * 1000),
  );

const settings = Config.all({
  generalIntervalMs: seconds("GENERAL_INTERVAL_SECONDS", defaultSettings.generalIntervalMs),
  generalMaxSilenceMs: seconds("GENERAL_MAX_SILENCE_SECONDS", defaultSettings.generalMaxSilenceMs),
  // 0 restores the pace before these two existed: triage and the interval alone.
  generalUnderFireMs: seconds("GENERAL_UNDER_FIRE_SECONDS", defaultSettings.generalUnderFireMs, 0),
  hqQuietMs: seconds("HQ_QUIET_SECONDS", defaultSettings.hqQuietMs, 0),
  ruleIntervalMs: seconds("RULE_INTERVAL_SECONDS", defaultSettings.ruleIntervalMs),
  sergeantHeartbeatMs: seconds("SERGEANT_HEARTBEAT_SECONDS", defaultSettings.sergeantHeartbeatMs),
  sergeantRoundMs: seconds("SERGEANT_ROUND_SECONDS", defaultSettings.sergeantRoundMs, 0),
  sergeantConfidence: Config.number("SERGEANT_CONFIDENCE").pipe(
    Config.withDefault(defaultSettings.sergeantConfidence),
  ),
  triageThreshold: Config.number("TRIAGE_THRESHOLD").pipe(
    Config.withDefault(defaultSettings.triageThreshold),
  ),
});

/** Reads overrides through Effect Config; anything unset keeps its default. */
export const CommanderConfigLive = Layer.effect(
  CommanderConfig,
  Effect.gen(function* () {
    const overrides = yield* settings;
    return { ...defaultSettings, ...overrides };
  }),
);

export const CommanderConfigDefault = Layer.succeed(CommanderConfig, defaultSettings);
