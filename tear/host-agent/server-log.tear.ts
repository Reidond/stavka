// Pass 1. What the agent reads out of the server's log (`host/agent/README.md`
// "The bridge's state"; `packages/host-api/README.md`, "Logs are filtered and
// bounded on the host"): the server writes lines, the owner reads them back.
//
// - newest-matching-lines: a read returns the newest `limit` lines that match
//   the level and the text, oldest first. `error` is error lines, `warning`
//   warnings and errors, `all` everything; `contains` ignores case.
// - truncated-when-dropped: `truncated` says that older matching lines were
//   left out, or that the log is longer than what the agent searches.
// - newest-player-count: the status shows the count of the newest statistics line.
import {
  assert,
  choice,
  type Choice,
  expect,
  g,
  generated,
  host,
  knownBug,
  test,
} from "@anomaly/tear/mbt";

import { Agent, type Reply } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";

const LINES = {
  error: "SCRIPT    (E): Depot Alpha did not load",
  warning: "SCRIPT    (W): Depot Alpha is low on fuel",
  info: "SCRIPT       : depot ready",
  "players 0": "DEFAULT      : FPS: 59.9, frame time (avg: 16.7 ms), Mem: 1 kB, Player: 0, AI: 54",
  "players 3": "DEFAULT      : FPS: 59.9, frame time (avg: 16.7 ms), Mem: 1 kB, Player: 3, AI: 54",
  "players 12": "DEFAULT      : FPS: 59.9, frame time (avg: 16.7 ms), Mem: 1 kB, Player: 12, AI: 9",
} as const;
type Line = keyof typeof LINES;
const NAMES = Object.keys(LINES) as ReadonlyArray<Line>;

/** A line that matters to nobody, of which a busy server writes thousands an hour. */
const NOISE = "SCRIPT       : [Stavka] Order: spawn_group";
/** The least the agent searches. */
const SEARCHED = 5000;

type Act =
  | { readonly op: "write"; readonly lines: ReadonlyArray<Line> }
  /** The server goes on for half an hour, or for some hours. */
  | { readonly op: "go-on"; readonly lines: 6000 | 41_000 }
  | {
      readonly op: "read";
      readonly level: "error" | "warning" | "all";
      readonly limit: number;
      readonly contains: string | null;
    };

interface Snap {
  /** The log of the server process, as the stand-in for Podman holds it, without the noise. */
  readonly log: ReadonlyArray<string>;
  /** How many lines it has with the noise. */
  readonly length: number;
  readonly players: unknown;
}

const agent = host<Agent, Act, Reply, Snap>({
  async open(ctx) {
    const opened = await Agent.start(ctx.seed);
    await opened.request("POST", "/v1/server/start");
    return opened;
  },
  async act(trial, action) {
    if (action.op === "write") {
      const log = trial.podman.container(SERVER)?.log;
      for (const line of action.lines) log?.push({ atMs: Date.now(), text: LINES[line] });
      return { status: 0, body: null };
    }
    if (action.op === "go-on") {
      const log = trial.podman.container(SERVER)?.log;
      for (let line = 0; line < action.lines; line++) log?.push({ atMs: Date.now(), text: NOISE });
      log?.push({ atMs: Date.now(), text: LINES["players 0"] });
      return { status: 0, body: null };
    }
    const query = new URLSearchParams({ level: action.level, limit: String(action.limit) });
    if (action.contains !== null) query.set("contains", action.contains);
    const reply = await trial.request("GET", `/v1/logs?${query}`);
    const page = reply.body as { lines?: ReadonlyArray<{ text: string }>; truncated?: unknown };
    return {
      status: reply.status,
      body: { lines: page.lines?.map((line) => line.text), truncated: page.truncated },
    };
  },
  async observe(trial) {
    const status = await trial.request("GET", "/v1/server");
    const log = trial.podman.container(SERVER)?.log ?? [];
    return {
      log: log.map((line) => line.text).filter((text) => text !== NOISE),
      length: log.length,
      players: (status.body as { player_count?: unknown }).player_count,
    };
  },
  close: (trial) => trial.close(),
});

const matches = (text: string, read: Extract<Act, { op: "read" }>): boolean => {
  const level = text.includes("(E)") ? "error" : text.includes("(W)") ? "warning" : "info";
  if (read.level === "error" && level !== "error") return false;
  if (read.level === "warning" && level === "info") return false;
  return read.contains === null || text.toLowerCase().includes(read.contains.toLowerCase());
};

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-server-log",
  maxSteps: 8,
  hosts: { agent },
  choices: (w): Choice<Act>[] => [
    ...(w.snapshots.agent.length < SEARCHED
      ? ([6000, 41_000] as const).map((lines) => choice<Act>({ op: "go-on", lines }))
      : []),
    generated<Act>(
      "write",
      g.object({
        op: "write" as const,
        lines: g.array(g.element(NAMES), { minLen: 1, maxLen: 5 }),
      }) as never,
    ),
    generated<Act>(
      "read",
      g.object({
        op: "read" as const,
        level: g.element(["error", "warning", "all"] as const),
        limit: g.element([1, 2, 3, 100]),
        // The model does not keep the noise, so it asks for none.
        contains: g.element(
          w.snapshots.agent.length > w.snapshots.agent.log.length
            ? ["depot", "ALPHA"]
            : [null, "depot", "ALPHA"],
        ),
      }) as never,
      2,
    ),
  ],
  act(w, action) {
    w.hosts.agent.send(action);
  },
  reply(w, sent, raw) {
    const read = sent.action as Act;
    if (read.op !== "read") return;
    const reply = raw as Reply;
    const { lines, truncated } = reply.body as {
      lines: ReadonlyArray<string>;
      truncated: unknown;
    };
    const { log, length } = w.snapshots.agent;
    const matching = log.filter((text) => matches(text, read));
    if (length > SEARCHED && lines.length < matching.length && truncated === false) {
      knownBug("a-cut-search-says-so", { issue: "https://github.com/Reidond/stavka/issues/194" });
      return;
    }
    const all = Math.min(read.limit, matching.length);
    // Only of a long log may the agent have found less than there is.
    const found = length > SEARCHED ? Math.min(all, lines.length) : all;
    expect(lines, "newest-matching-lines").toEqual(found === 0 ? [] : matching.slice(-found));
    assert(
      truncated === matching.length > found || (truncated === true && length > SEARCHED),
      "truncated-when-dropped",
      `${found} of ${matching.length} matching lines came back, truncated: ${String(truncated)}`,
    );
  },
  check(w) {
    const { log, players } = w.snapshots.agent;
    const counts = log.flatMap((text) => /, Player: (\d+), /.exec(text)?.[1] ?? []);
    expect(players, "newest-player-count").toEqual(Number(counts.at(-1)));
  },
});
