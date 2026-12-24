// The host agent as it runs on the game host: the built program
// (`host/agent/dist/host-agent.mjs`, what the image's `host-agent` runs), one
// process per trial, configured only through the variables of
// `host/agent/README.md`. Podman is the stand-in of `fake-podman.ts` on the
// socket `STAVKA_PODMAN_SOCKET` names; the data directory is a fresh one, laid
// out as the README's table says; the bearer is a file, as the Podman secret
// is mounted. Nothing is imported from the repository.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { type AddonSource, CHECK_PREFIX, FakePodman, GAME_VERSION } from "./fake-podman.ts";

export const PROGRAM = fileURLToPath(
  new URL("../../../host/agent/dist/host-agent.mjs", import.meta.url),
);

/** The scenarios as `host/README.md` lists them, with the `kind` each runs as (`packages/host-api/README.md`). */
export const SCENARIOS = {
  smoke: { kind: "smoke", limit: 240, network: "none" },
  compile: { kind: "compile", limit: 150, network: "none" },
  chain: { kind: "smoke", limit: 480, network: "none" },
  seize: { kind: "smoke", limit: 400, network: "outbound" },
  capture: { kind: "smoke", limit: 240, network: "outbound" },
  stats: { kind: "smoke", limit: 240, network: "outbound" },
} as const;
export type Scenario = keyof typeof SCENARIOS;
export const SCENARIO_NAMES = Object.keys(SCENARIOS) as ReadonlyArray<Scenario>;

/** Builds uploaded before the trial, oldest first, in `mod:deploy`'s id form. */
export const BUILDS = [
  "b-20261201T100000-aaaa",
  "b-20261202T100000-bbbb",
  "b-20261203T100000-cccc",
] as const;

export interface Reply {
  readonly status: number;
  readonly body: unknown;
}

export type BearerKind = "agent" | "wrong" | "none";

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => done(port));
    });
  });

export interface AgentOptions {
  /** Variables of the README's configuration table, beside the ones every trial sets. */
  readonly env?: Readonly<Record<string, string>>;
  /** Whether the game server container exists (the host unit defined it). */
  readonly server?: boolean;
  /** Where the game server's unit loads the addon from: the installed build unless said otherwise. */
  readonly addon?: AddonSource;
  /** Whether `pnpm mod:check` has synced the development-only addon to `tools/` (the README's table). */
  readonly tools?: boolean;
  /** The bearer the agent expects, when a caller such as the app already has one. */
  readonly bearer?: string;
  /** How many files each uploaded build has beside its project file; the real addon has some hundred. */
  readonly buildFiles?: number;
  /** Check runs that ended before the trial, with their result directories. */
  readonly oldRuns?: number;
  /** The container of the oldest of them is still there, and Podman refuses to remove it. */
  readonly leftover?: boolean;
}

/** A run from before the trial, the oldest first. */
const oldRun = (index: number) => {
  const second = 1_796_000_000 + index;
  return { id: `r-${second}-0000aa`, second };
};

export class Agent {
  readonly dir: string;
  readonly data: string;
  readonly bearer: string;
  readonly podman: FakePodman;
  readonly #env: Readonly<Record<string, string>>;
  #child: ChildProcess | null = null;
  /** CLI commands still running: they live in the agent's container and die with it. */
  readonly #commands = new Set<ChildProcess>();
  #url = "";
  /** Everything the agent wrote on stdout and stderr, API and CLI alike. */
  output = "";

  private constructor(
    dir: string,
    bearer: string,
    env: Readonly<Record<string, string>>,
    server: { readonly server?: boolean; readonly addon?: AddonSource },
  ) {
    this.dir = dir;
    this.data = join(dir, "data");
    this.bearer = bearer;
    this.podman = new FakePodman(join(dir, "podman.sock"), server);
    // Every uploaded build names itself in its project file (`#layout`).
    const project = join(this.data, "addons", "Stavka", "addon.gproj");
    this.podman.installed = () =>
      existsSync(project) ? readFileSync(project, "utf8").trim() : null;
    this.#env = env;
  }

  /** A fresh agent with its own data directory and Podman, serving on a free port. */
  static async start(seed: bigint, options: AgentOptions = {}): Promise<Agent> {
    const dir = mkdtempSync(join(tmpdir(), "tear-agent-"));
    // A test value, the length `openssl rand -hex 32` gives; never a real secret.
    const bearer =
      options.bearer ?? createHash("sha256").update(`tear-agent-${seed}`).digest("hex");
    const agent = new Agent(dir, bearer, options.env ?? {}, {
      server: options.server ?? true,
      addon: options.addon ?? "build",
    });
    agent.#layout(options.oldRuns ?? 0, options.buildFiles ?? 0);
    if (options.leftover === true) {
      agent.podman.leave(`${CHECK_PREFIX}${oldRun(0).id}`);
      agent.podman.failRemove = true;
    }
    if (options.tools === true) {
      mkdirSync(join(agent.data, "tools"), { recursive: true });
      writeFileSync(join(agent.data, "tools", "addon.gproj"), "tools\n");
    }
    await agent.podman.listen();
    try {
      await agent.#serve();
    } catch (error) {
      await agent.close();
      throw error;
    }
    return agent;
  }

  /** The data directory as `pnpm mod:deploy` leaves it: three uploaded builds and synced sources. */
  #layout(oldRuns: number, buildFiles: number): void {
    mkdirSync(join(this.data, "sources", "scripts"), { recursive: true });
    writeFileSync(join(this.data, "sources", "addon.gproj"), "sources\n");
    mkdirSync(join(this.data, "builds", ".meta"), { recursive: true });
    BUILDS.forEach((build, index) => {
      mkdirSync(join(this.data, "builds", build, "scripts"), { recursive: true });
      writeFileSync(join(this.data, "builds", build, "addon.gproj"), `${build}\n`);
      for (let file = 0; file < buildFiles; file++) {
        writeFileSync(join(this.data, "builds", build, "scripts", `${file}.c`), "");
      }
      writeFileSync(
        join(this.data, "builds", ".meta", `${build}.json`),
        JSON.stringify({
          commit: `c0ffee${index}`,
          dirty: false,
          label: `upload ${index + 1}`,
          uploaded_at_ms: Date.UTC(2026, 11, 1 + index, 10),
        }),
      );
    });
    for (let index = 0; index < oldRuns; index++) {
      const { id: runId, second } = oldRun(index);
      mkdirSync(join(this.data, "agent", "runs"), { recursive: true });
      mkdirSync(join(this.data, "agent", "results", runId), { recursive: true });
      writeFileSync(join(this.data, "agent", "results", runId, "log.json"), "[]");
      writeFileSync(
        join(this.data, "agent", "runs", `${runId}.json`),
        JSON.stringify({
          run_id: runId,
          kind: "compile",
          scenario: "compile",
          timeout_seconds: SCENARIOS.compile.limit,
          status: "passed",
          build: null,
          created_at_ms: second * 1000,
          started_at_ms: second * 1000,
          finished_at_ms: second * 1000 + 3000,
          message: null,
          source_hash: null,
          game_version: GAME_VERSION,
          diagnostics: [],
          assertions: [],
          timings: [],
        }),
      );
    }
    // The mounted secret file, with the newline a piped secret usually ends in.
    writeFileSync(join(this.dir, "bearer"), `${this.bearer}\n`, { mode: 0o600 });
  }

  /** The variables the unit gives the container, pointed at this trial's directory. */
  #variables(): Record<string, string> {
    return {
      PATH: process.env["PATH"] ?? "/usr/bin:/bin",
      HOME: this.dir,
      STAVKA_PODMAN_SOCKET: this.podman.socket,
      STAVKA_AGENT_DATA: this.data,
      // The agent and the stand-in share a file system, so both see one path.
      STAVKA_HOST_DATA_DIR: this.data,
      STAVKA_HOST_AGENT_BEARER_FILE: join(this.dir, "bearer"),
      ...this.#env,
    };
  }

  /** Starts the serving process, on another port when somebody took the free one before it did. */
  async #serve(): Promise<void> {
    for (let left = 3; !(await this.#serveOn(await freePort())); left -= 1) {
      if (left === 0) throw new Error(`the host agent got no port: ${this.output.slice(-2000)}`);
    }
  }

  /** Whether the agent serves on `port`; `false` when it could not listen there. */
  async #serveOn(port: number): Promise<boolean> {
    this.#url = `http://127.0.0.1:${port}`;
    const child = spawn("node", [PROGRAM, "serve"], {
      env: {
        ...this.#variables(),
        STAVKA_HOST_AGENT_HOST: "127.0.0.1",
        STAVKA_HOST_AGENT_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#child = child;
    const before = this.output.length;
    child.stdout?.on("data", (chunk: Buffer) => (this.output += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (this.output += chunk.toString("utf8")));
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        if (this.output.slice(before).includes('"ServeError"')) return false;
        throw new Error(
          `the host agent exited with ${child.exitCode}: ${this.output.slice(-2000)}`,
        );
      }
      try {
        const reply = await this.request("GET", "/v1/server");
        // With Podman away the agent is up when it says so, and so it is with a record it cannot read.
        if (reply.status === 200 || reply.status === 500) return true;
        if (this.podman.down && reply.status === 503) return true;
      } catch {
        // Not listening yet.
      }
      await sleep(25);
    }
    throw new Error(`the host agent did not answer within 15 s: ${this.output.slice(-2000)}`);
  }

  /** Where the agent's HTTP API listens. */
  get url(): string {
    return this.#url;
  }

  /** One request of the HTTP API, with the agent's bearer unless told otherwise. */
  async request(
    method: string,
    path: string,
    options: {
      readonly bearer?: BearerKind;
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {};
    const bearer = options.bearer ?? "agent";
    if (bearer === "agent") headers["authorization"] = `Bearer ${this.bearer}`;
    if (bearer === "wrong") headers["authorization"] = `Bearer ${"0".repeat(64)}`;
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.#url}${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: the text is the body.
    }
    return { status: response.status, body };
  }

  /**
   * How many check runs the data directory holds: their records, and their
   * result directories; and how many check containers have no record there.
   */
  kept(): { readonly runs: number; readonly results: number; readonly strays: number } {
    const count = (name: string): number => {
      const directory = join(this.data, "agent", name);
      return existsSync(directory) ? readdirSync(directory).length : 0;
    };
    const strays = this.podman
      .view()
      .containers.filter(
        ({ name }) =>
          name.startsWith(CHECK_PREFIX) &&
          !existsSync(join(this.data, "agent", "runs", `${name.slice(CHECK_PREFIX.length)}.json`)),
      );
    return { runs: count("runs"), results: count("results"), strays: strays.length };
  }

  /** One CLI command, run beside the API as `podman exec stavka-host-agent host-agent …` does. */
  /** `env`: variables for this command alone, as `podman exec -e` gives them. */
  cli(
    args: ReadonlyArray<string>,
    env: Readonly<Record<string, string>> = {},
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((done, fail) => {
      const child = spawn("node", [PROGRAM, ...args], {
        env: { ...this.#variables(), ...env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.#commands.add(child);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      child.once("error", fail);
      child.once("close", (code) => {
        this.#commands.delete(child);
        this.output += stdout + stderr;
        done({ code: code ?? -1, stdout, stderr });
      });
    });
  }

  /** Whether an install, a restart or a start holds the server (`GET /v1/doctor`, `locks`). */
  async serverHeld(): Promise<boolean> {
    const doctor = await this.request("GET", "/v1/doctor");
    const { locks } = doctor.body as { locks?: ReadonlyArray<{ name: string }> };
    return locks?.some((lock) => lock.name === "server") ?? false;
  }

  /** The agent's container is gone at once, with every command in it: a power loss, or an update. */
  async kill(): Promise<void> {
    for (const child of [this.#child, ...this.#commands]) {
      if (child === null || child.exitCode !== null || child.signalCode !== null) continue;
      const exited = new Promise<void>((done) => child.once("exit", () => done()));
      child.kill("SIGKILL");
      await Promise.race([exited, sleep(2000)]);
    }
  }

  /** The container is killed and started again on the same data directory. */
  async restart(): Promise<void> {
    await this.kill();
    await this.#serve();
  }

  async close(): Promise<void> {
    // The trial is over and its directory goes next: nothing waits for a graceful stop.
    await this.kill();
    await this.podman.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** The `error.code` of an agent reply, or `null`. */
export const codeOf = (reply: Reply): string | null => {
  const body = reply.body as { code?: unknown } | null;
  return typeof body?.code === "string" ? body.code : null;
};
