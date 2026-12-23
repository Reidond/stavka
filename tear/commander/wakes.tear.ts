// Pass 1. The general decides about every 45 s, and sooner after news: on the
// native seat other options, a task that is over (a base was taken) or its
// own choice refused, since nobody else acts there meanwhile; with squads the
// two hard events of `PRODUCT.md` section 5.3, "answered sooner, 10 s after
// the last call: a squad destroyed and a held objective lost". When nothing
// happened it is not asked again: every call is the owner's money.
//
// Those 10 s pass once a trial, on a clock the model moves, for both kinds of
// session together: one side of the game has the native seat, the other squads.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES, sequence } from "../support/wire.ts";
import { full } from "./field.ts";
import { acknowledged, type Game, newGame, SQUADS } from "./game.ts";
import type { OpenCall } from "./llm.ts";
import { decision, grant, seatDecision, tierOf } from "./provider.ts";
import { isSeatCall, type Seat, seatConnect, seatTick, SEIZE_AIRPORT, SEIZE_FARM } from "./seat.ts";

const SIDES = ["BLUFOR", "OPFOR"] as const;
type Side = (typeof SIDES)[number];

/** What happens on the native seat of BLUFOR after the general decided. */
const SEAT_NEWS = ["nothing", "other options", "a task over", "its choice refused"] as const;
/** What happens to the squads of OPFOR. */
const SQUAD_NEWS = ["nothing", "a squad destroyed", "a held base lost"] as const;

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

const seatReport = (game: Game, news: News["BLUFOR"]): Call => {
  if (news === "other options") {
    return seatTick(game, { ...FIRST, revision: 2, options: [SEIZE_AIRPORT, SEIZE_FARM] });
  }
  return seatTick(game, news === "a task over" ? { ...FIRST, tasks: [] } : FIRST);
};

const squadReport = (game: Game, news: News["OPFOR"]): Call => {
  const [alpha, bravo] = SQUADS;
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
    }
    if (action.op === "grant") {
      for (const side of SIDES) send(side, grant(games[side].epoch, 20));
    } else if (action.op === "decide") {
      state.news = action.news;
      state.decided = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      const open = asked(w.calls);
      // The general leaves the seat's options alone, or picks one the game never offered.
      const option = action.news.BLUFOR === "its choice refused" ? "seize:9" : null;
      for (const call of open.BLUFOR) {
        w.services["llm"]?.reply(call.id, seatDecision("Go on as before.", option));
      }
      for (const call of open.OPFOR) w.services["llm"]?.reply(call.id, decision([]));
    } else if (state.connected) {
      state.told = state.news !== null;
      send("BLUFOR", seatReport(games.BLUFOR, state.news?.BLUFOR ?? "nothing"));
      send("OPFOR", squadReport(games.OPFOR, state.news?.OPFOR ?? "nothing"));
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
    acknowledged(w.state.games[call.faction as Side], call, got);
  },
  check(w) {
    const { state } = w;
    if (state.news === null) return;
    const again = asked(w.calls, state.decided);
    for (const side of SIDES) {
      const news = state.news[side];
      if (news !== "nothing" && !state.later) continue;
      assert(
        again[side].length > 0 === (news !== "nothing"),
        "asked-again-soon-only-after-news",
        `${state.later ? LATER_SECONDS : 0} s after the general decided, with "${news}" since, it was ${again[side].length > 0 ? "" : "not "}asked again for ${side === "BLUFOR" ? "the native seat" : "the squads"}`,
      );
    }
  },
});
