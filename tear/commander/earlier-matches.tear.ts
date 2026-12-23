// Pass 1. What a session keeps of its earlier matches (`PRODUCT.md` section
// 5.4). A server plays on through the night: every restart is a new epoch of
// the same session. In the morning the owner sees for each match how the game
// ended and the log it had, as it was shown last while it played, and the log
// of the match that plays now holds nothing of the others.
import { choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { grant } from "./provider.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/257";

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
  /** Newest first. */
  readonly earlier_matches?: ReadonlyArray<Match>;
}

type Act =
  | { readonly op: "tick" | "evict" | "restart" }
  | { readonly op: "grant"; readonly budget: number }
  | { readonly op: "end"; readonly result: "won" | "lost" };

interface State {
  game: Game;
  grants: number;
  /** What the owner was shown last of each match before the game restarted, newest first. */
  played: Told[];
}

const WINNERS = { won: ["OPFOR"], lost: ["BLUFOR"] } as const;

const stack = stavkaHost();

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
  state: () => ({ game: newGame(), grants: 0, played: [] }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const { summary } = w.snapshots.stavka.detail as War;
    const over = summary.mission_ended;
    return [
      choice<Act>({ op: "restart" }, over ? 6 : 2),
      choice<Act>({ op: "evict" }),
      ...(over
        ? []
        : [
            choice<Act>({ op: "end", result: "won" }, 2),
            choice<Act>({ op: "end", result: "lost" }, 2),
            choice<Act>({ op: "grant", budget: 10 + state.grants }, 4),
          ]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    switch (action.op) {
      case "tick":
        w.hosts.stavka.send(tick(game, {}));
        return;
      case "grant":
        state.grants += 1;
        w.hosts.stavka.send(grant(game.epoch, action.budget));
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
        state.played.unshift(told({ ...summary, notes }));
        w.hosts.stavka.send(restart(game));
      }
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { played } = w.state;
    const detail = w.snapshots.stavka.detail as War | null;
    if (detail === null) return;
    const old = played.flatMap(({ log }) => grantsIn(log));
    expect(
      grantsIn(detail.notes.map(({ text }) => text)).filter((budget) => old.includes(budget)),
      "the-log-of-a-match-is-its-own",
    ).toEqual([]);
    if (played.length === 0) return;
    const kept = detail.earlier_matches;
    if (kept === undefined) knownBug("only-the-last-match-is-shown", { issue: ISSUE });
    expect<ReadonlyArray<Told>>(
      (kept ?? []).map(told).map((match, at) => ({
        ...match,
        // The restart itself may add a line.
        log: match.log.filter((text) => played[at]?.log.includes(text)),
      })),
      "every-earlier-match-is-shown-as-it-was",
    ).toEqual(played);
  },
});
