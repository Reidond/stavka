// Pass 1. The general's call fails, and the mission may be over by then. While
// it goes on "rules as safety net" decide in its place (`PRODUCT.md` section
// 5.3). "The owner's end also stops the Commander deciding for the rest of that
// epoch" and "nothing goes out after the end" (section 5.4). A squad that
// appeared while the general was thinking has no order yet, so the rules have
// something to say.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Command, type Detail, group } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { end } from "./mission.ts";
import { decision, grant, outage, prose, refusal, tierOf } from "./provider.ts";

/** How the provider answers: the key refused, down, no JSON, or a decision that changes nothing. */
const ANSWERS = {
  refused: refusal(),
  down: outage(),
  prose: prose(),
  "carry on": decision([]),
} as const;
type How = keyof typeof ANSWERS;

type Act =
  | { readonly op: "tick" }
  /** The owner grants, and a new squad stands there before the general has answered. */
  | { readonly op: "grant" }
  | { readonly op: "end" }
  /** Every open call gets this answer, a second try of the inference service too. */
  | { readonly op: "answer"; readonly how: How };

interface State {
  game: Game;
  granted: boolean;
  how: How | null;
  /** Every order shown when the owner ended the mission; `null` while it goes on. */
  atEnd: ReadonlyArray<string> | null;
}

const LATE = group("g-late", 2);

const ordersOf = (detail: Detail): string[] =>
  detail.decisions
    .flatMap((entry) => entry.orders)
    .flatMap((order) => (order.command_id === null ? [] : [order.command_id]));

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-failed-after-the-end",
  maxSteps: 7,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), granted: false, how: null, atEnd: null }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    const open = w.calls.some((call) => tierOf(call) !== "heavy");
    const answers = (Object.keys(ANSWERS) as How[])
      .filter((how) => state.how === null || state.how === how)
      .map((how) => choice<Act>({ op: "answer", how }));
    return [
      ...(open ? answers : [choice<Act>({ op: "tick" })]),
      ...(state.atEnd === null ? [choice<Act>({ op: "end" }, state.how === null ? 8 : 1)] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    const groups = state.granted ? [...SQUADS, LATE] : SQUADS;
    if (action.op === "tick") return send(tick(game, { groups }));
    if (action.op === "grant") {
      state.granted = true;
      send(grant(game.epoch, 20));
      return send(tick(game, { groups: [...SQUADS, LATE] }));
    }
    if (action.op === "end") {
      state.atEnd = ordersOf(w.snapshots.stavka.detail as Detail);
      return send(end(game.epoch));
    }
    state.how = action.how;
    for (const call of w.calls) {
      if (tierOf(call) !== "heavy") w.services["llm"]?.reply(call.id, ANSWERS[action.how]);
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    const answered = acknowledged(w.state.game, sent.action as Call, answer);
    if (answered === null || w.state.atEnd === null) return;
    const ids = (answered.commands as ReadonlyArray<Command>).map((one) => one.command_id);
    expect(ids, "nothing-goes-out-after-the-end").toEqual([]);
  },
  check(w) {
    const { atEnd, how } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    if (atEnd !== null) {
      expect(ordersOf(detail), "nobody-decides-after-the-owners-end").toEqual([...atEnd]);
    } else if (how === "refused") {
      const ordered = detail.decisions.flatMap((entry) => entry.orders);
      assert(
        ordered.some((order) => order.group_id === LATE.id && order.command_id !== null),
        "the-rules-decide-for-a-call-that-failed",
        "the general's call was refused and the squad that had come meanwhile has no order",
      );
    }
  },
});
