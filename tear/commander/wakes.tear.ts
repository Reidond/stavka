// Pass 1. The general decides about every 45 s, and sooner after news: on the
// native seat other options, a task that is over (a base was taken) or its
// own choice refused, by the Commander or by the game, since nobody else acts
// there meanwhile; with squads the two hard events of `PRODUCT.md` section
// 5.3, "answered sooner, 10 s after the last call: a squad destroyed and a
// held objective lost", under fire too, where softer news waits for 90 s. When
// nothing happened it is not asked again: every call is the owner's money. A
// loss the game reports a second time is no news.
//
// Those 10 s pass once a trial, on a clock the model moves, for both kinds of
// session together: one side of the game has the native seat, the other squads.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES, sequence } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame, SQUADS } from "./game.ts";
import type { OpenCall } from "./llm.ts";
import { decision, grant, seatDecision, tierOf } from "./provider.ts";
import { sergeants } from "./scripted.ts";
import { isSeatCall, type Seat, seatConnect, seatTick, SEIZE_AIRPORT, SEIZE_FARM } from "./seat.ts";

const SIDES = ["BLUFOR", "OPFOR"] as const;
type Side = (typeof SIDES)[number];

/** What happens on the native seat of BLUFOR after the general decided. */
const SEAT_NEWS = [
  "nothing",
  "other options",
  "a task over",
  "its choice refused",
  "the game refused its choice",
] as const;
/** What happens to the squads of OPFOR. */
const SQUAD_NEWS = [
  "nothing",
  "an old loss again",
  "a squad destroyed",
  "a squad destroyed under fire",
  "a held base lost",
] as const;

interface News {
  readonly BLUFOR: (typeof SEAT_NEWS)[number];
  readonly OPFOR: (typeof SQUAD_NEWS)[number];
}

type Act =
  | { readonly op: "report" | "grant" }
  /** The general decides on both sides, and then this happens. */
  | { readonly op: "decide"; readonly news: News }
  /** The 10 s pass, and the game reports once more. */
  | { readonly op: "later" };

interface State {
  games: Record<Side, Game>;
  connected: boolean;
  news: News | null;
  /** The game has reported the news. */
  told: boolean;
  /** The newest call when the general had decided. */
  decided: number;
  /** The seat's choice, as the game was sent it. */
  choice: string | null;
  later: boolean;
}

/** Past the 10 s, well before the 45 s. */
const LATER_SECONDS = 20;

const FIRST: Seat = {
  revision: 1,
  seat: "vacant",
  options: [SEIZE_AIRPORT],
  tasks: [
    {
      task_id: "USSR_SeizeCampaignMilitaryBase_1",
      kind: "seize",
      target_id: SEIZE_FARM.target_id,
      state: "assigned",
    },
  ],
};

/** What the game had reported when the general decided first: a squad lost before. */
const OLD_LOSS = {
  id: "e-0",
  type: "group_destroyed",
  significance: "urgent",
  group_id: "g-lost",
  position: [0, 0, 0],
  timestamp: 1_796_926_000,
} as const;

const seatReport = (game: Game, news: News["BLUFOR"], refused: string | null): Call => {
  if (refused !== null) {
    const receipt = { command_id: refused, status: "failed", reason: "hq_native_refused" } as const;
    return seatTick(game, FIRST, { receipts: [receipt] });
  }
  if (news === "other options") {
    return seatTick(game, { ...FIRST, revision: 2, options: [SEIZE_AIRPORT, SEIZE_FARM] });
  }
  return seatTick(game, news === "a task over" ? { ...FIRST, tasks: [] } : FIRST);
};

const squadReport = (game: Game, news: News["OPFOR"] | null, later: boolean): Call => {
  const [alpha, bravo] = SQUADS;
  if (news === null || news === "an old loss again") {
    return full(game, { groups: SQUADS, events: [OLD_LOSS] });
  }
  if (news === "a squad destroyed under fire" && alpha !== undefined && bravo !== undefined) {
    // First it loses a man, which is softer news, then it is gone and an enemy is seen.
    const event = { group_id: alpha.id, position: alpha.position, significance: "urgent" } as const;
    const [x, y, z] = bravo.position;
    return later
      ? full(game, {
          groups: [bravo],
          contacts: [contact("enemy-1", bravo.id, [x + 100, y, z])],
          events: [{ ...event, id: "e-3", type: "group_destroyed", timestamp: 1_796_926_040 }],
        })
      : full(game, {
          groups: SQUADS,
          events: [{ ...event, id: "e-2", type: "casualty", timestamp: 1_796_926_020 }],
        });
  }
  if (news === "a squad destroyed" && alpha !== undefined && bravo !== undefined) {
    const { id, position } = alpha;
    const event = { id: "e-1", type: "group_destroyed", significance: "urgent" } as const;
    return full(game, {
      groups: [bravo],
      events: [{ ...event, group_id: id, position, timestamp: 1_796_926_020 }],
    });
  }
  const call = full(game, { groups: SQUADS });
  if (news !== "a held base lost" || call.as !== "game") return call;
  const [home, ...others] = OBJECTIVES;
  const objectives = [{ ...home, status: "enemy", capture_progress: 0 }, ...others];
  const snapshot = call.body["snapshot"] as Readonly<Record<string, unknown>>;
  return { ...call, body: { ...call.body, snapshot: { ...snapshot, objectives } } };
};

/** Whether the general is to be asked again for it. */
const isNew = (news: News[Side]): boolean => news !== "nothing" && news !== "an old loss again";

/** The open calls of the general, by the side they decide for. */
const asked = (calls: ReadonlyArray<OpenCall>, since = 0): Record<Side, OpenCall[]> => {
  const general = calls.filter((call) => tierOf(call) === "general" && sequence(call.id) > since);
  return {
    BLUFOR: general.filter(isSeatCall),
    OPFOR: general.filter((call) => !isSeatCall(call)),
  };
};

// The seat's own pause before it is asked is in `hq-settle`.
const stack = stavkaHost({ HQ_QUIET_SECONDS: "0" }, SIDES, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-wakes",
  maxSteps: 7,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    games: { BLUFOR: newGame(), OPFOR: newGame() },
    connected: false,
    news: null,
    told: false,
    decided: 0,
    choice: null,
    later: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.games.OPFOR.acked === null) return [choice<Act>({ op: "report" })];
    if ((w.snapshots.stavka.detail as Detail).summary.grant === null) {
      return [choice<Act>({ op: "grant" })];
    }
    if (state.news === null) {
      return SEAT_NEWS.flatMap((seat) =>
        SQUAD_NEWS.map((squads) =>
          choice<Act>(
            { op: "decide", news: { BLUFOR: seat, OPFOR: squads } },
            (seat === "nothing" ? 1 : 2) * (squads === "nothing" ? 1 : 2),
          ),
        ),
      );
    }
    if (!state.told) return [choice<Act>({ op: "report" })];
    return state.later ? [] : [choice<Act>({ op: "later" })];
  },
  act(w, action) {
    const { state } = w;
    const { games } = state;
    const send = (side: Side, call: Call): void => {
      if (call.as === "game" || call.as === "operator") {
        w.hosts.stavka.send({ ...call, faction: side });
      }
    };
    if (action.op === "later") {
      state.later = true;
      w.hosts.stavka.send({ as: "clock", seconds: LATER_SECONDS });
      // Under fire a sergeant is asked too, and the general after its answer.
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: [sergeants("hold")] });
    }
    if (action.op === "grant") {
      for (const side of SIDES) send(side, grant(games[side].epoch, 20));
    } else if (action.op === "decide") {
      state.news = action.news;
      state.decided = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      const open = asked(w.calls);
      // The general leaves the seat's options alone, picks one the game never
      // offered, or one that the game offers and then does not carry out.
      const option =
        action.news.BLUFOR === "its choice refused"
          ? "seize:9"
          : action.news.BLUFOR === "the game refused its choice"
            ? SEIZE_AIRPORT.option_id
            : null;
      for (const call of open.BLUFOR) {
        w.services["llm"]?.reply(call.id, seatDecision("Go on as before.", option));
      }
      for (const call of open.OPFOR) w.services["llm"]?.reply(call.id, decision([]));
    } else if (state.connected) {
      state.told = state.news !== null;
      send("BLUFOR", seatReport(games.BLUFOR, state.news?.BLUFOR ?? "nothing", state.choice));
      send("OPFOR", squadReport(games.OPFOR, state.news?.OPFOR ?? null, state.later));
      // An event waits a second for a sergeant to be asked with it.
      if (state.news?.OPFOR === "a squad destroyed under fire" && !state.later) {
        w.hosts.stavka.send({ as: "wait", ms: 1_200 });
      }
    } else {
      state.connected = true;
      send("BLUFOR", seatConnect(games.BLUFOR.epoch));
    }
  },
  reply(w, sent, reply) {
    const got = reply as { status: number; body: unknown };
    const call = sent.action as Call;
    if (call.as !== "game" && call.as !== "operator") return;
    assert(got.status === 200, "accepted", `answered ${JSON.stringify(got)}`);
    const answered = acknowledged(w.state.games[call.faction as Side], call, got);
    w.state.choice =
      answered?.commands.find((one) => one.type === "select_hq_task")?.command_id ?? w.state.choice;
  },
  check(w) {
    const { state } = w;
    if (state.news === null) return;
    const again = asked(w.calls, state.decided);
    for (const side of SIDES) {
      const news = state.news[side];
      if (isNew(news) && !state.later) continue;
      assert(
        again[side].length > 0 === isNew(news),
        "asked-again-soon-only-after-news",
        `${state.later ? LATER_SECONDS : 0} s after the general decided, with "${news}" since, it was ${again[side].length > 0 ? "" : "not "}asked again for ${side === "BLUFOR" ? "the native seat" : "the squads"}`,
      );
    }
  },
});
