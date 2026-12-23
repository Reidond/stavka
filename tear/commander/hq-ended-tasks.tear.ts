// Pass 1. The native seat's debrief says how the game ended each task
// (`packages/protocol/README.md`, "How a native task ended"): the outcome and
// the reason as the addon gave them, once each, also when the addon sends the
// entry again because no answer reached it, and when a task was made and over
// between two ticks. The game makes a later task on the same base under the
// same id. An addon that never says how a task ended is an older one: its
// debrief says that the task is over and no more.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { end } from "./mission.ts";
import { ENDS, seatConnect, type SeatEnd, seatTick } from "./seat.ts";

type Act =
  | { readonly op: "connect"; readonly tells: boolean }
  | { readonly op: "start"; readonly base: number }
  | { readonly op: "over"; readonly base: number; readonly how: number }
  /** The next tick carries the same entries again. */
  | { readonly op: "again" }
  | { readonly op: "end" };

interface State {
  game: Game;
  /** Whether the addon says how a task ended; `null` before the connect. */
  tells: boolean | null;
  live: number[];
  /** The entries of the last tick. */
  sent: ReadonlyArray<SeatEnd>;
  /** The tasks that are over, as the debrief should tell them. */
  over: string[];
  told: number[];
  ended: boolean;
}

const BASES = [OBJECTIVES[1], OBJECTIVES[2]];
const idOf = (base: number) => `US_SeizeCampaignMilitaryBase_${base + 1}`;
const line = (id: string, outcome?: string, reason?: string) =>
  `${id} ${outcome ?? "over"}${reason === undefined ? "" : `, ${reason}`}`;

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-ended-tasks",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    tells: null,
    live: [],
    sent: [],
    over: [],
    told: [],
    ended: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.tells === null) {
      return [
        choice<Act>({ op: "connect", tells: true }, 4),
        choice<Act>({ op: "connect", tells: false }),
      ];
    }
    if (state.ended) return [];
    const out = BASES.flatMap((_, base) => {
      if (!state.live.includes(base)) {
        const start = choice<Act>({ op: "start", base }, 2);
        // Over before any tick showed it: only an entry can tell of that.
        const unseen = state.tells === true && state.game.next > 0 && !state.told.includes(base);
        return unseen ? [start, choice<Act>({ op: "over", base, how: 2 })] : [start];
      }
      return ENDS.map((_end, how) => choice<Act>({ op: "over", base, how }));
    });
    if (state.sent.length > 0) out.push(choice<Act>({ op: "again" }, 3));
    if (state.over.length > 0) out.push(choice<Act>({ op: "end" }, 3));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (action.op === "connect") {
      state.tells = action.tells;
      return void send(seatConnect(state.game.epoch));
    }
    if (action.op === "end") {
      state.ended = true;
      return void send(end(state.game.epoch));
    }
    if (action.op === "start") {
      state.live = [...state.live, action.base];
      state.sent = [];
    }
    if (action.op === "over") {
      const how = ENDS[action.how]!;
      const task_id = idOf(action.base);
      state.live = state.live.filter((base) => base !== action.base);
      state.sent = state.tells
        ? [{ task_id, kind: "seize", target_id: BASES[action.base]!.id, ...how }]
        : [];
      state.over.push(state.tells ? line(task_id, how.outcome, how.reason) : line(task_id));
      if (state.tells) state.told.push(action.base);
    }
    send(
      seatTick(state.game, {
        revision: 0,
        seat: "vacant",
        options: [],
        tasks: state.live.map((base) => ({
          task_id: idOf(base),
          kind: "seize",
          target_id: BASES[base]!.id,
          state: "created",
        })),
        ...(state.sent.length === 0 ? {} : { ended_tasks: state.sent }),
      }),
    );
  },
  reply(w, sent, reply) {
    const answer = reply as { readonly status: number; readonly body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const debrief = w.snapshots.stavka.debrief as { markdown?: unknown } | null;
    if (!state.ended || detail?.summary.mission_ended !== true) return;
    if (typeof debrief?.markdown !== "string") return;
    const told = debrief.markdown.split("\n").flatMap((text) => {
      const seen = /task over after \d+ s(?:, (\w+)(?: \((.*)\))?)?, last (\S+) \(seize/.exec(text);
      if (seen !== null) return [line(seen[3]!, seen[1], seen[2])];
      const unseen = /task over: (\S+) \(seize [^)]*\), (\w+)(?: \((.*)\))?$/.exec(text);
      return unseen === null ? [] : [line(unseen[1]!, unseen[2], unseen[3])];
    });
    assert(
      told.join("; ") === state.over.join("; "),
      "an-end-is-told-once-as-the-game-gave-it",
      `the debrief tells "${told.join("; ")}", and the game ended: "${state.over.join("; ")}"`,
    );
  },
});
