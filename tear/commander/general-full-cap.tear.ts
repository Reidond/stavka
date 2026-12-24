// Pass 1. "The general can do the same" (`PRODUCT.md` section 5.3, "A spent
// squad makes room for a new one"). With the cap reached the general is told it
// may raise one squad when a worn one can go for it. Orders it one, the worn
// squad leaves and the new one comes, in one reply: one at most, and none for
// nothing. Never a squad a player leads, one that attacks or is on its way to
// its post, or one the same answer gives an order. The game reports something
// new between the general's document and its answer: what counts is the last
// report. When a player would see the worn squad go, or the engine has no room
// for a new one in its place, the game keeps it and raises none. The general is
// told why, and no other is tried while the trial lasts.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Command,
  type Detail,
  group,
  OBJECTIVES,
  type Receipt,
  sequence,
  type Vector3,
} from "../support/wire.ts";
import type { Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { decision, grant, type Order, tierOf } from "./provider.ts";
import { report } from "./standing.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;
const CAP = 2;
const NO_ROOM = "the game has no room for 6 more soldiers";

/** `with an order`: beside the reinforcement one squad is told to hold the headquarters. */
type Plan = "nothing" | "reinforce" | "reinforce twice" | "reinforce with an order" | "attack";

/** What the game reports new: losses, a player's squad, a first walk, the farm, a refusal, the engine's limit. */
type News = "nothing" | "wear" | "hold" | "walk" | "farm" | "refuse" | "crowd";

type Act =
  | { readonly op: "grant" }
  /** Until the general is asked again. */
  | { readonly op: "wait" }
  | {
      readonly op: "decide";
      readonly call: string;
      readonly plan: Plan;
      /** The squad the plan orders, if it orders one. */
      readonly squad: string | null;
    }
  | { readonly op: "tick"; readonly news: News };

interface State {
  game: Game;
  squads: { readonly id: string; readonly position: Vector3; strength: number }[];
  /** The squad a player leads. */
  held: string | null;
  /** The faction holds the farm. */
  farm: boolean;
  /** The game removes no squad: a player is near every one. */
  refuses: boolean;
  /** The game has room for the soldiers there are and no more. */
  crowded: boolean;
  /** The squads the game would not remove, those sent to attack, and those sent to a post they are not at. */
  refused: string[];
  attacking: string[];
  sent: string[];
  /** The squad that still walks where its spawn sent it: it reports `moving` and has no order. */
  walks: string | null;
  /** The commands of the last reply: the game carries them out at its next report. */
  arrived: Command[];
  /** The game refused the general's reinforcement since its last document. */
  noRoom: boolean;
  /** The game reported since the general's last answer. */
  reported: boolean;
  /** The general's decisions and the newest call before this step. */
  decided: string[];
  top: number;
  /** The newest call before the grant: it is of the session of an earlier trial. */
  foreign: number | null;
}

const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");
const metres = (a: Vector3, b: Vector3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const cap = (state: State) => (state.crowded ? state.squads.length : CAP);
const has = (commands: ReadonlyArray<Command>, type: string) =>
  commands.some((command) => command.type === type);

/** The squads that may go for a new one, by the game's last report. */
const spent = (state: State): string[] =>
  state.squads.length !== cap(state) ||
  // For five minutes, and no trial is that long.
  state.refused.length > 0 ||
  has(state.arrived, "spawn_group") ||
  has(state.arrived, "despawn_group")
    ? []
    : state.squads
        .filter(
          ({ id, position, strength }) =>
            strength <= 3 &&
            id !== state.held &&
            !state.attacking.includes(id) &&
            // Two minutes on one spot would end a march; no trial is that long.
            !state.sent.includes(id) &&
            id !== state.walks &&
            [HQ, ...(state.farm ? [FARM] : [])].some(
              (base) => metres(base.position, position) < 300,
            ),
        )
        .map(({ id }) => id);

const decisionsOf = (detail: Detail | null) =>
  (detail?.decisions ?? []).filter(
    ({ actor, status }) => actor === "general" && status === "applied",
  );

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-full-cap",
  maxSteps: 20,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    squads: [],
    held: null,
    farm: true,
    refuses: false,
    crowded: false,
    refused: [],
    attacking: [],
    sent: [],
    walks: null,
    arrived: [],
    noRoom: false,
    reported: false,
    decided: [],
    top: 0,
    foreign: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const tick = (news: News, weight = 1) => choice<Act>({ op: "tick", news }, weight);
    if (state.game.acked === null) return [tick("nothing")];
    const { foreign } = state;
    if (foreign === null) return [choice<Act>({ op: "grant" })];
    const call = generals(w.calls).find(({ id }) => sequence(id) > foreign);
    if (call === undefined) return [choice<Act>({ op: "wait" })];
    if (!state.reported) {
      if (state.squads.length === 0) return [tick("nothing")];
      const strong = state.squads.some(({ strength }) => strength > 3);
      return [
        tick("nothing", 2),
        ...(strong && state.squads.length === CAP ? [tick("wear", 8)] : []),
        tick("hold"),
        tick("walk", 2),
        tick("farm"),
        tick("refuse"),
        tick("crowd"),
      ];
    }
    const decide = (plan: Plan, squad: string | null, weight: number) =>
      choice<Act>({ op: "decide", call: call.id, plan, squad }, weight);
    // A squad that takes orders and is not on its way out.
    const free = state.squads.find(
      ({ id }) =>
        id !== state.held && !state.arrived.some(({ params }) => params["group_id"] === id),
    );
    return [
      decide("nothing", null, 2),
      decide("reinforce", null, 5),
      decide("reinforce twice", null, 2),
      ...(free === undefined
        ? []
        : [decide("reinforce with an order", free.id, 2), decide("attack", free.id, 1)]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    state.top = Math.max(state.top, ...generals(w.calls).map((call) => sequence(call.id)));
    state.decided = decisionsOf(detail).map(({ id }) => id);
    if (action.op === "grant") {
      state.foreign = state.top;
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "wait") {
      w.hosts.stavka.send({ as: "wait", ms: 300 });
      return;
    }
    if (action.op === "decide") {
      state.reported = false;
      const base = state.farm ? FARM : HQ;
      const raise: Order = { action: "reinforce", objective_id: base.id };
      const { plan, squad } = action;
      const orders: Order[] = plan.startsWith("reinforce") ? [raise] : [];
      if (plan === "reinforce twice") orders.push(raise);
      if (squad !== null) {
        const attack = plan === "attack";
        state.attacking = state.attacking.filter((id) => id !== squad);
        if (attack) state.attacking.push(squad);
        const at = state.squads.find(({ id }) => id === squad)?.position ?? HQ.position;
        state.sent = state.sent.filter((id) => id !== squad);
        if (!attack && metres(at, HQ.position) > 100) state.sent.push(squad);
        if (state.walks === squad) state.walks = null;
        orders.push({
          action: attack ? "attack" : "defend",
          group_id: squad,
          objective_id: attack ? AIRPORT.id : HQ.id,
        });
      }
      w.services["llm"]?.reply(action.call, decision(orders));
      return;
    }
    state.reported = state.foreign !== null;
    state.noRoom = false;
    // The game carries out the orders of the last reply in turn.
    const receipts: Receipt[] = [];
    for (const { command_id, type, params } of state.arrived) {
      const squad = String(params["group_id"]);
      const fail = (reason: string) => receipts.push({ command_id, status: "failed", reason });
      if (type === "spawn_group") {
        if (state.squads.length >= CAP) fail("reinforcement_limit");
        else if (state.crowded) {
          fail("ai_limit");
          state.noRoom = true;
        } else {
          const position = params["position"] as Vector3;
          state.squads.push({ id: `g-${command_id}`, position, strength: 6 });
          receipts.push({ command_id, status: "completed" });
        }
      } else if (type === "despawn_group") {
        const seen = state.refuses || squad === state.held;
        if (seen || state.crowded) {
          fail(seen ? "cannot_despawn_now" : "ai_limit");
          state.refused.push(squad);
          state.noRoom ||= !seen;
        } else {
          state.squads = state.squads.filter(({ id }) => id !== squad);
          receipts.push({ command_id, status: "completed" });
        }
      } else receipts.push({ command_id, status: "accepted" });
    }
    state.arrived = [];
    if (action.news === "wear") {
      state.squads.forEach((squad, index) => {
        squad.strength = Math.min(squad.strength, 1 + (index % 2));
      });
    }
    if (action.news === "hold") {
      const [weakest] = [...state.squads].sort((left, right) => left.strength - right.strength);
      state.held = state.held === null ? (weakest?.id ?? null) : null;
    }
    if (action.news === "walk") {
      const free = state.squads.find(
        ({ id }) => ![...state.attacking, ...state.sent, state.held].includes(id),
      );
      state.walks = state.walks === null ? (free?.id ?? null) : null;
    }
    if (action.news === "farm") state.farm = !state.farm;
    if (action.news === "refuse") state.refuses = !state.refuses;
    if (action.news === "crowd") state.crowded = !state.crowded;
    const groups = state.squads.map(({ id, position, strength }): Row => ({
      ...group(id),
      position,
      strength: { current: strength, max: 6 },
      status: state.attacking.includes(id)
        ? "engaged"
        : id === state.walks
          ? "moving"
          : "defending",
      ...(id === state.held ? { controllable: false } : {}),
    }));
    w.hosts.stavka.send(
      report(
        state.game,
        { groups, receipts, resources: { max_active_units: cap(state) } },
        { [FARM.id]: { status: state.farm ? "friendly" : "enemy", capturable: true } },
      ),
    );
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { readonly status: number; readonly body: unknown };
    const answered = acknowledged(state.game, sent.action as Call, answer);
    if (answered !== null) state.arrived = [...answered.commands];
  },
  check(w) {
    const state = w.state as State;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.foreign === null) return;
    const { squads, arrived } = state;
    const shown = `cap ${cap(state)}, squads ${squads.map(({ id, strength }) => `${id} (${strength})`).join(", ")}; held ${state.held}, attacking ${state.attacking.join() || "none"}, sent ${state.sent.join() || "none"}, walks ${state.walks}, refused ${state.refused.join() || "none"}, farm ours ${state.farm}`;
    const out = arrived.findIndex(({ type }) => type === "despawn_group");
    assert(
      out < 0 || arrived.slice(out).some(({ type }) => type === "spawn_group"),
      "no-squad-leaves-for-nothing",
      `the game was sent ${arrived.map(({ type }) => type).join()}: ${shown}`,
    );
    const made = decisionsOf(detail).find(({ id }) => !state.decided.includes(id));
    const accepted = (made?.orders ?? []).filter(({ outcome }) => outcome !== "rejected");
    const leaves = accepted.filter(({ type }) => type === "despawn_group");
    const raised = accepted.filter(({ type }) => type === "spawn_group");
    const may = spent(state);
    if (made !== undefined) {
      const others = made.orders.filter(({ type }) => type !== "despawn_group");
      const wanted = others.some(({ type }) => type === "spawn_group");
      const mine = may.filter((id) => !others.some(({ group_id }) => group_id === id));
      assert(
        leaves.every(({ group_id }) => wanted && group_id !== null && mine.includes(group_id)),
        "only-a-squad-with-nothing-to-do-goes",
        `${leaves.map(({ group_id }) => group_id).join()} was to go: ${shown}`,
      );
      const count = wanted && mine.length > 0 ? 1 : 0;
      assert(
        leaves.length === count && (count === 0 || raised.length === 1),
        "a-new-squad-comes-for-a-spent-one",
        `${leaves.length} to go and ${raised.length} to come, of ${mine.join() || "none"} that may go: ${shown}`,
      );
    }
    const asked = generals(w.calls).find((call) => sequence(call.id) > state.top);
    if (asked === undefined || made === undefined) return;
    const document = documentOf(asked) as { resources: { reinforcements_left: number } };
    const coming = raised.length + arrived.filter(({ type }) => type === "spawn_group").length;
    const one = coming === 0 && leaves.length === 0 && may.length > 0 ? 1 : 0;
    const left = Math.max(0, cap(state) - squads.length + one - coming);
    assert(
      document.resources.reinforcements_left === left,
      "the-general-is-told-what-it-can-raise",
      `told ${document.resources.reinforcements_left}, not ${left}, with ${coming} on the way: ${shown}`,
    );
    assert(
      !state.noRoom || JSON.stringify(document).includes(NO_ROOM),
      "the-general-is-told-why-none-came",
      `its reinforcement failed for want of room: ${shown}`,
    );
  },
});
