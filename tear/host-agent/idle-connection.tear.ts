// Pass 1. A caller with one connection that it keeps between its requests, as
// `cloudflared` and the models' own `fetch` do. The agent must not hang up
// first: a request sent while it does is lost, and the caller cannot send an
// install or a restart again, because it does not know whether the agent got it.
//
// - idle-connection-is-answered: a request on a connection that was idle for
//   6.5 s is answered. The agent closes it after 6 s (#361).
import { connect, type Socket } from "node:net";

import { type Choice, expect, g, generated, host, knownBug, test } from "@anomaly/tear/mbt";

import { Agent } from "./support/agent.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/361";

const ASKS = {
  status: ["GET", "/v1/server"],
  builds: ["GET", "/v1/builds"],
  restart: ["POST", "/v1/server/restart"],
  stop: ["POST", "/v1/server/stop"],
} as const;

interface Act {
  readonly ask: keyof typeof ASKS;
  /** How long the connection is idle before the request. */
  readonly idle_ms: number;
}

interface Answer {
  /** `null`: the agent closed the connection and gave no answer. */
  readonly status: number | null;
}

/** One connection to the agent, never opened again. */
class Caller {
  readonly agent: Agent;
  readonly #socket: Socket;
  #received = "";
  #closed = false;

  constructor(agent: Agent) {
    this.agent = agent;
    const { hostname, port } = new URL(agent.url);
    this.#socket = connect(Number(port), hostname);
    this.#socket.on("data", (chunk: Buffer) => (this.#received += chunk.toString("utf8")));
    this.#socket.on("error", () => (this.#closed = true));
    this.#socket.on("close", () => (this.#closed = true));
  }

  async ask({ ask, idle_ms }: Act): Promise<Answer> {
    await sleep(idle_ms);
    const [method, path] = ASKS[ask];
    this.#received = "";
    if (!this.#closed) {
      this.#socket.write(
        `${method} ${path} HTTP/1.1\r\nHost: host-agent\r\nAuthorization: Bearer ${this.agent.bearer}\r\nContent-Length: 0\r\n\r\n`,
      );
    }
    const deadline = Date.now() + 10_000;
    while (!this.#whole() && !this.#closed) {
      if (Date.now() > deadline) throw new Error(`${method} ${path} got no answer within 10 s`);
      await sleep(5);
    }
    const status = /^HTTP\/1\.1 (\d{3})/.exec(this.#received)?.[1];
    return { status: status === undefined ? null : Number(status) };
  }

  /** Whether the answer is there to its last byte, so that the next one starts a new text. */
  #whole(): boolean {
    const end = this.#received.indexOf("\r\n\r\n");
    if (end === -1) return false;
    const length = /^content-length: (\d+)/im.exec(this.#received.slice(0, end))?.[1];
    if (length === undefined) throw new Error(`an answer without a length: ${this.#received}`);
    return Buffer.byteLength(this.#received.slice(end + 4)) >= Number(length);
  }

  async close(): Promise<void> {
    this.#socket.destroy();
    await this.agent.close();
  }
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const caller = host<Caller, Act, Answer, null>({
  async open(ctx) {
    const trial = new Caller(await Agent.start(ctx.seed));
    // The connection is idle only after an answer; before one it is just slow.
    await trial.ask({ ask: "status", idle_ms: 0 });
    return trial;
  },
  act: (trial, action) => trial.ask(action),
  observe: () => null,
  close: (trial) => trial.close(),
});

const asks = (name: string, idle_ms: number, weight: number): Choice<Act> =>
  generated<Act>(
    name,
    g.object({
      ask: g.element(["status", "builds", "restart", "stop"] as const),
      idle_ms,
    }) as never,
    weight,
  );

export default test<Act, undefined, { caller: typeof caller }>({
  id: "host-agent-idle-connection",
  maxSteps: 2,
  hosts: { caller },
  choices: (): Choice<Act>[] => [asks("at-once", 0, 2), asks("after-a-pause", 6500, 1)],
  act(w, action) {
    w.hosts.caller.send(action);
  },
  reply(_w, sent, raw) {
    const { ask, idle_ms } = sent.action as Act;
    const { status } = raw as Answer;
    if (idle_ms > 0 && status === null) {
      knownBug("an-idle-connection-is-closed-by-the-agent", { issue: ISSUE });
    }
    expect({ ask, idle_ms, status }, "idle-connection-is-answered").toEqual({
      ask,
      idle_ms,
      status: 200,
    });
  },
});
