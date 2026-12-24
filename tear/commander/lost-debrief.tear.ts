// Pass 1. A debrief that never comes back (`PRODUCT.md` section 5.4, "The
// debrief"). The Commander stops while the model writes, as in a deployment,
// and starts again from its storage: nobody waits for that text any more. The
// owner does not read "writing" for good: once the model's two minutes are
// over the debrief is closed as failed and holds the text written from the
// log, also when the next mission has begun by then. The model moves the clock.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";
import { end } from "./mission.ts";
import { decision, grant, tierOf } from "./provider.ts";

type Act =
  | { readonly op: "tick" | "grant" | "end" | "load" | "evict" | "later" }
  | { readonly op: "decide"; readonly call: string };

interface State {
  game: Game;
  /** The Commander stopped while the model wrote, and since then the clock passed the deadline. */
  lost: "no" | "just now" | "long ago";
  /** The game reported after that, so the Commander has looked. */
  looked: boolean;
}

/** More than the model's two minutes and the minute the Commander gives it on top. */
const LATER_SECONDS = 200;

// The rules look a quarter second after a tick: that look closes what was lost.
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-lost-debrief",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), lost: "no", looked: false }),
  choices(w): Choice<Act>[] {
    const { game, lost, looked } = w.state;
    // The debrief is closed, and nobody writes to it any more.
    if (looked) return [];
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    const { grant: shown, mission_ended: over } = (w.snapshots.stavka.detail as Detail).summary;
    const load = choice<Act>({ op: "load" });
    if (lost === "just now") return [choice<Act>({ op: "later" }, 2), ...(over ? [load] : [])];
    if (lost === "long ago") return [over ? load : choice<Act>({ op: "tick" })];
    if (over) {
      const writing = w.calls.some((call) => tierOf(call) === "heavy");
      return writing ? [choice<Act>({ op: "evict" })] : [];
    }
    if (shown === null) return [choice<Act>({ op: "grant" })];
    return [
      choice<Act>({ op: "end" }, 2),
      ...w.calls
        .filter((call) => tierOf(call) === "general")
        .map((call) => choice<Act>({ op: "decide", call: call.id })),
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
        return send(tick(game, { groups: SQUADS }));
      case "grant":
        return send(grant(game.epoch, 5));
      case "end":
        return send(end(game.epoch));
      case "load":
        return send(restart(game));
      case "evict":
        state.lost = "just now";
        return send({ as: "evict" });
      case "later":
        state.lost = "long ago";
        return send({ as: "clock", seconds: LATER_SECONDS });
      case "decide":
        w.services["llm"]?.reply(action.call, decision([]));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    const told = acknowledged(state.game, sent.action as Call, answer);
    if (told !== null && state.lost === "long ago") state.looked = true;
  },
  check(w) {
    const { looked } = w.state;
    const shown = w.snapshots.stavka.debrief as {
      readonly status: string;
      readonly markdown: string | null;
    } | null;
    assert(
      !looked || (shown?.status === "failed" && (shown.markdown ?? "") !== ""),
      "a-lost-debrief-is-closed",
      `the Commander stopped ${LATER_SECONDS} s ago while the model wrote, and the debrief is ${JSON.stringify(shown)}`,
    );
  },
});
