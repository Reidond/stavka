// Pass 1. What a session keeps of its earlier matches (`PRODUCT.md` section
// 5.4). A server plays on through the night: every restart is a new epoch of
// the same session. In the morning the owner sees for each match how the game
// ended and the log it had, as it was shown last while it played, and the log
// of the match that plays now holds nothing of the others. A game that died
// before its first tick was no match, also when a grant for later missions
// covered it. "The log is kept for 60 days: older entries and matches are dropped
// when a mission starts"; the model moves the clock. An entry is a decision, a
// command or an event. No list has the events: that an old one is dropped shows
// when the game tells of it once more, and it is news
// (`services/commander/README.md`, "once the row is dropped").
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";

type Outcome = NonNullable<Detail["summary"]["outcome"]>;

interface Match {
  readonly mission_epoch: number;
  readonly outcome?: Outcome;
  readonly notes: ReadonlyArray<{ readonly text: string }>;
}

/** What the owner is told of a match. */
interface Told {
  readonly mission_epoch: number;
  readonly outcome: Outcome | null;
  readonly log: ReadonlyArray<string>;
}

interface War extends Detail {
  readonly notes: Match["notes"];
}

type Act =
  | { readonly op: "tick" | "evict" | "restart" }
  /** Nobody plays for so many days. */
  | { readonly op: "later"; readonly days: 30 | 61 }
  /** For this match only, or for the later ones too. */
  | { readonly op: "grant"; readonly budget: number; readonly later: boolean }
  | { readonly op: "end"; readonly result: "won" | "lost" };

/** A decision, or a command that left, as the war room lists it. */
interface Entry {
  readonly id: string;
  /** The day it was made, or of a command the last day on which it could still change. */
  readonly day: number;
  /** Whether the game may still say how it went. */
  readonly open: boolean;
}

interface State {
  game: Game;
  grants: number;
  /** The entries that are kept. */
  entries: ReadonlyArray<Entry>;
  /** The day the game told of `LOST` first, as far as that is kept. */
  told: number | null;
  /** Whether it was news in this epoch. */
  news: boolean;
  /** The days the clock was moved, and those of them when the game ticked last. */
  days: number;
  ticked: number;
  /**
   * What the owner was shown last of each match before the game restarted, newest first, of those
   * that are kept.
   */
  played: { readonly match: Told; readonly day: number }[];
}

const WINNERS = { won: ["OPFOR"], lost: ["BLUFOR"] } as const;

const KEPT_DAYS = 60;

/** A player took this squad, so the rules give it no order. */
const [, BRAVO] = SQUADS as [(typeof SQUADS)[number], (typeof SQUADS)[number]];
const LOST = {
  id: "tear-arland:1:1",
  type: "group_control_lost",
  significance: "notable",
  group_id: BRAVO.id,
  position: BRAVO.position,
  timestamp: 1_796_926_000,
} as const;

const OPEN: ReadonlyArray<string> = ["sent", "resent", "accepted"];

/** The entries the war room lists now, by the day each was made or changed last. */
const listedNow = (state: Pick<State, "days" | "entries">, detail: Detail): Entry[] => {
  const before = new Map(state.entries.map((entry) => [entry.id, entry]));
  const entry = (id: string, open: boolean): Entry => {
    const had = before.get(id);
    return { id, open, day: had === undefined || had.open ? state.days : had.day };
  };
  return [
    ...detail.decisions.map(({ id }) => entry(id, false)),
    // One that is still queued when its epoch ends never left.
    ...detail.receipts
      .filter(({ order }) => order.state !== "queued")
      .map(({ command_id, order }) => entry(command_id, OPEN.includes(order.state))),
  ];
};

const stack = stavkaHost({}, undefined, true, true);

const told = ({ mission_epoch, outcome, notes }: Match): Told => ({
  mission_epoch,
  outcome: outcome ?? null,
  log: notes.map(({ text }) => text),
});

/** The log names every grant by its budget, which no other grant of the trial has. */
const grantsIn = (log: ReadonlyArray<string>): string[] =>
  log.flatMap((text) => /for (\d+) request/.exec(text)?.[1] ?? []);

/** The epoch in `c3-12` or `d3-4`. */
const epochOf = (id: string): number => Number(/^[a-z]+(\d+)-/.exec(id)?.[1]);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-earlier-matches",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    grants: 0,
    entries: [],
    told: null,
    news: false,
    days: 0,
    ticked: 0,
    played: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as War | null;
    if (detail === null) return [choice<Act>({ op: "tick" })];
    if (state.game.acked === null) {
      return [choice<Act>({ op: "tick" }, 3), choice<Act>({ op: "restart" })];
    }
    const { summary, receipts } = detail;
    const over = summary.mission_ended;
    // An order leaves with the next tick, and is over with its mission: then it can grow old.
    const waits = receipts.some(({ order }) => order.state === "queued");
    const ended = listedNow(state, detail).some(({ id, open }) => id.startsWith("c") && !open);
    return [
      choice<Act>({ op: "restart" }, state.days > state.ticked ? 10 : over ? 4 : 2),
      choice<Act>({ op: "evict" }),
      choice<Act>({ op: "later", days: 30 }),
      choice<Act>({ op: "later", days: 61 }, ended ? 8 : 1),
      ...(over
        ? []
        : [
            ...(waits ? [choice<Act>({ op: "tick" }, 12)] : []),
            choice<Act>({ op: "end", result: "won" }, 2),
            choice<Act>({ op: "end", result: "lost" }, 2),
            choice<Act>({ op: "grant", budget: 10 + state.grants, later: false }),
            choice<Act>({ op: "grant", budget: 10 + state.grants, later: true }, 3),
          ]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const seen = w.snapshots.stavka.detail as War | null;
    if (seen !== null) state.entries = listedNow(state, seen);
    switch (action.op) {
      case "later":
        state.days += action.days;
        w.hosts.stavka.send({ as: "clock", seconds: action.days * 86_400 });
        return;
      case "tick": {
        state.ticked = state.days;
        const call = tick(game, {});
        if (game.acked !== null || call.as !== "game") return void w.hosts.stavka.send(call);
        state.news = state.told === null;
        state.told ??= state.days;
        w.hosts.stavka.send({ ...call, body: { ...call.body, events: [LOST] } });
        return;
      }
      case "grant":
        state.grants += 1;
        w.hosts.stavka.send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: game.epoch,
            request_budget: action.budget,
            expires_in_ms: 600_000,
            ...(action.later ? { later_missions: true } : {}),
          },
        });
        return;
      case "end": {
        const outcome = {
          winner_factions: WINNERS[action.result],
          end_reason: "FACTION_VICTORY_SCORE",
          own_result: action.result,
        };
        const body = { ...disconnect(game.epoch, "mission_ended"), outcome };
        w.hosts.stavka.send({ as: "game", call: "disconnect", body });
        return;
      }
      case "evict":
        w.hosts.stavka.send({ as: "evict" });
        return;
      case "restart": {
        const { summary, notes } = w.snapshots.stavka.detail as War;
        if (game.acked !== null) {
          state.played.unshift({ match: told({ ...summary, notes }), day: state.ticked });
        }
        const kept = (day: number): boolean => state.days - day < KEPT_DAYS;
        state.played = state.played.filter(({ day }) => kept(day));
        // One that is open ends with its epoch, which is today.
        state.entries = state.entries.filter(({ open, day }) => open || kept(day));
        if (state.told !== null && !kept(state.told)) state.told = null;
        state.news = false;
        w.hosts.stavka.send(restart(game));
      }
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const played = state.played.map(({ match }) => match);
    const detail = w.snapshots.stavka.detail as War | null;
    if (detail === null) return;
    const entries = listedNow(state, detail);
    // What this step added is of the epoch that plays.
    const known = new Set(state.entries.map(({ id }) => id));
    const running = detail.decisions.flatMap(({ id, orders }) =>
      orders.map((order) => ({ id, order })),
    );
    expect(
      {
        gone: state.entries.filter(({ id }) => !entries.some((entry) => entry.id === id)),
        old: entries.filter(({ id }) => !known.has(id) && epochOf(id) !== state.game.epoch),
      },
      "entries-are-kept-for-60-days",
    ).toEqual({ gone: [], old: [] });
    if (state.news) {
      expect(
        running.filter(
          ({ id, order }) => epochOf(id) === state.game.epoch && order.group_id === BRAVO.id,
        ),
        "an-event-that-was-dropped-is-news",
      ).toEqual([]);
    }
    const old = played.flatMap(({ log }) => grantsIn(log));
    const { mission_ended, outcome } = detail.summary;
    expect(
      {
        grants: grantsIn(detail.notes.map(({ text }) => text)).filter((one) => old.includes(one)),
        result: mission_ended ? null : (outcome ?? null),
      },
      "a-match-is-told-by-itself",
    ).toEqual({ grants: [], result: null });
    const { listed, matches } = w.snapshots.stavka;
    const kept = listed
      .filter((epoch) => epoch !== detail.summary.mission_epoch)
      .map((epoch) => matches[epoch]?.body as Match);
    expect<ReadonlyArray<Told>>(
      kept.map(told).map((match, at) => ({
        ...match,
        // The restart itself may add a line.
        log: match.log.filter((text) => played[at]?.log.includes(text)),
      })),
      "every-earlier-match-is-shown-as-it-was",
    ).toEqual(played);
  },
});
