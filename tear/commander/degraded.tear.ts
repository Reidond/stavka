// Pass 1. `degraded` (`PRODUCT.md` section 5.3): when the general's key is
// rejected, or it fails three times in a row, it is not called again and the
// rules give the orders; the rules also cover a failure now and then, which
// changes nothing else. The owner's next grant, or switch to `llm`, tries the
// model again from the start: it takes three failures in a row once more.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, type Group, group } from "../support/wire.ts";
import { full, newestOrder } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import {
  after,
  arrive,
  type Arrived,
  arrived,
  decision,
  grant,
  newest,
  outage,
  refusal,
  tierOf,
} from "./provider.ts";

type Act =
  /** Two squads the Commander never saw are reported, so somebody has to order them. */
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  /** The owner's own switch, once the general had to stop. */
  | { readonly op: "llm" }
  | { readonly op: "answer"; readonly call: string; readonly how: "well" | "down" | "refused" };

interface State {
  game: Game;
  squads: Group[];
  born: number;
  seen: Arrived;
  failures: number;
  /** The newest call when the general had to stop; `null` while it may be asked. */
  stoppedAt: number | null;
  /** This step was a failed answer. */
  failed: boolean;
}

/** `generalFailureLimit` of the Commander. */
const LIMIT = 3;

const stack = stavkaHost({ ...GENERAL_ALWAYS_CALLS, RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-degraded",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    squads: [],
    born: 0,
    seen: {},
    failures: 0,
    stoppedAt: null,
    failed: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const asked = w.calls.filter((call) => tierOf(call) === "general");
    if (asked.length === 0) {
      const again = state.stoppedAt === null ? [] : [choice<Act>({ op: "llm" }, 2)];
      return [choice<Act>({ op: "tick" }, 2), choice<Act>({ op: "grant" }), ...again];
    }
    return [
      choice<Act>({ op: "tick" }),
      ...asked.flatMap((call) => [
        choice<Act>({ op: "answer", call: call.id, how: "well" }, 2),
        choice<Act>({ op: "answer", call: call.id, how: "down" }, 5),
        choice<Act>({ op: "answer", call: call.id, how: "refused" }),
      ]),
    ];
  },
  act(w, action) {
    const { state } = w;
    arrive(state.seen, w.calls);
    state.failed = action.op === "answer" && action.how !== "well";
    if (action.op === "tick") {
      state.squads = [0, 1].map((index) => group(`g-${state.born + index}`, index));
      state.born += 2;
      w.hosts.stavka.send(full(state.game, { groups: state.squads }));
    } else if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 6));
    } else if (action.op === "llm") {
      w.hosts.stavka.send({
        as: "operator",
        method: "PUT",
        path: "{session}/mode",
        body: { mode: "llm" },
      });
    } else {
      const answer = { well: () => decision([]), down: outage, refused: refusal }[action.how]();
      w.services["llm"]?.reply(action.call, answer);
      state.failures = action.how === "well" ? 0 : state.failures + 1;
      if (action.how === "refused" || state.failures >= LIMIT) {
        state.stoppedAt = newest(state.seen);
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    if (call.as === "operator" && call.method === "PUT" && answer.status === 200) {
      state.stoppedAt = null;
      state.failures = 0;
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || detail.summary.grant === null) return;
    const { mode, grant: shown } = detail.summary;
    if (state.stoppedAt === null) {
      assert(
        mode !== "degraded",
        "degraded-only-when-the-general-cannot-be-used",
        `the session is degraded after ${state.failures} failure(s) in a row`,
      );
      if (!state.failed) return;
    } else {
      const calls = after(arrived(w), state.stoppedAt).length;
      assert(
        calls === 0 && mode !== "llm",
        "a-general-that-cannot-be-used-is-not-asked",
        `the session is ${mode} and ${calls} call(s) were made after the general had to stop (${shown.requests_used} of ${shown.request_budget} requests used)`,
      );
    }
    for (const squad of state.squads) {
      assert(
        newestOrder(detail, squad.id) > 0,
        "the-rules-order-the-squads-instead",
        `${squad.id} is idle in ${mode} after a failed answer and has no order`,
      );
    }
  },
});
