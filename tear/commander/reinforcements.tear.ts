// Pass 1. When a squad is raised (`PRODUCT.md` section 5.3, "Orders are
// stable"): "The rules reinforce one squad at a time, and not while a squad
// stands idle [...] within 150 m of where the new one would appear". Once the
// squad has appeared and has its order, the next one is raised.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { full, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame, receiptsOf } from "./game.ts";

const [HQ] = OBJECTIVES;

type Act =
  /** `idle`: a squad nobody gave work stands at the headquarters. */
  | { readonly op: "tick"; readonly idle: boolean }
  /** The squad on its way appears and marches off. */
  | { readonly op: "appears"; readonly id: string };

interface State {
  game: Game;
  born: number;
  /** The squads that were raised. */
  raised: Row[];
  idle: boolean;
  /** Orders to raise a squad shown before this step, and those the game carried out. */
  judged: string[];
  done: string[];
}

const march = (id: string, index: number): Row => ({
  ...group(id),
  position: [HQ.position[0] + 240 + index * 10, 1.2, HQ.position[2]] satisfies Vector3,
  status: "moving",
});

const spawns = (detail: Detail | null): string[] =>
  detail === null
    ? []
    : ordered(detail)
        .filter((row) => row.order.command.type === "spawn_group")
        .map((row) => row.command_id);

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-reinforcements",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, raised: [], idle: false, judged: [], done: [] }),
  choices(w): Choice<Act>[] {
    const out = [
      choice<Act>({ op: "tick", idle: false }, 2),
      choice<Act>({ op: "tick", idle: true }, 2),
    ];
    const next = spawns(w.snapshots.stavka.detail as Detail | null).find(
      (id) => !w.state.done.includes(id),
    );
    if (next !== undefined) out.push(choice<Act>({ op: "appears", id: next }, 6));
    return out;
  },
  act(w, action) {
    const { state } = w;
    state.judged = spawns(w.snapshots.stavka.detail as Detail | null);
    state.idle = action.op === "tick" && action.idle;
    const receipts: Receipt[] = [];
    if (action.op === "appears") {
      // The addon names a squad it raised after the command (`g-c1-3`).
      state.raised.push(march(`g-${action.id}`, 2 + state.raised.length));
      receipts.push({ command_id: action.id, status: "completed" });
    }
    if (state.idle) state.born += 1;
    // A squad the Commander never saw: nobody has given it an order yet.
    const idle = state.idle ? [group(`g-idle-${state.born}`)] : [];
    const groups = [march("g-1", 0), march("g-2", 1), ...state.raised, ...idle];
    w.hosts.stavka.send(full(state.game, { groups, receipts }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (acknowledged(state.game, call, answer) === null) return;
    state.done.push(...receiptsOf(call).map((receipt) => receipt.command_id));
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null) return;
    const all = spawns(detail);
    const coming = all.filter((id) => !state.done.includes(id));
    const now = all.filter((id) => !state.judged.includes(id));
    assert(coming.length <= 1, "one-squad-at-a-time", `${coming.join(", ")} are on their way`);
    assert(
      state.idle ? now.length === 0 : coming.length === 1,
      "a-squad-is-raised-when-the-last-one-has-work",
      `${state.idle ? "an idle squad stands at the headquarters" : "every squad is on the march"}; ${now.length} squad(s) were ordered now, ${coming.length} are on their way`,
    );
  },
});
