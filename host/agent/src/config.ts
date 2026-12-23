import { Config, Context, Effect, Layer } from "effect";

/** Names the agent is allowed to act on. They are configuration, never request input. */
export interface AgentSettings {
  readonly podmanSocket: string;
  /** The public game server container. The agent starts and stops it; it never creates it. */
  readonly serverContainer: string;
  /** This agent's own container, for `logs?source=agent`. */
  readonly agentContainer: string;
  /** The image a check container is created from. */
  readonly reforgerImage: string;
  /** The named volume holding the installed game. */
  readonly gameVolume: string;
  /** The agent's data directory as the agent sees it. */
  readonly dataDir: string;
  /** The same directory as the host sees it, for bind mounts of check containers. */
  readonly hostDataDir: string | undefined;
  /**
   * One limit for every scenario, in place of each scenario's own: how long
   * the agent waits for a check container before removing it. Unset, the
   * limit is the scenario's entry in `CHECK_SCENARIOS`.
   */
  readonly checkTimeoutSeconds: number | undefined;
  readonly stopTimeoutSeconds: number;
  readonly pollIntervalMs: number;
  /** How many of the newest builds an install keeps besides the installed one. */
  readonly keepBuilds: number;
  /**
   * How long the bridge of a newly installed build may stay silent, where the
   * one before it was connected, until the agent goes back to that build. `0`:
   * it never goes back, for no reason.
   */
  readonly wayBackSeconds: number;
}

export const TEST_CONTAINER_PREFIX = "reforger-test-";
export const CONNECTED_MARKER = "[Stavka] Commander connected.";
export const AGENT_VERSION = "0.6.1";
export const DEFAULT_KEEP_BUILDS = 5;
/**
 * A healthy build connected after 19 s and 20 s on the host, but the game
 * writes its log in blocks, which can hold the line back for a minute or two.
 */
export const DEFAULT_WAY_BACK_SECONDS = 180;

export class AgentConfig extends Context.Service<AgentConfig, AgentSettings>()(
  "@stavka/host-agent/AgentConfig",
) {}

const settings = Config.all({
  podmanSocket: Config.string("STAVKA_PODMAN_SOCKET").pipe(
    Config.withDefault("/run/podman/podman.sock"),
  ),
  serverContainer: Config.string("STAVKA_SERVER_CONTAINER").pipe(
    Config.withDefault("reforger-server"),
  ),
  agentContainer: Config.string("STAVKA_AGENT_CONTAINER").pipe(
    Config.withDefault("stavka-host-agent"),
  ),
  reforgerImage: Config.string("STAVKA_REFORGER_IMAGE").pipe(
    Config.withDefault("localhost/stavka/reforger-server:latest"),
  ),
  gameVolume: Config.string("STAVKA_GAME_VOLUME").pipe(Config.withDefault("reforger-game")),
  dataDir: Config.string("STAVKA_AGENT_DATA").pipe(Config.withDefault("/data")),
  hostDataDir: Config.option(Config.string("STAVKA_HOST_DATA_DIR")),
  checkTimeoutSeconds: Config.option(Config.int("STAVKA_CHECK_TIMEOUT_SECONDS")),
  stopTimeoutSeconds: Config.int("STAVKA_STOP_TIMEOUT_SECONDS").pipe(Config.withDefault(30)),
  keepBuilds: Config.int("STAVKA_KEEP_BUILDS").pipe(Config.withDefault(DEFAULT_KEEP_BUILDS)),
  wayBackSeconds: Config.int("STAVKA_WAY_BACK_SECONDS").pipe(
    Config.withDefault(DEFAULT_WAY_BACK_SECONDS),
  ),
});

export const AgentConfigLive = Layer.effect(
  AgentConfig,
  Effect.gen(function* () {
    const value = yield* settings;
    return {
      ...value,
      hostDataDir: value.hostDataDir._tag === "Some" ? value.hostDataDir.value : undefined,
      checkTimeoutSeconds:
        value.checkTimeoutSeconds._tag === "Some" ? value.checkTimeoutSeconds.value : undefined,
      pollIntervalMs: 2000,
    };
  }),
);

/**
 * Only `serve` needs these; the CLI runs in the container, behind SSH. The
 * bearer is read from a mounted secret file, so it is not in the container's
 * environment; the variable is for development.
 */
export const serverSettings = Config.all({
  bearer: Config.option(Config.redacted("STAVKA_HOST_AGENT_BEARER")),
  bearerFile: Config.string("STAVKA_HOST_AGENT_BEARER_FILE").pipe(
    Config.withDefault("/run/secrets/stavka-host-agent-bearer"),
  ),
  host: Config.string("STAVKA_HOST_AGENT_HOST").pipe(Config.withDefault("0.0.0.0")),
  port: Config.port("STAVKA_HOST_AGENT_PORT").pipe(Config.withDefault(8787)),
});

/** The shortest bearer `serve` accepts. `openssl rand -hex 32` gives 64. */
export const MIN_BEARER_LENGTH = 32;
