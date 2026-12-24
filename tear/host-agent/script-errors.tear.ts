// Pass 1. What the agent makes of the errors in the addon's scripts
// (`host/agent/README.md`, "Script errors"; `packages/host-api/README.md`,
// `ServerStatus.script_errors`). The game server writes an error as a block of
// lines, in one burst or in two, and the owner reads the status meanwhile.
//
// - each-error-counted-once: `count` is how many errors of the addon's scripts
//   the running server process wrote, however often the status is read, the
//   agent starts again or is updated from 0.6.2, whose record of the log has no
//   count. Errors of the game's own scripts and of the development-only addon
//   do not count, and text of a player or of another log line is none. When
//   lines went by unread, `partial` says that there may have been more.
// - the-last-one-told: `last` has its time, the engine's reason and the
//   innermost place in the addon's scripts, and nothing else of the log.
// - reads-stay-short: however long the log is, a status reads the newest 5 000
//   lines of it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Choice, choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";

/** Whose script fails: the addon's, the game's that the addon called, or somebody else's. */
const STACKS = {
  addon: ["Stavka/StavkaRuntime.c:467 Function Fail", "Stavka/StavkaRuntime.c:292 Function Update"],
  "called by it": ["AI/SCR_AIGroup.c:1204 Function Add", "Stavka/StavkaHq.c:88 Function Select"],
  "below a tool": [
    "StavkaTools/StavkaSmoke.c:12 Function Fail",
    "Stavka/StavkaHq.c:91 Function Select",
  ],
  "of a tool": ["StavkaTools/StavkaSmoke.c:283 Function Begin"],
  "of the game": ["AI/SCR_AIGroup.c:1204 Function Add", "AI/SCR_AIGroup.c:88 Function OnTick"],
} as const;
type Whose = keyof typeof STACKS;
const WHOSE = Object.keys(STACKS) as ReadonlyArray<Whose>;
/** Where the addon is on the stack of each, as the owner is told. */
const PLACES: Partial<Record<Whose, { readonly file: string; readonly line: number }>> = {
  addon: { file: "scripts/Game/Stavka/StavkaRuntime.c", line: 467 },
  "called by it": { file: "scripts/Game/Stavka/StavkaHq.c", line: 88 },
  "below a tool": { file: "scripts/Game/Stavka/StavkaHq.c", line: 91 },
};

const REASONS = ["NULL pointer to instance. Variable 'group'", "Division by zero"] as const;

/** The block as game 1.9.0.47 writes it to the container's log. */
const block = (whose: Whose, reason: string): ReadonlyArray<string> => [
  "  SCRIPT    (E): Virtual Machine Exception",
  "",
  `Reason: ${reason}`,
  "",
  "Class:      'StavkaRuntime'",
  "Function: 'Fail'",
  "Stack trace:",
  ...STACKS[whose].map((place) => `scripts/Game/${place}`),
];

/** What is no error of the addon, whatever stands in it. */
const HARMLESS = [
  "SCRIPT    (E): [Stavka] Request rejected: path=/api/tick status=400",
  "scripts/Game/Stavka/StavkaHq.c:91 Function Select",
  "SCRIPT       : Player 'SCRIPT    (E): Virtual Machine Exception' joined",
  "scripts/Game/Stavka/StavkaHq.c:91 Function Select",
  "SCRIPT       : [Stavka] Order: spawn_group",
];

type Act =
  | {
      readonly op: "error";
      readonly whose: Whose;
      readonly reason: number;
      /** The game's burst ends after so many lines of the block, and the status is read before the next. */
      readonly cut: number;
      /** The next line comes in the same millisecond as the last one that was read. */
      readonly same: boolean;
    }
  | { readonly op: "harmless" }
  /** The server goes on for some minutes, or longer than one read reaches back, after an error. */
  | { readonly op: "goes-on"; readonly lines: 3000 | 6000 }
  | { readonly op: "server"; readonly to: "stop" | "restart" }
  /** The agent's container starts again, on its own record or on that of 0.6.2. */
  | { readonly op: "agent"; readonly was: "0.7.0" | "0.6.2" };

interface Last {
  readonly at_ms: number;
  readonly reason: string;
  readonly file: string;
  readonly line: number;
}
interface Told {
  readonly count: number;
  readonly partial: boolean;
  readonly last: Last | null;
}
interface Trial {
  readonly agent: Agent;
}
interface Snap {
  readonly told: Told | null;
  /** The longest read of the log for one status. */
  readonly read: number;
}

const readStatus = async ({ agent }: Trial): Promise<Snap> => {
  const before = agent.podman.logReads.length;
  const { body } = await agent.request("GET", "/v1/server");
  return {
    told: (body as { readonly script_errors: Told | null }).script_errors,
    read: Math.max(0, ...agent.podman.logReads.slice(before)),
  };
};

const NOISE = "SCRIPT       : [Stavka] Snapshot acknowledged: tick=60";

const agent = host<Trial, Act, number, Snap>({
  async open(ctx) {
    return { agent: await Agent.start(ctx.seed) };
  },
  /** When the first line that was written got into the log. */
  async act(trial, action) {
    const { podman } = trial.agent;
    const log = podman.container(SERVER)?.log ?? [];
    const last = log.at(-1)?.atMs ?? 0;
    const at = Math.max(last, Date.now());
    const write = (texts: ReadonlyArray<string>, atMs: number) => {
      for (const text of texts) log.push({ atMs, text });
    };
    switch (action.op) {
      case "error": {
        const lines = block(action.whose, REASONS[action.reason] ?? "");
        const first = action.same ? last : at;
        write(lines.slice(0, action.cut), first);
        await readStatus(trial);
        write([...lines.slice(action.cut), NOISE], action.same ? last : at);
        return first;
      }
      case "harmless":
        write(HARMLESS, at);
        return at;
      case "goes-on":
        write(block("addon", REASONS[0]), at);
        // Not so many lines in one millisecond as one read of the log takes.
        for (let line = 0; line < action.lines; line++) {
          log.push({ atMs: at + Math.floor(line / 100), text: NOISE });
        }
        return at;
      case "server":
        await trial.agent.request("POST", `/v1/server/${action.to}`);
        return at;
      case "agent": {
        await trial.agent.kill();
        if (action.was === "0.6.2") {
          // `BridgeScan` of `host/agent/src/bridge.ts` at b9335824 has the other fields.
          const file = join(trial.agent.data, "agent", "bridge.json");
          const record = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
          delete record["scanned_lines"];
          delete record["script_errors"];
          writeFileSync(file, JSON.stringify(record));
        }
        await trial.agent.restart();
        return at;
      }
    }
  },
  observe: readStatus,
  close: (trial) => trial.agent.close(),
});

interface State {
  running: boolean;
  /** Lines the server process wrote, about: the agent's first read is of the newest 40 000. */
  lines: number;
  /** Every error of the addon's scripts in the log of the process. */
  errors: Last[];
  /** Those of them the agent could read. */
  seen: Last[];
  partial: boolean;
}

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-script-errors",
  maxSteps: 10,
  hosts: { agent },
  state: () => ({ running: false, lines: 0, errors: [], seen: [], partial: false }),
  choices: (w): Choice<Act>[] =>
    !w.state.running
      ? [choice<Act>({ op: "server", to: "restart" })]
      : [
          generated<Act>(
            "error",
            g.object({
              op: "error" as const,
              whose: g.element(WHOSE),
              reason: g.element([0, 1]),
              cut: g.element([0, 1, 4, 7, 8]),
              same: g.element([true, false]),
            }) as never,
            8,
          ),
          choice<Act>({ op: "harmless" }),
          ...(w.state.lines > 30_000
            ? []
            : ([3000, 6000] as const).map((lines) => choice<Act>({ op: "goes-on", lines }))),
          choice<Act>({ op: "server", to: "stop" }),
          choice<Act>({ op: "server", to: "restart" }),
          choice<Act>({ op: "agent", was: "0.7.0" }),
          choice<Act>({ op: "agent", was: "0.6.2" }),
        ],
  act(w, action) {
    w.hosts.agent.send(action);
  },
  reply(w, sent, raw) {
    const action = sent.action as Act;
    const { state } = w;
    switch (action.op) {
      case "error":
      case "goes-on": {
        const place = PLACES[action.op === "error" ? action.whose : "addon"];
        if (place === undefined) return;
        const reason = REASONS[action.op === "error" ? action.reason : 0] ?? "";
        const error = { at_ms: raw as number, reason, ...place };
        state.errors.push(error);
        if (action.op === "goes-on" && action.lines > 5000) state.partial = true;
        else state.seen.push(error);
        if (action.op === "goes-on") state.lines += action.lines;
        return;
      }
      case "server":
        Object.assign(state, { lines: 0, errors: [], seen: [], partial: false });
        state.running = action.to === "restart";
        return;
      case "agent":
        // The first read of 0.7.0 goes back to the start of the process.
        if (action.was === "0.6.2") {
          state.seen = [...state.errors];
          state.partial = false;
        }
        return;
      case "harmless":
        return;
    }
  },
  check(w) {
    const { running, seen, partial } = w.state;
    const { told, read } = w.snapshots.agent;
    if (!running) {
      expect(told, "each-error-counted-once").toEqual(null);
      return;
    }
    expect({ count: told?.count, partial: told?.partial }, "each-error-counted-once").toEqual({
      count: seen.length,
      partial,
    });
    expect(told?.last, "the-last-one-told").toEqual(seen.at(-1) ?? null);
    expect(read <= 5000, "reads-stay-short").toEqual(true);
  },
});
