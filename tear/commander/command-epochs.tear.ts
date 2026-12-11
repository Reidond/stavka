// Pass 1. Commands and mission epochs (`PRODUCT.md` section 5.2: an epoch is
// one run of the mission; a tick of an epoch already left is refused with
// `STALE_EPOCH`, and a command id `c{epoch}-{n}` belongs to the epoch that is
// running when it is sent).
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { errorCode, fullTick, tickReply } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";

type Act =
  | { readonly op: "full" }
  /** The game restarts: `connect` with the next mission epoch. */
  | { readonly op: "restart" }
  /** A tick of the epoch before the current one, from a game process that should be gone. */
  | { readonly op: "stale" };

interface State {
  game: Game;
  restartStep: number;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-command-epochs",
  maxSteps: 10,
  // A tick can be on the wire while the game restarts.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), restartStep: -1 }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "full" }, 4), choice<Act>({ op: "restart" })];
    if (w.state.game.epoch > 1) out.push(choice<Act>({ op: "stale" }, 2));
    return out;
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "restart") {
      w.state.restartStep = w.step;
      w.hosts.stavka.send(restart(game));
    } else if (action.op === "full") {
      w.hosts.stavka.send(tick(game, { groups: SQUADS }));
    } else {
      const body = fullTick({ epoch: game.epoch - 1, tickId: 500 + w.step, groups: SQUADS });
      w.hosts.stavka.send({ as: "game", call: "tick", body });
    }
  },
  reply(w, sent, reply) {
    const { game } = w.state;
    const call = sent.action as Extract<Call, { as: "game" }>;
    const answer = reply as { status: number; body: unknown };
    if (call.call !== "tick") return;
    const epoch = call.body["mission_epoch"] as number;
    for (const command of tickReply(answer)?.commands ?? []) {
      assert(
        command.command_id.startsWith(`c${epoch}-`),
        "command-of-its-epoch",
        `${command.command_id} was sent in answer to a tick of epoch ${epoch}`,
      );
    }
    if (epoch === game.epoch) {
      acknowledged(game, call, answer);
      return;
    }
    // Sent before a restart of the same round, it may have arrived first.
    if (answer.status === 200 && epoch === game.epoch - 1 && w.state.restartStep === w.step) return;
    assert(
      errorCode(answer) === "STALE_EPOCH",
      "old-epoch-tick-refused",
      `a tick of epoch ${epoch} in epoch ${game.epoch} was answered ${answer.status} ${String(errorCode(answer))}`,
    );
  },
});
