// Pass 1. What the game server's credentials are for (`PRODUCT.md` section 6
// and section 5.3, "Game-server credentials never authorize model use"): its
// Access service token and machine bearer together send ticks, and neither
// alone nor both together do anything the owner does.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Bearer, Identity } from "../support/stack.ts";
import type { Detail } from "../support/wire.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";
import { ACTIONS, attempt, BEARERS, type OwnerAction, refused } from "./owner.ts";

type Act =
  | { readonly op: "tick" }
  /** A tick that does not carry the game's two credentials. */
  | { readonly op: "bad-tick"; readonly identity: Identity; readonly bearer: Bearer }
  /** An owner's action with the game's service token. */
  | { readonly op: "try"; readonly action: OwnerAction; readonly bearer: Bearer };

interface State {
  game: Game;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-game-credentials",
  maxSteps: 10,
  // An intruder's request and the game's tick can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame() }),
  choices(): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "tick" }, 8)];
    for (const bearer of BEARERS) {
      for (const action of ACTIONS) out.push(choice<Act>({ op: "try", action, bearer }));
    }
    for (const identity of ["owner", "stranger", "none", "forged", "expired"] as const) {
      out.push(choice<Act>({ op: "bad-tick", identity, bearer: "game" }, 2));
    }
    out.push(choice<Act>({ op: "bad-tick", identity: "service", bearer: "wrong" }, 2));
    out.push(choice<Act>({ op: "bad-tick", identity: "service", bearer: "none" }, 2));
    return out;
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "try") {
      w.hosts.stavka.send(attempt(action.action, "service", action.bearer));
      return;
    }
    const next = tick(game, {}) as Extract<Call, { as: "game" }>;
    if (action.op === "tick") {
      w.hosts.stavka.send(next);
      return;
    }
    // The tick is never counted, so its id stays free for the next real one.
    game.next -= 1;
    w.hosts.stavka.send({ ...next, identity: action.identity, bearer: action.bearer });
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (call.as === "operator") {
      assert(
        refused(answer),
        "game-credential-no-owner-action",
        `${call.method} ${call.path} with the game's service token and bearer ${String(call.bearer)} was answered ${answer.status}`,
      );
      return;
    }
    if (call.as !== "game") return;
    if (call.identity === undefined) {
      acknowledged(w.state.game, call, answer);
      return;
    }
    assert(
      refused(answer),
      "game-ingress-needs-both-credentials",
      `a tick as ${call.identity} with bearer ${String(call.bearer)} was answered ${answer.status}`,
    );
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    // Only ticks with both of the game's credentials moved the session on: a
    // refused tick is never the session's last, and never creates a session.
    assert(
      (detail?.summary.last_tick_id ?? null) === w.state.game.acked,
      "game-ingress-needs-both-credentials",
      `the session is at tick ${String(detail?.summary.last_tick_id)}; the last tick the game sent with both credentials is ${String(w.state.game.acked)}`,
    );
  },
});
