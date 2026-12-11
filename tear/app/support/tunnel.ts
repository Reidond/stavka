// What stands between the app's `HOST_AGENT` binding and the host agent in
// production: the Cloudflare Tunnel (`host/cloudflared/README.md`). Here it is
// a small HTTP forwarder that records every request the app sent and the
// agent's answer, and that can be down (cloudflared answers 502 with nothing
// behind it) or carry a bearer the agent no longer expects (the two secrets
// were rotated apart).
import { createServer, type Server } from "node:http";

export type TunnelMode = "up" | "down" | "stale-bearer";

export interface Exchange {
  readonly method: string;
  readonly path: string;
  /** The `Authorization` header as the app sent it. */
  readonly authorization: string | null;
  /** The agent's answer; 502 and `null` while the tunnel is down. */
  readonly status: number;
  readonly body: unknown;
}

/** A bearer of the right shape that the agent does not expect. */
const STALE = `Bearer ${"5".repeat(64)}`;

export class Tunnel {
  mode: TunnelMode = "up";
  readonly exchanges: Exchange[] = [];
  readonly #server: Server;
  readonly #target: string;
  #url = "";

  private constructor(target: string) {
    this.#target = target;
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        void this.#forward(
          request.method ?? "GET",
          request.url ?? "/",
          request.headers,
          Buffer.concat(chunks),
        ).then(({ status, type, text }) => {
          response.writeHead(status, {
            "content-type": type,
            "content-length": Buffer.byteLength(text),
          });
          response.end(text);
        });
      });
    });
  }

  static async start(target: string): Promise<Tunnel> {
    const tunnel = new Tunnel(target);
    await new Promise<void>((done) => tunnel.#server.listen(0, "127.0.0.1", done));
    const address = tunnel.#server.address();
    tunnel.#url = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
    return tunnel;
  }

  get url(): string {
    return this.#url;
  }

  async #forward(
    method: string,
    path: string,
    headers: Readonly<Record<string, string | string[] | undefined>>,
    body: Buffer,
  ): Promise<{ status: number; type: string; text: string }> {
    const authorization =
      typeof headers["authorization"] === "string" ? headers["authorization"] : null;
    if (this.mode === "down") {
      this.exchanges.push({ method, path, authorization, status: 502, body: null });
      return { status: 502, type: "text/plain", text: "Bad Gateway" };
    }
    const sent: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (typeof value === "string" && !["host", "content-length", "connection"].includes(name)) {
        sent[name] = value;
      }
    }
    if (this.mode === "stale-bearer") sent["authorization"] = STALE;
    const upstream = await fetch(`${this.#target}${path}`, {
      method,
      headers: sent,
      ...(method === "GET" || method === "HEAD" ? {} : { body: new Uint8Array(body) }),
    });
    const text = await upstream.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: the text is the body.
    }
    this.exchanges.push({ method, path, authorization, status: upstream.status, body: parsed });
    return {
      status: upstream.status,
      type: upstream.headers.get("content-type") ?? "text/plain",
      text,
    };
  }

  close(): Promise<void> {
    return new Promise((done) => {
      this.#server.closeAllConnections();
      this.#server.close(() => done());
    });
  }
}
