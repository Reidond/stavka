// Requests to the app as anyone at all: every kind of Access JWT a request can
// carry (`apps/stavka/README.md`; Cloudflare Access signs RS256 with the team's
// keys at `<team>/cdn-cgi/access/certs`), any machine bearer and `Origin`, as
// plain HTTP or as a WebSocket upgrade. Headers are written as given, which
// `fetch` does not allow for `Origin` and the upgrade headers.
import { createHash, createHmac, createPublicKey } from "node:crypto";
import { type IncomingHttpHeaders, request as httpRequest } from "node:http";

import type { StackInfo } from "../../support/stack.ts";

/**
 * Who a request claims to be at the Access gate.
 * - `owner`, `stranger`: a person's JWT, signed by the team's key, with an
 *   email on the owner allow-list or not.
 * - `service`: the game server's service token (`sub` empty, `common_name` set).
 * - `none`: no JWT.
 * - the rest are refused by any Access verification: another key, expired,
 *   not valid yet, with no expiry at all, another audience or issuer, unsigned
 *   (`alg: none`), HMAC with the team's public key as the secret, or a person
 *   with no subject.
 */
export const IDENTITIES = [
  "owner",
  "stranger",
  "service",
  "none",
  "forged",
  "expired",
  "not-yet-valid",
  "no-expiry",
  "wrong-audience",
  "wrong-issuer",
  "unsigned",
  "hs256",
  "no-subject",
] as const;
export type Identity = (typeof IDENTITIES)[number];

/** The identities Access verification refuses whatever the route: the app answers 401. */
export const REFUSED: ReadonlySet<Identity> = new Set<Identity>([
  "none",
  "forged",
  "expired",
  "not-yet-valid",
  "no-expiry",
  "wrong-audience",
  "wrong-issuer",
  "unsigned",
  "hs256",
  "no-subject",
]);

export type Bearer = "game" | "wrong" | "none";
export type Origin = "none" | "same" | "foreign";
export type Transport = "http" | "ws";

export const STRANGER_EMAIL = "stranger@tear.test";
const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

const b64 = (value: string | Uint8Array): string =>
  (typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value)).toString(
    "base64url",
  );

export interface Signer {
  /** `email`: the owner's, where Access does not write it as the allow-list does. */
  readonly jwt: (identity: Identity, email?: string) => Promise<string | null>;
}

/** Signs with the team's key in `info.privateJwk`, under that key's `kid`. */
export const signer = async (info: StackInfo): Promise<Signer> => {
  const { kid } = info.privateJwk as { readonly kid?: string };
  const team = await crypto.subtle.importKey("jwk", info.privateJwk, RS256, false, ["sign"]);
  const other = await crypto.subtle.generateKey(
    { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    false,
    ["sign"],
  );
  const { d: _d, p: _p, q: _q, dp: _dp, dq: _dq, qi: _qi, ...publicJwk } = info.privateJwk;
  const publicPem = createPublicKey({ key: publicJwk as never, format: "jwk" })
    .export({ format: "pem", type: "spki" })
    .toString();

  const rs256 = async (claims: object, key: CryptoKey): Promise<string> => {
    const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const body = b64(JSON.stringify(claims));
    const signature = await crypto.subtle.sign(
      RS256,
      key,
      new TextEncoder().encode(`${head}.${body}`),
    );
    return `${head}.${body}.${b64(new Uint8Array(signature))}`;
  };

  return {
    async jwt(identity, email = info.ownerEmail) {
      if (identity === "none") return null;
      const now = Math.floor(Date.now() / 1000);
      const base = { iss: info.issuer, aud: [info.audience], iat: now - 5, exp: now + 600 };
      const owner = { ...base, sub: "user-owner", email };
      switch (identity) {
        case "owner":
          return rs256(owner, team);
        case "stranger":
          return rs256({ ...base, sub: "user-stranger", email: STRANGER_EMAIL }, team);
        case "service":
          return rs256({ ...base, sub: "", common_name: "tear-game.access" }, team);
        case "forged":
          return rs256(owner, other.privateKey);
        case "expired":
          return rs256({ ...owner, iat: now - 7200, exp: now - 3600 }, team);
        case "not-yet-valid":
          return rs256({ ...owner, nbf: now + 3600 }, team);
        case "no-expiry":
          return rs256({ ...owner, exp: undefined }, team);
        case "wrong-audience":
          return rs256({ ...owner, aud: ["another-application"] }, team);
        case "wrong-issuer":
          return rs256({ ...owner, iss: "https://another-team.cloudflareaccess.com" }, team);
        case "no-subject":
          return rs256({ ...owner, sub: "" }, team);
        case "unsigned":
          return `${b64(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64(JSON.stringify(owner))}.`;
        case "hs256": {
          const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT", kid }));
          const body = b64(JSON.stringify(owner));
          const mac = createHmac("sha256", publicPem).update(`${head}.${body}`).digest();
          return `${head}.${body}.${b64(new Uint8Array(mac))}`;
        }
      }
    },
  };
};

export interface Sent {
  readonly method: string;
  readonly path: string;
  readonly transport: Transport;
  readonly jwt: string | null;
  readonly bearer: Bearer;
  readonly origin: Origin;
  readonly body?: string;
  readonly contentType?: string;
  /** More headers, by their names in lower case. */
  readonly headers?: Readonly<Record<string, string>>;
}

export interface Answer {
  readonly status: number;
  readonly body: unknown;
  /** The body as sent, for looking for secrets in it. */
  readonly text: string;
}

/** An answer as it came over the network. */
export interface Received extends Answer {
  readonly headers: IncomingHttpHeaders;
}

/**
 * A wrong bearer, as near as a guess comes: secrets are compared by a hash,
 * and its SHA-256 ends in the same byte as the right one's.
 */
const nearly = (bearer: string): string => {
  const last = (text: string) => createHash("sha256").update(text).digest().at(-1);
  for (let guess = 0; ; guess += 1) {
    const wrong = `not-the-machine-bearer-${guess}`;
    if (last(wrong) === last(bearer)) return wrong;
  }
};

/** One request, written exactly as given, read to its end. */
export const send = (info: StackInfo, sent: Sent): Promise<Received> =>
  new Promise((done, fail) => {
    const url = new URL(info.appUrl);
    const headers: Record<string, string> = { ...sent.headers };
    if (sent.jwt !== null) headers["cf-access-jwt-assertion"] = sent.jwt;
    if (sent.bearer === "game") headers["authorization"] = `Bearer ${info.gameBearer}`;
    if (sent.bearer === "wrong") {
      headers["authorization"] = `Bearer ${nearly(info.gameBearer)}`;
    }
    if (sent.origin === "same") headers["origin"] = url.origin;
    if (sent.origin === "foreign") headers["origin"] = "https://elsewhere.example";
    if (sent.transport === "ws") {
      headers["connection"] = "Upgrade";
      headers["upgrade"] = "websocket";
      headers["sec-websocket-version"] = "13";
      headers["sec-websocket-key"] = "dGhlIHNhbXBsZSBub25jZQ==";
    }
    if (sent.body !== undefined) {
      headers["content-type"] = sent.contentType ?? "application/json";
      headers["content-length"] = String(Buffer.byteLength(sent.body));
    }
    const req = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        method: sent.method,
        path: sent.path,
        headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body: unknown = text;
          try {
            body = JSON.parse(text);
          } catch {
            // Not JSON: the text is the body.
          }
          done({ status: res.statusCode ?? 0, body, text, headers: res.headers });
        });
        res.on("error", fail);
      },
    );
    // An upgrade the app accepts: the status is all there is to read.
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      done({ status: res.statusCode ?? 101, body: null, text: "", headers: res.headers });
    });
    req.on("error", fail);
    req.end(sent.body);
  });

/** `{ error: { code, message } }`, the envelope of every refusal, or `null`. */
export const errorCode = (body: unknown): string | null => {
  const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return typeof error?.code === "string" && typeof error.message === "string" ? error.code : null;
};
