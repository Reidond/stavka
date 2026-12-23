// Pass 1. The general's daily spend cap (`PRODUCT.md` section 4.5): once it is
// reached the tier answers `limited` and the session goes `degraded`. The
// owner can raise the cap at any time, and a refusal costs no request, so the
// session asks again on the usual backoff (section 5.3: 120 s, doubling to 900
// s) and does not stay with the rules until the cap's day ends at midnight UTC.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { TIERS } from "../support/stack.ts";
import type { Detail } from "../support/wire.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { arrive, type Arrived, decision, grant, isGrantCall, tierOf } from "./provider.ts";

type Act =
  /** The owner saves the general's daily cap: nothing may be spent, or 50 USD. */
  | { readonly op: "cap"; readonly usd: 0 | 50 }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  /** `null` until saved in this trial: the stack keeps the last trial's. */
  cap: 0 | 50 | null;
  seen: Arrived;
}

/** `degradedBackoffMaxMs` of the Commander. */
const LONGEST_MS = 900_000;

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

const save = (usd: number): Call => ({
  as: "operator",
  method: "PUT",
  path: "/models/tiers",
  body: {
    ...TIERS,
    "stavka/commander": { ...TIERS["stavka/commander"], daily_spend_cap_usd: usd },
  },
});

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-spend-cap",
  maxSteps: 8,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), cap: null, seen: {} }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.cap === null) {
      return [choice<Act>({ op: "cap", usd: 0 }, 2), choice<Act>({ op: "cap", usd: 50 })];
    }
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const asked = w.calls.filter((call) => tierOf(call) === "general");
    return [
      choice<Act>({ op: "cap", usd: state.cap === 0 ? 50 : 0 }),
      choice<Act>({ op: "tick" }),
      choice<Act>({ op: "grant" }, 3),
      ...asked.map((call) => choice<Act>({ op: "answer", call: call.id }, 2)),
    ];
  },
  act(w, action) {
    const { state } = w;
    arrive(state.seen, w.calls);
    if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, decision([]));
      return;
    }
    if (action.op === "cap") state.cap = action.usd;
    w.hosts.stavka.send(
      action.op === "cap"
        ? save(action.usd)
        : action.op === "tick"
          ? tick(state.game, {})
          : grant(state.game.epoch, 6),
    );
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(state.game, call, answer);
    if (!isGrantCall(call)) return;
    const { mode } = (w.snapshots.stavka.detail as Detail).summary;
    // A call that left before the cap was lowered is still being answered.
    const deciding = w.calls.some((open) => tierOf(open) === "general");
    assert(
      mode === (state.cap === 0 && !deciding ? "degraded" : "llm"),
      "the-cap-decides-whether-the-general-is-used",
      `the cap is ${String(state.cap)} USD and the session is ${mode} after a grant`,
    );
  },
  check(w) {
    const { degradedForMs } = w.snapshots.stavka;
    if (degradedForMs === null || degradedForMs <= LONGEST_MS) return;
    knownBug("degraded-until-midnight", { issue: "https://github.com/Reidond/stavka/issues/180" });
    assert(
      false,
      "a-reached-cap-is-tried-again-within-the-backoff",
      "the general is not asked again for more than 900 s, whatever the owner does with the cap",
    );
  },
});
