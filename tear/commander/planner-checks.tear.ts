// Pass 1. "The planner checks every order before it is queued" (`PRODUCT.md`
// section 5.3), whoever gave it and whatever has changed by the time it
// leaves. Every decision of this general holds one sound order and one of
// each kind the game could not carry out; the game's supplies, its map and
// who has which squad change between ticks. The page of a decision says which
// of its orders the planner refused or took back (`packages/commander-api/README.md`,
// "`getDecision` is one decision end to end").
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, sequence, type Vector3 } from "../support/wire.ts";
import { contact, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { arenaMap, SEA } from "./map.ts";
import { decision, grant, type Order, tierOf } from "./provider.ts";
import { report } from "./standing.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;

const ORDERS: ReadonlyArray<Order> = [
  { action: "attack", group_id: "g-sound", objective_id: AIRPORT.id },
  // Half its soldiers are left, and somebody defends the airport.
  { action: "attack", group_id: "g-weak", objective_id: AIRPORT.id },
  // The farm says it cannot be taken now. The next order for the squad can be carried out.
  { action: "attack", group_id: "g-farm", objective_id: FARM.id },
  { action: "move", group_id: "g-farm", position: [1300, 3200] },
  { action: "move", group_id: "g-far", position: [90_000, 90_000] },
  { action: "move", group_id: "g-sea", position: SEA },
  // Nobody ever reported this squad.
  { action: "defend", group_id: "g-ghost", objective_id: HQ.id },
  // A player has it.
  { action: "defend", group_id: "g-taken", objective_id: HQ.id },
  // The game is still raising it.
  { action: "defend", group_id: "g-new", objective_id: HQ.id },
  { action: "defend", group_id: "g-twice", objective_id: HQ.id },
  { action: "attack", group_id: "g-twice", objective_id: AIRPORT.id },
  { action: "defend", group_id: "g-nowhere", objective_id: "base-Nowhere", position: [1200, 3200] },
  // The side's own squads are in the airport, and it is still the enemy's.
  { action: "reinforce", objective_id: AIRPORT.id },
  { action: "reinforce", objective_id: HQ.id },
  { action: "reinforce", objective_id: HQ.id },
];

/** The same decision with the two orders for g-twice the other way round: the first is the one that counts. */
const SWAPPED: ReadonlyArray<Order> = ORDERS.map((order) =>
  order.group_id !== "g-twice"
    ? order
    : order.action === "defend"
      ? { action: "attack", group_id: "g-twice", objective_id: AIRPORT.id }
      : { action: "defend", group_id: "g-twice", objective_id: HQ.id },
);

/** 280 m from the airport, so it defends it, and too far from every squad to concern a sergeant. */
const DEFENDER: Vector3 = [808, 38, 2652];

const NAMES = [
  "g-sound",
  "g-weak",
  "g-farm",
  "g-far",
  "g-sea",
  "g-taken",
  "g-twice",
  "g-nowhere",
  "g-new",
];

/** What the faction can pay for: a squad costs 6 and 12 manpower stay in reserve. */
const SUPPLIES = {
  plenty: { manpower: 48, max_active_units: 12, reinforcement_cooldown_seconds: 0 },
  "one squad": { manpower: 23, max_active_units: 12, reinforcement_cooldown_seconds: 0 },
  reserve: { manpower: 17, max_active_units: 12, reinforcement_cooldown_seconds: 0 },
  "one place": { manpower: 48, max_active_units: 10, reinforcement_cooldown_seconds: 0 },
  full: { manpower: 48, max_active_units: 9, reinforcement_cooldown_seconds: 0 },
  cooldown: { manpower: 48, max_active_units: 12, reinforcement_cooldown_seconds: 30 },
} as const;
type Supply = keyof typeof SUPPLIES;

type Act =
  | { readonly op: "tick"; readonly supply: Supply; readonly soundTaken: boolean }
  | { readonly op: "map" }
  | { readonly op: "grant" }
  | { readonly op: "decide"; readonly call: string; readonly swapped: boolean }
  /** The owner opens a decision that had an order taken back as it left. */
  | { readonly op: "open"; readonly decision: string };

interface State {
  game: Game;
  /** What the game last reported, and whether it has sent its map. */
  supply: Supply;
  taken: string[];
  mapped: boolean;
  /** Commands shown before this step, and those the game was sent. */
  judged: string[];
  sent: string[];
  /** Per squad, the last command the game was sent for it, which it is carrying out. */
  running: Record<string, Command & { readonly command_id: string }>;
  decided: number;
  /** The general has decided on what the game last reported. */
  settled: boolean;
  /** What the general's last decision wants of g-twice. */
  twice: "attack_group" | "defend_group";
}

interface Command {
  readonly type: string;
  readonly params: Readonly<Record<string, unknown>>;
}

const spawnsAllowed = (supply: Supply): number => {
  const {
    manpower,
    max_active_units: cap,
    reinforcement_cooldown_seconds: wait,
  } = SUPPLIES[supply];
  return wait > 0 ? 0 : Math.min(Math.floor((manpower - 12) / 6), cap - NAMES.length);
};

/** Why the game could not carry this command out as it stands, or `null`. */
const wrong = (
  command: Command,
  state: Readonly<Pick<State, "supply" | "mapped">> & { readonly taken: ReadonlyArray<string> },
): string | null => {
  const squad = command.params["group_id"];
  const at = (command.params["destination"] ?? command.params["position"]) as
    | readonly [number, number, number]
    | undefined;
  if (typeof squad === "string" && !NAMES.includes(squad)) return "nobody reported the squad";
  if (typeof squad === "string" && state.taken.includes(squad)) return "a player has the squad";
  if (squad === "g-new") return "the squad is still forming";
  if (at !== undefined && (at[0] > 4096 || at[2] > 4096)) return "it points off the map";
  if (at !== undefined && state.mapped && at[0] === SEA[0] && at[2] === SEA[1]) {
    return "it points into the sea";
  }
  if (command.type === "attack_group" && at?.[0] === FARM.position[0]) {
    return "the base cannot be taken now";
  }
  if (command.type === "attack_group" && squad === "g-weak") return "the squad is too weak";
  if (command.type === "spawn_group" && at?.[0] === AIRPORT.position[0]) {
    return "the base is the enemy's";
  }
  if (squad === "g-nowhere" && at?.[0] === 1200) return "the order names no known objective";
  if (command.type === "spawn_group" && spawnsAllowed(state.supply) < 1) {
    return `no squad can be raised (${state.supply})`;
  }
  return null;
};

type ListedOrder = Detail["decisions"][number]["orders"][number];
interface OpenedOrder extends ListedOrder {
  readonly verdict: "accepted" | "rejected" | "dropped";
  readonly verdict_reason: string | null;
}

/** An order the planner refused has no command: the log numbers it within its decision. */
const REFUSED = /-r\d+$/;
/** Queued, and refused as it was to leave. */
const takenBack = ({ command_id, outcome }: ListedOrder): boolean =>
  outcome === "rejected" && !REFUSED.test(command_id ?? "");

const whatItSays = ({ type, params }: Command): string => JSON.stringify([type, params]);

/**
 * The newest decision made is the general's and was applied, so its orders are the last word.
 * One it is still asked for has decided nothing: here the next call is open as soon as one is answered.
 */
const lastDecisionStands = (detail: Detail): boolean => {
  const [latest] = detail.decisions
    .filter((entry) => entry.status !== "pending")
    .sort((left, right) => sequence(right.id) - sequence(left.id));
  return latest?.actor === "general" && latest.status === "applied";
};

const stack = stavkaHost({ ...GENERAL_ALWAYS_CALLS, GENERAL_UNDER_FIRE_SECONDS: "0" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-planner-checks",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    supply: "plenty",
    taken: [],
    mapped: false,
    judged: [],
    sent: [],
    running: {},
    decided: 0,
    settled: false,
    twice: "defend_group",
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const ticks = (Object.keys(SUPPLIES) as Supply[]).flatMap((supply) => [
      choice<Act>({ op: "tick", supply, soundTaken: false }, 3),
      choice<Act>({ op: "tick", supply, soundTaken: true }),
    ]);
    if (state.game.acked === null) return ticks;
    const asked = w.calls.filter((call) => tierOf(call) === "general");
    const { decisions, summary } = w.snapshots.stavka.detail as Detail;
    const tookBack = decisions.find((entry) => entry.orders.some(takenBack));
    const { grant: shown } = summary;
    return [
      ...ticks,
      ...(state.mapped ? [] : [choice<Act>({ op: "map" }, 8)]),
      ...(shown === null ? [choice<Act>({ op: "grant" }, 40)] : []),
      ...(tookBack === undefined ? [] : [choice<Act>({ op: "open", decision: tookBack.id }, 6)]),
      ...asked.flatMap((call) =>
        [false, true].map((swapped) =>
          choice<Act>({ op: "decide", call: call.id, swapped }, state.settled ? 5 : 15),
        ),
      ),
    ];
  },
  act(w, action) {
    const { state } = w;
    const shown = w.snapshots.stavka.detail as Detail | null;
    state.judged = shown === null ? [] : ordered(shown).map((row) => row.command_id);
    switch (action.op) {
      case "tick": {
        state.settled = false;
        state.supply = action.supply;
        state.taken = action.soundTaken ? ["g-taken", "g-sound"] : ["g-taken"];
        for (const squad of state.taken) delete state.running[squad];
        const groups = NAMES.map((id, index): Row => {
          const squad = group(id, index);
          return {
            ...squad,
            strength: { current: id === "g-weak" ? 3 : 6, max: 6 },
            ...(state.taken.includes(id) ? { controllable: false } : {}),
            ...(id === "g-new" ? { status: "initializing", strength: { current: 0, max: 0 } } : {}),
          };
        });
        const contacts = [contact("e-1", "g-sound", DEFENDER)];
        const resources = SUPPLIES[action.supply];
        // The addon says so of a base with squads of both sides, whoever owns it.
        const bases = { [AIRPORT.id]: { status: "contested" } } as const;
        w.hosts.stavka.send(report(state.game, { groups, contacts, resources }, bases));
        return;
      }
      case "map":
        state.mapped = true;
        w.hosts.stavka.send({ as: "game", call: "map", body: arenaMap(state.game.epoch) });
        return;
      case "grant":
        w.hosts.stavka.send(grant(state.game.epoch, 5));
        return;
      case "open":
        w.hosts.stavka.send({
          as: "operator",
          method: "GET",
          path: `{session}/decisions/${action.decision}`,
        });
        return;
      case "decide":
        state.decided += 1;
        state.settled = true;
        state.twice = action.swapped ? "attack_group" : "defend_group";
        w.services["llm"]?.reply(action.call, decision(action.swapped ? SWAPPED : ORDERS));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `${call.as} was answered ${JSON.stringify(answer)}`);
    for (const order of (answer.body as { orders?: ReadonlyArray<OpenedOrder> }).orders ?? []) {
      const due = REFUSED.test(order.command_id ?? "")
        ? "rejected"
        : takenBack(order)
          ? "dropped"
          : "accepted";
      assert(
        order.verdict === due && (order.verdict_reason === null) === (due === "accepted"),
        "a-decision-says-what-became-of-its-orders",
        `${order.command_id} is ${due}, and the decision's page says ${order.verdict} (${String(order.verdict_reason)})`,
      );
    }
    // An order may have waited while the game changed: it is judged again as it leaves.
    for (const command of acknowledged(state.game, call, answer)?.commands ?? []) {
      if (state.sent.includes(command.command_id)) continue;
      const why = wrong(command, state);
      state.sent.push(command.command_id);
      assert(
        why === null,
        "no-order-the-game-cannot-carry-out",
        `${command.command_id} (${command.type} ${JSON.stringify(command.params)}) was sent: ${String(why)}`,
      );
      const squad = command.params["group_id"];
      if (typeof squad !== "string") continue;
      const last = state.running[squad];
      state.running[squad] = command;
      if (last === undefined || whatItSays(last) !== whatItSays(command)) continue;
      // "A new order makes the addon fail the group's running one" (section 5.3).
      assert(
        false,
        "a-squad-is-told-once",
        `${command.command_id} gives ${squad} the order it is carrying out, ${last.command_id}`,
      );
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const rows = ordered(detail);
    const open = rows.filter((row) =>
      ["queued", "sent", "resent", "accepted"].includes(row.order.state),
    );
    const fresh = open.filter((row) => !state.judged.includes(row.command_id));
    for (const row of fresh) {
      const command = row.order.command;
      const why = wrong(command, state);
      const raised = open.filter((one) => one.order.command.type === "spawn_group").length;
      const many = command.type === "spawn_group" && raised > spawnsAllowed(state.supply);
      assert(
        why === null && !many,
        "no-order-the-game-cannot-carry-out",
        `${row.command_id} (${command.type} ${JSON.stringify(command.params)}) was queued: ${why ?? `${raised} squads are being raised with supplies for ${spawnsAllowed(state.supply)}`}`,
      );
    }
    for (const entry of detail.decisions) {
      const squadsOrdered = entry.orders
        .filter((order) => order.outcome !== "rejected" && order.group_id !== null)
        .map((order) => order.group_id);
      assert(
        new Set(squadsOrdered).size === squadsOrdered.length,
        "a-squad-is-told-once",
        `${entry.id} gives two orders to one squad: ${squadsOrdered.join(", ")}`,
      );
    }
    // A player who had the squad since the last decision ended its order.
    if (state.settled && !state.taken.includes("g-sound")) {
      const attack = open.some(
        (row) => row.order.group_id === "g-sound" && row.order.command.type === "attack_group",
      );
      assert(
        attack || !lastDecisionStands(detail),
        "a-sound-order-is-given",
        "g-sound can attack the airport, was told to, and has no such order",
      );
    }
    // "A decision gives a group one order, the first that passes" (section 5.3).
    if (state.settled) {
      assert(
        open.some(
          (row) => row.order.group_id === "g-farm" && row.order.command.type === "move_group",
        ) || !lastDecisionStands(detail),
        "the-first-order-that-passes-counts",
        "g-farm was sent to a base that cannot be taken, then told to move, and has no such order",
      );
    }
    if (state.decided > 0) {
      const newest = open
        .filter((row) => row.order.group_id === "g-twice")
        .sort((left, right) => sequence(right.command_id) - sequence(left.command_id))[0];
      assert(
        newest?.order.command.type === state.twice || !lastDecisionStands(detail),
        "the-last-decision-counts",
        `the last decision gives g-twice ${state.twice} first, and its newest open order is ${String(newest?.order.command.type)}`,
      );
    }
  },
});
