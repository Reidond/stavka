// The test side of the deployment that `stack-process.mjs` runs: it starts
// that process once per test process, signs Access JWTs with the stand-in's
// key and sends HTTP requests to the app, which is the only way a test
// touches Stavka.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export interface StackInfo {
  readonly appUrl: string;
  readonly controlUrl: string;
  readonly issuer: string;
  readonly audience: string;
  readonly ownerEmail: string;
  readonly gameBearer: string;
  /** `HOST_AGENT_BEARER` of the app: what a host agent behind `HOST_AGENT` must expect. */
  readonly hostBearer: string;
  readonly privateJwk: JsonWebKey;
}

/** An HTTP answer of the app: the status and the body, parsed when it is JSON. */
export interface HttpReply {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Who a request claims to be at the Access gate.
 * - `owner`: a signed-in person on the owner allow-list.
 * - `stranger`: a signed-in person who is not on it.
 * - `service`: the game server's Access service token.
 * - `none`: no JWT at all.
 * - `forged`: a JWT with the owner's claims, signed by a key Access does not know.
 * - `expired`: the owner's JWT, expired an hour ago.
 */
export type Identity = "owner" | "stranger" | "service" | "none" | "forged" | "expired";

/** The machine bearer a request carries: the configured one, a wrong one, or none. */
export type Bearer = "game" | "wrong" | "none";

export const FACTION = "OPFOR";
export const STRANGER_EMAIL = "stranger@tear.test";

const base64url = (bytes: Uint8Array | string): string => {
  const buffer = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes);
  return buffer.toString("base64url");
};

const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Keys ending in these names hold wall-clock values; they are left out of what a test compares. */
const CLOCK_KEYS = /(_at_ms|^latency_ms|^since_ms|^until_ms|^timestamp)$/;

/** A JSON value without its wall-clock fields, so two runs of the same steps agree. */
export const withoutClock = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutClock);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!CLOCK_KEYS.test(key)) out[key] = withoutClock(entry);
  }
  return out;
};

export class Stack {
  readonly info: StackInfo;
  readonly #accessKey: CryptoKey;
  readonly #foreignKey: CryptoKey;
  #sessions = 0;

  constructor(info: StackInfo, accessKey: CryptoKey, foreignKey: CryptoKey) {
    this.info = info;
    this.#accessKey = accessKey;
    this.#foreignKey = foreignKey;
  }

  /** A session id no earlier trial of this process used. */
  nextSession(): string {
    this.#sessions += 1;
    return `tear-${this.#sessions}`;
  }

  async #sign(claims: Record<string, unknown>, key: CryptoKey): Promise<string> {
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "tear-access-key" }));
    const payload = base64url(JSON.stringify(claims));
    const signature = await crypto.subtle.sign(
      RS256,
      key,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    return `${header}.${payload}.${base64url(new Uint8Array(signature))}`;
  }

  /** The `Cf-Access-Jwt-Assertion` Access would add for this identity, or none. */
  async accessJwt(identity: Identity): Promise<string | null> {
    if (identity === "none") return null;
    const now = Math.floor(Date.now() / 1000);
    const common = {
      iss: this.info.issuer,
      aud: [this.info.audience],
      iat: now - 5,
      exp: identity === "expired" ? now - 3600 : now + 600,
    };
    if (identity === "service") {
      // A service token's JWT has an empty `sub` and its client id in `common_name`.
      return this.#sign({ ...common, sub: "", common_name: "tear-game.access" }, this.#accessKey);
    }
    const email = identity === "stranger" ? STRANGER_EMAIL : this.info.ownerEmail;
    return this.#sign(
      { ...common, sub: `user-${identity}`, email },
      identity === "forged" ? this.#foreignKey : this.#accessKey,
    );
  }

  async request(
    method: string,
    path: string,
    options: {
      readonly identity: Identity;
      readonly bearer?: Bearer;
      readonly contentType?: string;
      readonly body?: string;
    },
  ): Promise<HttpReply> {
    const headers: Record<string, string> = {};
    const jwt = await this.accessJwt(options.identity);
    if (jwt !== null) headers["cf-access-jwt-assertion"] = jwt;
    const bearer = options.bearer ?? "none";
    if (bearer === "game") headers["authorization"] = `Bearer ${this.info.gameBearer}`;
    if (bearer === "wrong") headers["authorization"] = "Bearer not-the-machine-bearer";
    if (options.body !== undefined) {
      headers["content-type"] = options.contentType ?? "application/json";
    }
    const response = await fetch(`${this.info.appUrl}${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: options.body }),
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
   * A game call as the engine makes it: JSON bytes labelled
   * `application/x-www-form-urlencoded`, an Access service token and the
   * machine bearer (`PRODUCT.md` sections 6 and 7).
   */
  game(
    call: "connect" | "map" | "tick" | "disconnect",
    body: unknown,
    auth: { readonly identity?: Identity; readonly bearer?: Bearer } = {},
  ): Promise<HttpReply> {
    return this.request("POST", `/api/${call}`, {
      identity: auth.identity ?? "service",
      bearer: auth.bearer ?? "game",
      contentType: "application/x-www-form-urlencoded",
      body: JSON.stringify(body),
    });
  }

  /** An operator API call under `/api/operator`, as the owner unless told otherwise. */
  operator(
    method: string,
    path: string,
    body?: unknown,
    auth: { readonly identity?: Identity; readonly bearer?: Bearer } = {},
  ): Promise<HttpReply> {
    return this.request(method, `/api/operator${path}`, {
      identity: auth.identity ?? "owner",
      bearer: auth.bearer ?? "none",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  /** Where the Workers AI stand-in sends model calls: a Tear fake service, or nowhere. */
  async modelCallsTo(url: string | null): Promise<void> {
    await fetch(`${this.info.controlUrl}/__control/ai-target`, {
      method: "POST",
      body: JSON.stringify({ url }),
    });
  }

  /** Where the app's `HOST_AGENT` binding leads: a host agent's origin, or nowhere (a tunnel that is down). */
  async hostAgentAt(url: string | null): Promise<void> {
    await fetch(`${this.info.controlUrl}/__control/host-target`, {
      method: "POST",
      body: JSON.stringify({ url }),
    });
  }

  /** How many model calls reached the Workers AI stand-in, and how many of them have ended. */
  async modelCalls(): Promise<{ readonly received: number; readonly finished: number }> {
    const response = await fetch(`${this.info.controlUrl}/__control/stats`);
    const stats = (await response.json()) as {
      ai: { received: number; finished: number };
    };
    return stats.ai;
  }

  /**
   * Waits until what `read` returns has stopped changing. The Commander works
   * on Durable Object alarms no test can see or fire, at least 250 ms apart,
   * so a step is over when a whole alarm period passed with nothing new.
   */
  async quiet(
    read: () => Promise<string>,
    /** What the last wait ended on, when nothing was sent since: then a short look is enough. */
    settled: string | null = null,
    windowMs = 330,
    timeoutMs = 5000,
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    let last = await read();
    if (settled !== null && last === settled) {
      await sleep(60);
      last = await read();
      if (last === settled) return last;
    }
    let stableSince = Date.now();
    while (Date.now() < deadline) {
      await sleep(50);
      const next = await read();
      if (next !== last) {
        last = next;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= windowMs) break;
    }
    return last;
  }
}

const TIERS = {
  "stavka/sergeant": { model: "typesafe/jev-1.13.0", daily_spend_cap_usd: 50 },
  "stavka/commander": { model: "anthropic/claude-sonnet-5.5", daily_spend_cap_usd: 50 },
  "stavka/heavy": { model: "anthropic/claude-opus-5.5", daily_spend_cap_usd: 50 },
};

const start = async (commanderVars: Readonly<Record<string, string>>): Promise<Stack> => {
  const child = spawn("node", [fileURLToPath(new URL("./stack-process.mjs", import.meta.url))], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, COMMANDER_VARS: JSON.stringify(commanderVars) },
  });
  const lines = createInterface({ input: child.stdout });
  const first = await new Promise<string>((done, fail) => {
    lines.once("line", done);
    child.once("exit", (code) => fail(new Error(`the Stavka stack exited with code ${code}`)));
    child.once("error", fail);
  });
  lines.close();
  // The stack stops when its stdin closes, which the exit of this process does.
  child.unref();
  (child.stdin as unknown as { unref?: () => void }).unref?.();
  (child.stdout as unknown as { unref?: () => void }).unref?.();
  process.once("exit", () => child.kill());

  const info = JSON.parse(first) as StackInfo;
  const accessKey = await crypto.subtle.importKey("jwk", info.privateJwk, RS256, false, ["sign"]);
  const foreign = await crypto.subtle.generateKey(
    { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    false,
    ["sign"],
  );
  const stack = new Stack(info, accessKey, foreign.privateKey);

  // No tier resolves a model until the owner saves a mapping, and a save
  // probes each model: those probes are answered by the stand-in itself.
  const saved = await stack.operator("PUT", "/models/tiers", TIERS);
  if (saved.status !== 200) {
    throw new Error(
      `saving the tier mapping answered ${saved.status}: ${JSON.stringify(saved.body)}`,
    );
  }
  return stack;
};

const stacks = new Map<string, Promise<Stack>>();

/**
 * The deployment for this test process, started on first use. `commanderVars`
 * are the Commander's documented tuning variables; tests set its intervals to
 * a fraction of a second so that a trial does not wait 45 s for a decision.
 */
export const stavka = (commanderVars: Readonly<Record<string, string>> = {}): Promise<Stack> => {
  const key = JSON.stringify(commanderVars);
  let stack = stacks.get(key);
  if (stack === undefined) {
    stack = start(commanderVars);
    stacks.set(key, stack);
  }
  return stack;
};
