import { Effect, Layer, Option } from "effect";

import {
  type CheckContainerSpec,
  type ContainerInfo,
  Podman,
  PodmanFailed,
  type PodmanShape,
  PodmanUnavailable,
  type RawLogLine,
} from "../src/podman";

export interface FakePodman {
  readonly containers: Map<string, ContainerInfo>;
  readonly logs: Map<string, Array<RawLogLine>>;
  readonly images: Set<string>;
  /** Every call, in order, as `verb name`. */
  readonly calls: Array<string>;
  readonly created: Array<CheckContainerSpec>;
  down: boolean;
  /** Runs when a created check container starts; return its exit code or `null` to hang. */
  onCheck: (spec: CheckContainerSpec) => number | null;
  onRestart: (name: string) => void;
  /** The time a start or a restart is stamped with; a test gives it its clock. */
  now: () => number;
}

export const container = (name: string, patch: Partial<ContainerInfo> = {}): ContainerInfo => ({
  name,
  image: "localhost/stavka/reforger-server:test",
  state: "running",
  exitCode: 0,
  startedAtMs: 1_788_645_000_000,
  createdAtMs: 1_788_640_000_000,
  labels: {},
  ...patch,
});

export const makeFake = (): FakePodman => ({
  containers: new Map(),
  logs: new Map(),
  images: new Set(),
  calls: [],
  created: [],
  down: false,
  onCheck: () => 0,
  onRestart: () => {},
  now: () => Date.now(),
});

export const fakeLayer = (fake: FakePodman) => {
  const exits = new Map<string, number | null>();
  const guard = <A>(verb: string, name: string, run: () => A) =>
    Effect.suspend(() => {
      fake.calls.push(`${verb} ${name}`.trim());
      if (fake.down) return Effect.fail(new PodmanUnavailable({ message: "connect ENOENT" }));
      return Effect.sync(run);
    });
  const existing = (verb: string, name: string, run: (info: ContainerInfo) => void) =>
    Effect.flatMap(
      guard(verb, name, () => fake.containers.get(name)),
      (info) =>
        info === undefined
          ? Effect.fail(new PodmanFailed({ status: 404, message: "no such container" }))
          : Effect.sync(() => run(info)),
    );
  const set = (name: string, patch: Partial<ContainerInfo>) => {
    const current = fake.containers.get(name);
    if (current !== undefined) fake.containers.set(name, { ...current, ...patch });
  };
  const podman: PodmanShape = {
    version: guard("version", "", () => "6.2.1"),
    inspect: (name) =>
      guard("inspect", name, () => Option.fromNullishOr(fake.containers.get(name))),
    list: guard("list", "", () => [...fake.containers.values()]),
    start: (name) =>
      existing("start", name, () => {
        set(name, { state: "running", startedAtMs: fake.now() });
        const spec = fake.created.find((entry) => entry.name === name);
        if (spec !== undefined) exits.set(name, fake.onCheck(spec));
      }),
    stop: (name) => existing("stop", name, () => set(name, { state: "exited", exitCode: 143 })),
    restart: (name) =>
      existing("restart", name, () => {
        set(name, { state: "running", startedAtMs: fake.now() });
        fake.onRestart(name);
      }),
    logs: (name, options) =>
      guard("logs", name, () =>
        (fake.logs.get(name) ?? [])
          .filter(
            (line) =>
              options.sinceMs === undefined || line.atMs === null || line.atMs >= options.sinceMs,
          )
          .slice(-options.tail),
      ),
    imageExists: (image) => guard("imageExists", image, () => fake.images.has(image)),
    create: (spec) =>
      guard("create", spec.name, () => {
        fake.created.push(spec);
        fake.containers.set(
          spec.name,
          container(spec.name, { state: "created", image: spec.image }),
        );
      }),
    wait: (name) =>
      Effect.flatMap(
        guard("wait", name, () => exits.get(name)),
        (exit) => (exit === null || exit === undefined ? Effect.never : Effect.succeed(exit)),
      ),
    remove: (name) => guard("remove", name, () => void fake.containers.delete(name)),
  };
  return Layer.succeed(Podman, podman);
};
