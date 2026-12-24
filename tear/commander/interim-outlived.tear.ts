// Pass 1. An interim debrief the match outlived (`PRODUCT.md` sections 5.3,
// "The debrief and the grant", and 5.4). Under a live grant the server says it
// closes, and the model writes the interim debrief. The game may come back
// and play on in the same mission; then the next mission begins without an
// end, so nothing replaces that text. It is not of the whole match: the owner
// may have it rewritten once, although a model wrote it. An interim text the
// game sent nothing after is the debrief of its match, and is not rewritten.
//
// - an-interim-debrief-the-match-outlived-is-rewritten: the rewrite of the
//   match that is over is taken exactly when the game reported after the
//   interim text, and once.
// - the-debrief-says-whether-it-can-be-rewritten: what the Debrief tab offers
//   (`rewritable`) is what the rewrite is answered.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";
import { debrief, decision, grant, tierOf } from "./provider.ts";

type Act =
  | { readonly op: "tick" | "grant" | "rewrite" }
  /** The server is stopped, and says so: the mission has not ended. */
  | { readonly op: "leave" }
  /** The next mission begins. */
  | { readonly op: "next" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  /** The server said it closes in the first mission. */
  left: boolean;
  /** The game reported again in that mission afterwards. */
  after: boolean;
  /** The next mission has begun: the first match is over. */
  over: boolean;
  /** Rewrites of the first match that were asked. */
  asked: number;
}

interface Shown {
  readonly status: string;
  readonly model: string | null;
  readonly rewritable?: boolean;
  readonly mission_epoch?: number;
}

// The rules decide at once, so the match has a decision when the grant comes.
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const MATCH = 1;

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-interim-outlived",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), left: false, after: false, over: false, asked: 0 }),
  choices(w): Choice<Act>[] {
    const { game, left, after, over, asked } = w.state;
    // The general and the debrief are answered as they come.
    if (w.calls.length > 0) {
      return w.calls.map(({ id: call }) => choice<Act>({ op: "answer", call }));
    }
    if (over) return asked < 2 ? [choice<Act>({ op: "rewrite" })] : [];
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    const { grant: shown } = (w.snapshots.stavka.detail as Detail).summary;
    if (shown === null) return [choice<Act>({ op: "grant" })];
    if (!left) return [choice<Act>({ op: "leave" })];
    const written = (w.snapshots.stavka.debrief as Shown | null)?.model != null;
    return [
      ...(after ? [] : [choice<Act>({ op: "tick" }, 2)]),
      ...(written ? [choice<Act>({ op: "next" })] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "tick":
        return send(tick(state.game, { groups: SQUADS }));
      case "grant":
        return send(grant(state.game.epoch, 6));
      case "leave":
        state.left = true;
        return send({
          as: "game",
          call: "disconnect",
          body: disconnect(state.game.epoch, "server_closed"),
        });
      case "next":
        state.over = true;
        return send(restart(state.game));
      case "rewrite":
        state.asked += 1;
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: MATCH },
        });
      case "answer": {
        const call = w.calls.find(({ id }) => id === action.call);
        if (call === undefined) return;
        w.services["llm"]?.reply(call.id, tierOf(call) === "heavy" ? debrief() : decision([]));
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    const told = acknowledged(state.game, call, answer);
    if (told !== null && state.left && !state.over) state.after = true;
    if (call.as !== "operator" || !call.path.endsWith("/rewrite")) return;
    const taken = state.after && state.asked === 1;
    assert(
      answer.status === (taken ? 200 : 400),
      "an-interim-debrief-the-match-outlived-is-rewritten",
      `rewrite ${state.asked} of a match whose game reported ${state.after ? "again" : "nothing"} after the model's interim debrief was answered ${JSON.stringify(answer)}`,
    );
  },
  check(w) {
    const { state } = w;
    const shown = w.snapshots.stavka.debrief as Shown | null;
    if (!state.over || shown === null || shown.mission_epoch !== MATCH) return;
    if (shown.status === "writing") return;
    expect(
      { rewritable: shown.rewritable === true },
      "the-debrief-says-whether-it-can-be-rewritten",
    ).toEqual({ rewritable: state.after && state.asked === 0 });
  },
});
