// Pass 1. Access rotates its signing key every six weeks, or when the operator
// asks, and signs every new token with the new key; its JWKS holds the new key
// and the previous one (Cloudflare's "Validate JWTs"). A 401 ends a game: the
// addon stops its bridge until the server restarts (`PRODUCT.md` section 7,
// "Failure behaviour"). So whatever the app has cached:
//
// - published-key-verifies: a token signed with a key in the JWKS passes the
//   Access gate, on the very first request that carries it.
// - unpublished-key-retried: one signed with a key the JWKS does not hold yet
//   is refused 503 `ACCESS_UNAVAILABLE`, which the addon retries.
import { choice, type Choice, expect, g, generated, host, knownBug, test } from "@anomaly/tear/mbt";

import { type Stack, stavka } from "../support/stack.ts";
import { type Answer, errorCode, send, signer, type Signer } from "./support/gate.ts";

type Act =
  /** Access makes a new key and signs with it; `late`: the JWKS does not hold it yet. */
  | { readonly op: "rotate"; readonly late: boolean }
  /** The JWKS catches up. */
  | { readonly op: "publish" }
  | { readonly op: "call"; readonly as: "owner" | "service"; readonly key: "current" | "previous" };

interface Key {
  readonly signer: Signer;
  readonly publicJwk: JsonWebKey | null;
  published: boolean;
}

interface Trial {
  readonly stack: Stack;
  /** Oldest first; the first is the one the stack was started with. */
  readonly keys: Key[];
}

const RSA = {
  name: "RSASSA-PKCS1-v1_5",
  hash: "SHA-256",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
} as const;

/** What the JWKS holds of the last two keys; the stack always serves its first. */
const publish = (trial: Trial): Promise<void> =>
  trial.stack.accessPublishes(
    trial.keys
      .slice(-2)
      .flatMap((key) => (key.published && key.publicJwk !== null ? [key.publicJwk] : [])),
  );

const newKey = async (stack: Stack, published: boolean): Promise<Key> => {
  const pair = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
  const named = { kid: crypto.randomUUID(), alg: "RS256", use: "sig" };
  const privateJwk = { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), ...named };
  const publicJwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), ...named };
  return { signer: await signer({ ...stack.info, privateJwk }), publicJwk, published };
};

const keyOf = (trial: Trial, call: Extract<Act, { op: "call" }>): Key =>
  (call.key === "previous" ? trial.keys.at(-2) : undefined) ?? trial.keys.at(-1)!;

const ISSUE = "https://github.com/Reidond/stavka/issues/113";

const access = host<Trial, Act, Answer, null>({
  async open() {
    const stack = await stavka();
    return {
      stack,
      keys: [{ signer: await signer(stack.info), publicJwk: null, published: true }],
    };
  },
  async act(trial, action) {
    if (action.op === "rotate") trial.keys.push(await newKey(trial.stack, !action.late));
    if (action.op === "publish") for (const key of trial.keys) key.published = true;
    if (action.op !== "call") {
      await publish(trial);
      return { status: 0, body: null, text: "" };
    }
    const game = action.as === "service";
    return send(trial.stack.info, {
      method: game ? "POST" : "GET",
      path: game ? "/api/connect" : "/api/operator/me",
      transport: "http",
      jwt: await keyOf(trial, action).signer.jwt(action.as),
      bearer: game ? "game" : "none",
      origin: "none",
      // Past the gate the ingress refuses this body, so no session is made.
      ...(game ? { body: "{}", contentType: "application/x-www-form-urlencoded" } : {}),
    });
  },
  settle: async () => {},
  observe: async () => null,
  close: (trial) => trial.stack.accessPublishes([]),
});

export default test<Act, undefined, { access: typeof access }>({
  id: "app-key-rotation",
  maxSteps: 8,
  hosts: { access },
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "call",
      g.object({
        op: "call" as const,
        as: g.element(["owner", "service"] as const),
        key: g.element(["current", "current", "previous"] as const),
      }) as never,
      3,
    ),
    generated<Act>(
      "rotate",
      g.object({ op: "rotate" as const, late: g.element([false, true]) }) as never,
    ),
    choice<Act>({ op: "publish" }),
  ],
  act(w, action) {
    w.hosts.access.send(action);
  },
  reply(w, sent, raw) {
    const answer = raw as Answer;
    const action = sent.action as Act;
    if (action.op !== "call") return;
    const seen = { as: action.as, status: answer.status, code: errorCode(answer.body) };
    const key = keyOf(w.apps.access, action);
    // Only a key Access rotated to, and only the refusal that stops the bridge.
    if (key.publicJwk !== null && seen.status === 401) {
      knownBug("rotated-key-refused-401", { issue: ISSUE });
    }
    if (!key.published) {
      expect(seen, "unpublished-key-retried").toEqual({
        as: action.as,
        status: 503,
        code: "ACCESS_UNAVAILABLE",
      });
      return;
    }
    expect(seen, "published-key-verifies").toEqual(
      action.as === "owner"
        ? { as: "owner", status: 200, code: null }
        : { as: "service", status: 400, code: "INVALID_MESSAGE" },
    );
  },
});
