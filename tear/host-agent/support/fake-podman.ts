// A stand-in for rootless Podman at the host agent's only boundary with it:
// the libpod REST API on a Unix socket (`STAVKA_PODMAN_SOCKET`,
// `host/agent/README.md`). It answers the endpoints of Podman's documented API
// that a container manager needs, keeps a small table of containers, and
// records every call. Nothing here is imported from the repository.
//
// The game server container exists from the start, as the host unit defines
// it. A check container does what the test tells it: it runs until the test
// makes it exit, writing `result.json` into its `/result` mount the way the
// image's `check` command does (or not, or garbage).
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";

export const API_VERSION = "5.4.0";
export const SERVER = "reforger-server";
export const AGENT_CONTAINER = "stavka-host-agent";
/** The label `host/bin/agent-update` builds the image with. */
export const AGENT_COMMIT = "0123456789abcdef0123456789abcdef01234567";
export const IMAGE = "localhost/stavka/reforger-server:latest";
export const GAME_VERSION = "1.9.0.47";
export const CHECK_PREFIX = "reforger-test-";

/**
 * How a check container ends: the result file `check.sh` leaves (`timeout`
 * when the command's own limit ended the run), or none, or one the agent
 * cannot read.
 */
export type Outcome = "passed" | "failed" | "blocked" | "timeout" | "no-result" | "unreadable";

/**
 * What the next processes of the game server do: load the addon and connect,
 * load it and get no answer from the Commander, load it and be refused, which
 * stops its bridge for good, run without a word from the addon (it did not
 * load), crash on the way up until Podman gives up on it, or crash once a
 * moment later, whereupon Podman starts it again (`--restart=on-failure`) and
 * the next process says nothing, or connects; or do the last of these before
 * Podman has answered the call that started it. `ends` is a build whose
 * scripts do not compile: the game says so and ends by itself with code 0
 * (`host/README.md`, "Findings"), and Podman, which starts only a process that
 * failed again, leaves it. `no-profile` is the image that refuses to start the
 * game and ends as well.
 */
export type Game =
  | "connects"
  | "unanswered"
  | "refused"
  | "no-addon"
  | "crashes"
  | "crashes-once"
  | "crashes-then-connects"
  | "crashes-first"
  | "ends"
  | "no-profile";

/**
 * How the game server's unit starts the game: with the addon from the
 * directory installs go to (`host/reforger/reforger-server.container`), or
 * with a configuration that names the published addon, which the game then
 * downloads from the Workshop (`docs/release/server.md`).
 */
export const SERVER_COMMANDS = {
  build:
    "server -server Worlds/StavkaConflict_Arland.ent -profile /profile -addonsDir /addons -addons 6A4B4D6187F605E0 -maxFPS 60 -logStats 10000",
  workshop:
    "server -config /config/server.json -profile /profile -maxFPS 60 -logStats 10000 -autoreload 60 -autoshutdown 1",
} as const;
export type AddonSource = keyof typeof SERVER_COMMANDS;

/** What the bridge says last on the way up, where the addon loads. */
const BRIDGE: Partial<Record<Game, string>> = {
  connects: "Commander connected.",
  unanswered:
    "Waiting: the service at https://stavka.sands.red does not answer (no usable reply). The game goes on without new orders and the bridge keeps asking. $profile:stavka.json needs no change; check that this server reaches the internet and was not started with -noBackend.",
  refused:
    "Bridge stopped after HTTP 401: the service refused api_key. The game goes on without the AI commander. Check api_key in $profile:stavka.json and restart the server. The service gives keys to its author's server only.",
};

export interface Mount {
  readonly type?: string;
  readonly source: string;
  readonly destination: string;
  readonly options?: ReadonlyArray<string>;
}

/** `POST /libpod/containers/create`, as far as a test looks at it. */
export interface CreateBody {
  readonly name?: string;
  readonly image?: string;
  readonly command?: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>>;
  readonly labels?: Readonly<Record<string, string>>;
  readonly mounts?: ReadonlyArray<Mount>;
  readonly volumes?: ReadonlyArray<{ name: string; dest: string; options?: ReadonlyArray<string> }>;
  readonly netns?: { readonly nsmode?: string };
  readonly privileged?: boolean;
  readonly portmappings?: ReadonlyArray<unknown>;
  readonly [key: string]: unknown;
}

export interface Container {
  readonly name: string;
  readonly image: string;
  state: "created" | "running" | "exited";
  exitCode: number | null;
  /** The kernel ended it because its memory ran out. */
  oomKilled?: boolean;
  startedAtMs: number | null;
  /** How often Podman started it again by itself since someone last did (podman 6.2.1). */
  restarts?: number;
  /** Somebody stopped it; Podman says so (`State.StoppedByUser`) until it is started again. */
  stoppedByUser?: boolean;
  readonly createdAtMs: number;
  readonly labels: Readonly<Record<string, string>>;
  readonly create: CreateBody | null;
  /** The command its unit gave it, for the containers the agent did not create. */
  command?: ReadonlyArray<string>;
  /** How the test ended it; `null` while it runs or for the server. */
  outcome: Outcome | null;
  log: Array<{ readonly atMs: number; readonly text: string }>;
}

/** One request the agent made, by operation and container. */
export interface Call {
  readonly seq: number;
  readonly op: string;
  readonly method: string;
  readonly path: string;
  readonly container: string | null;
  /** The container's state when the call arrived. */
  readonly stateBefore: string | null;
  /** Whether another lifecycle call on the same container was still being answered. */
  readonly overlapped: boolean;
}

/** What a model reads of the stand-in, as plain JSON. */
export interface PodmanView {
  readonly containers: ReadonlyArray<{
    readonly name: string;
    readonly state: string;
    readonly outcome: Outcome | null;
    readonly create: CreateBody | null;
  }>;
  /** Every check container ever created, removed ones included. */
  readonly checks: ReadonlyArray<{
    readonly name: string;
    readonly create: CreateBody | null;
    readonly outcome: Outcome | null;
    readonly removed: boolean;
  }>;
  readonly calls: ReadonlyArray<Call>;
  readonly inFlight: number;
}

const json = (response: ServerResponse, status: number, body?: unknown): void => {
  if (body === undefined) {
    response.writeHead(status);
    response.end();
    return;
  }
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
};

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((done, fail) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
    request.on("error", fail);
  });

/** Podman's multiplexed log stream: an 8-byte header (stream, 0, 0, 0, length) per frame. */
const logStream = (lines: ReadonlyArray<{ atMs: number; text: string }>): Buffer =>
  Buffer.concat(
    lines.map((line) => {
      const payload = Buffer.from(`${new Date(line.atMs).toISOString()} ${line.text}\n`, "utf8");
      const header = Buffer.alloc(8);
      header.writeUInt8(1, 0);
      header.writeUInt32BE(payload.length, 4);
      return Buffer.concat([header, payload]);
    }),
  );

/** The game's `-logStats` line. */
export const STATISTICS = (players: number): string =>
  `DEFAULT      : FPS: 60.0, frame time (avg: 16.7 ms), Mem: 207974 kB, Player: ${players}, AI: 0`;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** How long after its start a server that crashes once does so, or one that ends by itself. */
const CRASH_AFTER_MS = 300;

/** What a game process writes before it ends by itself, and its code. */
const LAST_WORDS: Partial<Record<Game, string>> = {
  ends: 'SCRIPT    (E): Can\'t compile "Game" script module!',
  "no-profile": "reforger: /profile/stavka.json does not exist; not starting the server",
};

/** How long a lifecycle call of the server takes, so that two of them could overlap. */
const LIFECYCLE_MS = 80;

/** What Podman answers when it cannot do what was asked of the game server. */
export const REFUSAL = "/home/operator/.local/share/containers: input/output error";

/** How long a process that is slow to stop takes: more than the second a test's install waits. */
const SLOW_STOP_MS = 1_200;

export class FakePodman {
  readonly socket: string;
  readonly #server: Server;
  readonly #containers = new Map<string, Container>();
  readonly #history: Array<Container> = [];
  readonly #removed = new Set<Container>();
  readonly #calls: Array<Call> = [];
  readonly #waiting = new Map<string, Array<(code: number) => void>>();
  readonly #busy = new Map<string, number>();
  /** Requests not answered yet; a `wait` names its container. */
  readonly #open = new Map<ServerResponse, string | null>();
  #epoch = 1_796_900_000;
  /** When anything last arrived or ended, for a host's quiet wait. */
  lastActivity = Date.now();
  /** Podman refuses to create check containers (a full disk, a broken image store). */
  failCreate = false;
  /** Podman refuses to remove check containers (a mount that is still busy). */
  failRemove = false;
  /** Podman refuses to start, stop or restart the game server, and says why as it does: with its own paths. */
  refuses = false;
  /** How often a process of the game server was killed before it had stopped by itself. */
  killed = 0;
  /** How many lines of the game server's log each read of it was given. */
  readonly logReads: Array<number> = [];
  /** Podman's service drops every connection, as one that is starting or restarting does. */
  down = false;
  /** Podman's service takes every request and answers none, and how many it has taken so. */
  silent = false;
  unanswered = 0;
  /** Operations Podman takes and does not answer until `release`. */
  readonly #held = new Set<string>();
  #released: Array<() => void> = [];
  game: Game = "connects";
  /** What the server does on these installed builds, whatever `game` says. */
  readonly games = new Map<string, Game>();
  /** The addon build in the directory the server mounts. */
  installed: () => string | null = () => null;
  /** The game process that runs now is slow to stop (a full server that saves its state). */
  slowToStop = false;
  /** What the time is where Podman and the game run; a test moves it with the agent's. */
  now: () => number = () => Date.now();
  /** Whether the unit starts the game with `-logStats`. */
  statistics = true;
  /** How many looks at the game server get no answer once Podman has restarted it the next time. */
  looksLostAfterRestart = 0;
  #looksToLose = 0;
  /** When the game process that runs now crashes, and what it does then. */
  #crash: { readonly atMs: number; readonly run: () => void } | null = null;
  /** The server's container while its unit is stopped. */
  #unit: Container | null = null;

  constructor(
    socket: string,
    options: { readonly server?: boolean; readonly addon?: AddonSource } = {},
  ) {
    this.socket = socket;
    if (options.server !== false) {
      this.#containers.set(SERVER, {
        name: SERVER,
        image: IMAGE,
        state: "exited",
        exitCode: 0,
        startedAtMs: null,
        createdAtMs: Date.now() - 60_000,
        labels: { "stavka.game-version": GAME_VERSION },
        create: null,
        command: SERVER_COMMANDS[options.addon ?? "build"].split(" "),
        outcome: null,
        log: [],
      });
    }
    this.#containers.set(AGENT_CONTAINER, {
      name: AGENT_CONTAINER,
      image: "localhost/stavka/host-agent:latest",
      state: "running",
      exitCode: null,
      startedAtMs: Date.now() - 60_000,
      createdAtMs: Date.now() - 60_000,
      labels: { "stavka.commit": AGENT_COMMIT },
      create: null,
      outcome: null,
      log: [{ atMs: Date.now() - 60_000, text: "agent started" }],
    });
    this.#server = createServer((request, response) => {
      this.#open.set(response, null);
      this.lastActivity = Date.now();
      const done = () => {
        if (this.#open.delete(response)) this.lastActivity = Date.now();
      };
      response.on("finish", done);
      response.on("close", done);
      request.on("close", () => {
        // A caller that gave up on a request is not waiting for it any more.
        if (!response.writableEnded) done();
      });
      void this.#handle(request, response).catch((cause: unknown) => {
        if (!response.headersSent) json(response, 500, { cause: String(cause), message: "fake" });
      });
    });
  }

  listen(): Promise<void> {
    return new Promise((done) => this.#server.listen(this.socket, done));
  }

  close(): Promise<void> {
    this.release();
    for (const waiters of this.#waiting.values()) for (const wake of waiters) wake(137);
    this.#waiting.clear();
    return new Promise((done) => {
      this.#server.close(() => done());
      this.#server.closeAllConnections();
    });
  }

  container(name: string): Container | undefined {
    return this.#containers.get(name);
  }

  /** From now on Podman takes requests of this operation and does not answer them. */
  hold(op: string): void {
    this.#held.add(op);
  }

  /** How many requests of held operations are waiting. */
  get waitingHeld(): number {
    return this.#released.length;
  }

  /** Whether a start, stop or restart of this container is being carried out. */
  working(name: string): boolean {
    return (this.#busy.get(name) ?? 0) > 0;
  }

  /** The host's unit now starts the server with the addon from there. */
  setAddon(addon: AddonSource): void {
    const entry = this.#containers.get(SERVER);
    if (entry !== undefined) entry.command = SERVER_COMMANDS[addon].split(" ");
  }

  /** The game server's process crashes and Podman starts it again by itself, as `--restart=on-failure` does. */
  crashServer(): void {
    const entry = this.#containers.get(SERVER);
    if (entry === undefined || entry.state !== "running") return;
    const again = Date.now() + 5;
    this.#epoch += 1;
    entry.log.push(
      { atMs: again - 5, text: "ENGINE    (F): Crashed" },
      { atMs: again, text: `reforger: mission epoch ${this.#epoch} for this game process` },
    );
    entry.startedAtMs = again;
    entry.restarts = (entry.restarts ?? 0) + 1;
    this.#sayBridge(entry, again, "connects");
  }

  /**
   * The owner stops the server on the host, past the agent: with `podman stop`,
   * or with its unit, which removes the container too.
   */
  stopServer(unit = false): void {
    const entry = this.#containers.get(SERVER);
    if (entry === undefined) return;
    this.#endServer(entry, 0);
    entry.stoppedByUser = true;
    if (!unit) return;
    this.#containers.delete(SERVER);
    this.#unit = entry;
  }

  /** The unit is started again: its container is there and runs. */
  startUnit(): void {
    if (this.#unit === null) return;
    this.#containers.set(SERVER, this.#unit);
    this.#startServer(this.#unit);
    this.#unit = null;
  }

  /** How many looks at the game server get no answer from now on. */
  get looksToLose(): number {
    return this.#looksToLose;
  }

  /** Podman answers looks at the game server again. */
  answerLooks(): void {
    this.looksLostAfterRestart = 0;
    this.#looksToLose = 0;
  }

  /** The game writes a line now, if it runs. */
  serverSays(text: string): void {
    const entry = this.#containers.get(SERVER);
    if (entry?.state === "running") entry.log.push({ atMs: this.now(), text });
  }

  /** The game server's process ends by itself; Podman has given up restarting it. */
  endServer(exitCode: number, oomKilled = false): void {
    const entry = this.#containers.get(SERVER);
    if (entry === undefined) return;
    this.#endServer(entry, exitCode);
    entry.oomKilled = oomKilled;
  }

  /** Podman answers again, the requests it kept waiting included. */
  release(): void {
    this.#held.clear();
    const released = this.#released;
    this.#released = [];
    for (const go of released) go();
  }

  /** A check container from before the trial that has ended and was not removed. */
  leave(name: string): void {
    this.#containers.set(name, {
      name,
      image: IMAGE,
      state: "exited",
      exitCode: 0,
      startedAtMs: Date.now() - 60_000,
      createdAtMs: Date.now() - 60_000,
      labels: { "stavka.role": "check" },
      create: null,
      outcome: null,
      log: [],
    });
  }

  /** The check containers that are running now: the ones the test may end. */
  runningChecks(): ReadonlyArray<string> {
    return [...this.#containers.values()]
      .filter((entry) => entry.name.startsWith(CHECK_PREFIX) && entry.state === "running")
      .map((entry) => entry.name);
  }

  /** Requests in flight other than `wait` on a container that is still running. */
  activeRequests(): number {
    let active = 0;
    for (const [response, waitsOn] of this.#open) {
      if (response.writableEnded || response.destroyed) continue;
      if (waitsOn !== null && this.#containers.get(waitsOn)?.state === "running") continue;
      active += 1;
    }
    return active;
  }

  /**
   * The check container ends: it writes what `outcome` says into its
   * `/result` mount, as `check.sh` does, and exits.
   */
  exitCheck(name: string, outcome: Outcome): void {
    const entry = this.#containers.get(name);
    if (entry === undefined || entry.state !== "running") return;
    const result = entry.create?.mounts?.find((mount) => mount.destination === "/result");
    if (result !== undefined && outcome !== "no-result") {
      mkdirSync(result.source, { recursive: true });
      const file = join(result.source, "result.json");
      if (outcome === "unreadable") writeFileSync(file, "{ not json");
      else {
        writeFileSync(
          file,
          JSON.stringify({
            status: outcome,
            message: `fake ${outcome}`,
            source_hash: "sha256:fake",
            game_version: GAME_VERSION,
            diagnostics: [],
            assertions: [{ name: "fake", passed: outcome === "passed", message: null }],
            timings: [{ step: "total", ms: 12 }],
          }),
        );
      }
    }
    entry.log.push({ atMs: Date.now(), text: `check ended: ${outcome}` });
    entry.state = "exited";
    entry.outcome = outcome;
    entry.exitCode = outcome === "passed" ? 0 : outcome === "no-result" ? 2 : 1;
    this.lastActivity = Date.now();
    this.#wake(name, entry.exitCode);
  }

  view(): PodmanView {
    return {
      containers: [...this.#containers.values()].map((entry) => ({
        name: entry.name,
        state: entry.state,
        outcome: entry.outcome,
        create: entry.create,
      })),
      checks: this.#history.map((entry) => ({
        name: entry.name,
        create: entry.create,
        outcome: entry.outcome,
        removed: this.#removed.has(entry),
      })),
      calls: [...this.#calls],
      inFlight: this.activeRequests(),
    };
  }

  #wake(name: string, code: number): void {
    const waiters = this.#waiting.get(name) ?? [];
    this.#waiting.delete(name);
    for (const wake of waiters) wake(code);
  }

  #record(
    op: string,
    request: IncomingMessage,
    path: string,
    container: string | null,
    overlapped = false,
  ): void {
    this.#calls.push({
      seq: this.#calls.length + 1,
      op,
      method: request.method ?? "",
      path,
      container,
      stateBefore: container === null ? null : (this.#containers.get(container)?.state ?? null),
      overlapped,
    });
  }

  /**
   * Records a lifecycle call as it arrives, noting whether another one on the
   * same container was still being answered, then makes the change after a
   * while, as Podman does. A process that is not given that long to stop
   * (`patience`, in milliseconds) is killed.
   */
  async #lifecycle(
    op: string,
    request: IncomingMessage,
    path: string,
    name: string,
    change: () => void,
    patience = Infinity,
  ): Promise<void> {
    const busy = this.#busy.get(name) ?? 0;
    this.#record(op, request, path, name, busy > 0);
    this.#busy.set(name, busy + 1);
    try {
      const takes = name === SERVER && this.slowToStop ? SLOW_STOP_MS : LIFECYCLE_MS;
      const stops = name === SERVER && this.#containers.get(name)?.state === "running";
      await sleep(Math.min(takes, patience));
      if (stops && patience < takes) this.killed += 1;
      change();
    } finally {
      this.#busy.set(name, (this.#busy.get(name) ?? 1) - 1);
    }
  }

  /**
   * The game process ends. It writes its log in blocks of 4 KiB, about one in
   * two minutes on the host, so what it still held appears as it exits, with
   * the time of the exit.
   */
  #endServer(entry: Container, exitCode: number): void {
    this.#crash = null;
    this.slowToStop = false;
    if (entry.state !== "running") return;
    const now = this.now();
    const connected = entry.log.some(
      (line) =>
        line.atMs >= (entry.startedAtMs ?? now) && line.text.endsWith("Commander connected."),
    );
    if (connected) {
      entry.log.push(
        { atMs: now, text: "SCRIPT       : [Stavka] Snapshot acknowledged: tick=60" },
        { atMs: now, text: STATISTICS(7) },
      );
    }
    entry.state = "exited";
    entry.exitCode = exitCode;
  }

  #startServer(entry: Container): void {
    const game = this.games.get(this.installed() ?? "") ?? this.game;
    this.#endServer(entry, 0);
    // The new process starts a moment after the old one ended, in the same second or not.
    const now = this.now() + 5;
    this.#epoch += 1;
    entry.state = "running";
    entry.exitCode = null;
    entry.oomKilled = false;
    entry.stoppedByUser = false;
    entry.startedAtMs = now;
    entry.restarts = game === "crashes" ? 5 : game === "crashes-first" ? 1 : 0;
    const lastWords = LAST_WORDS[game];
    if (lastWords !== undefined) {
      const run = () => {
        entry.log.push({ atMs: this.now(), text: lastWords });
        this.#endServer(entry, 0);
      };
      this.#crash = { atMs: Date.now() + CRASH_AFTER_MS, run };
    }
    // The image says this once it has nothing left to refuse the start for.
    if (game === "no-profile") return;
    entry.log.push({
      atMs: now,
      text: `reforger: mission epoch ${this.#epoch} for this game process`,
    });
    if (game === "crashes") {
      entry.log.push({ atMs: now, text: "ENGINE    (F): Crashed" });
      entry.state = "exited";
      entry.exitCode = 139;
      return;
    }
    if (game === "crashes-first") entry.log.push({ atMs: now, text: "ENGINE    (F): Crashed" });
    if (game === "crashes-once" || game === "crashes-then-connects") {
      const run = () => {
        const again = now + CRASH_AFTER_MS + 5;
        entry.log.push({ atMs: again - 5, text: "ENGINE    (F): Crashed" });
        entry.startedAtMs = again;
        entry.restarts = 1;
        if (game === "crashes-then-connects") this.#sayBridge(entry, again, "connects");
      };
      this.#crash = { atMs: Date.now() + CRASH_AFTER_MS, run };
    }
    if (game === "ends") return;
    this.#sayBridge(entry, now, game === "crashes-first" ? "connects" : game);
    if (this.statistics) entry.log.push({ atMs: now, text: STATISTICS(0) });
  }

  #sayBridge(entry: Container, atMs: number, game: Game): void {
    const said = BRIDGE[game];
    if (said === undefined) return;
    entry.log.push(
      { atMs, text: "SCRIPT       : [Stavka] Authority bridge enabled" },
      { atMs, text: `SCRIPT       : [Stavka] Mission epoch ${this.#epoch}.` },
      { atMs, text: `SCRIPT       : [Stavka] ${said}` },
    );
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // A crash that is due has happened, however busy the machine the test runs on is.
    if (this.#crash !== null && Date.now() >= this.#crash.atMs) {
      const { run } = this.#crash;
      this.#crash = null;
      run();
    }
    if (this.down) {
      request.socket.destroy();
      return;
    }
    if (this.silent) {
      this.unanswered += 1;
      return;
    }
    const url = new URL(request.url ?? "/", "http://podman");
    if (url.pathname === "/libpod/_ping" || url.pathname === "/_ping") {
      this.#record("ping", request, url.pathname, null);
      response.writeHead(200, {
        "content-type": "text/plain",
        "libpod-api-version": API_VERSION,
        "api-version": "1.41",
      });
      response.end("OK");
      return;
    }
    const versioned = /^\/v[\d.]+\/libpod(\/.*)$/.exec(url.pathname);
    const path = versioned?.[1] ?? url.pathname;
    const named = /^\/containers\/([^/]+)(\/[a-z]+)?$/.exec(path);
    const name = named?.[1] === undefined ? null : decodeURIComponent(named[1]);
    const verb = named?.[2] ?? "";
    const entry = name === null ? undefined : this.#containers.get(name);
    const method = request.method ?? "GET";
    const op =
      verb === "" ? (method === "DELETE" ? "remove" : path.split("/").at(-1)) : verb.slice(1);
    if (op !== undefined && this.#held.has(op)) {
      await new Promise<void>((go) => this.#released.push(go));
    }

    if (path === "/info" && method === "GET") {
      this.#record("info", request, path, null);
      return json(response, 200, { version: { Version: API_VERSION, APIVersion: API_VERSION } });
    }
    if (path === "/containers/json" && method === "GET") {
      this.#record("list", request, path, null);
      return json(
        response,
        200,
        [...this.#containers.values()].map((container) => ({
          Names: [container.name],
          Image: container.image,
          State: container.state,
          ExitCode: container.exitCode ?? 0,
          Created: Math.floor(container.createdAtMs / 1000),
          StartedAt: container.startedAtMs === null ? 0 : Math.floor(container.startedAtMs / 1000),
          Labels: container.labels,
        })),
      );
    }
    const image = /^\/images\/(.+)\/exists$/.exec(path);
    if (image !== null && method === "GET") {
      this.#record("image-exists", request, path, null);
      return json(response, decodeURIComponent(image[1] ?? "") === IMAGE ? 204 : 404);
    }
    if (path === "/containers/create" && method === "POST") {
      const body = JSON.parse(await readBody(request)) as CreateBody;
      const created = typeof body.name === "string" ? body.name : "";
      this.#record("create", request, path, created);
      if (created === "" || this.#containers.has(created)) {
        return json(response, 409, { cause: "name in use", message: "container exists" });
      }
      if (this.failCreate && created.startsWith(CHECK_PREFIX)) {
        return json(response, 500, {
          cause: "no space left on device",
          message: "creating container storage: no space left on device",
          response: 500,
        });
      }
      const container: Container = {
        name: created,
        image: String(body.image ?? ""),
        state: "created",
        exitCode: null,
        startedAtMs: null,
        createdAtMs: Date.now(),
        labels: { ...body.labels },
        create: body,
        outcome: null,
        log: [],
      };
      this.#containers.set(created, container);
      if (created.startsWith(CHECK_PREFIX)) this.#history.push(container);
      return json(response, 201, { Id: `id-${created}`, Warnings: [] });
    }
    if (named === null) {
      this.#record("unknown", request, path, null);
      return json(response, 404, { cause: "no such endpoint", message: path });
    }

    if (this.refuses && name === SERVER && /^\/(start|stop|kill|restart)$/.test(verb)) {
      this.#record(verb.slice(1), request, path, name);
      return json(response, 500, { cause: REFUSAL, message: REFUSAL, response: 500 });
    }
    // Podman's own default is 10 s; `stop` names it `timeout` and `restart` `t`.
    const patience =
      1000 * Number(url.searchParams.get(verb === "/stop" ? "timeout" : "t") ?? "10");

    if (name === SERVER && method === "GET" && this.#looksToLose > 0) {
      this.#looksToLose -= 1;
      request.socket.destroy();
      return;
    }
    if (verb === "/json" && method === "GET") {
      this.#record("inspect", request, path, name);
      if (entry === undefined) return json(response, 404, { message: "no such container" });
      return json(response, 200, {
        Name: entry.name,
        ImageName: entry.image,
        Created: new Date(entry.createdAtMs).toISOString(),
        State: {
          Status: entry.state,
          ExitCode: entry.exitCode ?? 0,
          OOMKilled: entry.oomKilled ?? false,
          // Podman leaves it out when it is not so.
          ...(entry.stoppedByUser === true ? { StoppedByUser: true } : {}),
          StartedAt:
            entry.startedAtMs === null
              ? "0001-01-01T00:00:00Z"
              : new Date(entry.startedAtMs).toISOString(),
        },
        RestartCount: entry.restarts ?? 0,
        Config: { Labels: entry.labels, Cmd: entry.command ?? entry.create?.command ?? [] },
      });
    }
    if (verb === "/logs" && method === "GET") {
      this.#record("logs", request, path, name);
      if (entry === undefined) return json(response, 404, { message: "no such container" });
      const since = Number(url.searchParams.get("since") ?? "0") * 1000;
      const tail = Number(url.searchParams.get("tail") ?? "1000");
      const lines = entry.log.filter((line) => line.atMs >= since).slice(-tail);
      if (name === SERVER) this.logReads.push(lines.length);
      const body = logStream(lines);
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": body.length,
      });
      response.end(body);
      return;
    }
    if (verb === "/wait" && method === "POST") {
      this.#record("wait", request, path, name);
      if (entry === undefined) return json(response, 404, { message: "no such container" });
      if (this.#open.has(response)) this.#open.set(response, entry.name);
      const code =
        entry.state === "exited"
          ? (entry.exitCode ?? 0)
          : await new Promise<number>((wake) => {
              const waiters = this.#waiting.get(entry.name) ?? [];
              waiters.push(wake);
              this.#waiting.set(entry.name, waiters);
            });
      return json(response, 200, code);
    }
    if (verb === "/start" && method === "POST") {
      if (entry === undefined) {
        this.#record("start", request, path, name);
        return json(response, 404, { message: "no such container" });
      }
      const wasRunning = entry.state === "running";
      await this.#lifecycle("start", request, path, entry.name, () => {
        if (wasRunning) return;
        if (entry.name === SERVER) this.#startServer(entry);
        else {
          entry.state = "running";
          entry.startedAtMs = Date.now();
          entry.log.push({ atMs: Date.now(), text: "check started" });
        }
      });
      return json(response, wasRunning ? 304 : 204);
    }
    if ((verb === "/stop" || verb === "/kill") && method === "POST") {
      if (entry === undefined) {
        this.#record(verb.slice(1), request, path, name);
        return json(response, 404, { message: "no such container" });
      }
      const wasRunning = entry.state === "running";
      await this.#lifecycle(
        verb.slice(1),
        request,
        path,
        entry.name,
        () => {
          if (!wasRunning) return;
          const exitCode = verb === "/kill" ? 137 : 0;
          if (entry.name === SERVER) this.#endServer(entry, exitCode);
          else {
            entry.state = "exited";
            entry.exitCode = exitCode;
          }
          entry.stoppedByUser = true;
          this.#wake(entry.name, exitCode);
        },
        patience,
      );
      return json(response, wasRunning ? 204 : 304);
    }
    if (verb === "/restart" && method === "POST") {
      if (entry === undefined) {
        this.#record("restart", request, path, name);
        return json(response, 404, { message: "no such container" });
      }
      await this.#lifecycle(
        "restart",
        request,
        path,
        entry.name,
        () => {
          if (entry.name === SERVER) {
            this.#startServer(entry);
            this.#looksToLose = this.looksLostAfterRestart;
            this.looksLostAfterRestart = 0;
          } else {
            entry.state = "running";
            entry.startedAtMs = Date.now();
          }
        },
        patience,
      );
      return json(response, 204);
    }
    if (verb === "" && method === "DELETE") {
      this.#record("remove", request, path, name);
      if (entry === undefined) return json(response, 404, { message: "no such container" });
      if (this.failRemove && entry.name.startsWith(CHECK_PREFIX)) {
        return json(response, 500, { cause: "device or resource busy", message: "cannot remove" });
      }
      this.#containers.delete(entry.name);
      this.#removed.add(entry);
      if (entry.state === "running") {
        entry.state = "exited";
        entry.exitCode = 137;
        this.#wake(entry.name, 137);
      }
      return json(response, 200, [{ Id: `id-${entry.name}`, Err: null }]);
    }
    this.#record("unknown", request, path, name);
    return json(response, 404, { cause: "no such endpoint", message: path });
  }
}
