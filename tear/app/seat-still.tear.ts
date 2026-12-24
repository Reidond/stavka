// Pass 1. A commander seat with nothing to choose (`packages/protocol/README.md`,
// "Why there is no option"): a game the Commander asked says why its list of
// options is empty, and the owner reads it. The built app over the built
// Workers, on a clock that moves; the page is the war room.
//
// - asked-and-taken: every reply to a tick asks for the reason, and a tick with
//   any of the reasons is taken, as is one that says none, as an addon that
//   does not know the request sends it.
// - the-page-says-why: under "Options: none" the war room has the sentence of
//   the reason the last tick gave, and no other; without one it has none.
// - a-still-side-is-news: the alarm (`apps/stavka/README.md`, "The alarm") names
//   a side that has had neither an option nor a task for twelve minutes, for a
//   reason that does not come right by itself, and says since when. It names no
//   other: not one with an option or a task meanwhile, nor one whose addon says
//   no reason, nor one without a grant.
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { accepted } from "../support/owner-tab.ts";
import { FACTION, stavka, type Stack } from "../support/stack.ts";
import { Edge, settled, Tab } from "../support/war-room.ts";
import { connect, disconnect, fullTick, OBJECTIVES, tickReply } from "../support/wire.ts";

interface Why {
  /** `hq.no_option`, and what the owner must read of it. */
  readonly no_option: {
    readonly reason: string;
    readonly count?: number;
    readonly seconds?: number;
  };
  readonly says: string;
  /** Whether it stays so until somebody does something. */
  readonly stuck: boolean;
}

const WHY: Readonly<Record<string, Why>> = {
  truck: { no_option: { reason: "no_truck" }, says: "no engineer truck", stuck: true },
  sites: { no_option: { reason: "no_site", count: 3 }, says: "3 control points", stuck: true },
  "given up": {
    no_option: { reason: "held_back", count: 2, seconds: 431 },
    says: "2 sites were given up after a failed build, and there is no other. It goes on in 7 min 11 s",
    stuck: true,
  },
  mines: {
    no_option: { reason: "mined", count: 1 },
    says: "mines on the truck's way",
    stuck: true,
  },
  never: {
    no_option: { reason: "cannot_build" },
    says: "The game server's log says why",
    stuck: true,
  },
  waits: {
    no_option: { reason: "held_back", seconds: 30 },
    says: "waits after a failed build. It goes on in 30 s",
    stuck: true,
  },
  squad: { no_option: { reason: "no_squad" }, says: "no squad is free", stuck: false },
  supplies: { no_option: { reason: "no_supplies" }, says: "not have the supplies", stuck: false },
  players: {
    no_option: { reason: "truck_for_players" },
    says: "left to its players",
    stuck: false,
  },
  checks: { no_option: { reason: "checking_sites" }, says: "still checking", stuck: false },
  capture: { no_option: { reason: "capture" }, says: "with a capture", stuck: false },
  building: { no_option: { reason: "building" }, says: "one is under way", stuck: false },
  done: { no_option: { reason: "no_target" }, says: "no control point left", stuck: false },
};

/** What the game says from now on: no option and why, or no reason, or no reason to be still at all. */
type Said = keyof typeof WHY | "nothing" | "an option" | "a task";

type Act =
  | { readonly op: "say"; readonly said: Said }
  /** Minutes pass, and the game goes on saying the same. */
  | { readonly op: "pass"; readonly minutes: 5 | 10 }
  | { readonly op: "grant" | "revoke" };

interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly edge: Edge;
  readonly tab: Tab;
  tickId: number;
  revision: number;
  said: Said | null;
  answers: Array<{ readonly status: number; readonly asks: unknown }>;
}

interface Snap {
  readonly answers: ReadonlyArray<{ readonly status: number; readonly asks: unknown }>;
  readonly text: string;
  readonly troubles: ReadonlyArray<{ readonly message: string; readonly minutes: number }>;
}

const EPOCH = 1;
/** The alarm reads the list of sessions, which a tick renews when it is ten seconds old. */
const LIST_SECONDS = 11;
const [, AIRPORT] = OBJECTIVES;
const path = (trial: Pick<Trial, "session">) => `/sessions/${trial.session}/factions/${FACTION}`;

const seatOf = (said: Said) => ({
  seat: "vacant",
  options:
    said === "an option"
      ? [{ option_id: "seize:1", kind: "seize", target_id: AIRPORT.id, label: "Airport Base" }]
      : [],
  tasks:
    said === "a task"
      ? [{ task_id: "seize-1", kind: "seize", target_id: AIRPORT.id, state: "assigned" }]
      : [],
  // With a task on the way the seat waits for the capture.
  ...(said === "a task" ? { no_option: { reason: "capture" } } : {}),
  ...(WHY[said] === undefined ? {} : { no_option: WHY[said].no_option }),
});

/** Time passes for the Workers, for the answers' dates and for the tab. */
const passes = async (trial: Trial, seconds: number): Promise<void> => {
  trial.stack.clock?.forward(seconds);
  trial.edge.aheadMs = trial.stack.now() - Date.now();
  await trial.tab.later(seconds * 1000);
};

const tick = async (trial: Trial, said: Said): Promise<void> => {
  // The options are the seat's revision; why there are none is not.
  if ((said === "an option") !== (trial.said === "an option")) trial.revision += 1;
  trial.said = said;
  trial.tickId += 1;
  const full = fullTick({ epoch: EPOCH, tickId: trial.tickId, groups: [] });
  const reply = await trial.stack.game("tick", {
    ...full,
    session_id: trial.session,
    snapshot: { ...full.snapshot, hq: { revision: trial.revision, ...seatOf(said) } },
  });
  const updates = (tickReply(reply) as { config_updates?: Record<string, unknown> } | null)
    ?.config_updates;
  trial.answers.push({ status: reply.status, asks: updates?.["report_no_option"] });
};

const match = host<Trial, Act, boolean, Snap>({
  async open() {
    const stack = await stavka({}, true);
    const session = stack.nextSession();
    await accepted(
      "connect",
      stack.game("connect", {
        ...connect(EPOCH),
        session_id: session,
        hq_mode: true,
        hq_squads: true,
        hq_construction: true,
      }),
    );
    const edge = await Edge.open(stack, session);
    edge.aheadMs = stack.now() - Date.now();
    const start = { stack, session, tickId: -1, revision: 1, said: null, answers: [] };
    await tick({ ...start, edge, tab: null as unknown as Tab }, "nothing");
    const tab = await Tab.open(`${edge.origin}/sessions/${session}/${FACTION}`, 5, edge.aheadMs);
    tab.readsThrough(edge);
    return { ...start, tickId: 0, said: "nothing", edge, tab };
  },
  async act(trial, action) {
    const { stack } = trial;
    trial.answers = [];
    if (action.op === "say") {
      await passes(trial, LIST_SECONDS);
      await tick(trial, action.said);
    } else if (action.op === "pass") {
      await passes(trial, action.minutes * 60);
      await tick(trial, trial.said ?? "nothing");
    } else if (action.op === "revoke") {
      await accepted("the revoke", stack.operator("DELETE", `${path(trial)}/grant`));
    } else {
      await accepted(
        "the grant",
        stack.operator("PUT", `${path(trial)}/grant`, {
          mission_epoch: EPOCH,
          request_budget: 100,
          expires_at_ms: stack.now() + 10 * 3_600_000,
          hq_squads: true,
          hq_construction: true,
        }),
      );
    }
    return true;
  },
  async observe(trial) {
    const { stack, session, tab, edge } = trial;
    const alarm = (await stack.operator("GET", "/alarm")).body as {
      readonly checked_at_ms: number;
      readonly troubles: ReadonlyArray<{
        readonly name: string;
        readonly session: { readonly session_id: string } | null;
        readonly message: string;
        readonly since_ms: number;
      }>;
    };
    // The page has read the session once more than it had.
    const before = edge.asked.length;
    const read = () =>
      edge.asked.slice(before).some((asked) => asked.path.endsWith(path(trial)) && !asked.open);
    for (let waited = 0; !read() && waited < 100; waited += 1) await tab.passes(500);
    await settled(trial);
    return {
      answers: [...trial.answers],
      text: (await tab.look()).text,
      troubles: alarm.troubles
        .filter((trouble) => trouble.name === "seat" && trouble.session?.session_id === session)
        .map((trouble) => ({
          message: trouble.message,
          // In fives, as `pass` counts them: the other steps take seconds.
          minutes: Math.floor((alarm.checked_at_ms - trouble.since_ms) / 300_000) * 5,
        })),
    };
  },
  async close(trial) {
    await trial.tab.close();
    await trial.edge.close();
    await trial.stack.operator("DELETE", `${path(trial)}/grant`);
    await trial.stack.game("disconnect", {
      ...disconnect(EPOCH, "trial_over"),
      session_id: trial.session,
    });
  },
});

interface State {
  said: Said;
  granted: boolean;
  /** For how many minutes the side has stood still, seconds aside; `null` when it does not. */
  still: number | null;
}

const NEWS_AFTER_MINUTES = 12;

export default test<Act, State, { match: typeof match }>({
  id: "app-seat-still",
  maxSteps: 9,
  hosts: { match },
  state: () => ({ said: "nothing", granted: false, still: null }),
  choices: ({ state }): Choice<Act>[] => [
    ...Object.entries(WHY).map(([said, { stuck }]) =>
      choice<Act>({ op: "say", said }, stuck && state.still === null ? 2 : 1),
    ),
    ...(["nothing", "an option", "a task"] as const).map((said) =>
      choice<Act>({ op: "say", said }),
    ),
    choice<Act>({ op: "pass", minutes: 5 }, state.still === null ? 1 : 12),
    choice<Act>({ op: "pass", minutes: 10 }, state.still === null ? 1 : 8),
    choice<Act>({ op: state.granted ? "revoke" : "grant" }, state.granted ? 1 : 12),
  ],
  act(w, action) {
    const { state } = w;
    if (action.op === "say") {
      state.said = action.said;
      state.still = WHY[action.said] === undefined ? null : (state.still ?? 0);
    } else if (action.op === "pass") {
      if (state.still !== null) state.still += action.minutes;
    } else state.granted = action.op === "grant";
    w.hosts.match.send(action);
  },
  check(w) {
    const { said, granted, still } = w.state;
    const { answers, text, troubles } = w.snapshots.match;
    expect(
      answers.filter(({ status, asks }) => status !== 200 || asks !== true),
      "asked-and-taken",
    ).toEqual([]);
    const why = said === "a task" ? WHY["capture"] : WHY[said];
    expect(
      {
        none: text.includes("Options: none the game allows now."),
        says: Object.values(WHY)
          .map((each) => each.says)
          .filter((each) => text.includes(each)),
      },
      "the-page-says-why",
    ).toEqual({ none: said !== "an option", says: why === undefined ? [] : [why.says] });
    const news =
      granted && still !== null && still >= NEWS_AFTER_MINUTES && WHY[said]?.stuck === true;
    expect(
      troubles.map(({ message, minutes }) => ({
        minutes,
        says: message.includes(WHY[said]?.says ?? "a reason"),
      })),
      "a-still-side-is-news",
    ).toEqual(news ? [{ minutes: still, says: true }] : []);
  },
});
