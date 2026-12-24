// A `stavka` command that follows something, as a Tear host: the command runs
// against the built stack through an edge the test controls, while the game,
// the owner and the game host go on. The edge stands where the network and
// Cloudflare Access stand: it turns the token the command sends into the
// assertion the app verifies, and can drop or refuse requests. One trial is
// one run of the command.
import { type ChildProcess, spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { fakeCloudflared, REPOSITORY } from "./stavka-cli.ts";
import type { Stack } from "./stack.ts";

/** What becomes of a request: passed on, its connection reset, or answered 502 by Cloudflare. */
export type Link = "up" | "reset" | "bad-gateway";

/** What the command follows, as the test sees it. */
export interface Look {
  /** The command has shown all of it. */
  readonly caughtUp: boolean;
  /** What it is to show, so that a change is told; `null` where the test cannot say. */
  readonly state: string | null;
}

/** When a wait ends without what it waits for: under the 30 s the suite gives a step. */
export const LIMIT_MS = 20_000;
/** A command that is about to end ends within this long of its last words or request. */
const LAST_WORDS_MS = 300;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const bodyOf = (request: IncomingMessage): Promise<Buffer> =>
  new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => done(Buffer.concat(chunks)));
    request.on("error", fail);
  });

class Edge {
  link: Link = "up";
  /** Requests that did not get through since the link was last cut. */
  lost = 0;
  /** The requests the command has made, and which of them was the last answered with a 200. */
  asked = 0;
  answered = 0;
  /** When it made the last one. */
  askedAt = 0;
  readonly #server: Server;

  private constructor(server: Server) {
    this.#server = server;
  }

  static async open(stack: Stack): Promise<Edge> {
    const server = createServer();
    const edge = new Edge(server);
    server.on("request", (request, response) => {
      void edge.#serve(stack, request, response).catch(() => response.destroy());
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return edge;
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async #serve(
    stack: Stack,
    request: IncomingMessage,
    response: import("node:http").ServerResponse,
  ): Promise<void> {
    this.asked += 1;
    this.askedAt = Date.now();
    const asked = this.asked;
    const sent = await bodyOf(request);
    if (this.link !== "up") {
      this.lost += 1;
      if (this.link === "reset") {
        request.socket.destroy();
        return;
      }
      response.writeHead(502, { "content-type": "text/html" });
      response.end("<html>Bad gateway</html>");
      return;
    }
    const type = request.headers["content-type"];
    const token = request.headers["cf-access-token"];
    const upstream = await fetch(`${stack.info.appUrl}${request.url ?? "/"}`, {
      method: request.method ?? "GET",
      headers: {
        ...(typeof type === "string" ? { "content-type": type } : {}),
        ...(typeof token === "string" ? { "cf-access-jwt-assertion": token } : {}),
      },
      keepalive: false,
      ...(sent.length > 0 ? { body: new Uint8Array(sent) } : {}),
    });
    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (upstream.status === 200) this.answered = asked;
    response.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "content-length": bytes.length,
      // As Cloudflare says it; the command takes the deployment's time from it.
      date: new Date(stack.now()).toUTCString(),
    });
    response.end(bytes);
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((done) => this.#server.close(() => done()));
  }
}

let cloudflared: string | undefined;

/** One run of a command that follows, with everything it has printed so far. */
export class Follow {
  readonly edge: Edge;
  stdout = "";
  stderr = "";
  /** `null` while it runs. */
  exit: number | null = null;
  /** When it last printed something. */
  #printedAt = 0;
  readonly #child: ChildProcess;

  private constructor(edge: Edge, child: ChildProcess) {
    this.edge = edge;
    this.#child = child;
    child.stdout!.on("data", (chunk: Buffer) => {
      this.stdout += chunk.toString("utf8");
      this.#printedAt = Date.now();
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString("utf8");
      this.#printedAt = Date.now();
    });
    child.once("close", (code) => (this.exit = code ?? -1));
  }

  static async start(stack: Stack, args: ReadonlyArray<string>): Promise<Follow> {
    const edge = await Edge.open(stack);
    // The command `pnpm stavka` runs, without pnpm around it: a signal reaches it.
    const child = spawn(join(REPOSITORY, "node_modules/.bin/stavka"), [...args], {
      cwd: REPOSITORY,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        STAVKA_ORIGIN: edge.origin,
        STAVKA_CLOUDFLARED: (cloudflared ??= fakeCloudflared()),
        TEAR_ACCESS_TOKEN: (await stack.accessJwt("owner")) ?? "",
      },
    });
    return new Follow(edge, child);
  }

  /** Cuts or heals the network. */
  setLink(link: Link): void {
    this.edge.link = link;
    this.edge.lost = 0;
  }

  /**
   * Waits for the command by what it does, however long a busy machine takes:
   * until it is caught up; until it has read a state and gone on to its next
   * read, and so has shown of that state what it ever will; or, while the
   * network is cut, until it has met the cut. Then it has time to end.
   */
  async settle(look: () => Promise<Look>): Promise<void> {
    const deadline = Date.now() + LIMIT_MS;
    let state: string | null = null;
    // The last request before the test saw this state, and the first answered after it.
    let since = 0;
    let read: number | null = null;
    while (Date.now() < deadline && this.exit === null) {
      if (this.edge.link === "up") {
        const { asked, answered } = this.edge;
        const seen = await look();
        if (seen.caughtUp) break;
        if (seen.state === null || seen.state !== state) {
          state = seen.state;
          since = this.edge.asked;
          read = null;
        } else if (read !== null && asked > read) break;
        else if (answered > since) read ??= answered;
      } else if (this.edge.lost > 0) break;
      await sleep(100);
    }
    while (this.exit === null) {
      const left = Math.max(this.#printedAt, this.edge.askedAt) + LAST_WORDS_MS - Date.now();
      if (left <= 0) break;
      await sleep(Math.min(left, 50));
    }
  }

  async close(): Promise<void> {
    if (this.exit === null) this.#child.kill("SIGTERM");
    await this.edge.close();
  }
}
