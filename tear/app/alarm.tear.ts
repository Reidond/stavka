// Pass 1. The alarm (`apps/stavka/README.md`, "The alarm"): what the owner is
// told of a session with a grant while nobody looks at the page. The built app
// over the built Commander and the built host agent, with Podman stood in for
// and the tunnel between them able to go down; the schedule is run as the
// platform runs it.
//
// - tells-what-is-wrong: of a session with a live grant, the alarm names what
//   the session and the host themselves show at the same moment, and nothing
//   else: the tunnel, the server, a stopped bridge, a game that went away, a
//   model that does not answer, a budget that is used up. A host whose doctor's
//   report does not come is not one that does not answer.
// - a-refused-game-is-called-so: of a session that hears nothing it says that
//   the game was refused when the session says so, and else that it stopped sending.
//   A refusal is told at once, while the session still counts as connected.
// - silent-without-a-grant: before a grant, after a revoke and with the rules
//   chosen it watches nothing, names nothing and does not ask the host for its
//   doctor's report.
// - the-page-says-it: the Sessions page shows every trouble, or that there is none.
// - in-the-owners-words: a trouble with the model says what the war room's
//   notice says, not the Commander's own word for it (`unauthenticated`).
// - the-run-fails-with-it: a run of the schedule fails exactly when something
//   is wrong.
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { Agent } from "../host-agent/support/agent.ts";
import { accepted, startMission } from "../support/owner-tab.ts";
import { FACTION, stavka, type Stack, TIERS } from "../support/stack.ts";
import { Tunnel } from "../support/tunnel.ts";
import { Edge, settled, Tab } from "../support/war-room.ts";
import { connect, type Detail, disconnect } from "../support/wire.ts";

type Act =
  /**
   * The owner grants AI, to a model that answers or refuses, with a budget that
   * lasts or is one request, for this mission or also for later ones.
   */
  | {
      readonly op: "grant";
      readonly model: "answers" | "refuses";
      readonly budget: 1 | 100;
      readonly later: boolean;
    }
  | { readonly op: "revoke" }
  | { readonly op: "rules" }
  /** The game leaves, or its next mission starts. */
  | { readonly op: "leave" }
  | { readonly op: "mission" }
  /** The game sends a connect the app cannot read. */
  | { readonly op: "refused" }
  /** The server is stopped, or started on an addon whose bridge connects or is refused. */
  | { readonly op: "server"; readonly to: "stopped" | "connects" | "refused" }
  /** The way to the host works, is down, or fails for the doctor's report alone. */
  | { readonly op: "tunnel"; readonly mode: Way };

const WAYS = ["up", "down", "slow-doctor"] as const;
type Way = (typeof WAYS)[number];

interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly agent: Agent;
  readonly tunnel: Tunnel;
  readonly edge: Edge;
  readonly tab: Tab;
  epoch: number;
  refusals: ReadonlyArray<number>;
}

interface Alarm {
  readonly watched: ReadonlyArray<{ readonly session_id: string }>;
  readonly troubles: ReadonlyArray<{ readonly name: string; readonly message: string }>;
}

interface Snap {
  readonly summary: Detail["summary"];
  readonly granted: boolean;
  /** What the alarm named, and what the session and the host showed. */
  readonly named: ReadonlyArray<string>;
  /** What it says of the session's game. */
  readonly ofGame: string | null;
  readonly shown: ReadonlyArray<string>;
  /** The troubles that say it in the Commander's word. */
  readonly coded: ReadonlyArray<string>;
  readonly watched: number;
  /** How often the alarm and the schedule had the host's doctor report. */
  readonly asked: number;
  /** What the Sessions page does not show of the alarm. */
  readonly missing: ReadonlyArray<string>;
  readonly outcome: string;
}

const path = (trial: Trial) => `/sessions/${trial.session}/factions/${FACTION}`;

const summaryOf = async (trial: Trial): Promise<Detail["summary"]> =>
  ((await trial.stack.operator("GET", path(trial))).body as Detail).summary;

const isSpent = (grant: NonNullable<Detail["summary"]["grant"]>): boolean =>
  grant.requests_used >= grant.request_budget;

/**
 * Whether the owner waits for a model. A grant for one mission does not say that
 * the owner chose the rules: the mode does, as long as the budget lasts.
 */
const grantedNow = ({ grant, mode, mission_ended }: Detail["summary"]): boolean =>
  grant !== null &&
  grant.rules !== true &&
  (grant.later_missions === true || (!mission_ended && (mode !== "rule" || isSpent(grant))));

/** What is wrong, read from the session's own summary and the host's own status. */
const shownOf = async (trial: Trial, summary: Detail["summary"]): Promise<string[]> => {
  const { body } = await trial.stack.operator("GET", "/host/status");
  const status = body as {
    readonly reachable: boolean;
    readonly server?: { readonly state: string; readonly bridge: { state: string } | null };
  };
  const { grant } = summary;
  const spent = grant !== null && isSpent(grant);
  return [
    ...(!status.reachable
      ? ["host"]
      : status.server?.state !== "running"
        ? ["server"]
        : status.server.bridge?.state === "stopped"
          ? ["bridge"]
          : []),
    ...(spent
      ? ["grant"]
      : [
          ...(summary.connected && summary.refusal === undefined ? [] : ["session"]),
          ...(summary.mode === "degraded" ? ["model"] : []),
        ]),
  ];
};

const evening = host<Trial, Act, boolean, Snap>({
  async open(ctx) {
    const stack = await stavka();
    const agent = await Agent.start(ctx.seed, { bearer: stack.info.hostBearer });
    const tunnel = await Tunnel.start(agent.url);
    await stack.hostAgentAt(tunnel.url);
    const session = stack.nextSession();
    const edge = await Edge.open(stack, session);
    const tab = await Tab.open(`${edge.origin}/`);
    const trial: Trial = { stack, session, agent, tunnel, edge, tab, epoch: 0, refusals: [] };
    await accepted("start", stack.operator("POST", "/host/server/start"));
    await startMission(trial, "squads");
    return trial;
  },
  async act(trial, action) {
    const { stack, session, agent } = trial;
    switch (action.op) {
      case "grant":
        await stack.clearScript(trial.refusals);
        trial.refusals =
          action.model === "answers"
            ? []
            : await stack.scriptModelCalls([
                {
                  model: TIERS["stavka/commander"].model,
                  times: 0,
                  answer: { status: 401, json: { errors: [{ code: 2009, message: "bad key" }] } },
                },
              ]);
        await accepted(
          "the grant",
          stack.operator("PUT", `${path(trial)}/grant`, {
            mission_epoch: trial.epoch,
            request_budget: action.budget,
            expires_at_ms: Date.now() + 3_600_000,
            ...(action.later ? { later_missions: true } : {}),
          }),
        );
        break;
      case "revoke":
        await accepted("the revoke", stack.operator("DELETE", `${path(trial)}/grant`));
        break;
      case "rules":
        await accepted("rules", stack.operator("PUT", `${path(trial)}/mode`, { mode: "rule" }));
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
      case "mission":
        await startMission(trial, "squads");
        break;
      case "refused": {
        const { status } = await stack.game("connect", {
          ...connect(trial.epoch),
          session_id: session,
          unknown_key: 1,
        });
        if (status !== 400) throw new Error(`the connect answered ${status}, not 400`);
        break;
      }
      case "server":
        if (action.to !== "stopped") agent.podman.game = action.to;
        await accepted(
          action.to,
          stack.operator("POST", `/host/server/${action.to === "stopped" ? "stop" : "restart"}`),
        );
        break;
      case "tunnel":
        trial.tunnel.mode = action.mode;
    }
    return true;
  },
  async settle(trial) {
    await trial.stack.quiet(async () => {
      const { mode, connected, grant } = await summaryOf(trial);
      return JSON.stringify([mode, connected, grant?.requests_used]);
    });
  },
  async observe(trial) {
    const summary = await summaryOf(trial);
    const shown = await shownOf(trial, summary);
    const before = trial.tunnel.exchanges.length;
    const alarm = (await trial.stack.operator("GET", "/alarm")).body as Alarm;
    const outcome = await trial.stack.scheduledRun();
    const asked = trial.tunnel.exchanges.slice(before).filter(({ path }) => path === "/v1/doctor");
    await trial.tab.press("Refresh");
    await settled(trial);
    const { text } = await trial.tab.look();
    const told =
      alarm.troubles.length > 0
        ? alarm.troubles.map((trouble) => trouble.message)
        : [
            alarm.watched.length > 0
              ? "Nothing is wrong with the session"
              : "No session is watched",
          ];
    return {
      summary,
      granted: grantedNow(summary),
      named: alarm.troubles.map((trouble) => trouble.name),
      ofGame: alarm.troubles.find((trouble) => trouble.name === "session")?.message ?? null,
      shown,
      coded: alarm.troubles
        .map((trouble) => trouble.message)
        .filter((message) => /unauthenticated|limited \(/.test(message)),
      watched: alarm.watched.length,
      asked: asked.length,
      missing: told.filter((each) => !text.includes(each)),
      outcome,
    };
  },
  async close(trial) {
    await trial.tab.close();
    await trial.edge.close();
    await trial.stack.clearScript(trial.refusals);
    await trial.stack.operator("DELETE", `${path(trial)}/grant`);
    await trial.stack.hostAgentAt(null);
    await trial.tunnel.close();
    await trial.agent.close();
  },
});

export default test<Act, { way: Way }, { evening: typeof evening }>({
  id: "app-alarm",
  maxSteps: 7,
  hosts: { evening },
  state: () => ({ way: "up" }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.evening as Snap | undefined;
    const granted = snap?.granted === true;
    const refused = snap?.summary.refusal !== undefined;
    return [
      choice<Act>({ op: "grant", model: "answers", budget: 100, later: true }, granted ? 1 : 6),
      choice<Act>({ op: "grant", model: "answers", budget: 100, later: false }),
      choice<Act>({ op: "grant", model: "answers", budget: 1, later: true }),
      choice<Act>({ op: "grant", model: "answers", budget: 1, later: false }),
      choice<Act>({ op: "grant", model: "refuses", budget: 100, later: true }, 2),
      ...(granted ? [choice<Act>({ op: "revoke" }), choice<Act>({ op: "rules" })] : []),
      choice<Act>({ op: "leave" }, refused && snap?.summary.connected === true ? 4 : 1),
      choice<Act>({ op: "mission" }),
      ...(granted && !refused ? [choice<Act>({ op: "refused" }, 2)] : []),
      // The owner's own commands need the tunnel too.
      ...(w.state.way === "down" ? [] : (["stopped", "connects", "refused"] as const)).map((to) =>
        choice<Act>({ op: "server", to }),
      ),
      ...WAYS.filter((way) => way !== w.state.way).map((mode) =>
        choice<Act>({ op: "tunnel", mode }),
      ),
    ];
  },
  act(w, action) {
    if (action.op === "tunnel") w.state.way = action.mode;
    w.hosts.evening.send(action);
  },
  check(w) {
    const { granted, named, shown, coded, watched, asked, outcome, missing, ofGame, summary } =
      w.snapshots.evening;
    if (granted) {
      expect({ watched, named }, "tells-what-is-wrong").toEqual({ watched: 1, named: shown });
    } else {
      expect({ watched, named, asked }, "silent-without-a-grant").toEqual({
        watched: 0,
        named: [],
        asked: 0,
      });
    }
    if (ofGame !== null) {
      expect(
        ["was refused", "stopped sending"].filter((each) => ofGame.includes(each)),
        "a-refused-game-is-called-so",
      ).toEqual([summary.refusal === undefined ? "stopped sending" : "was refused"]);
    }
    expect(missing, "the-page-says-it").toEqual([]);
    expect(coded, "in-the-owners-words").toEqual([]);
    expect(outcome, "the-run-fails-with-it").toEqual(named.length > 0 ? "exception" : "ok");
  },
});
