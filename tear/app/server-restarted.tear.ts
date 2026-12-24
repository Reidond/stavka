// Pass 1. What the owner is told when the game server went down by itself and
// Podman started it again (`packages/host-api/README.md`,
// `ServerStatus.restarts`; `apps/stavka/README.md`, "The alarm"). The server
// then runs, so its state alone says nothing: every player was dropped and a
// new mission began. Podman counts these starts until somebody starts the
// server again; the Host page, `stavka host status` and the alarm lead through
// the built app to the built agent, which reads the count. The session has a
// grant for one mission, which ends once the new game process connects: from
// then on the alarm watches no session, and still has to tell the crash, and
// one after it that Podman does not repair any more.
//
// - the-page-tells-it, the-command-tells-it: how often Podman had to start it
//   again and what that cost, for as long as Podman counts; nothing after the
//   owner's own restart.
// - rings-while-new: the alarm names it for fifteen minutes after the last such
//   start, on the Sessions page and in `stavka alarm`, and a run of the schedule
//   fails then. It does so as long as the grant stands or the game last sent
//   something less than fifteen minutes ago, whether or not it counts as connected.
// - tells-a-dead-server: for as long it also names a server that stays down after
//   a crash; one the owner stopped only while the grant stands.
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { Agent } from "../host-agent/support/agent.ts";
import { SERVER } from "../host-agent/support/fake-podman.ts";
import { accepted, startMission } from "../support/owner-tab.ts";
import { FACTION, stavka, type Stack } from "../support/stack.ts";
import { Follow } from "../support/stavka-follow.ts";
import { Tunnel } from "../support/tunnel.ts";
import { Edge, settled, Tab } from "../support/war-room.ts";
import { type Detail, disconnect } from "../support/wire.ts";

const MINUTE_MS = 60_000;
/** How long the alarm names it (`apps/stavka/README.md`, "The alarm"). */
const NEWS_MINUTES = 15;

type Act =
  /** The game crashes and Podman starts it again; its addon connects with a new epoch, or has not yet. */
  | { readonly op: "crash"; readonly connects: boolean }
  /** The game crashes and Podman has given up. */
  | { readonly op: "dies" }
  /** The game leaves. */
  | { readonly op: "leave" }
  /** So much time passes in which the game sends nothing. */
  | { readonly op: "later"; readonly minutes: 2 | 6 | 12 }
  /** The owner restarts the server, and Podman counts from zero, or stops it. */
  | { readonly op: "restart" }
  | { readonly op: "stop" }
  | { readonly op: "stavka"; readonly command: "host status" | "alarm" };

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
  /** What the Host page says of it, and what the alarm on the Sessions page does. */
  readonly page: string | null;
  readonly alarm: string | null;
  readonly rings: boolean;
  /** What the Sessions page and the alarm itself say of a server that does not run. */
  readonly down: ReadonlyArray<string | null>;
  readonly outcome: string;
}

/** What `stavka` says of a crash that Podman repaired, and of a server that does not run. */
interface Said {
  readonly told: string | null;
  readonly down: string | null;
}

const path = (trial: Trial) => `/sessions/${trial.session}/factions/${FACTION}`;

/** From how often it happened to the end of what that cost. */
const TOLD = /Podman had to start the game server again.*?by a boot\./s;

const toldIn = (text: string): string | null => {
  const [told] = TOLD.exec(text) ?? [];
  if (told === undefined) return /went down by itself/i.test(text) ? text : null;
  // The Host page has the title and the text as two elements, the others as two sentences.
  return told.replace(/\s+/g, " ").replace(/(went down by itself)[. ]*(Each)/, "$1. $2");
};

const downIn = (text: string): string | null =>
  /The game server is not running: \w+\./.exec(text)?.[0] ?? null;

/** The Sessions page with its alarm read again, and then the Host page, opened anew. */
const pages = async (trial: Trial): Promise<{ sessions: string; host: string }> => {
  const after = async (...names: ReadonlyArray<string>): Promise<string> => {
    for (const name of names) {
      await trial.tab.press(name);
      await settled(trial);
    }
    return (await trial.tab.look()).text;
  };
  return { sessions: await after("Sessions", "Refresh"), host: await after("Host") };
};

const stavkaSays = async (stack: Stack, command: string): Promise<string> => {
  const run = await Follow.start(stack, command.split(" "));
  while (run.exit === null) await new Promise((done) => setTimeout(done, 10));
  await run.close();
  if (run.exit !== 0) throw new Error(`stavka ${command}: ${run.stderr}`);
  return run.stdout;
};

const evening = host<Trial, Act, Said | null, Snap>({
  async open(ctx) {
    const stack = await stavka({}, true);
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
        expires_at_ms: stack.now() + 600 * MINUTE_MS,
      }),
    );
    return trial;
  },
  async act(trial, action) {
    const { stack, agent, session } = trial;
    const server = agent.podman.container(SERVER);
    if (server === undefined) throw new Error("no game server");
    switch (action.op) {
      case "crash":
        agent.podman.crashServer();
        if (action.connects) {
          await startMission(trial, "squads");
          const { body } = await stack.operator("GET", path(trial));
          if ((body as Detail).summary.grant !== null) throw new Error("the grant goes on");
        }
        break;
      case "dies":
        agent.podman.endServer(139);
        break;
      case "leave":
        await accepted(
          "disconnect",
          stack.game("disconnect", {
            ...disconnect(trial.epoch, "server_shutdown"),
            session_id: session,
          }),
        );
        break;
      case "later":
        // The process is so much older, and so is what it wrote.
        server.startedAtMs = (server.startedAtMs ?? 0) - action.minutes * MINUTE_MS;
        server.log = server.log.map(({ atMs, text }) => ({
          atMs: atMs - action.minutes * MINUTE_MS,
          text,
        }));
        stack.clock?.forward(action.minutes * 60);
        break;
      case "restart":
      case "stop":
        await accepted(action.op, stack.operator("POST", `/host/server/${action.op}`));
        break;
      case "stavka": {
        const said = await stavkaSays(stack, action.command);
        return { told: toldIn(said), down: downIn(said) };
      }
    }
    return null;
  },
  async observe(trial) {
    const [{ sessions, host: hostPage }, alarm, outcome] = await Promise.all([
      pages(trial),
      trial.stack.operator("GET", "/alarm"),
      trial.stack.scheduledRun(),
    ]);
    const { troubles } = alarm.body as {
      troubles: ReadonlyArray<{ readonly name: string; readonly message: string }>;
    };
    return {
      page: toldIn(hostPage),
      alarm: toldIn(sessions),
      rings: troubles.some(({ name }) => name === "crash"),
      down: [downIn(sessions), troubles.find(({ name }) => name === "server")?.message ?? null],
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
  /** How often Podman started it again since the owner last did. */
  restarts: number;
  /** The minutes since the last of them. */
  minutes: number;
  /** The minutes since the game last sent something. */
  quiet: number;
  /** Whether the grant stands. */
  granted: boolean;
  server: "running" | "failed" | "stopped";
}

/** What the owner is to be told. */
const told = ({ restarts }: State): string | null =>
  restarts === 0
    ? null
    : `Podman had to start the game server again ${restarts === 1 ? "once" : `${restarts} times`}, because it went down by itself. ` +
      "Each time every player was dropped and a new mission began, which a grant for one mission does not cover. " +
      "Podman counts since the server was last started by you, by an install or by a boot.";

/** What the alarm is to say of it. */
const news = (state: State): string | null =>
  state.server === "running" &&
  state.minutes < NEWS_MINUTES &&
  (state.granted || state.quiet < NEWS_MINUTES)
    ? told(state)
    : null;

/** What the alarm is to say of a server that does not run. */
const downNews = ({ server, granted, quiet }: State): string | null =>
  server !== "running" && (granted || (server === "failed" && quiet < NEWS_MINUTES))
    ? `The game server is not running: ${server}.`
    : null;

export default test<Act, State, { evening: typeof evening }>({
  id: "app-server-restarted",
  maxSteps: 8,
  hosts: { evening },
  state: () => ({ restarts: 0, minutes: 0, quiet: 0, granted: true, server: "running" }),
  choices: (w): Choice<Act>[] => [
    ...(w.state.server === "running"
      ? [
          choice<Act>({ op: "crash", connects: true }, 3),
          choice<Act>({ op: "crash", connects: false }),
          choice<Act>({ op: "dies" }, w.state.granted ? 1 : 3),
          choice<Act>({ op: "stop" }),
        ]
      : []),
    choice<Act>({ op: "later", minutes: 2 }, 2),
    choice<Act>({ op: "later", minutes: 6 }, 2),
    choice<Act>({ op: "later", minutes: 12 }),
    choice<Act>({ op: "restart" }),
    choice<Act>({ op: "leave" }),
    choice<Act>({ op: "stavka", command: "host status" }),
    choice<Act>({ op: "stavka", command: "alarm" }),
  ],
  act(w, action) {
    w.hosts.evening.send(action);
  },
  reply(w, sent, raw) {
    const action = sent.action as Act;
    const { state } = w;
    switch (action.op) {
      case "crash":
        state.restarts += 1;
        state.minutes = 0;
        if (action.connects) {
          state.granted = false;
          state.quiet = 0;
        }
        return;
      case "dies":
        state.server = "failed";
        return;
      case "stop":
        state.server = "stopped";
        return;
      case "leave":
        return;
      case "later":
        state.minutes += action.minutes;
        state.quiet += action.minutes;
        return;
      case "restart":
        state.server = "running";
        state.restarts = 0;
        state.minutes = 0;
        return;
      case "stavka": {
        const said = raw as Said;
        if (action.command === "alarm") {
          expect(said.told, "rings-while-new").toEqual(news(state));
          expect(said.down, "tells-a-dead-server").toEqual(downNews(state));
        } else expect(said.told, "the-command-tells-it").toEqual(told(state));
      }
    }
  },
  check(w) {
    const { page, alarm, rings, down, outcome } = w.snapshots.evening;
    expect(page, "the-page-tells-it").toEqual(told(w.state));
    const said = news(w.state);
    expect({ alarm, rings }, "rings-while-new").toEqual({ alarm: said, rings: said !== null });
    if (said !== null) expect(outcome, "rings-while-new").toEqual("exception");
    const dead = downNews(w.state);
    expect(down, "tells-a-dead-server").toEqual([dead, dead]);
    if (dead !== null) expect(outcome, "tells-a-dead-server").toEqual("exception");
  },
});
