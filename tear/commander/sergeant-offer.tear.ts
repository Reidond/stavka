// Pass 1. A sergeant is asked only what its squad may and can do now
// (`PRODUCT.md` section 5.3): what the general allows it, less a press or a
// flank past its leash, a hold at the post the squad already defends and a fall
// back when it is there. Beside those it may always keep the order as it is, and a
// sergeant with nothing left to choose is not asked: every question is the
// owner's money. The general has the only squad defend the headquarters, with
// one of a few standing orders for the whole trial; the squad is at its post or
// 300 m off it, the enemy somewhere on the line east of the base. The
// sergeants are too unsure to be acted on, so the order never changes.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { TakenCall } from "../support/stack.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { ASKED_MS, casualty, contact } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { askedOf, grant } from "./provider.ts";
import { KEEP_ORDER, script } from "./scripted.ts";
import { report } from "./standing.ts";

const [HQ] = OBJECTIVES;
const SQUAD = "g-alpha";
const LEASH_METRES = 400;
/** A flank goes round the enemy at this distance. */
const FLANK_METRES = 120;

const ACTIONS = ["press", "hold", "fall_back", "flank", "call_support"] as const;
type Action = (typeof ACTIONS)[number];
const ALLOWED: ReadonlyArray<ReadonlyArray<Action>> = [
  ACTIONS,
  ["press", "flank"],
  ["hold"],
  ["fall_back", "call_support"],
];

/** Metres east of the headquarters. */
interface Scene {
  readonly squad: number;
  readonly enemy: number | null;
}
const SCENES: ReadonlyArray<Scene> = [0, 300].flatMap((squad) =>
  // Inside the leash whatever the squad does; past it; and between the two for a flank.
  [150, 390, 550].map((enemy) => ({ squad, enemy })),
);
const QUIET: Scene = { squad: 0, enemy: null };

type Act =
  /** What the general allows the squad's sergeant, for the whole trial. */
  | { readonly op: "start"; readonly allowed: ReadonlyArray<Action> }
  | { readonly op: "grant" }
  | { readonly op: "report"; readonly scene: Scene };

interface State {
  game: Game;
  allowed: ReadonlyArray<Action> | null;
  granted: boolean;
  now: Scene;
  /** What held before this step. */
  before: Scene;
  /** How often the sergeant was seen asked before this step. */
  asked: number;
  /** Reports after which it has something to choose. */
  owed: number;
  unaccepted: string[];
}

const [x, y, z] = HQ.position;
const at = (east: number): Vector3 => [x + east, y, z];

/** What the squad's sergeant is to be offered, or `null` when it is not to be asked. */
const offer = ({ squad, enemy }: Scene, allowed: ReadonlyArray<Action>): string | null => {
  if (enemy === null) return null;
  const inLeash = (metres: number): boolean => metres <= LEASH_METRES || metres <= squad;
  const can: Readonly<Record<Action, boolean>> = {
    press: inLeash(enemy),
    flank: inLeash(Math.hypot(enemy, FLANK_METRES)),
    hold: squad > 100,
    fall_back: squad > 50,
    call_support: true,
  };
  const labels = allowed.filter((label) => can[label]);
  return labels.length === 0 ? null : [...labels, KEEP_ORDER].sort().join(" ");
};

const orders = [{ action: "defend", group_id: SQUAD, objective_id: HQ.id, intent: "Keep it." }];
const firstOf = (allowed: ReadonlyArray<Action>) => ({
  intent: "Keep the headquarters.",
  orders,
  standing_orders: [{ group_id: SQUAD, allowed, leash_m: LEASH_METRES }],
});

/** The labels offered in every call that asks the squad's sergeant; a call may be for events alone. */
const offersIn = (snap: { readonly scripted: ReadonlyArray<TakenCall> }): string[] =>
  snap.scripted
    .map((call) => askedOf(call).questions?.["g0.action"]?.criteria)
    .filter((criteria) => criteria !== undefined)
    .map((criteria) => Object.keys(criteria).sort().join(" "));

const stack = stavkaHost({ SERGEANT_ROUND_SECONDS: "0", SERGEANT_HEARTBEAT_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-offer",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    allowed: null,
    granted: false,
    now: QUIET,
    before: QUIET,
    asked: 0,
    owed: 0,
    unaccepted: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.allowed === null) {
      return ALLOWED.map((allowed) => choice<Act>({ op: "start", allowed }));
    }
    const quiet = choice<Act>({ op: "report", scene: QUIET });
    if (state.game.acked === null) return [quiet];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    const decided = (w.snapshots.stavka.detail as Detail | null)?.decisions.some(
      (one) => one.actor === "general" && one.status === "applied",
    );
    if (decided !== true) return [quiet];
    return SCENES.map((scene) => choice<Act>({ op: "report", scene }));
  },
  act(w, action) {
    const { state } = w;
    state.before = state.now;
    state.asked = offersIn(w.snapshots.stavka).length;
    if (action.op === "start") {
      state.allowed = action.allowed;
      const provider = script(firstOf(action.allowed), "hold", 0, 0.3);
      w.hosts.stavka.send({ as: "wait", ms: 0, provider });
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    state.now = action.scene;
    const { squad, enemy } = action.scene;
    if (offer(action.scene, state.allowed ?? []) !== null) state.owed += 1;
    const receipts: Receipt[] = state.unaccepted.map((id) => ({
      command_id: id,
      status: "accepted",
    }));
    state.unaccepted = [];
    const says = {
      groups: [{ ...group(SQUAD), position: at(squad), status: "engaged" as const }],
      contacts: enemy === null ? [] : [contact("e-1", SQUAD, at(enemy))],
      events: enemy === null ? [] : [casualty(`ev-${state.game.next}`, SQUAD, at(squad))],
      resources: { manpower: 0 },
      receipts,
    };
    w.hosts.stavka.send(report(state.game, says));
    if (enemy !== null) w.hosts.stavka.send({ as: "wait", ms: ASKED_MS });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(w.state.game, sent.action as Call, answer);
    for (const command of answered?.commands ?? []) w.state.unaccepted.push(command.command_id);
  },
  check(w) {
    const { state } = w;
    const { allowed } = state;
    if (allowed === null) return;
    const right = [state.now, state.before].map((scene) => offer(scene, allowed));
    const offers = offersIn(w.snapshots.stavka);
    for (const offered of offers.slice(state.asked)) {
      assert(
        right.includes(offered),
        "a-sergeant-is-offered-what-it-may-and-can-do",
        `allowed ${allowed.join(", ")}, ${JSON.stringify(state.now)} after ${JSON.stringify(state.before)}: it was offered "${offered}", not ${right.map((one) => (one === null ? "left alone" : `"${one}"`)).join(" or ")}`,
      );
    }
    assert(
      state.owed < 3 || offers.length > 0,
      "a-sergeant-with-a-choice-is-asked",
      `after ${state.owed} reports that leave it a choice it was never asked`,
    );
  },
});
