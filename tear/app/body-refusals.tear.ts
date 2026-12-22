// Pass 1. What the ingress makes of a body (`PRODUCT.md` section 6, "Game
// ingress", section 7, "Limits"; `packages/protocol/README.md`): the game
// server, with both its credentials, sends any of its four calls with a body
// that is not a protocol message, in pieces as the engine does or whole.
//
// - refused-by-its-fault: the refusal names what is wrong with the body. The
//   addon tries again only for an empty one; the limit is 900,000 bytes, and a
//   body of just that size is read.
import { type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { type Stack, stavka } from "../support/stack.ts";

const LIMIT = 900_000;
const CALLS = ["connect", "map", "tick", "disconnect"] as const;

const BODIES = {
  empty: { text: "", status: 400, code: "EMPTY_REQUEST_BODY" },
  "cut off": { text: '{"protocol_version":1,', status: 400, code: "MALFORMED_BODY" },
  "form fields": { text: "protocol_version=1&faction=OPFOR", status: 400, code: "MALFORMED_BODY" },
  "no fields": { text: "{}", status: 400, code: "INVALID_MESSAGE" },
  "at the limit": { text: "{}".padEnd(LIMIT), status: 400, code: "INVALID_MESSAGE" },
  "over the limit": { text: "{}".padEnd(LIMIT + 1), status: 413, code: "BODY_TOO_LARGE" },
} as const;
type Kind = keyof typeof BODIES;
const KINDS = Object.keys(BODIES) as ReadonlyArray<Kind>;

interface Answer {
  readonly status: number;
  /** `error.code` of the envelope. */
  readonly code: unknown;
}

interface Act {
  readonly op: "send";
  readonly call: (typeof CALLS)[number];
  readonly body: Kind;
  readonly chunked: boolean;
}

/** A stream of unknown length goes out in chunks and without a `Content-Length`. */
const pieces = (text: string): ReadableStream<Uint8Array> => {
  let left = new TextEncoder().encode(text);
  return new ReadableStream({
    async pull(stream) {
      await new Promise((done) => setTimeout(done, 1));
      if (left.byteLength === 0) return stream.close();
      stream.enqueue(left.subarray(0, 300_000));
      left = left.subarray(300_000);
    },
  });
};

const app = host<Stack, Act, Answer, null>({
  open: () => stavka(),
  async act(stack, { call, body, chunked }) {
    const { text } = BODIES[body];
    const response = await fetch(`${stack.info.appUrl}/api/${call}`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": (await stack.accessJwt("service")) ?? "",
        authorization: `Bearer ${stack.info.gameBearer}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: chunked ? pieces(text) : text,
      keepalive: false,
    });
    const reply = (await response.json()) as { error?: { code?: unknown } };
    return { status: response.status, code: reply.error?.code ?? null };
  },
  settle: async () => {},
  observe: async () => null,
});

export default test<Act, { body: Kind | null }, { app: typeof app }>({
  id: "app-body-refusals",
  maxSteps: 10,
  hosts: { app },
  state: () => ({ body: null }),
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "send",
      g.object({
        op: "send" as const,
        call: g.element(CALLS),
        body: g.element(KINDS),
        chunked: g.bool(),
      }) as never,
    ),
  ],
  act(w, action) {
    w.state.body = action.body;
    w.hosts.app.send(action);
  },
  reply(w, _sent, raw) {
    const { status, code } = BODIES[w.state.body as Kind];
    expect(raw as Answer, "refused-by-its-fault").toEqual({ status, code });
  },
  check() {},
});
