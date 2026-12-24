// Pass 1. What the owner is told of errors in the addon's scripts during an
// evening (`packages/host-api/README.md`, `ServerStatus.script_errors`;
// `apps/stavka/README.md`, "The alarm"). The game server writes them to its
// log; the Host page, `stavka host status` and the alarm lead through the built
// app to the built agent, which counts them. The session has a grant, so the
// alarm watches it.
//
// - the-page-tells-them, the-command-tells-them: none is one word; otherwise how
//   many there were since the server started, the time, the reason and the
//   place of the last, and that the game goes on. "At least" when the agent
//   could not read all of the log. Nothing at all while the server is stopped
//   or while the agent is one from before the count.
// - rings-only-while-new: the alarm names them for five minutes after the last
//   one, and a run of the schedule fails then.
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { Agent } from "../host-agent/support/agent.ts";
import { SERVER } from "../host-agent/support/fake-podman.ts";
import { accepted, startMission } from "../support/owner-tab.ts";
import { FACTION, stavka, type Stack } from "../support/stack.ts";
import { Follow } from "../support/stavka-follow.ts";
import { Tunnel } from "../support/tunnel.ts";
import { Edge, settled, Tab } from "../support/war-room.ts";
import { disconnect } from "../support/wire.ts";

const MINUTE_MS = 60_000;
const REASON = "NULL pointer to instance. Variable 'group'";
const PLACES = {
  addon: "scripts/Game/Stavka/StavkaRuntime.c:467",
  game: "scripts/Game/AI/SCR_AIGroup.c:1204",
} as const;
type Whose = keyof typeof PLACES;

type Act =
  | { readonly op: "error"; readonly whose: Whose }
  /** An error of the addon, and then more lines than one read of the log has. */
  | { readonly op: "unread" }
  | { readonly op: "later"; readonly minutes: 3 | 6 }
  | { readonly op: "server"; readonly to: "stop" | "restart" }
  | { readonly op: "agent"; readonly older: boolean }
  | { readonly op: "stavka host status" };

interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly agent: Agent;
  readonly tunnel: Tunnel;
  readonly edge: Edge;
  readonly tab: Tab;
  epoch: number;
}

interface Snap {
  /** What the page says of script errors. */
  readonly page: string | null;
  readonly rings: boolean;
  readonly outcome: string;
}

const path = (trial: Trial) => `/sessions/${trial.session}/factions/${FACTION}`;

const block = (whose: Whose): ReadonlyArray<string> => [
  "  SCRIPT    (E): Virtual Machine Exception",
  "",
  `Reason: ${REASON}`,
  "",
  "Class:      'StavkaRuntime'",
  "Function: 'Fail'",
  "Stack trace:",
  `${PLACES[whose]} Function Fail`,
];
const NOISE = "SCRIPT       : [Stavka] Snapshot acknowledged: tick=60";

/** From the word on the page to the time of the last one. */
const TOLD =
  /(Script errors in the addon.*?so far, the last at .*?\d(?::\d\d){2})|Script errors:?\s*(None[^\n]*?)(?=Container|\n)/s;

/** The Host page, opened anew. */
const hostPage = async (trial: Trial): Promise<string> => {
  for (const page of ["Sessions", "Host"]) {
    await trial.tab.press(page);
    await settled(trial);
  }
  return (await trial.tab.look()).text;
};

const command = async (stack: Stack): Promise<string> => {
  const run = await Follow.start(stack, ["host", "status"]);
  while (run.exit === null) await new Promise((done) => setTimeout(done, 10));
  await run.close();
  if (run.exit !== 0) throw new Error(`stavka host status: ${run.stderr}`);
  return run.stdout;
};

const toldIn = (text: string): string | null => {
  const [, errors, none] = TOLD.exec(text) ?? [];
  if (errors === undefined && none === undefined) {
    return /script errors?\b/i.test(text) ? text : null;
  }
  return (errors ?? none ?? "").replace(/\s+/g, " ").trim();
};

/** What a command answered, or the time of the first line that was written. */
type Reply = { readonly said: string | null } | { readonly at: number };

const evening = host<Trial, Act, Reply, Snap>({
  async open(ctx) {
    const stack = await stavka();
    const agent = await Agent.start(ctx.seed, { bearer: stack.info.hostBearer });
    const tunnel = await Tunnel.start(agent.url);
    await stack.hostAgentAt(tunnel.url);
    const session = stack.nextSession();
    const edge = await Edge.open(stack, session);
    const tab = await Tab.open(`${edge.origin}/`);
    const trial: Trial = { stack, session, agent, tunnel, edge, tab, epoch: 0 };
    await accepted("start", stack.operator("POST", "/host/server/start"));
    await startMission(trial, "squads");
    await accepted(
      "the grant",
      stack.operator("PUT", `${path(trial)}/grant`, {
        mission_epoch: trial.epoch,
        request_budget: 100,
        expires_at_ms: Date.now() + 60 * MINUTE_MS,
      }),
    );
    return trial;
  },
  async act({ stack, agent, tunnel }, action) {
    const server = agent.podman.container(SERVER);
    if (server === undefined) throw new Error("no game server");
    const at = Math.max(server.log.at(-1)?.atMs ?? 0, Date.now());
    switch (action.op) {
      case "error":
      case "unread":
        for (const text of block(action.op === "error" ? action.whose : "addon")) {
          server.log.push({ atMs: at, text });
        }
        for (let line = 0; line < (action.op === "error" ? 1 : 6000); line++) {
          server.log.push({ atMs: at + Math.floor(line / 100), text: NOISE });
        }
        break;
      case "later":
        // What was written stays, and is so much older.
        server.startedAtMs = (server.startedAtMs ?? 0) - action.minutes * MINUTE_MS;
        server.log = server.log.map(({ atMs, text }) => ({
          atMs: atMs - action.minutes * MINUTE_MS,
          text,
        }));
        break;
      case "server":
        await accepted(action.to, stack.operator("POST", `/host/server/${action.to}`));
        break;
      case "agent":
        tunnel.unknown = action.older ? ["script_errors"] : [];
        break;
      case "stavka host status":
        return { said: toldIn(await command(stack)) };
    }
    return { at };
  },
  async observe(trial) {
    const [page, alarm, outcome] = await Promise.all([
      hostPage(trial),
      trial.stack.operator("GET", "/alarm"),
      trial.stack.scheduledRun(),
    ]);
    const { troubles } = alarm.body as { troubles: ReadonlyArray<{ readonly name: string }> };
    return {
      page: toldIn(page),
      rings: troubles.some(({ name }) => name === "scripts"),
      outcome,
    };
  },
  async close(trial) {
    await trial.tab.close();
    await trial.edge.close();
    await trial.stack.operator("DELETE", `${path(trial)}/grant`);
    await trial.stack.game("disconnect", {
      ...disconnect(trial.epoch, "trial_over"),
      session_id: trial.session,
    });
    await trial.stack.hostAgentAt(null);
    await trial.tunnel.close();
    await trial.agent.close();
  },
});

interface State {
  running: boolean;
  older: boolean;
  /** When each error of the addon was written, and those the agent read. */
  errors: number[];
  seen: number[];
  partial: boolean;
  unread: number;
  /** The minutes that passed since the last one it read. */
  minutes: number;
  /** Nothing happened since the owner last ran the command. */
  commanded: boolean;
}

/** What the owner is to be told, with the last one's minute and second for its time. */
const told = ({
  running,
  older,
  seen,
  partial,
}: Pick<State, "running" | "older" | "partial"> & {
  readonly seen: ReadonlyArray<number>;
}): string | null => {
  const last = seen.at(-1);
  if (!running || older) return null;
  if (last === undefined) return partial ? "None in the part of the log the host read" : "None";
  const many = `${partial ? "At least " : ""}${seen.length} script error${seen.length === 1 ? "" : "s"}`;
  const at = new Date(last).toISOString().slice(13, 19);
  return `Script errors in the addon since the server started. The last one: ${REASON} (${PLACES.addon}). The game goes on: an error ends only the function it happens in. ${many} so far, the last at ${at}`;
};

/**
 * The same without the date and the hour, which are those of the reader's own
 * place. On the page each of the three sentences stands in an element of its own.
 */
const plain = (text: string | null): string | null =>
  text
    ?.replace(/(server started|happens in)[. ]*/g, "$1. ")
    .replace(/(the last at )[^:]*(:\d\d:\d\d)$/, "$1$2") ?? null;

const FRESH = { errors: [], seen: [], partial: false, unread: 0, minutes: 0 };

export default test<Act, State, { evening: typeof evening }>({
  id: "app-script-errors",
  maxSteps: 7,
  hosts: { evening },
  state: () => ({ running: true, older: false, commanded: false, ...FRESH }),
  choices: (w): Choice<Act>[] => [
    ...(w.state.running
      ? [
          choice<Act>({ op: "error", whose: "addon" }, 5),
          choice<Act>({ op: "error", whose: "game" }),
          ...(w.state.unread < 5 ? [choice<Act>({ op: "unread" })] : []),
          choice<Act>({ op: "later", minutes: 3 }, 2),
          choice<Act>({ op: "later", minutes: 6 }),
          choice<Act>({ op: "server", to: "stop" }),
        ]
      : []),
    choice<Act>({ op: "server", to: "restart" }),
    choice<Act>({ op: "agent", older: !w.state.older }),
    ...(w.state.commanded ? [] : [choice<Act>({ op: "stavka host status" }, 4)]),
  ],
  act(w, action) {
    w.hosts.evening.send(action);
  },
  reply(w, sent, raw) {
    const action = sent.action as Act;
    const reply = raw as Reply;
    const { state } = w;
    state.commanded = "said" in reply;
    if ("said" in reply) {
      expect(plain(reply.said), "the-command-tells-them").toEqual(told(state));
      return;
    }
    switch (action.op) {
      case "error":
        if (action.whose === "game") return;
        state.errors.push(reply.at);
        state.seen.push(reply.at);
        state.minutes = 0;
        return;
      case "unread":
        state.errors.push(reply.at);
        state.unread += 1;
        state.partial = true;
        return;
      case "later":
        // To the agent it is another process, whose log it reads from the start.
        state.errors = state.errors.map((at) => at - action.minutes * MINUTE_MS);
        if (state.partial) state.minutes = 0;
        state.minutes += action.minutes;
        state.seen = [...state.errors];
        state.partial = false;
        return;
      case "server":
        Object.assign(state, FRESH, { errors: [], seen: [] });
        state.running = action.to === "restart";
        return;
      case "agent":
        state.older = action.older;
    }
  },
  check(w) {
    const { running, older, seen, minutes } = w.state;
    const { page, rings, outcome } = w.snapshots.evening;
    expect(plain(page), "the-page-tells-them").toEqual(told(w.state));
    const news = running && !older && seen.length > 0 && minutes < 5;
    expect(rings, "rings-only-while-new").toEqual(news);
    if (news) expect(outcome, "rings-only-while-new").toEqual("exception");
  },
});
