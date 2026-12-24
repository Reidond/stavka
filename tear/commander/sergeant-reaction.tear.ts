// Pass 1. A sergeant's order ends with its reason (`PRODUCT.md` section 5.3).
// It names no base, and the addon keeps a hold for good, so nobody else would
// end it while the model is in command: it is over once it is five minutes old
// and no enemy the side knows of is within 600 m of the squad, and not before.
// The general's own order to a bare place stands however old and quiet it is.
// The addon does not hear of the end and may still say how the order went: that
// changes nothing. When the owner then takes the grant back, the rules give the
// squad an order at once. The general decides once and then changes nothing; the
// model moves the clock through the minutes.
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
/** What the game says of an order the Commander has ended. */
const LATE = {
  "still running": { status: "accepted" },
  "carried out": { status: "completed" },
  replaced: { status: "failed", reason: "superseded" },
  "not reached": { status: "failed", reason: "destination_not_reached" },
} as const satisfies Record<string, Omit<Receipt, "command_id">>;
type Late = keyof typeof LATE;

type Act =
  /** Who gives the order this trial is about. */
  | { readonly op: "start"; readonly by: By }
  | { readonly op: "grant" }
  | { readonly op: "revoke" }
  | {
      readonly op: "report";
      readonly late: Late;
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
  /** Reports since the owner took the grant back with the order over; `null` before. */
  ruled: number | null;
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
  {
    SERGEANT_ROUND_SECONDS: "0",
    SERGEANT_HEARTBEAT_SECONDS: "0.1",
    RULE_INTERVAL_SECONDS: "0.1",
  },
  undefined,
  true,
);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-reaction",
  maxSteps: 12,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    by: null,
    granted: false,
    clock: 0,
    sent: [],
    had: null,
    over: false,
    ruled: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.by === null) {
      return (["a hold", "a press", "the general"] as const).map((by) =>
        choice<Act>({ op: "start", by }),
      );
    }
    const now = { op: "report", late: "still running", seconds: 0 } as const;
    if (state.game.acked === null) return [choice<Act>({ ...now, enemy: null })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    const order = bare(w.snapshots.stavka.detail as Detail | null);
    if (state.had === null && (order === undefined || !state.sent.includes(order.command_id))) {
      return [choice<Act>({ ...now, enemy: state.by === "the general" ? null : 200 })];
    }
    if (state.ruled !== null) return [choice<Act>({ ...now, enemy: null })];
    if (state.over) {
      const late = (Object.keys(LATE) as Late[]).map((said) =>
        choice<Act>({ ...now, late: said, enemy: null }),
      );
      // A new enemy may have brought a new reaction, which is not over.
      return order?.command_id === state.had?.id
        ? [...late, choice<Act>({ op: "revoke" }, 4), choice<Act>({ ...now, enemy: 200 })]
        : late;
    }
    return [
      choice<Act>({ ...now, seconds: 50, enemy: null }, 3),
      choice<Act>({ ...now, seconds: 50, enemy: 700 }),
      choice<Act>({ ...now, seconds: 50, enemy: 200 }),
      choice<Act>({ ...now, seconds: 280, enemy: null }, 3),
      choice<Act>({ ...now, seconds: 280, enemy: 200 }),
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
    if (action.op === "revoke") {
      state.ruled = 0;
      w.hosts.stavka.send({ as: "operator", method: "DELETE", path: "{session}/grant" });
      return;
    }
    if (state.ruled !== null) state.ruled += 1;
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
    // The game ends a squad's order when it gets the next one.
    const receipts: Receipt[] = state.sent.map((id, index) => ({
      command_id: id,
      ...(index < state.sent.length - 1
        ? LATE.replaced
        : id === state.had?.id
          ? LATE[action.late]
          : LATE["still running"]),
    }));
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
    const { had, by, over, clock, ruled } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const row = detail?.receipts.find((one) => one.command_id === had?.id);
    if (had === null || row === undefined) return;
    assert(
      `${row.status} ${String(row.reason)}` === (over ? "completed contact_gone" : "accepted null"),
      "a-reaction-ends-with-its-reason-and-no-other-order-does",
      `${clock - had.at} s after it, ${by} (${had.id}) is ${row.status} (${String(row.reason)})`,
    );
    if (ruled === null || ruled < 2 || detail === null) return;
    const order = standing(detail)[0];
    assert(
      order !== undefined && order.command_id !== had.id,
      "a-squad-whose-reaction-is-over-is-free-for-the-rules",
      `${ruled} reports after the owner took the grant back its newest order is still ${had.id}`,
    );
  },
});
