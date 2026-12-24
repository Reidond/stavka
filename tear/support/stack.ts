// The test side of the deployment that `stack-process.mjs` runs: it starts
// that process once per test process, signs Access JWTs with the stand-in's
// key and sends HTTP requests to the app, which is the only way a test
// touches Stavka.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { type Clock, movableClock } from "./clock.ts";

export interface StackInfo {
  readonly appUrl: string;
  /** The private inference Worker, as its service binding reaches it. */
  readonly inferenceUrl: string;
  readonly controlUrl: string;
  readonly issuer: string;
  readonly audience: string;
  readonly ownerEmail: string;
  readonly gameBearer: string;
  /** `HOST_AGENT_BEARER` of the app: what a host agent behind `HOST_AGENT` must expect. */
  readonly hostBearer: string;
  readonly privateJwk: JsonWebKey;
}

/** What the Workers AI stand-in answers one scripted call with. */
export interface ScriptedAnswer {
  readonly status: number;
  readonly json?: unknown;
  readonly text?: string;
  /** A 200 the provider would send for this very request (`ai-script.mjs`). */
  readonly wellFormed?: true;
  /** Answer after this long. */
  readonly delayMs?: number;
  /** Never answer: the call stays open until the binding closes it. */
  readonly hold?: true;
  /** The connection is lost after the call: before any answer, or in the middle of it. */
  readonly drop?: "unanswered" | "halfway";
}

export interface ScriptEntry {
  readonly contains?: string;
  /** A text the call's body must not contain. */
  readonly lacks?: string;
  readonly model?: string;
  readonly times?: number;
  readonly answer: ScriptedAnswer;
}

/**
 * One model call the stand-in received: the model the binding named
 * (`cf-consn-model-id`), the URL it asked for, the script entry that answered
 * it (`null`: another path did) and how it ended (`null` while open).
 */
export interface ModelCall {
  /** The stand-in's number for the call, counted from 1 since boot. */
  readonly n: number;
  readonly model: string;
  readonly path: string;
  /** The characters of its body. */
  readonly length: number;
  /** What the request allows an Anthropic model; each `null` where it does not say. */
  readonly limits: {
    readonly max_tokens: number | null;
    readonly effort: string | null;
    readonly thinking: string | null;
  };
  readonly entry: number | null;
  readonly closed: "answered" | "aborted" | null;
}

/** One model call a script entry took: the model the binding named, and what it was sent. */
export interface TakenCall {
  readonly model: string;
  readonly body: unknown;
}

/** `fails`: rejects each call at once. `hangs`: answers none within 7 s. */
export type Fault = "fails" | "hangs";

export interface Broken {
  readonly named: ReadonlyArray<string>;
  readonly how: Fault;
}

/** The one object behind the list of sessions. */
export const LIST_OF_SESSIONS = "registry";
/** After a session's id and faction: its own calls to that list, which write its row. */
export const ITS_ROW = "row";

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

/** `Stack.quiet`: how long nothing may have changed, and when it stops waiting for that. */
const WINDOW_MS = 330;
const QUIET_LIMIT_MS = 5_000;
/** The time a call takes at most from here to the test's fake service, and an answer back. */
const HELD_MS = 150;
/** How long a wait is patient with a call that takes longer: some never get there. */
const ON_THE_WAY_MS = 1_000;

/** When something is set to run, and when that was set, in the stack's time. */
interface Later {
  readonly setAt: number;
  readonly at: number;
}
/** A timer that is this late does not come: it went with the request that set it. */
const GONE_MS = 100;

/** The work of one session, or of what is in front of them, as `stack-process.mjs` counts it. */
interface Counted {
  /**
   * Calls to an object or its storage, alarms and background work that run; and
   * how many of the last two, or timers, have ended.
   */
  readonly calls: number;
  readonly alarms: number;
  readonly background: number;
  readonly ended: number;
  /** Requests to the inference Worker that wait: of background work, and of an alarm. */
  readonly decide: number;
  readonly classify: number;
  readonly alarm: Later | null;
}

/** That of all sessions together. */
interface Work {
  readonly ended: number;
  /** Requests to the inference Worker that wait. */
  readonly asked: number;
  /** Something runs that does not wait for the test. */
  readonly busy: boolean;
  /** One of those requests has not reached the test, or its answer has just left it. */
  readonly onTheWay: boolean;
  /** When the next alarm or timer comes; `null` while none is set. */
  readonly nextInMs: number | null;
}

/** What a wait of `Stack.quiet` ended on. */
export interface Rest {
  /** When the last change was seen. */
  readonly since: number;
  /** How much work had ended by then. */
  readonly ended: number;
  /** What was read last; `null` when nothing had to be. */
  readonly last: string | null;
}

/** `Stack.lostTime`: the pause between two beats, and what one takes on a machine that keeps up. */
const BEAT_MS = 50;
const BEAT_COST_MS = 20;

/**
 * Keys that hold wall-clock values, and the session id, which is new for every
 * trial of a process: they are left out of what a test compares.
 */
const CLOCK_KEYS = /(_at_ms|^at_ms|^latency_ms|^since_ms|^until_ms|^timestamp|^session_id)$/;

/** A JSON value without those fields, so two runs of the same steps agree. */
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
  /** Its own time, when it was started with a clock that moves. */
  readonly clock: Clock | null;
  readonly #accessKey: CryptoKey;
  readonly #foreignKey: CryptoKey;
  #sessions = 0;
  /** The assertion each identity has now: like Access, one serves many requests. */
  readonly #jwts = new Map<Identity, { readonly minute: number; readonly jwt: Promise<string> }>();

  constructor(
    info: StackInfo,
    accessKey: CryptoKey,
    foreignKey: CryptoKey,
    clock: Clock | null = null,
  ) {
    this.info = info;
    this.clock = clock;
    this.#accessKey = accessKey;
    this.#foreignKey = foreignKey;
  }

  /** The time in the stack, in milliseconds. */
  now(): number {
    return this.clock?.now() ?? Date.now();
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
    const minute = Math.floor(this.now() / 60_000);
    let made = this.#jwts.get(identity);
    if (made?.minute !== minute) {
      made = { minute, jwt: this.#assertion(identity) };
      this.#jwts.set(identity, made);
    }
    return made.jwt;
  }

  #assertion(identity: Exclude<Identity, "none">): Promise<string> {
    const now = Math.floor(this.now() / 1000);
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
      // A pooled connection the app's server has already closed fails the
      // request ("socket connection was closed unexpectedly"), which happens
      // under load when the gap between a trial's requests grows. A fresh
      // connection per request costs nothing on localhost.
      keepalive: false,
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

  /**
   * A request to the private inference Worker's contract
   * (`packages/inference-api/README.md`), as the Commander and the app send it
   * over their `INFERENCE` service binding: no Access, no bearer.
   */
  /**
   * A request to the inference Worker's own socket. `giveUpAfterMs`: the
   * caller drops the request after that long, as a caller cancelled with its
   * own request does; the reply is then status 0. `lateAlarmMs`: the platform
   * runs the service's alarm that much late (`stack-process.mjs`), after the
   * first `alarmsOnTime`.
   */
  async inference(
    method: string,
    path: string,
    body?: unknown,
    giveUpAfterMs?: number,
    lateAlarmMs?: number,
    alarmsOnTime = 0,
  ): Promise<HttpReply> {
    let response: Response;
    try {
      response = await fetch(`${this.info.inferenceUrl}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(lateAlarmMs === undefined
            ? {}
            : {
                "tear-late-alarm": String(lateAlarmMs),
                "tear-alarms-on-time": String(alarmsOnTime),
              }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(giveUpAfterMs === undefined ? {} : { signal: AbortSignal.timeout(giveUpAfterMs) }),
      });
    } catch (cause) {
      if (giveUpAfterMs === undefined) throw cause;
      return { status: 0, body: "given up" };
    }
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: the text is the body.
    }
    return { status: response.status, body: parsed };
  }

  /**
   * Saves the mapping every stack starts with. A save probes each new model,
   * and the stand-in answers a probe at once: a probe that ran into its 10 s
   * deadline says that the machine stood still (a CI runner that starts eight
   * stacks at once), so the mapping is saved once more. Any other answer, and
   * a second timeout, is an error.
   */
  async saveTiers(): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      const saved = await this.operator("PUT", "/models/tiers", TIERS);
      if (saved.status === 200) return;
      const probes = (saved.body as { error?: { probes?: ReadonlyArray<{ status?: string }> } })
        ?.error?.probes;
      const stoodStill =
        probes !== undefined &&
        probes.some((probe) => probe.status === "timeout") &&
        probes.every((probe) => probe.status === "timeout" || probe.status === "ok");
      if (stoodStill && attempt === 1) continue;
      throw new Error(
        `saving the tier mapping answered ${saved.status}: ${JSON.stringify(saved.body)}`,
      );
    }
  }

  /**
   * Measures how long the machine keeps the inference Worker from working,
   * until `stop`, which returns the milliseconds lost: beside the work under
   * test, every `BEAT_MS` a request the Worker refuses by its path alone, with
   * no model, storage or timer behind it. What such a beat takes beyond
   * `BEAT_COST_MS` the Worker did not get to run, and neither did its deadlines.
   * Only time before `stop` counts: a pause after the answer did not delay it.
   */
  lostTime(): { readonly stop: () => Promise<number> } {
    let stoppedAt = Number.POSITIVE_INFINITY;
    let lost = 0;
    const beats = (async () => {
      while (Date.now() < stoppedAt) {
        const started = Date.now();
        await sleep(BEAT_MS);
        if (Date.now() < stoppedAt) await this.inference("GET", "/beat");
        const ended = Math.min(Date.now(), stoppedAt);
        lost += Math.max(0, ended - started - BEAT_MS - BEAT_COST_MS);
      }
    })();
    return {
      stop: async () => {
        stoppedAt = Date.now();
        await beats;
        return lost;
      },
    };
  }

  /**
   * Scripts what the Workers AI stand-in answers: each entry answers the next
   * model call whose body contains `contains` (and names `model`, when given),
   * `times` times (default once; 0 for every match). See `ai-script.mjs`.
   */
  async scriptModelCalls(entries: ReadonlyArray<ScriptEntry>): Promise<ReadonlyArray<number>> {
    const response = await fetch(`${this.info.controlUrl}/__control/ai-script`, {
      method: "POST",
      body: JSON.stringify({ entries }),
    });
    return ((await response.json()) as { ids: ReadonlyArray<number> }).ids;
  }

  /** Drops the scripted answers not used yet: these, or every one. */
  async clearScript(ids?: ReadonlyArray<number>): Promise<void> {
    const query = ids === undefined ? "" : `?ids=${ids.join(",")}`;
    await fetch(`${this.info.controlUrl}/__control/ai-script${query}`, { method: "DELETE" });
  }

  /**
   * The model calls the stand-in received after call number `after` whose
   * body contains `contains` (every call when it is `null`), in arrival
   * order, and how many calls it has received in all.
   */
  async modelCallsWith(
    contains: string | null,
    after = 0,
  ): Promise<{ readonly received: number; readonly calls: ReadonlyArray<ModelCall> }> {
    const query = new URLSearchParams({ after: String(after) });
    if (contains !== null) query.set("contains", contains);
    const response = await fetch(`${this.info.controlUrl}/__control/ai-calls?${query}`);
    return (await response.json()) as {
      readonly received: number;
      readonly calls: ReadonlyArray<ModelCall>;
    };
  }

  /** The lines of the Workers' logs that contain this text. */
  async logged(contains: string): Promise<ReadonlyArray<string>> {
    const query = new URLSearchParams({ contains });
    const response = await fetch(`${this.info.controlUrl}/__control/logs?${query}`);
    return ((await response.json()) as { lines: ReadonlyArray<string> }).lines;
  }

  /** The model calls these script entries took, in arrival order, answered or not. */
  async callsTakenBy(ids: ReadonlyArray<number>): Promise<ReadonlyArray<TakenCall>> {
    if (ids.length === 0) return [];
    const query = `?entries=${ids.join(",")}`;
    const response = await fetch(`${this.info.controlUrl}/__control/ai-calls${query}`);
    const { calls } = (await response.json()) as { calls: ReadonlyArray<TakenCall> };
    return calls.map(({ model, body }) => ({ model, body }));
  }

  /**
   * Where the Workers AI stand-in sends model calls: a Tear fake service, or
   * nowhere. It answers the calls that are open there itself.
   */
  async modelCallsTo(url: string | null): Promise<void> {
    await fetch(`${this.info.controlUrl}/__control/ai-target`, {
      method: "POST",
      body: JSON.stringify({ url }),
    });
  }

  /** The public keys Access publishes beside the one the stack was started with. */
  async accessPublishes(keys: ReadonlyArray<JsonWebKey>): Promise<void> {
    await fetch(`${this.info.controlUrl}/__control/access-keys`, {
      method: "POST",
      body: JSON.stringify({ keys }),
    });
  }

  /**
   * Every Durable Object is evicted: it stops with whatever it was waiting for
   * and starts again from its storage, as after a deployment. An alarm this
   * interrupted has run again when it returns (`stack-process.mjs`).
   */
  async evict(): Promise<void> {
    const response = await fetch(`${this.info.controlUrl}/__control/evict`, { method: "POST" });
    if (!response.ok) throw new Error(`the eviction failed: ${await response.text()}`);
  }

  /** The app's schedule comes round once: how the platform counts the run, `ok` or `exception`. */
  async scheduledRun(): Promise<string> {
    const response = await fetch(`${this.info.controlUrl}/__control/schedule`, { method: "POST" });
    if (!response.ok) throw new Error(`the scheduled run failed: ${await response.text()}`);
    return ((await response.json()) as { outcome: string }).outcome;
  }

  /**
   * The Durable Objects of the Commander that do not work from now on, instead
   * of those named before: a session by its id and faction, what it writes into the
   * list by those and `ITS_ROW`, or `LIST_OF_SESSIONS`.
   */
  async broken(objects: ReadonlyArray<Broken>): Promise<void> {
    const response = await fetch(`${this.info.controlUrl}/__control/broken`, {
      method: "POST",
      body: JSON.stringify(objects),
    });
    if (!response.ok) throw new Error(`breaking a session failed: ${await response.text()}`);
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

  /** What the Commander's sessions have under way (`stack-process.mjs`). */
  async #work(): Promise<Work> {
    const response = await fetch(`${this.info.controlUrl}/__control/work`);
    const { work, timers, held } = (await response.json()) as {
      work: ReadonlyArray<Counted>;
      timers: ReadonlyArray<Later>;
      held: ReadonlyArray<number>;
    };
    const now = this.now();
    // Both come after the real time they were set for, wherever the clock is moved to.
    const inMs = ({ setAt, at }: Later): number => at - now + (this.clock?.movedSince(setAt) ?? 0);
    const next = [
      // An object runs one alarm at a time: while one waits for an answer, the next does not come.
      ...work.flatMap(({ alarm, alarms }) => (alarm === null || alarms > 0 ? [] : [inMs(alarm)])),
      ...timers.map(inMs).filter((ms) => ms > -GONE_MS),
    ];
    const asked = work.reduce((sum, { decide, classify }) => sum + decide + classify, 0);
    const onTheWay = asked > held.filter((ms) => ms >= HELD_MS).length;
    return {
      ended: work.reduce((sum, { ended }) => sum + ended, 0),
      asked,
      busy:
        work.some(
          ({ calls, background, decide, alarms, classify }) =>
            calls > 0 || background > decide || (alarms > 0 && classify === 0),
        ) || onTheWay,
      onTheWay,
      nextInMs: next.length === 0 ? null : Math.min(...next),
    };
  }

  /**
   * Waits until the Commander is at rest: nothing it has under way can change
   * what `read` returns, and no alarm or timer comes within `WINDOW_MS` of the
   * last change. It works on Durable Object alarms at least 250 ms apart, so
   * that is a whole period with nothing new. A model call that only the test can
   * answer is no work, but one a test has just answered is.
   *
   * `before`: the last rest, when nothing was sent since.
   */
  async quiet(read: () => Promise<string>, before: Rest | null = null): Promise<Rest> {
    const started = Date.now();
    let { since, ended, last } = before ?? { since: started, ended: -1, last: null };
    while (Date.now() - started < QUIET_LIMIT_MS) {
      const work = await this.#work();
      const now = Date.now();
      const until = since + WINDOW_MS;
      const soon = work.nextInMs !== null && now + work.nextInMs < until;
      if (ended === -1) ended = work.ended;
      if (work.ended !== ended || (last === null && (work.busy || soon))) {
        const next = await read();
        if (next !== last) since = now;
        last = next;
        ended = work.ended;
      } else if (work.busy) {
        // Work that lasts, such as the pause before a call is tried again: a window of this wait
        // without a change is enough.
        if (now >= Math.max(since, started) + WINDOW_MS && last !== null) {
          const next = await read();
          if (next === last && (!work.onTheWay || now - started >= ON_THE_WAY_MS)) break;
          last = next;
          since = now;
        }
        await sleep(10);
      } else if (work.asked > 0 && now - started < HELD_MS) {
        await sleep(HELD_MS - (now - started));
      } else if (soon) {
        await sleep(Math.max(5, work.nextInMs ?? 0));
      } else break;
    }
    return { since, ended, last };
  }
}

/**
 * The mapping every stack starts with, saved at boot. The general and the
 * debrief have different models, so a test can tell their calls apart.
 */
export const TIERS = {
  "stavka/sergeant": { model: "typesafe/jev-1.13.0", daily_spend_cap_usd: 50 },
  "stavka/commander": { model: "anthropic/claude-sonnet-5.5", daily_spend_cap_usd: 50 },
  "stavka/heavy": { model: "anthropic/claude-opus-5.6", daily_spend_cap_usd: 50 },
};

/** Runs the three Workers with these additions to the environment; they stop with this process. */
const boot = async (env: Readonly<Record<string, string>>): Promise<StackInfo> => {
  const child = spawn("node", [fileURLToPath(new URL("./stack-process.mjs", import.meta.url))], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, ...env },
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
  return JSON.parse(first) as StackInfo;
};

type Settings = Readonly<Record<string, string | null>>;

/**
 * A deployment of its own whose services have these settings instead (`null`:
 * the setting is absent), and no mapping of the tiers. `services`: only the app
 * runs, and what its bindings `COMMANDER`, `INFERENCE` and `HOST_AGENT` are
 * asked goes to `<services>/<binding>` instead.
 */
export const deployedWith = (settings: {
  readonly app?: Settings;
  readonly commander?: Settings;
  readonly inference?: Settings;
  readonly services?: string;
}): Promise<StackInfo> =>
  boot({
    ...(settings.services === undefined ? {} : { SERVICES_AT: settings.services }),
    APP_VARS: JSON.stringify(settings.app ?? {}),
    COMMANDER_VARS: JSON.stringify(settings.commander ?? {}),
    INFERENCE_VARS: JSON.stringify(settings.inference ?? {}),
  });

const start = async (
  commanderVars: Readonly<Record<string, string>>,
  clock: Clock | null,
  inferenceVars: Readonly<Record<string, string>>,
): Promise<Stack> => {
  const info = await boot({
    ...clock?.env,
    COMMANDER_VARS: JSON.stringify(commanderVars),
    INFERENCE_VARS: JSON.stringify(inferenceVars),
  });
  const accessKey = await crypto.subtle.importKey("jwk", info.privateJwk, RS256, false, ["sign"]);
  const foreign = await crypto.subtle.generateKey(
    { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    false,
    ["sign"],
  );
  const stack = new Stack(info, accessKey, foreign.privateKey, clock);

  // No tier resolves a model until the owner saves a mapping, and a save
  // probes each model: those probes are answered by the stand-in itself.
  await stack.saveTiers();
  return stack;
};

const stacks = new Map<string, Promise<Stack>>();

/**
 * The deployment for this test process, started on first use. `commanderVars`
 * are the Commander's documented tuning variables; tests set its intervals to
 * a fraction of a second so that a trial does not wait 45 s for a decision.
 * `moves`: its time can be moved forward (`Stack.clock`). `inferenceVars`
 * are the inference service's documented variables.
 */
export const stavka = (
  commanderVars: Readonly<Record<string, string>> = {},
  moves = false,
  inferenceVars: Readonly<Record<string, string>> = {},
): Promise<Stack> => {
  const key = JSON.stringify([commanderVars, moves, inferenceVars]);
  let stack = stacks.get(key);
  if (stack === undefined) {
    stack = start(commanderVars, moves ? movableClock() : null, inferenceVars);
    stacks.set(key, stack);
  }
  return stack;
};
