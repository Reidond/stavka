// Pass 1. What a sergeant may do to the general's order (`PRODUCT.md` section
// 5.3). The general has the only squad defend the headquarters with the default
// standing order (press, hold, fall back; a leash of 400 m from the base). The
// enemy is always 250 m east of the squad, and the squad walks where it is
// sent. A squad at its post that is told to hold keeps the defence it has: a
// hold of its own would be a ring round its leader. And however often a
// sergeant presses, no press leads past the leash the general gave: it is
// measured from the general's base, not from where the last press led.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { ASKED_MS, casualty, contact, ordered } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grant } from "./provider.ts";
import { script } from "./scripted.ts";
import { attacks, baseOf, report, standing } from "./standing.ts";

const [HQ] = OBJECTIVES;
const SQUAD = "g-alpha";
const LEASH_METRES = 400;
/** A squad this near the base is inside the 50 m it defends, or as good as. */
const POST_METRES = 90;

type Label = "hold" | "press";

type Act =
  /** What every sergeant answers when it is offered that. */
  | { readonly op: "start"; readonly label: Label }
  | { readonly op: "grant" }
  /** `walk`: the squad is where its order sends it; else where it was, or a little off its post. */
  | { readonly op: "report"; readonly walk: boolean };

interface State {
  game: Game;
  label: Label | null;
  granted: boolean;
  /** Where the squad is, in metres east of the headquarters. */
  east: number;
  reports: number;
  unaccepted: string[];
}

const [x, y, z] = HQ.position;
const at = (east: number): Vector3 => [x + east, y, z];
const eastOf = (to: unknown): number => Math.round(((to as Vector3 | undefined)?.[0] ?? x) - x);

const DEFEND = {
  intent: "Keep the headquarters.",
  orders: [{ action: "defend", group_id: SQUAD, objective_id: HQ.id, intent: "Keep it." }],
  standing_orders: [],
};

const decided = (detail: Detail | null): boolean =>
  detail?.decisions.some((one) => one.actor === "general" && one.status === "applied") ?? false;

const stack = stavkaHost({ SERGEANT_ROUND_SECONDS: "0", SERGEANT_HEARTBEAT_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-post",
  maxSteps: 11,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    label: null,
    granted: false,
    east: 0,
    reports: 0,
    unaccepted: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.label === null) {
      return (["hold", "press"] as const).map((label) => choice<Act>({ op: "start", label }));
    }
    const stay = choice<Act>({ op: "report", walk: false });
    if (state.game.acked === null) return [stay];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    return [stay, choice<Act>({ op: "report", walk: true }, 3)];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "start") {
      state.label = action.label;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(DEFEND, action.label) });
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    const order = detail === null ? undefined : standing(detail)[0];
    const met = decided(detail);
    if (met && action.walk && order !== undefined) {
      const { params } = order.order.command;
      state.east = eastOf(params["destination"] ?? params["position"]);
      if (state.label === "hold") state.east = state.east === 0 ? POST_METRES : 0;
    }
    if (met) state.reports += 1;
    const receipts: Receipt[] = state.unaccepted.map((id) => ({
      command_id: id,
      status: "accepted",
    }));
    state.unaccepted = [];
    const squad = { ...group(SQUAD), position: at(state.east), status: "engaged" as const };
    const says = {
      groups: [squad],
      // The enemy is met once the general has decided.
      contacts: met ? [contact("e-1", SQUAD, at(state.east + 250))] : [],
      events: met ? [casualty(`ev-${state.game.next}`, SQUAD, squad.position)] : [],
      resources: { manpower: 0 },
      receipts,
    };
    w.hosts.stavka.send(report(state.game, says));
    if (met) w.hosts.stavka.send({ as: "wait", ms: ASKED_MS });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(w.state.game, sent.action as Call, answer);
    for (const command of answered?.commands ?? []) w.state.unaccepted.push(command.command_id);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || !decided(detail) || state.reports === 0) return;
    if (state.label === "hold") {
      const held = detail.decisions
        .filter((one) => one.actor === "sergeant")
        .flatMap((one) => one.orders.filter((order) => order.outcome !== "rejected"));
      assert(
        held.length === 0,
        "a-squad-at-its-post-keeps-the-defence-it-was-given",
        `${state.east} m from the headquarters it was told to defend, its sergeant gave it ${JSON.stringify(held)}; it now has ${JSON.stringify(standing(detail)[0]?.order.command)}`,
      );
      return;
    }
    const pressed = ordered(detail)
      .filter((row) => attacks(row) && baseOf(row) === null)
      .map((row) => eastOf(row.order.command.params["destination"]));
    assert(
      pressed.every((metres) => metres <= LEASH_METRES),
      "no-press-leads-past-the-leash",
      `the squad that is to defend the headquarters is sent ${pressed.join(", ")} m from it`,
    );
    assert(
      state.reports < 3 || pressed.length > 0,
      "a-sergeant-may-press-inside-the-leash",
      `after ${state.reports} reports of an enemy 250 m from the base nobody pressed`,
    );
  },
});
