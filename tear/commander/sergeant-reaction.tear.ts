// Pass 1. A sergeant's order ends with its reason (`PRODUCT.md` section 5.3).
// It names no base, and the addon keeps a hold for good, so nobody else would
// end it while the model is in command: it is over once it is five minutes old
// and no enemy the side knows of is within 600 m of the squad, and not before.
// The general's own order to a bare place stands however old and quiet it is.
// The general decides once and then changes nothing; the model moves the clock
// through the minutes.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, type Receipt } from "../support/wire.ts";
import { ASKED_MS, casualty, contact } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grant } from "./provider.ts";
import { CARRY_ON, script } from "./scripted.ts";
import { baseOf, report, standing } from "./standing.ts";

const SQUAD = "g-alpha";
const KEPT_SECONDS = 300;

type By = "a hold" | "a press" | "the general";

type Act =
  /** Who gives the order this trial is about. */
  | { readonly op: "start"; readonly by: By }
  | { readonly op: "grant" }
  | {
      readonly op: "report";
      /** The time that passes before the game reports. */
      readonly seconds: number;
      /** How far from the squad the enemy is; `null`: no enemy is known. */
      readonly enemy: number | null;
    };

interface State {
  game: Game;
  by: By | null;
  granted: boolean;
  /** Seconds the clock was moved. */
  clock: number;
  sent: string[];
  /** The order, when it was given, and whether its reason is gone by now. */
  had: { readonly id: string; readonly at: number } | null;
  over: boolean;
}

const { position } = group(SQUAD);
const [x, y, z] = position;
/** 300 m from the headquarters: on no base. */
const PLACE = [x + 300, y, z] as const;

const HOLD_THERE = {
  intent: "Watch the road.",
  orders: [
    { action: "defend", group_id: SQUAD, position: [PLACE[0], PLACE[2]], intent: "Watch it." },
  ],
  standing_orders: [],
};

/** The squad's newest order that names no base. */
const bare = (detail: Detail | null) => {
  const order = detail === null ? undefined : standing(detail)[0];
  return order === undefined || baseOf(order) !== null ? undefined : order;
};

const stack = stavkaHost(
  { SERGEANT_ROUND_SECONDS: "0", SERGEANT_HEARTBEAT_SECONDS: "0.1" },
  undefined,
  true,
);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-reaction",
  maxSteps: 11,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    by: null,
    granted: false,
    clock: 0,
    sent: [],
    had: null,
    over: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.by === null) {
      return (["a hold", "a press", "the general"] as const).map((by) =>
        choice<Act>({ op: "start", by }),
      );
    }
    if (state.game.acked === null) return [choice<Act>({ op: "report", seconds: 0, enemy: null })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    const order = bare(w.snapshots.stavka.detail as Detail | null);
    if (state.had === null && (order === undefined || !state.sent.includes(order.command_id))) {
      return [
        choice<Act>({ op: "report", seconds: 0, enemy: state.by === "the general" ? null : 200 }),
      ];
    }
    return [
      choice<Act>({ op: "report", seconds: 50, enemy: null }, 3),
      choice<Act>({ op: "report", seconds: 50, enemy: 700 }),
      choice<Act>({ op: "report", seconds: 50, enemy: 200 }),
      choice<Act>({ op: "report", seconds: 280, enemy: null }, 3),
      choice<Act>({ op: "report", seconds: 280, enemy: 200 }),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "start") {
      state.by = action.by;
      const first = action.by === "the general" ? HOLD_THERE : CARRY_ON;
      const label = action.by === "a press" ? "press" : "hold";
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(first, label) });
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      w.hosts.stavka.send(grant(state.game.epoch, 1000, 14_400_000));
      return;
    }
    const order = bare(w.snapshots.stavka.detail as Detail | null);
    if (state.had === null && order !== undefined && state.sent.includes(order.command_id)) {
      state.had = { id: order.command_id, at: state.clock };
    }
    if (action.seconds > 0) w.hosts.stavka.send({ as: "clock", seconds: action.seconds });
    state.clock += action.seconds;
    const near = action.enemy !== null && action.enemy <= 600;
    state.over ||=
      state.by !== "the general" &&
      state.had !== null &&
      state.clock - state.had.at >= KEPT_SECONDS &&
      !near;
    const receipts: Receipt[] = state.sent.map((id) => ({ command_id: id, status: "accepted" }));
    const says = {
      events: near ? [casualty(`ev-${state.game.next}`, SQUAD, PLACE)] : [],
      groups: [{ ...group(SQUAD), position: PLACE, status: "defending" as const }],
      contacts:
        action.enemy === null ? [] : [contact("e-1", SQUAD, [PLACE[0] + action.enemy, y, z])],
      resources: { manpower: 0 },
      receipts,
    };
    w.hosts.stavka.send(report(state.game, says));
    if (near) w.hosts.stavka.send({ as: "wait", ms: ASKED_MS });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(state.game, sent.action as Call, answer);
    for (const { command_id: id } of answered?.commands ?? []) {
      if (!state.sent.includes(id)) state.sent.push(id);
    }
  },
  check(w) {
    const { had, by, over, clock } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const row = detail?.receipts.find((one) => one.command_id === had?.id);
    if (had === null || row === undefined) return;
    assert(
      ["completed", "failed", "rejected"].includes(row.status) === over,
      "a-reaction-ends-with-its-reason-and-no-other-order-does",
      `${clock - had.at} s after it, ${by} (${had.id}) is ${row.status} (${String(row.reason)})`,
    );
  },
});
