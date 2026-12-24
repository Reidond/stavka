// Pass 1. The owner's one rewrite of a debrief (`PRODUCT.md` section 5.3, "The
// debrief and the grant") is not used up by a call no model answered: one the
// provider's own limit answered (its rate limit, an account with no balance
// left), and one that was lost because the Commander stopped while the model
// wrote, as in a deployment. Each may be asked for again, by a new click of
// the owner. A provider that fails and an answer that is no debrief use the
// rewrite up, and so does a debrief the model wrote. The model moves the clock
// past a lost call's two minutes.
//
// - a-limit-or-a-loss-keeps-the-rewrite: a rewrite is refused exactly when an
//   earlier one of this match was answered with something that is no limit.
// - the-debrief-says-whether-it-can-be-rewritten: what the Debrief tab offers
//   (`rewritable`) is what the next rewrite is answered.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";
import { end } from "./mission.ts";
import {
  arrive,
  type Arrived,
  arrived,
  debrief,
  newest,
  noBalance,
  outage,
  prose,
  rateLimit,
  tierOf,
} from "./provider.ts";

const ANSWERS = {
  debrief,
  /** No debrief: inference asks once more, and that call is answered like any. */
  prose,
  outage,
  rate: rateLimit,
  balance: noBalance,
} as const;
type How = keyof typeof ANSWERS;

const LIMITS: ReadonlySet<How> = new Set<How>(["rate", "balance"]);
const WEIGHT: Readonly<Record<How, number>> = {
  debrief: 1,
  prose: 1,
  outage: 1,
  rate: 2,
  balance: 2,
};

type Act =
  | { readonly op: "tick" | "end" | "rewrite" | "evict" | "later" | "load" }
  | { readonly op: "answer"; readonly call: string; readonly how: How };

interface State {
  game: Game;
  /** The epoch of the match that ended, whose debrief is rewritten; `null` until it has. */
  match: number | null;
  /** The Commander stopped while the model rewrote, and since then the clock passed the deadline. */
  lost: "no" | "just now" | "long ago";
  /** The newest model call when the Commander last stopped: an older one answers nobody. */
  stoppedAt: number;
  seen: Arrived;
  /** What the last call of the rewrite in hand was answered; `null` while none was, or it was lost. */
  last: How | null;
  /** An earlier rewrite of this match was answered with something that is no limit. */
  used: boolean;
  /** The owner has been refused a rewrite: nothing more to ask. */
  refused: boolean;
}

interface Shown {
  readonly status: string;
  readonly rewritable?: boolean;
  readonly mission_epoch?: number;
}

/** More than the model's two minutes and the minute the Commander gives it on top. */
const LATER_SECONDS = 200;

// The rules look a quarter second after a tick: that look closes what was lost.
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

const usedBy = ({ used, last }: State): boolean => used || (last !== null && !LIMITS.has(last));

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rewrite-comes-back",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    match: null,
    lost: "no",
    stoppedAt: 0,
    seen: {},
    last: null,
    used: false,
    refused: false,
  }),
  choices(w): Choice<Act>[] {
    const { game, match, lost, stoppedAt, refused } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (match === null) return [choice<Act>({ op: "end" })];
    if (lost === "just now") return [choice<Act>({ op: "later" })];
    if (lost === "long ago") return [choice<Act>({ op: "load" })];
    const writing = w.calls.filter(
      (call) => tierOf(call) !== "general" && sequence(call.id) > stoppedAt,
    );
    if (writing.length > 0) {
      return [
        choice<Act>({ op: "evict" }, 3),
        ...writing.flatMap(({ id: call }) =>
          (Object.keys(ANSWERS) as How[]).map((how) =>
            choice<Act>({ op: "answer", call, how }, WEIGHT[how]),
          ),
        ),
      ];
    }
    const shown = w.snapshots.stavka.debrief as Shown | null;
    if (refused || shown?.status === "writing") return [];
    return [choice<Act>({ op: "rewrite" })];
  },
  act(w, action) {
    const { state } = w;
    arrive(state.seen, w.calls);
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "tick":
        return send(tick(state.game, { groups: SQUADS }));
      case "end":
        state.match = state.game.epoch;
        return send(end(state.game.epoch));
      case "rewrite":
        state.used = usedBy(state);
        state.last = null;
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: state.match },
        });
      case "evict":
        state.lost = "just now";
        state.last = null;
        state.stoppedAt = newest(arrived(w));
        return send({ as: "evict" });
      case "later":
        state.lost = "long ago";
        return send({ as: "clock", seconds: LATER_SECONDS });
      case "load":
        // The game starts its next mission: the Commander looks again at its next tick.
        state.lost = "no";
        return send(restart(state.game));
      case "answer":
        state.last = action.how;
        w.services["llm"]?.reply(action.call, ANSWERS[action.how]());
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    if (call.as !== "operator" || !call.path.endsWith("/rewrite")) return;
    state.refused = answer.status !== 200;
    assert(
      answer.status === (state.used ? 400 : 200),
      "a-limit-or-a-loss-keeps-the-rewrite",
      `a rewrite was answered ${JSON.stringify(answer)}, and ${state.used ? "an" : "no"} earlier one was answered with something that is no limit`,
    );
  },
  check(w) {
    const { state } = w;
    const shown = w.snapshots.stavka.debrief as Shown | null;
    if (shown === null || shown.mission_epoch !== state.match || shown.status === "writing") return;
    expect(
      { rewritable: shown.rewritable === true },
      "the-debrief-says-whether-it-can-be-rewritten",
    ).toEqual({ rewritable: !usedBy(state) });
  },
});
