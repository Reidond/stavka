// Pass 1. The owner's one rewrite of a debrief (`PRODUCT.md` section 5.3, "The
// debrief and the grant") is one that a provider got: one that inference
// refused before calling any, here because the debrief tier's daily cap is
// reached, may be asked for again once the owner has raised the cap. Here a
// provider answers with a debrief or fails; its limits and a lost call are in
// `rewrite-comes-back`.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { TIERS } from "../support/stack.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { end } from "./mission.ts";
import { arrive, type Arrived, arrived, debrief, outage, tierOf } from "./provider.ts";

type Act =
  /** The owner saves the debrief tier's daily cap: nothing may be spent, or 50 USD. */
  | { readonly op: "cap"; readonly usd: 0 | 50 }
  | { readonly op: "tick" | "end" | "rewrite" }
  | { readonly op: "answer"; readonly call: string; readonly well: boolean };

interface State {
  game: Game;
  /** `null` until saved in this trial: the stack keeps the last trial's. */
  cap: 0 | 50 | null;
  over: boolean;
  seen: Arrived;
  /** Whether a provider had got a rewrite when the owner asked for this one. */
  taken: boolean;
}

const HEAVY = "stavka/heavy";

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rewrite-refused",
  maxSteps: 8,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), cap: null, over: false, seen: {}, taken: false }),
  choices(w): Choice<Act>[] {
    const { game, cap, over } = w.state;
    if (cap === null) {
      return [choice<Act>({ op: "cap", usd: 0 }, 3), choice<Act>({ op: "cap", usd: 50 })];
    }
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!over) return [choice<Act>({ op: "end" })];
    const writing = w.calls.filter((call) => tierOf(call) === "heavy");
    if (writing.length > 0) {
      return writing.flatMap(({ id: call }) =>
        [true, false].map((well) => choice<Act>({ op: "answer", call, well })),
      );
    }
    return [
      choice<Act>({ op: "rewrite" }, 3),
      choice<Act>({ op: "cap", usd: cap === 0 ? 50 : 0 }, 2),
    ];
  },
  act(w, action) {
    const { state } = w;
    arrive(state.seen, w.calls);
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "cap": {
        state.cap = action.usd;
        const tier = { ...TIERS[HEAVY], daily_spend_cap_usd: action.usd };
        const body = { ...TIERS, [HEAVY]: tier };
        return send({ as: "operator", method: "PUT", path: "/models/tiers", body });
      }
      case "tick":
        return send(tick(state.game, { groups: SQUADS }));
      case "end":
        state.over = true;
        return send(end(state.game.epoch));
      case "rewrite":
        state.taken = Object.values(arrived(w)).includes("heavy");
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: state.game.epoch },
        });
      case "answer":
        w.services["llm"]?.reply(action.call, action.well ? debrief() : outage());
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    const asked = call.as === "operator" && call.path.endsWith("/rewrite");
    assert(
      answer.status === (asked && state.taken ? 400 : 200),
      "one-rewrite-that-a-provider-got",
      `${asked ? "a rewrite" : "a call"} was answered ${JSON.stringify(answer)}, and ${state.taken ? "a" : "no"} provider had got one before`,
    );
  },
  check() {},
});
