// Pass 1. When the rules may raise a squad at all (`PRODUCT.md` section 5.3):
// "the manpower reserve (12) and the group cap allow a spawn, whoever asks",
// the game's cooldown is over, and "none while another is still forming,
// wherever it is". `reinforcements` has where the new squad appears and that
// one comes at a time. The rules know all of this before they ask: an order
// the planner has to refuse is one more decision in the log at every cycle,
// and two squads raised for one is manpower the side does not get back.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { full, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";

const [HQ] = OBJECTIVES;

/** What stands in the way of a new squad. */
const REPORTS = {
  nothing: { manpower: 48, spare: 4, cooldown: 0, forming: false },
  /** A squad costs 6 and 12 stay in reserve. */
  "just enough manpower": { manpower: 18, spare: 4, cooldown: 0, forming: false },
  "the reserve": { manpower: 17, spare: 4, cooldown: 0, forming: false },
  "the cap": { manpower: 48, spare: 0, cooldown: 0, forming: false },
  "the cooldown": { manpower: 48, spare: 4, cooldown: 30, forming: false },
  "a squad that is forming": { manpower: 48, spare: 4, cooldown: 0, forming: true },
} as const;
type Situation = keyof typeof REPORTS;
const FREE: ReadonlyArray<Situation> = ["nothing", "just enough manpower"];

interface Act {
  readonly inTheWay: Situation;
}

interface State {
  game: Game;
  inTheWay: Situation;
  /** Squads that were raised. */
  raised: string[];
  /** Orders to raise one that the game was sent and has not carried out. */
  sent: string[];
  /** Orders to raise one shown before this step, and the decisions. */
  judged: string[];
  decided: string[];
}

/** Off to the front: a squad idle at the headquarters would be the reinforcement. */
const march = (id: string, index: number): Row => ({
  ...group(id),
  position: [HQ.position[0] + 240 + index * 10, 1.2, HQ.position[2]] satisfies Vector3,
  status: "moving",
});

const spawns = (detail: Detail | null) =>
  detail === null ? [] : ordered(detail).filter((row) => row.order.command.type === "spawn_group");
const isOpen = (row: ReturnType<typeof spawns>[number]): boolean =>
  ["queued", "sent", "resent", "accepted"].includes(row.order.state);

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-raise-when",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    inTheWay: "nothing",
    raised: [],
    sent: [],
    judged: [],
    decided: [],
  }),
  choices: () =>
    (Object.keys(REPORTS) as Situation[]).map((inTheWay): Choice<Act> => choice<Act>({ inTheWay })),
  act(w, { inTheWay }) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    state.inTheWay = inTheWay;
    state.judged = spawns(detail).map((row) => row.command_id);
    state.decided = (detail?.decisions ?? []).map((decision) => decision.id);
    const { manpower, spare, cooldown, forming } = REPORTS[inTheWay];
    // The addon names a squad it raised after the command (`g-c1-3`).
    const receipts = state.sent.map((id): Receipt => ({ command_id: id, status: "completed" }));
    state.raised.push(...state.sent.map((id) => `g-${id}`));
    state.sent = [];
    const groups = ["g-1", "g-2", ...state.raised].map(march);
    if (forming) {
      const row = { ...march("g-forming", 0), strength: { current: 0, max: 0 } };
      groups.push({ ...row, status: "initializing" });
    }
    const resources = {
      manpower,
      max_active_units: groups.length + spare,
      reinforcement_cooldown_seconds: cooldown,
    };
    w.hosts.stavka.send(full(state.game, { groups, receipts, resources }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    for (const command of acknowledged(state.game, sent.action as Call, answer)?.commands ?? []) {
      if (command.type === "spawn_group") state.sent.push(command.command_id);
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null) return;
    const refused = detail.decisions
      .filter((decision) => decision.actor === "rule" && !state.decided.includes(decision.id))
      .flatMap((decision) => decision.orders)
      // An order the planner refused has no command: the log numbers it within its decision.
      .filter((order) => order.type === "spawn_group" && /-r\d+$/.test(order.command_id ?? ""));
    assert(
      refused.length === 0,
      "the-rules-ask-for-no-squad-they-cannot-have",
      `in the way is ${state.inTheWay}, and the rules asked for ${refused.length} squad(s) that were refused (${String(refused[0]?.reason)})`,
    );
    const now = spawns(detail).filter((row) => !state.judged.includes(row.command_id));
    const open = spawns(detail).filter(isOpen);
    assert(
      FREE.includes(state.inTheWay) ? open.length === 1 : now.length === 0,
      "a-squad-is-raised-when-one-can-be",
      `in the way is ${state.inTheWay}: ${now.length} squad(s) were ordered now, ${open.length} are on their way`,
    );
  },
});
