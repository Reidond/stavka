// Pass 1. A debrief is of the match as it ended (`PRODUCT.md` section 5.3,
// "The debrief and the grant"). The owner ends the mission, and the game goes
// on reporting: squads are lost, time passes. A rewrite asked for later, in
// the same mission or once the next has begun, gives the model the map, the
// squads and the clock of the end, as the decisions and the timeline it gets
// are of that moment.
//
// - a-rewrite-is-of-the-match-as-it-ended: what the model is given for the
//   rewrite says the time, the squads and the manpower the game last reported
//   before the owner's end.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";
import { documentOf } from "./llm.ts";
import { end } from "./mission.ts";
import { debrief, tierOf } from "./provider.ts";

type Act =
  | { readonly op: "tick" | "end" | "next" | "rewrite" }
  | { readonly op: "answer"; readonly call: string };

/** What the game reports of itself in a tick. */
interface Told {
  readonly elapsed: number;
  readonly groups: number;
  readonly manpower: number;
}

interface State {
  game: Game;
  /** The last report the Commander took. */
  told: Told | null;
  /** The mission epoch the owner ended, and the last report before that. */
  ended: { readonly epoch: number; readonly told: Told } | null;
  /** Reports the Commander took after the end, in that mission. */
  after: number;
  asked: boolean;
}

interface Document {
  readonly mission?: { readonly elapsed_seconds?: number };
  readonly final_state?: { readonly groups?: unknown; readonly manpower?: unknown };
}

const BEFORE = { groups: SQUADS, manpower: 48 };
/** After the end a squad is gone and men were lost. */
const AFTER = { groups: SQUADS.slice(0, 1), manpower: 11 };

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-end-plays-on",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), told: null, ended: null, after: 0, asked: false }),
  choices(w): Choice<Act>[] {
    const { game, ended, after, asked } = w.state;
    const writing = w.calls.filter((call) => tierOf(call) === "heavy");
    if (writing.length > 0)
      return writing.map(({ id: call }) => choice<Act>({ op: "answer", call }));
    if (asked) return [];
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (ended === null) return [choice<Act>({ op: "tick" }), choice<Act>({ op: "end" }, 2)];
    // Only a game that went on after the end shows which moment a rewrite is of.
    if (after === 0) return [choice<Act>({ op: "tick" })];
    return [
      ...(game.epoch === ended.epoch
        ? [choice<Act>({ op: "tick" }), choice<Act>({ op: "next" })]
        : []),
      choice<Act>({ op: "rewrite" }, 2),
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
        return send(tick(game, state.ended === null ? BEFORE : AFTER));
      case "end":
        if (state.told !== null) state.ended = { epoch: game.epoch, told: state.told };
        return send(end(game.epoch));
      case "next":
        return send(restart(game));
      case "rewrite":
        state.asked = true;
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: state.ended?.epoch },
        });
      case "answer":
        w.services["llm"]?.reply(action.call, debrief());
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (acknowledged(state.game, call, answer) === null || call.as !== "game") return;
    const tickId = call.body["tick_id"] as number;
    const { groups, manpower } = state.ended === null ? BEFORE : AFTER;
    // `mission.time_elapsed_seconds` of a tick (`support/wire.ts`).
    state.told = { elapsed: 5 + tickId * 2, groups: groups.length, manpower };
    if (state.ended !== null && state.game.epoch === state.ended.epoch) state.after += 1;
  },
  check(w) {
    const { ended } = w.state;
    if (ended === null) return;
    for (const call of w.calls.filter((open) => tierOf(open) === "heavy")) {
      const { mission, final_state: final } = (documentOf(call) ?? {}) as Document;
      expect(
        { elapsed: mission?.elapsed_seconds, groups: final?.groups, manpower: final?.manpower },
        "a-rewrite-is-of-the-match-as-it-ended",
      ).toEqual(ended.told);
    }
  },
});
