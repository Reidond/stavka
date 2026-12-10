import { readFileSync } from "node:fs";

import { MAX_BODY_BYTES } from "@stavka/protocol";
import { describe, expect, it } from "vitest";

import { accessToken, BEARER, errorCode, type Harness, harness } from "./harness";

// Bodies the 1.9.0.47 engine really sent, kept by the game-host work with the
// headers it sent them under.
const captures = new URL("../../../host/captures/arma-1.9.0.47/", import.meta.url);

interface Capture {
  readonly file: string;
  readonly path: string;
  readonly content_type: string;
  readonly content_length_header: string | null;
  readonly transfer_encoding: string | null;
  readonly expect: string | null;
  readonly user_agent: string;
  readonly body_bytes: number;
}

const index = JSON.parse(
  readFileSync(new URL("index.json", captures), "utf8"),
) as ReadonlyArray<Capture>;

/** A body that arrives in pieces and is never given a length, like a chunked upload. */
const chunked = (bytes: Uint8Array, chunkSize: number): ReadableStream<Uint8Array> => {
  let offset = 0;
  return new ReadableStream({
    pull: (controller) => {
      if (offset >= bytes.byteLength) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
};

/** Post the way the engine does: a streamed body, its content type, no `Content-Length`. */
const postAsEngine = async (
  app: Harness,
  path: string,
  body: ReadableStream<Uint8Array>,
  capture: Pick<Capture, "content_type" | "user_agent">,
) => {
  const init: RequestInit & { readonly duplex: "half" } = {
    method: "POST",
    body,
    duplex: "half",
    headers: {
      accept: "*/*",
      "content-type": capture.content_type,
      "user-agent": capture.user_agent,
      "cf-access-jwt-assertion": await accessToken({ kind: "service" }),
      authorization: `Bearer ${BEARER}`,
    },
  };
  return app.fetch(path, init);
};

describe("game ingress: bodies as the 1.9.0.47 engine sends them", () => {
  it("has captures of a chunked form-labelled upload for each call it can make", () => {
    expect(index.length).toBeGreaterThan(0);
    for (const capture of index) {
      expect(capture.content_type).toBe("application/x-www-form-urlencoded");
      expect(capture.transfer_encoding).toBe("chunked");
      expect(capture.content_length_header).toBeNull();
      expect(capture.expect).toBe("100-continue");
    }
    const paths = new Set(index.map((capture) => capture.path));
    expect([...paths].sort()).toEqual(["/api/connect", "/api/map", "/api/tick"]);
  });

  it("posts a streamed body the way the engine does: nothing declares its length", () => {
    const init: RequestInit & { readonly duplex: "half" } = {
      method: "POST",
      body: chunked(new Uint8Array(16), 4),
      duplex: "half",
    };
    const request = new Request("https://stavka.sands.red/api/tick", init);
    expect(request.headers.has("content-length")).toBe(false);
    expect(request.body).not.toBeNull();
  });

  it("accepts every captured body as a chunked stream with no Content-Length", async () => {
    const app = harness();
    for (const capture of index) {
      const bytes = new Uint8Array(readFileSync(new URL(capture.file, captures)));
      expect(bytes.byteLength).toBe(capture.body_bytes);
      const response = await postAsEngine(app, capture.path, chunked(bytes, 1024), capture);
      expect(response.status, capture.file).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toMatchObject({ protocol_version: 1 });
    }
    expect(app.commander.received.length).toBe(index.length);
    expect(app.commander.received[0]).toMatchObject({
      call: "connect",
      payload: { session_id: "check-capture", faction: "OPFOR" },
    });
    const calls = new Set(app.commander.received.map((entry) => entry.call));
    expect([...calls].sort()).toEqual(["connect", "map", "tick"]);
  });

  it("accepts a captured body whatever the chunk boundaries, even inside a UTF-8 sequence", async () => {
    const capture = index.find((entry) => entry.path === "/api/tick");
    if (capture === undefined) throw new Error("no tick capture");
    const bytes = new Uint8Array(readFileSync(new URL(capture.file, captures)));
    for (const chunkSize of [1, 7, 4096, bytes.byteLength]) {
      const response = await postAsEngine(
        harness(),
        capture.path,
        chunked(bytes, chunkSize),
        capture,
      );
      expect(response.status, String(chunkSize)).toBe(200);
    }
  });

  it("answers an empty chunked body with 400 EMPTY_REQUEST_BODY", async () => {
    const [capture] = index;
    if (capture === undefined) throw new Error("no capture");
    const response = await postAsEngine(
      harness(),
      "/api/tick",
      chunked(new Uint8Array(0), 1024),
      capture,
    );
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("EMPTY_REQUEST_BODY");
  });

  it("holds the size limit for a chunked body, and stops reading once it is passed", async () => {
    const [capture] = index;
    if (capture === undefined) throw new Error("no capture");
    const app = harness();
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    let sent = 0;
    // Far more than the limit is on offer; a reader that buffers it all would take all of it.
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (sent >= 64 * 1024 * 1024) return controller.close();
        controller.enqueue(chunk);
        sent += chunk.byteLength;
      },
    });
    const response = await postAsEngine(app, "/api/map", endless, capture);
    expect(response.status).toBe(413);
    expect(await errorCode(response)).toBe("BODY_TOO_LARGE");
    expect(sent).toBeLessThan(MAX_BODY_BYTES + 4 * chunk.byteLength);
    expect(app.commander.received).toEqual([]);

    const atLimit = await postAsEngine(
      app,
      "/api/map",
      chunked(new Uint8Array(MAX_BODY_BYTES).fill(0x78), 8192),
      capture,
    );
    expect(atLimit.status).toBe(400);
    expect(await errorCode(atLimit)).toBe("MALFORMED_BODY");
  });
});
