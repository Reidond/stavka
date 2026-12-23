// Pass 1. The native seat's debrief says how its tasks went (`PRODUCT.md`
// section 5.4, "The debrief"): a task that is no longer live is told as over,
// once, with the soldiers the addon last reported on it and the most it had.
// The addon gives no reason, and a task still live at the end is not over.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail, fullTick, OBJECTIVES } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { end } from "./mission.ts";

type Act =
  | { readonly op: "connect" }
  /** `men` on the live task, a new one if none is; `null`: no task is live. */
  | { readonly op: "tick"; readonly men: 0 | 3 | 8 | null }
  | { readonly op: "end" };

interface State {
  game: Game;
  connected: boolean;
  tasks: number;
  live: { readonly id: string; readonly last: number; readonly most: number } | null;
  /** The tasks that are over, as the debrief should tell them. */
  over: string[];
  ended: boolean;
}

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
    over: [],
    ended: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.connected) return [choice<Act>({ op: "connect" })];
    if (state.ended) return [];
    const out: Choice<Act>[] = [
      choice<Act>({ op: "tick", men: 0 }),
      choice<Act>({ op: "tick", men: 3 }),
      choice<Act>({ op: "tick", men: 8 }),
      choice<Act>({ op: "tick", men: null }, 2),
    ];
    if (state.over.length > 0) out.push(choice<Act>({ op: "end" }, 2));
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
        const { men } = action;
        if (men === null) {
          if (live !== null) state.over.push(`${live.id}: ${live.last} last, ${live.most} at most`);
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
        const tasks =
          state.live === null
            ? []
            : [
                {
                  task_id: state.live.id,
                  kind: "seize",
                  target_id: OBJECTIVES[1].id,
                  state: "assigned",
                  activity: { groups: 1, members_alive: state.live.last, stage: "moving" },
                },
              ];
        w.hosts.stavka.send({
          as: "game",
          call: "tick",
          body: {
            ...body,
            snapshot: { ...body.snapshot, hq: { revision: 0, seat: "vacant", options: [], tasks } },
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
    const told = debrief.markdown.split("\n").flatMap((line) => {
      const over =
        /task over after \d+ s, last (\S+) .* (\d+) m[ae]n, at most (\d+) m[ae]n at once/.exec(
          line,
        );
      return over === null ? [] : [`${over[1]}: ${over[2]} last, ${over[3]} at most`];
    });
    assert(
      told.join("; ") === state.over.join("; "),
      "a-task-that-is-over-is-told-once",
      `the debrief tells "${told.join("; ")}", and these were over: "${state.over.join("; ")}"`,
    );
  },
});
