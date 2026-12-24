import { Context, Data, type Effect, type Option } from "effect";

export class PodmanUnavailable extends Data.TaggedError("PodmanUnavailable")<{
  readonly message: string;
}> {}

export class PodmanFailed extends Data.TaggedError("PodmanFailed")<{
  readonly status: number;
  readonly message: string;
}> {}

export type PodmanError = PodmanUnavailable | PodmanFailed;

export interface ContainerInfo {
  readonly name: string;
  readonly image: string;
  /** Podman's own state word: created, running, exited, stopping, paused, dead… */
  readonly state: string;
  readonly exitCode: number | null;
  /** Whether the kernel ended it because its memory ran out; `null` in a list, which does not say. */
  readonly oomKilled: boolean | null;
  /**
   * Whether somebody stopped it, through this agent or on the host, since it
   * was last started (podman 6.2.1); `null` in a list, which does not say.
   */
  readonly stoppedByUser: boolean | null;
  readonly startedAtMs: number | null;
  /**
   * How often Podman itself has started it again since someone last started or
   * restarted it, which sets this to 0 (podman 6.2.1); `null` in a list.
   */
  readonly restarts: number | null;
  readonly createdAtMs: number | null;
  readonly labels: Readonly<Record<string, string>>;
  /** The command it was created with; `null` in a list, which does not say it in full. */
  readonly command: ReadonlyArray<string> | null;
}

export interface RawLogLine {
  readonly atMs: number | null;
  readonly text: string;
}

export interface Bind {
  readonly source: string;
  readonly destination: string;
  readonly readOnly: boolean;
}

/** Everything a check container may be given. There is no free-form field. */
export interface CheckContainerSpec {
  readonly name: string;
  readonly image: string;
  readonly command: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly labels: Readonly<Record<string, string>>;
  /**
   * `none`: no network at all. `outbound`: rootless outbound network and no
   * published port, for the scenarios whose engine needs its backend.
   */
  readonly network: "none" | "outbound";
  readonly binds: ReadonlyArray<Bind>;
  readonly volumes: ReadonlyArray<{
    readonly name: string;
    readonly destination: string;
    readonly readOnly: boolean;
  }>;
}

/**
 * The part of Podman's API the agent uses. Tests replace it with a fake; the
 * live client talks to the API socket and has no way to run a command.
 */
export interface PodmanShape {
  readonly version: Effect.Effect<string, PodmanError>;
  readonly inspect: (name: string) => Effect.Effect<Option.Option<ContainerInfo>, PodmanError>;
  readonly list: Effect.Effect<ReadonlyArray<ContainerInfo>, PodmanError>;
  readonly start: (name: string) => Effect.Effect<void, PodmanError>;
  readonly stop: (name: string, timeoutSeconds: number) => Effect.Effect<void, PodmanError>;
  readonly restart: (name: string, timeoutSeconds: number) => Effect.Effect<void, PodmanError>;
  readonly logs: (
    name: string,
    options: { readonly sinceMs: number | undefined; readonly tail: number },
  ) => Effect.Effect<ReadonlyArray<RawLogLine>, PodmanError>;
  readonly imageExists: (image: string) => Effect.Effect<boolean, PodmanError>;
  readonly create: (spec: CheckContainerSpec) => Effect.Effect<void, PodmanError>;
  /** Resolves with the exit code once the container stops. */
  readonly wait: (name: string) => Effect.Effect<number, PodmanError>;
  readonly remove: (name: string) => Effect.Effect<void, PodmanError>;
}

export class Podman extends Context.Service<Podman, PodmanShape>()("@stavka/host-agent/Podman") {}
