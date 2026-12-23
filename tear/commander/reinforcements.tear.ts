// Pass 1. When a squad is raised (`PRODUCT.md` section 5.3, "Orders are
// stable"): "The rules reinforce one squad at a time: [...] none while a squad
// stands idle within 150 m of where the new one would appear". Once the squad
// has appeared and has its order, the next one is raised. Of two bases the new
// squad appears at the one farther from the enemy's.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame, receiptsOf } from "./game.ts";
import { report } from "./standing.ts";

/** The faction holds the headquarters and the farm; the enemy's airport is near the first. */
const [HQ, , FARM] = OBJECTIVES;

type Act =
  /** `idle`: a squad nobody gave work stands 140 m from the farm. */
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

const spawnRows = (detail: Detail | null) =>
  detail === null ? [] : ordered(detail).filter((row) => row.order.command.type === "spawn_group");

const spawns = (detail: Detail | null): string[] => spawnRows(detail).map((row) => row.command_id);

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
    const beside: Vector3 = [FARM.position[0] + 140, FARM.position[1], FARM.position[2]];
    const idle = state.idle ? [{ ...group(`g-idle-${state.born}`), position: beside }] : [];
    const groups = [march("g-1", 0), march("g-2", 1), ...state.raised, ...idle];
    w.hosts.stavka.send(
      report(state.game, { groups, receipts }, { [FARM.id]: { status: "friendly" } }),
    );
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
    for (const { command_id: id, order } of spawnRows(detail)) {
      const at = order.command.params["position"] as Vector3;
      const away = Math.hypot(at[0] - FARM.position[0], at[2] - FARM.position[2]);
      assert(
        away <= 150,
        "a-squad-is-raised-at-the-safest-base",
        `${id} raises one at ${at.join()}`,
      );
    }
    const all = spawns(detail);
    const coming = all.filter((id) => !state.done.includes(id));
    const now = all.filter((id) => !state.judged.includes(id));
    assert(coming.length <= 1, "one-squad-at-a-time", `${coming.join(", ")} are on their way`);
    assert(
      state.idle ? now.length === 0 : coming.length === 1,
      "a-squad-is-raised-when-the-last-one-has-work",
      `${state.idle ? "an idle squad stands at the farm" : "every squad is on the march"}; ${now.length} squad(s) were ordered now, ${coming.length} are on their way`,
    );
  },
});
