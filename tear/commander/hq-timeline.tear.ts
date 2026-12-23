// Pass 1. The native seat's debrief says how its tasks went (`PRODUCT.md`
// section 5.4, "The debrief"): a task that is no longer live is told as over,
// once, with the soldiers the addon last reported on it and the most it had.
// The addon gives no reason, and a task still live at the end is not over. The
// base it was for is told as the game reports it then: out of radio range it
// reads `neutral`, which says nothing about who holds it
// (`packages/protocol/README.md`), so an earlier holder is told as an old one.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail, fullTick, OBJECTIVES } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { end } from "./mission.ts";

/** What the game says of the base, and how the debrief names its holder. */
const BASES = {
  ours: { status: "friendly", capture_progress: 1 },
  "the enemy's": { status: "enemy", capture_progress: 0, capturable: true },
  "out of range": { status: "neutral", capture_progress: 0, capturable: false },
} as const;
type Base = keyof typeof BASES;

type Act =
  | { readonly op: "connect" }
  /** `men` on the live task, a new one if none is; `null`: no task is live. */
  | { readonly op: "tick"; readonly men: 0 | 3 | 8 | null; readonly base: Base }
  | { readonly op: "end" };

interface State {
  game: Game;
  connected: boolean;
  tasks: number;
  live: { readonly id: string; readonly last: number; readonly most: number } | null;
  /** Who was last known to hold the base. */
  holder: Base | null;
  /** The tasks that are over, as the debrief should tell them, and their base then. */
  over: string[];
  bases: string[];
  ended: boolean;
}

const TARGET = OBJECTIVES[1];

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-timeline",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    connected: false,
    tasks: 0,
    live: null,
    holder: null,
    over: [],
    bases: [],
    ended: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.connected) return [choice<Act>({ op: "connect" })];
    if (state.ended) return [];
    const out = (Object.keys(BASES) as Base[]).flatMap((base) => [
      choice<Act>({ op: "tick", men: 0, base }),
      choice<Act>({ op: "tick", men: 3, base }),
      choice<Act>({ op: "tick", men: 8, base }),
      choice<Act>({ op: "tick", men: null, base }, 2),
    ]);
    if (state.over.length > 0) out.push(choice<Act>({ op: "end" }, 6));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    switch (action.op) {
      case "connect":
        state.connected = true;
        w.hosts.stavka.send({
          as: "game",
          call: "connect",
          body: { ...connect(game.epoch), hq_mode: true, hq_squads: true },
        });
        return;
      case "end":
        state.ended = true;
        w.hosts.stavka.send(end(game.epoch));
        return;
      case "tick": {
        const { live } = state;
        const { men, base } = action;
        if (base !== "out of range") state.holder = base;
        if (men === null) {
          if (live !== null) {
            state.over.push(`${live.id}: ${live.last} last, ${live.most} at most`);
            const old = state.holder === null ? "" : `, last known ${state.holder}`;
            state.bases.push(
              `${live.id}: ${base === "out of range" ? `holder unknown${old}` : base}`,
            );
          }
          state.live = null;
        } else {
          if (live === null) state.tasks += 1;
          state.live = {
            id: live?.id ?? `task-${state.tasks}`,
            last: men,
            most: Math.max(live?.most ?? 0, men),
          };
        }
        const tickId = game.next;
        game.next += 1;
        const body = fullTick({ epoch: game.epoch, tickId, groups: [] });
        const objectives = OBJECTIVES.map((objective) => {
          if (objective.id !== TARGET.id) return objective;
          const { capturable: _, ...rest } = objective as typeof TARGET;
          return { ...rest, ...BASES[base] };
        });
        const tasks =
          state.live === null
            ? []
            : [
                {
                  task_id: state.live.id,
                  kind: "seize",
                  target_id: TARGET.id,
                  state: "assigned",
                  activity: { groups: 1, members_alive: state.live.last, stage: "moving" },
                },
              ];
        w.hosts.stavka.send({
          as: "game",
          call: "tick",
          body: {
            ...body,
            snapshot: {
              ...body.snapshot,
              objectives,
              hq: { revision: 0, seat: "vacant", options: [], tasks },
            },
          },
        });
      }
    }
  },
  reply(w, sent, reply) {
    acknowledged(
      w.state.game,
      sent.action as Call,
      reply as { readonly status: number; readonly body: unknown },
    );
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const debrief = w.snapshots.stavka.debrief as { markdown?: unknown } | null;
    if (!state.ended || detail?.summary.mission_ended !== true) return;
    if (typeof debrief?.markdown !== "string") return;
    const entries = debrief.markdown.split("\n").flatMap((line) => {
      const over =
        /task over after \d+ s, last (\S+) .* (\d+) m[ae]n, at most (\d+) m[ae]n at once(?:; the base: (.*))?$/.exec(
          line,
        );
      return over === null ? [] : [over];
    });
    const told = entries.map(([, id, last, most]) => `${id}: ${last} last, ${most} at most`);
    assert(
      told.join("; ") === state.over.join("; "),
      "a-task-that-is-over-is-told-once",
      `the debrief tells "${told.join("; ")}", and these were over: "${state.over.join("; ")}"`,
    );
    const bases = entries.map(([, id, , , base]) => `${id}: ${base}`);
    assert(
      bases.join("; ") === state.bases.join("; "),
      "a-base-out-of-range-has-no-known-holder",
      `the debrief tells "${bases.join("; ")}", and the game reported "${state.bases.join("; ")}"`,
    );
  },
});
