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
    response.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "content-length": bytes.length,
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
  readonly #child: ChildProcess;

  private constructor(edge: Edge, child: ChildProcess) {
    this.edge = edge;
    this.#child = child;
    child.stdout!.on("data", (chunk: Buffer) => (this.stdout += chunk.toString("utf8")));
    child.stderr!.on("data", (chunk: Buffer) => (this.stderr += chunk.toString("utf8")));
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
   * Waits until `caughtUp`, or, while the network is cut, until the command
   * has met the cut and had time to end over it. Gives up after `limitMs`.
   */
  async settle(caughtUp: () => Promise<boolean>, limitMs = 8000): Promise<void> {
    const deadline = Date.now() + limitMs;
    while (Date.now() < deadline && this.exit === null) {
      if (this.edge.link === "up" ? await caughtUp() : this.edge.lost > 0) break;
      await sleep(100);
    }
    // Long enough for a command that is about to end to have ended.
    await sleep(300);
  }

  async close(): Promise<void> {
    if (this.exit === null) this.#child.kill("SIGTERM");
    await this.edge.close();
  }
}
