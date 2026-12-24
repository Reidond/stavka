import { request as httpRequest } from "node:http";

import { Duration, Effect, Layer, Option, Schema } from "effect";

import { AgentConfig } from "./config";
import { demuxLogStream, parseTimestamped } from "./log-lines";
import {
  type CheckContainerSpec,
  type ContainerInfo,
  Podman,
  PodmanFailed,
  type PodmanShape,
  PodmanUnavailable,
} from "./podman";

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/**
 * How long Podman may take over a request, beside the time a stop gives the
 * container. A check makes six such requests around its wait, which the margin
 * of its lock covers (`CHECK_LOCK_MARGIN_SECONDS`).
 */
const CALL_TIMEOUT_SECONDS = 20;

interface Response {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
  readonly body: Uint8Array;
}

/**
 * The only place the agent touches Node's callback HTTP client: one request
 * over the Podman API socket, bounded in size, cancelled with the fiber.
 */
const call = (
  socketPath: string,
  method: string,
  path: string,
  body?: unknown,
): Effect.Effect<Response, PodmanUnavailable> =>
  Effect.callback<Response, PodmanUnavailable>((resume) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const request = httpRequest(
      {
        socketPath,
        method,
        path,
        headers:
          payload === undefined
            ? {}
            : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
      },
      (response) => {
        const chunks: Array<Buffer> = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            request.destroy(new Error("response larger than the agent accepts"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks),
            }),
          ),
        );
        response.on("error", (error) =>
          resume(Effect.fail(new PodmanUnavailable({ message: error.message }))),
        );
      },
    );
    request.on("error", (error) =>
      resume(Effect.fail(new PodmanUnavailable({ message: error.message }))),
    );
    request.end(payload);
    return Effect.sync(() => request.destroy());
  });

const text = (body: Uint8Array): string => new TextDecoder().decode(body);

const failure = (response: Response): PodmanFailed => {
  let message = text(response.body).slice(0, 500);
  try {
    const parsed = JSON.parse(message) as { message?: unknown; cause?: unknown };
    if (typeof parsed.message === "string") message = parsed.message;
  } catch {
    // Not JSON: keep the text.
  }
  return new PodmanFailed({ status: response.status, message });
};

const Inspect = Schema.Struct({
  Name: Schema.String,
  ImageName: Schema.optionalKey(Schema.String),
  Created: Schema.optionalKey(Schema.String),
  RestartCount: Schema.optionalKey(Schema.Number),
  State: Schema.Struct({
    Status: Schema.String,
    ExitCode: Schema.optionalKey(Schema.Number),
    OOMKilled: Schema.optionalKey(Schema.Boolean),
    /** Left out when it is false. */
    StoppedByUser: Schema.optionalKey(Schema.Boolean),
    StartedAt: Schema.optionalKey(Schema.String),
  }),
  Config: Schema.optionalKey(
    Schema.Struct({
      Cmd: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
      Labels: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
    }),
  ),
});

const Listed = Schema.Array(
  Schema.Struct({
    Names: Schema.Array(Schema.String),
    Image: Schema.optionalKey(Schema.String),
    State: Schema.String,
    ExitCode: Schema.optionalKey(Schema.Number),
    Created: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
    StartedAt: Schema.optionalKey(Schema.Number),
    Labels: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
  }),
);

const Version = Schema.Struct({ version: Schema.Struct({ Version: Schema.String }) });
const Wait = Schema.Union([Schema.Number, Schema.Struct({ StatusCode: Schema.Number })]);

const time = (value: string | number | undefined): number | null => {
  if (value === undefined) return null;
  const ms = typeof value === "number" ? value * 1000 : Date.parse(value);
  // Podman reports "never started" as year 1.
  return Number.isNaN(ms) || ms <= 0 ? null : ms;
};

const decode = <S extends Schema.Top>(schema: S, response: Response) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema as never))(text(response.body)).pipe(
    Effect.mapError(
      () => new PodmanFailed({ status: response.status, message: "unexpected response shape" }),
    ),
  ) as Effect.Effect<S["Type"], PodmanFailed>;

export const createBody = (spec: CheckContainerSpec) => ({
  name: spec.name,
  image: spec.image,
  command: spec.command,
  env: spec.env,
  labels: spec.labels,
  mounts: spec.binds.map((bind) => ({
    type: "bind",
    source: bind.source,
    destination: bind.destination,
    // `Z`: relabel for this container only, as SELinux on the host requires.
    options: [bind.readOnly ? "ro" : "rw", "Z"],
  })),
  volumes: spec.volumes.map((volume) => ({
    name: volume.name,
    dest: volume.destination,
    options: [volume.readOnly ? "ro" : "rw"],
  })),
  // No network unless the scenario needs the engine's backend; then outbound
  // only, through rootless pasta as `podman run --network pasta` gives it, and
  // never a published port. The image keeps such a run off the live backend:
  // it pins the addon's origin to loopback and refuses to start otherwise.
  netns: { nsmode: spec.network === "outbound" ? "pasta" : "none" },
  remove: false,
  privileged: false,
});

export const makePodman = (socketPath: string): Effect.Effect<PodmanShape> =>
  Effect.sync(() => {
    const answered = (method: string, path: string, body?: unknown, extraSeconds = 0) =>
      call(socketPath, method, path, body).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(CALL_TIMEOUT_SECONDS + extraSeconds),
          orElse: () =>
            Effect.fail(
              new PodmanUnavailable({ message: `Podman did not answer ${method} ${path}` }),
            ),
        }),
      );
    // Podman serves every API version up to its own; ask which that is until it
    // has said so once. A failed or interrupted first request is not kept.
    let known: string | undefined;
    const prefix = Effect.suspend(() =>
      known !== undefined
        ? Effect.succeed(known)
        : answered("GET", "/libpod/_ping").pipe(
            Effect.map((response) => {
              const header = response.headers["libpod-api-version"];
              if (typeof header !== "string") return "/v5.0.0/libpod";
              known = `/v${header}/libpod`;
              return known;
            }),
          ),
    );
    const api = (method: string, path: string, body?: unknown, extraSeconds = 0) =>
      Effect.flatMap(prefix, (base) => answered(method, `${base}${path}`, body, extraSeconds));
    const container = (name: string) => `/containers/${encodeURIComponent(name)}`;
    const action = (path: string, ok: ReadonlyArray<number>, extraSeconds = 0) =>
      api("POST", path, undefined, extraSeconds).pipe(
        Effect.flatMap((response) =>
          ok.includes(response.status) ? Effect.void : Effect.fail(failure(response)),
        ),
      );

    const podman: PodmanShape = {
      version: api("GET", "/info").pipe(
        Effect.flatMap((response) =>
          response.status === 200 ? decode(Version, response) : Effect.fail(failure(response)),
        ),
        Effect.map((info) => info.version.Version),
      ),
      inspect: (name) =>
        api("GET", `${container(name)}/json`).pipe(
          Effect.flatMap((response) => {
            if (response.status === 404) return Effect.succeed(Option.none<ContainerInfo>());
            if (response.status !== 200) return Effect.fail(failure(response));
            return decode(Inspect, response).pipe(
              Effect.map((raw) =>
                Option.some<ContainerInfo>({
                  name: raw.Name,
                  image: raw.ImageName ?? "",
                  state: raw.State.Status,
                  exitCode: raw.State.ExitCode ?? null,
                  oomKilled: raw.State.OOMKilled ?? null,
                  stoppedByUser: raw.State.StoppedByUser ?? false,
                  startedAtMs: time(raw.State.StartedAt),
                  restarts: raw.RestartCount ?? null,
                  createdAtMs: time(raw.Created),
                  labels: raw.Config?.Labels ?? {},
                  command: raw.Config?.Cmd ?? null,
                }),
              ),
            );
          }),
        ),
      list: api("GET", "/containers/json?all=true").pipe(
        Effect.flatMap((response) =>
          response.status === 200 ? decode(Listed, response) : Effect.fail(failure(response)),
        ),
        Effect.map((rows) =>
          rows.map((row) => ({
            name: row.Names[0] ?? "",
            image: row.Image ?? "",
            state: row.State,
            exitCode: row.ExitCode ?? null,
            oomKilled: null,
            stoppedByUser: null,
            startedAtMs: time(row.StartedAt),
            restarts: null,
            createdAtMs: time(row.Created),
            labels: row.Labels ?? {},
            command: null,
          })),
        ),
      ),
      // 304: already in the requested state.
      start: (name) => action(`${container(name)}/start`, [204, 304]),
      stop: (name, timeout) =>
        action(`${container(name)}/stop?timeout=${timeout}`, [204, 304], timeout),
      restart: (name, timeout) => action(`${container(name)}/restart?t=${timeout}`, [204], timeout),
      logs: (name, options) =>
        api(
          "GET",
          `${container(name)}/logs?stdout=true&stderr=true&timestamps=true&tail=${options.tail}${
            options.sinceMs === undefined ? "" : `&since=${Math.floor(options.sinceMs / 1000)}`
          }`,
        ).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(demuxLogStream(response.body).map(parseTimestamped))
              : Effect.fail(failure(response)),
          ),
        ),
      imageExists: (image) =>
        api("GET", `/images/${encodeURIComponent(image)}/exists`).pipe(
          Effect.flatMap((response) =>
            response.status === 204
              ? Effect.succeed(true)
              : response.status === 404
                ? Effect.succeed(false)
                : Effect.fail(failure(response)),
          ),
        ),
      create: (spec) =>
        api("POST", "/containers/create", createBody(spec)).pipe(
          Effect.flatMap((response) =>
            response.status === 201 ? Effect.void : Effect.fail(failure(response)),
          ),
        ),
      wait: (name) =>
        // Answers when the container ends: whoever waits sets the limit.
        prefix.pipe(
          Effect.flatMap((base) => call(socketPath, "POST", `${base}${container(name)}/wait`)),
          Effect.flatMap((response) =>
            response.status === 200 ? decode(Wait, response) : Effect.fail(failure(response)),
          ),
          Effect.map((value) => (typeof value === "number" ? value : value.StatusCode)),
        ),
      remove: (name) =>
        api("DELETE", `${container(name)}?force=true&v=true`).pipe(
          Effect.flatMap((response) =>
            [200, 204, 404].includes(response.status)
              ? Effect.void
              : Effect.fail(failure(response)),
          ),
        ),
    };
    return podman;
  });

export const PodmanLive = Layer.effect(
  Podman,
  Effect.gen(function* () {
    return yield* makePodman((yield* AgentConfig).podmanSocket);
  }),
);
