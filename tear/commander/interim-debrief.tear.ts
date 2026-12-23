// Pass 1. A game that goes away without an end, with a word or without one
// (`PRODUCT.md` sections 5.3, "The debrief and the grant", and 5.4). If its
// mission had a grant, the owner finds an interim debrief; no model writes it
// once that grant is over, and the owner's one rewrite is kept for the final
// one. Every grant here is over before the next step.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { arrive, type Arrived, arrived, grant, isGrantCall } from "./provider.ts";

type Act =
  | { readonly op: "tick" | "grant" | "rewrite" }
  /** The server is stopped, and says so. */
  | { readonly op: "leave" }
  /** The server dies: the reports stop, and a minute later the game counts as gone. */
  | { readonly op: "vanish" };

interface State {
  game: Game;
  seen: Arrived;
  granted: boolean;
  gone: boolean;
}

const GRANT_MS = 300;
const SILENCE_SECONDS = 65;

// The rules look all the time, so somebody notices that the reports stopped.
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-interim-debrief",
  maxSteps: 7,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), seen: {}, granted: false, gone: false }),
  choices(w): Choice<Act>[] {
    const { game, granted, gone } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (gone) return [choice<Act>({ op: "tick" }), choice<Act>({ op: "rewrite" }, 2)];
    return [
      ...(granted ? [] : [choice<Act>({ op: "grant" }, 6)]),
      choice<Act>({ op: "leave" }),
      choice<Act>({ op: "vanish" }),
    ];
  },
  act(w, { op }) {
    const { state } = w;
    arrive(state.seen, w.calls);
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    state.gone = op === "leave" || op === "vanish" || op === "rewrite";
    switch (op) {
      case "tick":
        return send(tick(state.game, { groups: SQUADS }));
      case "grant":
        send(grant(state.game.epoch, 3, GRANT_MS));
        return send({ as: "wait", ms: GRANT_MS });
      case "leave":
        return send({
          as: "game",
          call: "disconnect",
          body: disconnect(state.game.epoch, "server_closed"),
        });
      case "vanish":
        send({ as: "clock", seconds: SILENCE_SECONDS });
        return send({ as: "wait", ms: 500 });
      case "rewrite":
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: state.game.epoch },
        });
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    if (call.as !== "operator") return;
    if (isGrantCall(call)) {
      // On a slow machine it is over before it arrives, and is refused.
      state.granted = answer.status === 200;
      return;
    }
    assert(
      answer.status === 400,
      "only-a-final-debrief-is-rewritten",
      `the mission is not over, and the owner's rewrite was answered ${answer.status}`,
    );
  },
  check(w) {
    const { granted, gone } = w.state;
    const shown = w.snapshots.stavka.debrief as { readonly status: string } | null;
    if (shown === null || !gone) return;
    assert(
      (shown.status !== "unavailable") === granted,
      "a-granted-game-that-went-away-has-an-interim-debrief",
      `the game went away without an end, ${granted ? "after" : "without"} a grant, and its debrief is ${shown.status}`,
    );
    assert(
      !Object.values(arrived(w)).includes("heavy"),
      "no-model-writes-an-interim-debrief-after-the-grant",
      "the grant was over when the game went away, and a model was asked for the debrief",
    );
  },
});
