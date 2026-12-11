// Pass 1. The rule commander orders only squads the game reported
// (`PRODUCT.md` section 5.1): a command never names a group that the latest
// full snapshot does not hold.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { acknowledged, type Game, newGame, squads, tick } from "./game.ts";

type Act =
  /** A full snapshot reporting one of `SETS`. */
  { readonly op: "full"; readonly set: number } | { readonly op: "delta" };

const SETS = [squads("g-alpha", "g-bravo"), squads("g-alpha"), squads("g-bravo", "g-charlie")];

interface State {
  game: Game;
  /** The squads of each full snapshot, with the step it was sent in. */
  fulls: { step: number; ids: string[] }[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-command-targets",
  maxSteps: 10,
  // Two ticks can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), fulls: [] }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = SETS.map((_, set) => choice<Act>({ op: "full", set }));
    if (w.state.game.acked !== null) out.push(choice<Act>({ op: "delta" }, 3));
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "delta") {
      w.hosts.stavka.send(tick(state.game, {}));
      return;
    }
    const groups = SETS[action.set] ?? [];
    state.fulls.push({ step: w.step, ids: groups.map((squad) => squad.id) });
    w.hosts.stavka.send(tick(state.game, { groups }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Extract<Call, { as: "game" }>;
    const answered = acknowledged(state.game, call, reply as { status: number; body: unknown });
    if (answered === null) return;
    // The reply to a full snapshot is held against that snapshot. A delta is
    // held against the newest full snapshot of an earlier step and any of
    // this round, which may have arrived before it.
    const own = (call.body["snapshot"] as { friendly_groups: { id: string }[] } | undefined)
      ?.friendly_groups;
    const before = state.fulls.filter((full) => full.step < w.step).at(-1);
    const known = new Set(
      own?.map((squad) => squad.id) ?? [
        ...(before?.ids ?? []),
        ...state.fulls.filter((full) => full.step === w.step).flatMap((full) => full.ids),
      ],
    );
    for (const command of answered.commands) {
      const target = command.params["group_id"];
      assert(
        typeof target !== "string" || known.has(target),
        "orders-only-reported-groups",
        `${command.command_id} orders ${String(target)}; the game reported ${[...known].join(", ")}`,
      );
    }
  },
});
