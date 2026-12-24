// Pass 1. What a session keeps of its earlier matches (`PRODUCT.md` section
// 5.4). A server plays on through the night: every restart is a new epoch of
// the same session. In the morning the owner sees for each match how the game
// ended and the log it had, as it was shown last while it played, and the log
// of the match that plays now holds nothing of the others. A game that died
// before its first tick was no match, also when a grant for later missions
// covered it. "The log is kept for 60 days: older entries and matches are dropped
// when a mission starts"; the model moves the clock.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";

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

interface State {
  game: Game;
  grants: number;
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

const stack = stavkaHost({}, undefined, true, true);

const told = ({ mission_epoch, outcome, notes }: Match): Told => ({
  mission_epoch,
  outcome: outcome ?? null,
  log: notes.map(({ text }) => text),
});

/** The log names every grant by its budget, which no other grant of the trial has. */
const grantsIn = (log: ReadonlyArray<string>): string[] =>
  log.flatMap((text) => /for (\d+) request/.exec(text)?.[1] ?? []);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-earlier-matches",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), grants: 0, days: 0, ticked: 0, played: [] }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as War | null;
    if (detail === null) return [choice<Act>({ op: "tick" })];
    if (state.game.acked === null) {
      return [choice<Act>({ op: "tick" }), choice<Act>({ op: "restart" })];
    }
    const { summary } = detail;
    const over = summary.mission_ended;
    return [
      choice<Act>({ op: "restart" }, over ? 6 : 2),
      choice<Act>({ op: "evict" }),
      choice<Act>({ op: "later", days: 30 }),
      choice<Act>({ op: "later", days: 61 }),
      ...(over
        ? []
        : [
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
    switch (action.op) {
      case "later":
        state.days += action.days;
        w.hosts.stavka.send({ as: "clock", seconds: action.days * 86_400 });
        return;
      case "tick":
        state.ticked = state.days;
        w.hosts.stavka.send(tick(game, {}));
        return;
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
        state.played = state.played.filter(({ day }) => state.days - day < KEPT_DAYS);
        w.hosts.stavka.send(restart(game));
      }
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const played = w.state.played.map(({ match }) => match);
    const detail = w.snapshots.stavka.detail as War | null;
    if (detail === null) return;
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
