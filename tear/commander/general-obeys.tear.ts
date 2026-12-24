// Pass 1. A general that does what its instructions say gets what it asked
// for (`PRODUCT.md` section 5.2). This one takes from the instructions of its
// own call how a position is written, how far from a held base and for how
// much manpower a squad is raised, which bases may be attacked and which
// squads are too weak to attack one that is defended, and gives every squad an
// order by them: the weak one goes to a base nobody is known to defend. No
// such order is refused, each becomes the command that was meant, and the next
// situation shows the standing order it gave. It has two plans and changes
// from one to the other once the game has its orders, because the order a
// squad carries out is refused when repeated.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, sequence, type Vector3 } from "../support/wire.ts";
import { contact, full, ordered } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { grant, tierOf } from "./provider.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;
/** `[x, z]` in metres. */
type Place = readonly [number, number];
type Plan = "first" | "second";

type Act =
  /** Which of the two enemy bases can be taken, and whether anybody is seen at them. */
  | { readonly op: "tick"; readonly open: "airport" | "farm"; readonly guarded: boolean }
  | { readonly op: "grant" }
  | { readonly op: "decide"; readonly call: string; readonly plan: Plan };

/** A defender of each enemy base, too far from every squad to concern a sergeant. */
const DEFENDERS = [
  contact("e-airport", "g-1", [808, 38, 2652]),
  contact("e-farm", "g-1", [2400, 53, 2750]),
];

/** What the general means by an order, and what the game must be told. */
interface Meant {
  readonly type: string;
  readonly at: Place;
  readonly radius?: number;
}

interface State {
  game: Game;
  open: "airport" | "farm";
  guarded: boolean;
  /** The number of the last decision, and whether the game has its orders. */
  decided: number;
  sent: boolean;
  /** What that decision meant, by squad. */
  meant: Record<string, Meant>;
  leash: number | null;
  /** The newest call of the general before this step. */
  top: number;
}

const SHARES: Readonly<Record<string, number>> = { half: 1 / 2, third: 1 / 3, quarter: 1 / 4 };

/** What the instructions of a call say, and what its document shows. */
const read = (call: OpenCall) => {
  const text = String((call.body as { inputs?: { system?: unknown } }).inputs?.system);
  const found = (pattern: RegExp): string => {
    const match = pattern.exec(text)?.[1];
    if (match === undefined) throw new Error(`the instructions do not say ${String(pattern)}`);
    return match;
  };
  const document = documentOf(call) as {
    readonly resources: { readonly spawn_cost: number; readonly reinforcements_left: number };
    readonly objectives: ReadonlyArray<{
      readonly id: string;
      readonly can_take_now?: boolean;
      readonly known_defenders?: number;
    }>;
    readonly groups: ReadonlyArray<{
      readonly id: string;
      readonly strength: string;
      readonly sergeant_may: ReadonlyArray<string>;
      readonly sergeant_anchor?: string;
      readonly sergeant_leash_m?: number;
    }>;
  };
  return {
    document,
    /** `x, z` or the other way round. */
    axes: found(/or a "position" \[([xz], [xz])\] in metres/),
    raisedWithin: Number(found(/at a "position" within (\d+) m of one/)),
    cost: Number(found(/spawns one squad for (\d+) manpower/)),
    /** A squad with no more of its soldiers left than this is too weak. */
    weakAt: SHARES[found(/at or below (?:a )?(half|quarter|third)\b.*? may not attack/)] ?? 0,
    attackable: found(/Attack only bases with "can_take_now": (true|false)/) === "true",
  };
};

/** The last has two of its six soldiers left. */
const NAMES = ["g-1", "g-2", "g-3", "g-4", "g-5", "g-weak"] as const;
const flat = (at: Vector3): Place => [at[0], at[2]];

const orders = (plan: Plan, told: ReturnType<typeof read>) => {
  const write = ([x, z]: Place) => (told.axes === "x, z" ? [x, z] : [z, x]);
  const shown = (id: string) => told.document.objectives.find((row) => row.id === id);
  const base = [AIRPORT, FARM].find(({ id }) => shown(id)?.can_take_now === told.attackable);
  if (base === undefined) throw new Error("the document has no base to attack");
  const beside: Place = [base.position[0] + 30, base.position[2]];
  const raised: Place = [HQ.position[0] + told.raisedWithin - 10, HQ.position[2]];
  const [left = 0, of = 1] = (
    told.document.groups.find((row) => row.id === "g-weak")?.strength ?? ""
  )
    .split("/")
    .map(Number);
  const tooWeak = left / of <= told.weakAt && shown(base.id)?.known_defenders !== 0;
  const out: { readonly meant: Meant; readonly order: Record<string, unknown> }[] =
    plan === "first"
      ? [
          {
            meant: { type: "attack_group", at: flat(base.position) },
            order: { action: "attack", objective_id: base.id },
          },
          {
            meant: { type: "move_group", at: [1500, 3000] },
            order: { action: "move", position: write([1500, 3000]) },
          },
          {
            meant: { type: "defend_group", at: flat(HQ.position), radius: 120 },
            order: { action: "defend", objective_id: HQ.id, radius: 120 },
          },
          {
            meant: { type: "patrol_group", at: [1300, 3400], radius: 220 },
            order: { action: "patrol", position: write([1300, 3400]), radius: 220 },
          },
          {
            meant: { type: "sweep_group", at: beside },
            order: { action: "sweep", objective_id: base.id, position: write(beside) },
          },
          tooWeak
            ? {
                meant: { type: "move_group", at: flat(HQ.position) },
                order: { action: "move", objective_id: HQ.id },
              }
            : {
                meant: { type: "attack_group", at: flat(base.position) },
                order: { action: "attack", objective_id: base.id },
              },
        ]
      : [
          {
            meant: { type: "defend_group", at: flat(HQ.position), radius: 50 },
            order: { action: "defend", objective_id: HQ.id },
          },
          // No repeats of the first plan: another place, another radius, another kind.
          {
            meant: { type: "move_group", at: [1500, 3060] },
            order: { action: "move", position: write([1500, 3060]) },
          },
          {
            meant: { type: "defend_group", at: [1100, 3200], radius: 30 },
            order: { action: "defend", position: write([1100, 3200]), radius: 30 },
          },
          {
            meant: { type: "patrol_group", at: [1300, 3400], radius: 90 },
            order: { action: "patrol", position: write([1300, 3400]), radius: 90 },
          },
          {
            meant: { type: "attack_group", at: beside },
            order: { action: "attack", position: write(beside) },
          },
          {
            meant: { type: "defend_group", at: flat(HQ.position), radius: 50 },
            order: { action: "defend", objective_id: HQ.id },
          },
        ];
  return {
    meant: Object.fromEntries(NAMES.map((id, index) => [id, out[index]!.meant])),
    orders: [
      ...NAMES.map((id, index) => ({ ...out[index]!.order, group_id: id, intent: `Order ${id}.` })),
      ...(told.document.resources.reinforcements_left > 0
        ? [{ action: "reinforce", position: write(raised), intent: "Raise a squad." }]
        : []),
    ],
    raised,
  };
};

const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-obeys",
  maxSteps: 8,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    open: "airport",
    guarded: false,
    decided: 0,
    sent: true,
    meant: {},
    leash: null,
    top: 0,
  }),
  choices(w): Choice<Act>[] {
    const { game, decided, sent, open, guarded } = w.state;
    const ticks = (["airport", "farm"] as const).flatMap((open) =>
      [true, false].map((guarded) => choice<Act>({ op: "tick", open, guarded })),
    );
    if (game.acked === null) return ticks;
    // The bases stay as they are: a decision made on what is no longer so is refused for good reason.
    if (!sent) return [choice<Act>({ op: "tick", open, guarded })];
    const [call] = generals(w.calls);
    if (call === undefined) return [choice<Act>({ op: "grant" })];
    const plan = decided % 2 === 0 ? "first" : "second";
    return [choice<Act>({ op: "decide", call: call.id, plan })];
  },
  act(w, action) {
    const { state } = w;
    state.top = Math.max(state.top, ...generals(w.calls).map((call) => sequence(call.id)));
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "tick") {
      state.open = action.open;
      state.guarded = action.guarded;
      state.sent = true;
      const groups = NAMES.map((id, index) => ({
        ...group(id, index),
        strength: { current: id === "g-weak" ? 2 : 6, max: 6 },
      }));
      const call = full(state.game, {
        groups,
        contacts: action.guarded ? DEFENDERS : [],
      }) as Extract<Call, { as: "game" }>;
      const objectives = OBJECTIVES.map((base) =>
        base.id === HQ.id
          ? base
          : { ...base, capturable: (base.id === AIRPORT.id) === (action.open === "airport") },
      );
      const snapshot = { ...(call.body["snapshot"] as Record<string, unknown>), objectives };
      w.hosts.stavka.send({ ...call, body: { ...call.body, snapshot } });
      return;
    }
    const open = w.calls.find((call) => call.id === action.call);
    if (open === undefined) return;
    const told = read(open);
    assert(
      told.cost === told.document.resources.spawn_cost,
      "the-instructions-and-the-document-agree",
      `a squad costs ${told.cost} by the instructions and ${told.document.resources.spawn_cost} by the document`,
    );
    const plan = orders(action.plan, told);
    state.decided += 1;
    state.sent = false;
    state.meant = plan.meant;
    state.leash = action.plan === "first" ? null : 700;
    const standing = {
      group_id: "g-1",
      allowed: ["press", "hold"],
      anchor_objective_id: HQ.id,
      ...(state.leash === null ? {} : { leash_m: state.leash }),
    };
    w.services["llm"]?.reply(
      action.call,
      answered({
        intent: `Plan ${state.decided}.`,
        orders: plan.orders,
        standing_orders: [standing],
      }),
    );
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.decided === 0) return;
    const decision = detail.decisions.find((entry) => entry.intent === `Plan ${state.decided}.`);
    if (decision === undefined) return;
    const refused = decision.orders.filter((order) => order.outcome === "rejected");
    assert(
      refused.length === 0,
      "an-order-by-the-instructions-is-not-refused",
      refused.map((order) => `${order.type} of ${order.group_id}: ${order.reason}`).join("; "),
    );
    const rows = ordered(detail);
    const commands: Record<string, unknown> = Object.fromEntries(
      decision.orders.flatMap(({ group_id: squad, command_id: id }) => {
        const command = rows.find((row) => row.command_id === id)?.order.command;
        if (squad === null || command === undefined) return [];
        const { params } = command;
        const at = (params["destination"] ?? params["position"]) as Vector3;
        const radius = params["radius"] as number | undefined;
        return [
          [
            squad,
            { type: command.type, at: flat(at), ...(radius === undefined ? {} : { radius }) },
          ],
        ];
      }),
    );
    expect(commands, "each-order-is-the-one-that-was-meant").toEqual(state.meant);
    const next = generals(w.calls).find((call) => sequence(call.id) > state.top);
    if (next === undefined) return;
    const row = read(next).document.groups.find((one) => one.id === "g-1");
    expect(
      { may: row?.sergeant_may, anchor: row?.sergeant_anchor, leash: row?.sergeant_leash_m },
      "the-standing-order-is-the-one-given",
      // 400 m when the general names no leash.
    ).toEqual({ may: ["press", "hold"], anchor: HQ.id, leash: state.leash ?? 400 });
  },
});
