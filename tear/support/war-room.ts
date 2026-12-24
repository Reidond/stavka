// A Tear host over the war room as an owner's browser tab shows it: the app's
// built client in happy-dom (`war-room-page.mjs`), reading the built app
// Worker of the shared stack through an edge the test controls. The edge
// stands where the network and Cloudflare Access stand in front of the
// deployment: it serves the client's files, adds the owner's Access
// assertion to every `/api` request (the app Worker verifies it, as it does
// behind Access), and can hold or refuse those requests, as a dead or a
// dropped connection does. One trial is one game session and one tab.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { extname, join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

import { FACTION, type Stack, type StackInfo, stavka } from "./stack.ts";
import { connect, deltaTick, fullTick, group } from "./wire.ts";

/** What the network between the tab and the deployment does to an `/api` request. */
export type Link =
  /** Passes it on. */
  | "up"
  /** Never answers it, even once the link is up again: a connection that died. */
  | "hold"
  /** Drops the connection at once, as a reset does. */
  | "refuse"
  /** Answers 502 with a page, as Cloudflare does while the deployment does not answer. */
  | "down";

export type Call =
  /** The game sends the session's next tick. */
  | { readonly as: "tick" }
  | { readonly as: "link"; readonly link: Link }
  /** The owner switches to another tab (`hidden`) or back. */
  | { readonly as: "visibility"; readonly hidden: boolean }
  /**
   * Time passes with the tab as it is, until what is due is shown, a
   * requirement falls due, or `WATCH_MS`.
   */
  | { readonly as: "watch" };

/** The control strip as the tab shows it. */
export interface Shown {
  /** The word of the View cell's badge, or `null` while the strip is not shown. */
  readonly view: string | null;
  /** The View cell's whole text. */
  readonly text: string | null;
  /** The tick of the Last tick cell. */
  readonly tick: number | null;
  /** The squads whose roster row says player-held. */
  readonly held: ReadonlyArray<string>;
}

/** When the war room must show what (`Timings`), worked out by the host's clock. */
export interface Due {
  /** The tab must say LIVE and show the session's last tick. */
  readonly live: boolean;
  /** The tab must not say LIVE. */
  readonly notLive: boolean;
}

export interface Snap {
  readonly shown: Shown;
  /**
   * Whether the tab has read who is signed in (`GET /api/operator/me`): the
   * shell shows a page only after that read.
   */
  readonly signedIn: boolean;
  /** The last tick the game sent. */
  readonly serverTick: number;
  readonly due: Due;
}

/**
 * How long the war room may take, from its documented behaviour; the test
 * states them, the host applies them to what happened.
 */
export interface Timings {
  /** A visible tab says LIVE no later than this after its last good read. */
  readonly honestMs: number;
  /** A tab shown again after `hiddenAtLeastMs` in the background, with the API reachable, is LIVE by then. */
  readonly afterShowMs: number;
  readonly hiddenAtLeastMs: number;
  /** A read that has no answer is cancelled this long after it was sent. */
  readonly readTimeoutMs: number;
  /**
   * A visible tab is LIVE again this long after the API became reachable, or
   * after its last unanswered read was cancelled, whichever is later.
   */
  readonly recoverMs: number;
  /** A LIVE tab shows a tick this long after the game sent it. */
  readonly tickShownMs: number;
  /** A tab that was just shown is looked at only after this. */
  readonly settleMs: number;
}

/** Longest `watch`; Tear gives an action ten seconds. */
const WATCH_MS = 8_500;
/** A `watch` with nothing still to fall due lets this much time pass: one read interval. */
const IDLE_WATCH_MS = 3_000;
const POLL_MS = 200;
/** A requirement is looked at this long after it falls due: the strip renders once a second. */
const LOOK_AFTER_MS = 300;
/** The shell's read of who is signed in (`apps/stavka/README.md`, "Live view"). */
const IDENTITY_PATH = "/api/operator/me";

/** A write (anything but a GET) the tab sent, as the edge received it. */
export interface Write {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/** An `/api` request of the tab, as the edge received it. */
export interface Asked {
  readonly method: string;
  readonly path: string;
  readonly atMs: number;
  readonly body: unknown;
  /** Whether the edge is still to answer it; what it holds or refuses it never will. */
  open: boolean;
  /** The body of the app's answer when that was a refusal. */
  refusal: string | null;
}

const DIST = fileURLToPath(new URL("../../apps/stavka/dist/client/", import.meta.url));
const PAGE = fileURLToPath(new URL("./war-room-page.mjs", import.meta.url));

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const body = (request: IncomingMessage): Promise<Buffer> =>
  new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => done(Buffer.concat(chunks)));
    request.on("error", fail);
  });

/** The app Worker an edge stands in front of. */
export interface Upstream {
  readonly info: Pick<StackInfo, "appUrl">;
  readonly accessJwt: (identity: "owner") => Promise<string | null>;
  /** The app's whole work on one request of the tab; without it the app works on several at a time. */
  readonly inTurn?: <Answer>(work: () => Promise<Answer>) => Promise<Answer>;
}

/** The edge in front of an app Worker, for one tab. */
export class Edge {
  link: Link = "up";
  /** What happens to some requests only; `null` leaves a request to `link`. */
  fault: (method: string, path: string) => Link | null = () => null;
  /** Every write the tab sent, oldest first, whatever became of it. */
  readonly writes: Write[] = [];
  /** Every `/api` request of the tab, oldest first. */
  readonly asked: Asked[] = [];
  /**
   * By when the tab had the last session detail the edge delivered. A tab that
   * is busy, as at its start, reads an answer long after it was sent.
   */
  lastDetailAt: number | null = null;
  /** The tab has some turns of its own event loop, in which it reads what was delivered. */
  tabTurns: () => Promise<void> = () => Promise.resolve();
  /** How many requests of the tab the app is still to answer, or the tab to receive. */
  answering = 0;
  /** The app begins to work on an answer to the tab, or the tab has received one. */
  answeringChanged: () => Promise<void> = () => Promise.resolve();
  /** Whether the edge has delivered the signed-in identity to the tab. */
  signedIn = false;
  readonly #held = new Set<Socket>();
  /**
   * When each held read that the tab waits for and has not given up on
   * arrived: the session's, and the shell's read of who is signed in, without
   * which no page is shown.
   */
  readonly #heldReads = new Map<Socket, number>();
  /** Reads of the session detail that were passed on and that the tab does not have yet. */
  #underWay = 0;
  readonly #server: Server;
  readonly #detailPath: string;

  private constructor(server: Server, detailPath: string) {
    this.#server = server;
    this.#detailPath = detailPath;
  }

  /** How much later than now its answers say they were sent (`Date`, as Cloudflare adds it). */
  aheadMs = 0;

  get origin(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  static async open(stack: Upstream, session: string): Promise<Edge> {
    const server = createServer();
    const edge = new Edge(server, `/api/operator/sessions/${session}/factions/${FACTION}`);
    server.on("request", (request, response) => {
      void edge.#serve(stack, request, response).catch(() => response.destroy());
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return edge;
  }

  /** Whether a session detail is on its way to the tab, which a cut of the link does not stop. */
  get underWay(): boolean {
    return this.#underWay > 0;
  }

  async #serve(
    stack: Upstream,
    request: IncomingMessage,
    response: import("node:http").ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? "/", this.origin);
    if (url.pathname.startsWith("/api/")) {
      const method = request.method ?? "GET";
      const link = this.fault(method, url.pathname) ?? this.link;
      const atMs = Date.now();
      const sent = await body(request);
      const text = sent.toString("utf8");
      const write = { method, path: url.pathname, body: text === "" ? null : JSON.parse(text) };
      if (method !== "GET") this.writes.push(write);
      const asked: Asked = { ...write, atMs, open: link === "up", refusal: null };
      this.asked.push(asked);
      if (link === "hold") {
        const socket = request.socket;
        this.#held.add(socket);
        if (url.pathname === this.#detailPath || url.pathname === IDENTITY_PATH) {
          this.#heldReads.set(socket, Date.now());
          socket.once("close", () => this.#heldReads.delete(socket));
        }
        return;
      }
      if (link === "refuse") {
        request.socket.destroy();
        return;
      }
      if (link === "down") {
        // No time: a tab whose clock runs faster would be set back by every answer.
        // Bun sends its own `Date` unless there is one, and leaves out an empty one.
        response.setHeader("date", "");
        response.writeHead(502, { "content-type": "text/html" });
        response.end("<html><body>error code: 502</body></html>");
        return;
      }
      const detail = method === "GET" && url.pathname === this.#detailPath;
      if (detail) this.#underWay += 1;
      this.answering += 1;
      await this.answeringChanged();
      try {
        const headers: Record<string, string> = {};
        const type = request.headers["content-type"];
        if (typeof type === "string") headers["content-type"] = type;
        const jwt = await stack.accessJwt("owner");
        if (jwt !== null) headers["cf-access-jwt-assertion"] = jwt;
        const { inTurn = (work) => work() } = stack;
        const [upstream, bytes] = await inTurn(async () => {
          const answer = await fetch(`${stack.info.appUrl}${url.pathname}${url.search}`, {
            method,
            headers,
            ...(sent.length > 0 ? { body: new Uint8Array(sent) } : {}),
          });
          return [answer, Buffer.from(await answer.arrayBuffer())] as const;
        });
        if (upstream.status >= 400) asked.refusal = bytes.toString("utf8");
        const read = method === "GET" && upstream.status === 200;
        // Not in `writeHead`: Bun would send its own `Date` as well.
        response.setHeader("date", new Date(Date.now() + this.aheadMs).toUTCString());
        response.writeHead(upstream.status, {
          "content-type": upstream.headers.get("content-type") ?? "application/json",
          "content-length": bytes.length,
        });
        const delivered = new Promise<boolean>((done) => {
          response.once("close", () => done(response.writableFinished));
          response.end(bytes, () => done(true));
        });
        asked.open = false;
        if (!(await delivered) || !read) return;
        if (url.pathname === IDENTITY_PATH) this.signedIn = true;
        if (detail) {
          await this.tabTurns();
          this.lastDetailAt = Date.now();
        }
      } finally {
        if (detail) this.#underWay -= 1;
        this.answering -= 1;
        await this.answeringChanged();
      }
      return;
    }
    // The client's files; any other path is the single page.
    let file = join(DIST, url.pathname);
    if (url.pathname === "/" || extname(file) === "" || !existsSync(file)) {
      file = join(DIST, "index.html");
    }
    let bytes: Buffer | string = await readFile(file);
    if (extname(file) === ".js") {
      // happy-dom's module loader has no `import.meta`; Vite's preload helper
      // reads it to resolve a lazy chunk, which it can as well from the file's URL.
      bytes = bytes
        .toString("utf8")
        .replaceAll("import.meta.resolve", "undefined")
        .replaceAll("import.meta.url", JSON.stringify(`${this.origin}${url.pathname}`));
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(bytes);
  }

  /** When the last read the edge holds, and the tab still waits for, arrived. */
  lastHeldRead(): number | null {
    let last: number | null = null;
    for (const at of this.#heldReads.values()) last = Math.max(last ?? at, at);
    return last;
  }

  async close(): Promise<void> {
    for (const socket of this.#held) socket.destroy();
    this.#held.clear();
    this.#server.closeAllConnections();
    await new Promise<void>((done) => this.#server.close(() => done()));
  }
}

/** The page as someone working with it finds it, by sight, by keyboard or by screen reader. */
export interface Look {
  /** The browser tab's title. */
  readonly title: string;
  readonly path: string;
  /** All the text on the page. */
  readonly text: string;
  /**
   * The strip's cells `In control` and `View`; `null` outside a war room, and
   * `view` also while the view is current, which the strip does not say.
   */
  readonly control: string | null;
  readonly view: string | null;
  /** What hovering over the strip's mission says: its map, epoch and doctrine. */
  readonly mission: string | null;
  readonly dialog: { readonly title: string; readonly text: string } | null;
  /** The buttons, links and fields that can be used now, by accessible name; those of an open dialog only. */
  readonly controls: ReadonlyArray<string>;
  /** Those of the whole page that assistive technology cannot name or reach. */
  readonly nameless: ReadonlyArray<string>;
  /** Where the keyboard is: the focused element's name, or `null` when it is nowhere. */
  readonly focus: string | null;
  /** The names of what Tab goes through from the top, in the open dialog when there is one. */
  readonly stops: ReadonlyArray<string>;
  /** The texts the page's alerts have had since the last look, each once. */
  readonly alerts: ReadonlyArray<string>;
  /** The texts of the page's status regions that came into a region already there: a screen reader says only those. */
  readonly heard: ReadonlyArray<string>;
  /** The names of the elements in the war room's open tab, each once. */
  readonly panel: ReadonlyArray<string>;
}

/** A marker of the map, by its accessible name; `y` counts down from the top edge. */
export interface Marker {
  readonly name: string;
  readonly x: number;
  readonly y: number;
}

/** The tab: `war-room-page.mjs` under Node, one JSON line per command. */
export class Tab {
  readonly #child: ChildProcess;
  readonly #lines: Interface;
  readonly #answers: Array<(line: string) => void> = [];
  #stderr = "";
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(child: ChildProcess) {
    this.#child = child;
    this.#lines = createInterface({ input: child.stdout! });
    this.#lines.on("line", (line) => this.#answers.shift()?.(line));
    child.stderr!.on("data", (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString("utf8")).slice(-4000);
    });
  }

  /**
   * `speed`: how many times faster than the wall the tab's clock and timers
   * run (`readsThrough`); `aheadMs`: how far ahead of the wall its clock starts.
   */
  static async open(url: string, speed = 1, aheadMs = 0): Promise<Tab> {
    if (!existsSync(join(DIST, "index.html"))) {
      throw new Error(`no built client in ${DIST}: run pnpm build first`);
    }
    const child = spawn(
      "node",
      [PAGE, url, join(DIST, "index.html"), String(speed), String(aheadMs)],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const tab = new Tab(child);
    await tab.#next("start");
    return tab;
  }

  #next(what: string): Promise<string> {
    return new Promise((done, fail) => {
      const exited = (code: number | null) =>
        fail(new Error(`the tab exited (${code}) during ${what}: ${this.#stderr}`));
      this.#child.once("exit", exited);
      this.#answers.push((line) => {
        this.#child.off("exit", exited);
        done(line);
      });
    });
  }

  #send<A>(command: Record<string, unknown>): Promise<A> {
    const run = this.#queue.then(async () => {
      const answer = this.#next(String(command["op"]));
      this.#child.stdin!.write(`${JSON.stringify(command)}\n`);
      return JSON.parse(await answer) as A;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  read(): Promise<Shown> {
    return this.#send<Shown>({ op: "read" });
  }

  look(): Promise<Look> {
    return this.#send<Look>({ op: "look" });
  }

  /** The markers of the war room's map. */
  async markers(): Promise<ReadonlyArray<Marker>> {
    return (await this.#send<{ readonly markers: ReadonlyArray<Marker> }>({ op: "markers" }))
      .markers;
  }

  /**
   * Presses the control with this name, in the open dialog when there is one,
   * or with `like` the first whose name the pattern finds; `false` when it
   * is not to be had.
   */
  async press(name: string, like = false): Promise<boolean> {
    return (await this.#send<{ readonly pressed: boolean }>({ op: "press", name, like })).pressed;
  }

  /** Types over the `nth` field with this name; `false` when it is not to be had. */
  async fill(name: string, nth: number, value: string): Promise<boolean> {
    return (await this.#send<{ readonly filled: boolean }>({ op: "fill", name, nth, value }))
      .filled;
  }

  /** Presses a key where the keyboard is; the name of what it is on afterwards. */
  async key(key: string): Promise<string | null> {
    return (await this.#send<{ readonly focus: string | null }>({ op: "key", key })).focus;
  }

  /** The page has some turns of its own event loop, however long the machine takes over them. */
  async rest(): Promise<void> {
    await this.#send({ op: "rest" });
  }

  /**
   * A tab with a speed of its own reads through this edge: its clock runs no
   * faster than the wall while the app works on an answer, until the tab has
   * read it. Without that, a machine that takes 3 s over an answer uses up the
   * 8 s a read of the war room may take in a tab three times as fast.
   */
  readsThrough(edge: Edge): void {
    edge.answeringChanged = async () => {
      if (edge.answering === 0) await this.rest();
      // Another request may have come during that rest.
      await this.#send({ op: "answering", on: edge.answering > 0 });
    };
  }

  /** What the page's clock says. */
  async now(): Promise<number> {
    return (await this.#send<{ readonly now: number }>({ op: "clock" })).now;
  }

  /** `ms` pass by the page's clock. */
  async passes(ms: number): Promise<void> {
    const end = (await this.now()) + ms;
    while ((await this.now()) < end) await sleep(20);
  }

  /** The page's clock goes on by `ms` at once, as over a night with the machine asleep. */
  async later(ms: number): Promise<void> {
    await this.#send({ op: "later", ms });
  }

  async visibility(hidden: boolean): Promise<void> {
    await this.#send({ op: "visibility", hidden });
  }

  async close(): Promise<void> {
    if (this.#child.exitCode === null) {
      await Promise.race([this.#send({ op: "close" }), sleep(2_000)]);
      this.#child.kill();
    }
    this.#lines.close();
  }
}

/**
 * The tab has the answer to all it asked for, with the reads that follow a
 * write's answer, and had its turns to show it, however long the machine takes
 * over that. What the edge holds or refuses gets no answer.
 */
export const settled = async (at: { readonly edge: Edge; readonly tab: Tab }): Promise<void> => {
  const { edge, tab } = at;
  for (;;) {
    const count = edge.asked.length;
    const answered = edge.asked.every(({ open }) => !open);
    await tab.rest();
    if (answered && edge.asked.length === count) return;
  }
};

export interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly edge: Edge;
  readonly tab: Tab;
  serverTick: number;
  lastTickAt: number;
  hidden: boolean;
  /** When the tab was last shown, or hidden. */
  visibleSince: number;
  hiddenSince: number;
  /**
   * Since when the API has been reachable and the tab visible, and by when
   * the tab must be LIVE again; `null` while not.
   */
  steady: { readonly since: number; readonly liveBy: number } | null;
}

const EPOCH = 1;

/**
 * When a requirement falls due, `null` while it does not apply. None does while
 * a read is on its way to the tab: what the tab shows next hangs on that one.
 */
const dueTimes = (
  trial: Trial,
  timings: Timings,
): { readonly live: number | null; readonly notLive: number | null } => {
  if (trial.edge.underWay) return { live: null, notLive: null };
  const live =
    trial.steady === null
      ? null
      : Math.max(trial.steady.liveBy, trial.lastTickAt + timings.tickShownMs);
  const lastOk = trial.edge.lastDetailAt;
  const notLive =
    trial.hidden || trial.edge.link === "up"
      ? null
      : Math.max(trial.visibleSince + timings.settleMs, (lastOk ?? 0) + timings.honestMs);
  return { live, notLive };
};

const dueNow = (trial: Trial, timings: Timings): Due => {
  const now = Date.now();
  const { live, notLive } = dueTimes(trial, timings);
  return {
    live: live !== null && now >= live,
    notLive: notLive !== null && now >= notLive,
  };
};

/** Whether the tab already shows what will be required of it. */
const shows = (trial: Trial, timings: Timings, shown: Shown): boolean => {
  const { live, notLive } = dueTimes(trial, timings);
  if (live !== null) return shown.view === "LIVE" && shown.tick === trial.serverTick;
  if (notLive !== null) return shown.view !== null && shown.view !== "LIVE";
  return false;
};

/**
 * Lets time pass: until the next requirement falls due, or less once the tab
 * already shows what it requires; one read interval when every requirement
 * already fell due.
 */
const watch = async (trial: Trial, timings: Timings): Promise<Shown> => {
  const started = Date.now();
  const { live, notLive } = dueTimes(trial, timings);
  const pending = [live, notLive].filter((at): at is number => at !== null && at > started);
  const next = pending.length === 0 ? null : Math.min(...pending);
  for (;;) {
    const shown = await trial.tab.read();
    const now = Date.now();
    if (now - started >= WATCH_MS) return shown;
    if (next === null) {
      if (now - started >= IDLE_WATCH_MS) return shown;
    } else if (now >= next + LOOK_AFTER_MS || shows(trial, timings, shown)) {
      return shown;
    }
    await sleep(POLL_MS);
  }
};

/** The API became reachable or the tab visible: whether both are now, and by which bound. */
const restate = (trial: Trial, timings: Timings, cause: "show" | "heal" | "open"): void => {
  const steady = !trial.hidden && trial.edge.link === "up";
  if (!steady) {
    trial.steady = null;
    return;
  }
  if (trial.steady !== null) return;
  const now = Date.now();
  const longAway = cause === "show" && now - trial.hiddenSince >= timings.hiddenAtLeastMs;
  if (cause === "open" || longAway) {
    trial.steady = { since: now, liveBy: now + timings.afterShowMs };
    return;
  }
  // A read the edge still holds is never answered: the tab has to give up on it first.
  const held = trial.edge.lastHeldRead();
  const cancelled = held === null ? now : Math.max(now, held + timings.readTimeoutMs);
  trial.steady = { since: now, liveBy: cancelled + timings.recoverMs };
};

const tick = async (trial: Trial): Promise<void> => {
  const next = trial.serverTick + 1;
  const reply = await trial.stack.game("tick", {
    ...deltaTick({ epoch: EPOCH, tickId: next, sinceTick: trial.serverTick }),
    session_id: trial.session,
  });
  if (reply.status !== 200) throw new Error(`tick ${next} answered ${reply.status}`);
  trial.serverTick = next;
  trial.lastTickAt = Date.now();
};

/**
 * The war room of a new session in a tab of its own. Its first tick has a
 * squad the Commander commands and one a player has taken.
 */
export const warRoomHost = (timings: Timings) =>
  host<Trial, Call, Shown, Snap>({
    async open() {
      const stack = await stavka();
      const session = stack.nextSession();
      const connected = await stack.game("connect", { ...connect(EPOCH), session_id: session });
      if (connected.status !== 200) throw new Error(`connect answered ${connected.status}`);
      // `controllable: false`: a player has the squad (`packages/protocol/README.md`).
      const taken = { ...group("g-bravo", 1), controllable: false };
      const first = await stack.game("tick", {
        ...fullTick({ epoch: EPOCH, tickId: 0, groups: [group("g-alpha", 0), taken] }),
        session_id: session,
      });
      if (first.status !== 200) throw new Error(`the first tick answered ${first.status}`);
      const edge = await Edge.open(stack, session);
      const tab = await Tab.open(`${edge.origin}/sessions/${session}/${FACTION}`);
      edge.tabTurns = () => tab.rest();
      const now = Date.now();
      const trial: Trial = {
        stack,
        session,
        edge,
        tab,
        serverTick: 0,
        lastTickAt: now,
        hidden: false,
        visibleSince: now,
        hiddenSince: now,
        steady: null,
      };
      restate(trial, timings, "open");
      return trial;
    },
    async act(trial, call) {
      if (call.as === "tick") {
        await tick(trial);
      } else if (call.as === "link") {
        trial.edge.link = call.link;
        restate(trial, timings, "heal");
      } else if (call.as === "visibility") {
        if (call.hidden !== trial.hidden) {
          trial.hidden = call.hidden;
          if (call.hidden) trial.hiddenSince = Date.now();
          else trial.visibleSince = Date.now();
          await trial.tab.visibility(call.hidden);
          restate(trial, timings, "show");
        }
      } else {
        return watch(trial, timings);
      }
      return trial.tab.read();
    },
    async observe(trial) {
      // What was due before the tab is looked at, however long that takes. A tab
      // that stood still first does what fell due meanwhile, as its owner sees it.
      const due = dueNow(trial, timings);
      await trial.tab.rest();
      const shown = await trial.tab.read();
      return { shown, signedIn: trial.edge.signedIn, serverTick: trial.serverTick, due };
    },
    async close(trial) {
      await trial.tab.close();
      await trial.edge.close();
      await trial.stack.game("disconnect", {
        protocol_version: 1,
        session_id: trial.session,
        faction: FACTION,
        mission_epoch: EPOCH,
        reason: "trial_over",
      });
    },
  });
