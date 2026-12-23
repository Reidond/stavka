// Pass 1. A crowd in sight of the squads does not make the general's request
// longer without limit (`PRODUCT.md` section 5.4, "Working"): the addon
// reports up to 256 contacts, the budget counts requests, and of more than 64
// the general is shown the 64 nearest to any of its squads, in the order the
// game reported them, with a count of the others. What the document counts
// near a base is still counted from all of them. The game reports a crowd of
// one of a few sizes around two squads far apart, in an order that is not the
// order of distance, and the expected document is worked out here from that
// report alone.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, sequence, type Vector3 } from "../support/wire.ts";
import { type Contact, contact, full, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { grant, tierOf } from "./provider.ts";

const [HQ, , FARM] = OBJECTIVES;
const SHOWN = 64;

// One squad at the headquarters, one at the farm, a kilometre apart.
const SQUADS: Row[] = [
  { ...group("g-alpha"), position: [HQ.position[0], 1.2, HQ.position[2]] },
  { ...group("g-bravo"), position: [FARM.position[0], 53.8, FARM.position[2]] },
];

const SIZES = [3, SHOWN, SHOWN + 1, 200] as const;
/** 0: the game has reported nobody yet. */
type Size = (typeof SIZES)[number] | 0;
/** The order the game reports the crowd in: neither is the order of distance. */
const ORDERS = [37, 101] as const;
type Order = (typeof ORDERS)[number];

/**
 * A crowd of `size`: each enemy at a distance of its own from the squad it
 * stands by, west of the one at the headquarters or east of the one at the
 * farm, so that this squad is its nearest. Every second enemy is the farm's.
 */
const crowd = (size: Size, order: Order): Contact[] =>
  Array.from({ length: size }, (_, index) => {
    // 257 is prime: every index below it has a rank of its own.
    const rank = (index * order) % 257;
    const metres = 40 + rank * 5;
    const [squad, side] = rank % 2 === 0 ? [SQUADS[0], -1] : [SQUADS[1], 1];
    const [x, y, z] = (squad as Row).position;
    return contact(`e-${index}`, (squad as Row).id, [x + side * metres, y, z]);
  });

type Act =
  | { readonly op: "tick"; readonly size: Size; readonly order: Order }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  /** The crowd of the last report. */
  now: { readonly size: Size; readonly order: Order };
  /** The newest call of the general before this step. */
  top: number;
}

const metres = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);
const toSquad = (enemy: Contact): number =>
  Math.min(...SQUADS.map((squad) => metres(squad.position, enemy.last_known_position)));

/** What this test reads of the general's document. */
interface Document {
  readonly objectives: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly contacts: ReadonlyArray<{ readonly id: string }>;
  readonly more_contacts_farther_away?: number;
}

const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-crowd",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), now: { size: 0, order: 37 }, top: 0 }),
  choices(w): Choice<Act>[] {
    const { game } = w.state;
    const ticks = SIZES.flatMap((size) =>
      ORDERS.map((order) => choice<Act>({ op: "tick", size, order }, size > SHOWN ? 3 : 1)),
    );
    if (game.acked === null) return ticks;
    const [call] = generals(w.calls);
    if (call === undefined) return [choice<Act>({ op: "grant" })];
    return [...ticks, choice<Act>({ op: "answer", call: call.id }, 24)];
  },
  act(w, action) {
    const { state } = w;
    state.top = Math.max(state.top, ...generals(w.calls).map((call) => sequence(call.id)));
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "answer") {
      const wait = { intent: "Wait and see.", orders: [], standing_orders: [] };
      w.services["llm"]?.reply(action.call, answered(wait));
      return;
    }
    state.now = { size: action.size, order: action.order };
    const contacts = crowd(action.size, action.order);
    w.hosts.stavka.send(full(state.game, { groups: SQUADS, contacts }));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { top } = w.state;
    const now = crowd(w.state.now.size, w.state.now.order);
    const detail = w.snapshots.stavka.detail as Detail | null;
    const asked = generals(w.calls).find((call) => sequence(call.id) > top);
    if (detail === null || asked === undefined) return;
    const document = documentOf(asked) as Document;
    const nearest = new Set(
      [...now]
        .sort((left, right) => toSquad(left) - toSquad(right))
        .slice(0, SHOWN)
        .map((enemy) => enemy.id),
    );
    expect(
      {
        contacts: document.contacts.map((enemy) => enemy.id),
        others: document.more_contacts_farther_away ?? 0,
      },
      "lists-the-64-nearest-and-counts-the-others",
    ).toEqual({
      contacts: now.filter((enemy) => nearest.has(enemy.id)).map((enemy) => enemy.id),
      others: Math.max(0, now.length - SHOWN),
    });
    const farm = document.objectives.find((base) => base["id"] === FARM.id);
    expect({ near: farm?.["contacts_within_600m"] }, "counts-near-a-base-are-of-all").toEqual({
      near: now.filter((enemy) => metres(enemy.last_known_position, FARM.position) <= 600).length,
    });
  },
});
