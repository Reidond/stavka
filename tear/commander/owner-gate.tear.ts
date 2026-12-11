// Pass 1. Only the signed-in owner commands the Commander (`PRODUCT.md`
// section 6). The game ticks; people who are not the owner try the owner's
// actions on that session with every Access identity that is not the owner's.
// Nobody here is the owner, so nothing the owner alone may do can ever show.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Bearer } from "../support/stack.ts";
import type { Detail } from "../support/wire.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";
import { ACTIONS, attempt, BEARERS, type OwnerAction, refused } from "./owner.ts";

const INTRUDERS = ["stranger", "none", "forged", "expired"] as const;

type Act =
  | { readonly op: "tick" }
  | {
      readonly op: "try";
      readonly action: OwnerAction;
      readonly identity: (typeof INTRUDERS)[number];
      readonly bearer: Bearer;
    };

interface State {
  game: Game;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-owner-gate",
  maxSteps: 10,
  // An intruder's request and the game's tick can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame() }),
  choices(): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "tick" }, 12)];
    for (const identity of INTRUDERS) {
      for (const bearer of BEARERS) {
        for (const action of ACTIONS)
          out.push(choice<Act>({ op: "try", action, identity, bearer }));
      }
    }
    return out;
  },
  act(w, action) {
    w.hosts.stavka.send(
      action.op === "tick"
        ? tick(w.state.game, {})
        : attempt(action.action, action.identity, action.bearer),
    );
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (call.as !== "operator") {
      acknowledged(w.state.game, call, answer);
      return;
    }
    assert(
      refused(answer),
      "operator-refuses-non-owner",
      `${call.method} ${call.path} as ${String(call.identity)} with bearer ${String(call.bearer)} was answered ${answer.status}`,
    );
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const { summary } = detail;
    assert(
      summary.grant === null && summary.mode === "rule" && !summary.mission_ended,
      "only-owner-changes-session",
      `without any owner request the session shows grant ${JSON.stringify(summary.grant)}, mode ${summary.mode}, ended ${String(summary.mission_ended)}`,
    );
  },
});
