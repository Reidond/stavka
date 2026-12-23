// Pass 1. What a grant pays for (`PRODUCT.md` section 5.3, "AI is opt-in per
// mission"): "The budget counts model calls that reached a provider", and a
// request inference refused before calling one is given back. Here the owner
// closes the general's tier with a daily cap of 0, and opens it again.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { TIERS } from "../support/stack.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, grantShown } from "./llm.ts";
import {
  after,
  arrive,
  type Arrived,
  arrived,
  decision,
  grant,
  isGrantCall,
  newest,
  tierOf,
} from "./provider.ts";

type Act =
  | { readonly op: "cap"; readonly usd: number }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  seen: Arrived;
  /** The daily cap of the general's tier; `null` before the trial set it. */
  cap: number | null;
  /** The newest call when the owner granted; `null` before that. */
  granted: number | null;
}

const GENERAL = "stavka/commander";
const BUDGET = 3;

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-refused-requests",
  maxSteps: 8,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), seen: {}, cap: null, granted: null }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.cap === null) {
      return [choice<Act>({ op: "cap", usd: 0 }, 2), choice<Act>({ op: "cap", usd: 50 })];
    }
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (state.granted === null) return [choice<Act>({ op: "grant" })];
    return [
      choice<Act>({ op: "tick" }, 2),
      choice<Act>({ op: "cap", usd: state.cap === 0 ? 50 : 0 }, 2),
      ...w.calls
        .filter((call) => tierOf(call) === "general")
        .map((call) => choice<Act>({ op: "answer", call: call.id }, 3)),
    ];
  },
  act(w, action) {
    const { state } = w;
    arrive(state.seen, w.calls);
    switch (action.op) {
      case "cap": {
        state.cap = action.usd;
        const tier = { ...TIERS[GENERAL], daily_spend_cap_usd: action.usd };
        const body = { ...TIERS, [GENERAL]: tier };
        w.hosts.stavka.send({ as: "operator", method: "PUT", path: "/models/tiers", body });
        return;
      }
      case "tick":
        w.hosts.stavka.send(tick(state.game, {}));
        return;
      case "grant":
        state.granted = newest(state.seen);
        w.hosts.stavka.send(grant(state.game.epoch, BUDGET));
        return;
      case "answer":
        w.services["llm"]?.reply(action.call, decision([]));
    }
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, call, answer);
    if (isGrantCall(call) || (call.as === "operator" && call.path === "/models/tiers")) {
      assert(answer.status === 200, "saved", JSON.stringify(answer));
    }
  },
  check(w) {
    const { state } = w;
    const shown = grantShown(w.snapshots.stavka.detail);
    if (shown === null || state.granted === null) return;
    const reached = after(arrived(w), state.granted).filter((tier) => tier !== "heavy").length;
    assert(
      shown.requests_used === reached,
      "only-a-request-a-provider-got-is-charged",
      `${shown.requests_used} request(s) charged and ${reached} reached the provider; the tier's cap is ${String(state.cap)} USD`,
    );
  },
});
