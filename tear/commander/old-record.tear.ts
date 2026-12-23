// Pass 1. Sessions from before each match had a record of its own
// (`services/commander/README.md`, "What is kept of each match"). It stored one
// debrief, of whichever match got the last one, and a list of its earlier
// matches with their logs, which the oldest sessions do not have either. The
// Commander of today finds them at its first start: the owner still reads that
// debrief and opens those matches, now and after the evening has gone on.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { end } from "./mission.ts";

type Act =
  | { readonly op: "tick" | "load" | "end" | "evict" }
  /** The session as an older Commander stored it; `listed`: with its earlier matches. */
  | { readonly op: "older"; readonly listed: boolean };

interface State {
  game: Game;
  over: boolean;
  /** What was stored then. `of`: the match of the debrief; `before`: how many earlier ones were listed. */
  old: { readonly of: number; readonly at: number; readonly before: number } | null;
}

interface Opened {
  readonly outcome?: { readonly own_result: string };
  readonly notes: ReadonlyArray<{ readonly text: string }>;
  readonly debrief: { readonly markdown: string | null; readonly model: string | null };
}

const MODEL = "claude-of-then";
const debriefText = (epoch: number): string => `# The night of match ${epoch}`;
const logText = (epoch: number): string => `logged in match ${epoch}`;

/** The documents `debrief` and `earlier_matches` as they were, the newest match and its newest line first. */
const documentsOf = (epoch: number, current: number, listed: boolean) => {
  const now = Date.now();
  const earlier = Array.from({ length: current - 1 }, (_, at) => current - 1 - at);
  return {
    debrief: {
      mission_epoch: epoch,
      status: "ready",
      markdown: debriefText(epoch),
      model: MODEL,
      started_at_ms: now - 2000,
      written_at_ms: now - 1000,
      cause: "mission_ended",
      request_id: "h-of-then",
    },
    ...(listed
      ? {
          earlier_matches: earlier.map((mission_epoch) => ({
            mission_epoch,
            map_name: "Everon",
            last_tick_at_ms: now - 3000,
            outcome: {
              winner_factions: ["BLUFOR"],
              end_reason: "FACTION_VICTORY_SCORE",
              own_result: "lost",
              reported_at_ms: now - 3000,
            },
            notes: [
              { at_ms: now - 4000, text: logText(mission_epoch) },
              { at_ms: now - 5000, text: "the match began" },
            ],
          })),
        }
      : {}),
  };
};

const stack = stavkaHost({}, undefined, false, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-old-record",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), over: false, old: null }),
  choices(w): Choice<Act>[] {
    const { game, over, old } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    const older: Choice<Act>[] =
      old === null && (over || game.epoch > 1)
        ? [
            choice<Act>({ op: "older", listed: true }, 4),
            choice<Act>({ op: "older", listed: false }, 2),
          ]
        : [];
    return [
      ...older,
      choice<Act>({ op: "load" }, 2),
      ...(over ? [] : [choice<Act>({ op: "end" })]),
      ...(old === null ? [] : [choice<Act>({ op: "evict" })]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "tick":
        return send(tick(game, {}));
      case "load":
        state.over = false;
        return send(restart(game));
      case "end":
        state.over = true;
        return send(end(game.epoch));
      case "evict":
        return send({ as: "evict" });
      case "older": {
        // A match that has ended has its debrief; before, the last one is the match before's.
        const of = state.over ? game.epoch : game.epoch - 1;
        state.old = { of, at: game.epoch, before: action.listed ? game.epoch - 1 : 0 };
        return send({
          as: "older",
          documents: documentsOf(of, game.epoch, action.listed),
          without: ["matches"],
        });
      }
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { old, over, game } = w.state;
    if (old === null) return;
    const { matches, listed, debrief } = w.snapshots.stavka;
    const opened = (epoch: number) =>
      matches[epoch]?.status === 200 ? (matches[epoch].body as Opened) : null;
    const then = opened(old.of)?.debrief;
    expect([then?.markdown, then?.model], "the-old-debrief-is-still-read").toEqual([
      debriefText(old.of),
      MODEL,
    ]);
    if (game.epoch === old.at && over === (old.of === old.at)) {
      expect((debrief as Opened["debrief"]).markdown, "it-is-the-last-debrief").toEqual(
        debriefText(old.of),
      );
    }
    const earlier = Array.from({ length: old.before }, (_, at) => old.before - at);
    expect(
      earlier.map((epoch) => {
        const match = opened(epoch);
        return [match?.outcome?.own_result, match?.notes[0]?.text];
      }),
      "the-old-matches-are-still-read",
    ).toEqual(earlier.map((epoch) => ["lost", logText(epoch)]));
    // Nothing is known of the others that were over then; those since are kept whole.
    const known = new Set([...earlier, old.of]);
    expect(listed, "every-match-is-listed").toEqual(
      Array.from({ length: game.epoch }, (_, at) => game.epoch - at).filter((epoch) =>
        epoch < old.at ? known.has(epoch) : epoch < game.epoch || over,
      ),
    );
  },
});
