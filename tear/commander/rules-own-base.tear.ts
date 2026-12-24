// Pass 1. A base of the side's own with an enemy in it reads `contested`, "and
// is still held: it is the contested base that does not say `capturable`"
// (`PRODUCT.md` section 5.3). On Arland a patrol walked through the side's own
// headquarters for 73 seconds, and the rules sent a squad to "take" it (issue
// 426). Each report is of squads the Commander never saw, so none has an order,
// or of those that hold the headquarters while a player takes the airport. In
// some the side can pay for one more, which appears where no enemy is: with a
// third base of its own, at the one farthest from him. Four squads leave two at
// home (the balanced doctrine's share), whether or not an enemy is there.
// `rules-choice` has the contested base of another owner, which is a target.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt } from "../support/wire.ts";
import { contact, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, type Base, baseOf, type Bases, defends, report, standing } from "./standing.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;

/** The addon says `capturable` only of a base the side does not hold; the farm always carries it. */
const HELD = { status: "friendly", capture_progress: 1 } as const;
const PATROLLED = { status: "contested", capture_progress: 1, capturable: undefined } as const;
const OPEN = { status: "enemy", capture_progress: 0, capturable: true } as const;
const SHUT = { status: "enemy", capture_progress: 0, capturable: false } as const;
/** The enemy's headquarters, 2 km behind the farm. */
const FAR = {
  ...SHUT,
  id: "base-HQEast",
  name: "Main Operating Base US",
  position: [4200, 1, 2900],
};
/** The balanced doctrine keeps 0.4 of the squads on defence. */
const STAY_OF_FOUR = 2;

interface Act {
  readonly squads: 2 | 4;
  /** The squads of the last report, all at the headquarters because nothing could be taken. */
  readonly stay: boolean;
  /** Whether the side holds the airport beside its headquarters; if not, whether it can be taken. */
  readonly airport: "ours" | "open" | "shut";
  /** The side holds the farm too, 1.1 km away. */
  readonly farm: boolean;
  /** The base of the side's own with an enemy in it. */
  readonly patrol: typeof HQ.id | typeof AIRPORT.id | null;
  /** A squad sees the enemy there. */
  readonly seen: boolean;
  /** The side can pay for one more squad. */
  readonly paid: boolean;
}

interface State {
  game: Game;
  born: number;
  now: Act | null;
  squads: string[];
  /** Orders to raise a squad the game received and has not answered yet. */
  raising: string[];
  /** The orders to raise a squad shown before this step. */
  judged: string[];
}

const raised = (detail: Detail | null) =>
  detail === null ? [] : ordered(detail).filter((row) => row.order.command.type === "spawn_group");

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-own-base",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, now: null, squads: [], raising: [], judged: [] }),
  choices(w): Choice<Act>[] {
    const { now } = w.state;
    const news = ([2, 4] as const).flatMap((squads) =>
      [
        ...(["ours", "open", "shut"] as const).map((airport) => ({ airport, farm: false })),
        { airport: "ours" as const, farm: true },
      ].map((held) => ({ squads, stay: false, ...held })),
    );
    const stays =
      now?.airport === "shut"
        ? (["ours", "shut"] as const).map((airport) => ({
            squads: now.squads,
            stay: true,
            airport,
            farm: false,
          }))
        : [];
    return [...news, ...stays].flatMap((force) =>
      [null, HQ.id, ...(force.airport === "ours" ? [AIRPORT.id] : [])].flatMap((patrol) =>
        (patrol === null ? [false] : [false, true]).flatMap((seen) =>
          [false, true].map((paid) => {
            // The hardest ones: only the status tells of the enemy, and no other base is held or no squad is free.
            const hard = patrol !== null && !seen;
            const weight =
              hard && ((force.airport === "open" && paid) || force.stay || (force.farm && paid))
                ? 4
                : 1;
            return choice<Act>({ ...force, patrol, seen, paid }, weight);
          }),
        ),
      ),
    );
  },
  act(w, action) {
    const { state } = w;
    state.now = action;
    if (!action.stay) state.born += 4;
    const groups = Array.from({ length: action.squads }, (_, index): Row => ({
      ...group(`g-${state.born + index}`, index),
      status: action.stay ? "defending" : "moving",
    }));
    state.squads = groups.map(({ id }) => id);
    state.judged = raised(w.snapshots.stavka.detail as Detail | null).map((row) => row.command_id);
    const receipts = state.raising.map((id): Receipt => ({ command_id: id, status: "completed" }));
    state.raising = [];
    const at = OBJECTIVES.find(({ id }) => id === action.patrol);
    const contacts =
      action.seen && at !== undefined
        ? [contact("e-1", state.squads[0]!, [at.position[0] + 60, at.position[1], at.position[2]])]
        : [];
    const bases: Bases = {
      [HQ.id]: action.patrol === HQ.id ? PATROLLED : HELD,
      [AIRPORT.id]: {
        ours: action.patrol === AIRPORT.id ? PATROLLED : HELD,
        open: OPEN,
        shut: SHUT,
      }[action.airport],
      [FARM.id]: action.farm ? HELD : SHUT,
    };
    const resources = { manpower: action.paid ? 100 : 0 };
    const call = report(state.game, { groups, contacts, receipts, resources }, bases) as Extract<
      Call,
      { as: "game" }
    >;
    const snapshot = call.body["snapshot"] as { readonly objectives: ReadonlyArray<unknown> };
    const objectives = [...snapshot.objectives, FAR];
    w.hosts.stavka.send({
      ...call,
      body: { ...call.body, snapshot: { ...snapshot, objectives } },
    });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    for (const command of acknowledged(w.state.game, sent.action as Call, answer)?.commands ?? []) {
      if (command.type === "spawn_group") w.state.raising.push(command.command_id);
    }
  },
  check(w) {
    const { now, squads, judged } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || now === null) return;
    const orders = standing(detail).filter((row) => squads.includes(row.squad));
    const attacked = orders.filter(attacks).map(baseOf);
    const guarded = orders.filter(defends).map(baseOf);
    const ours: Base[] = [
      HQ.id,
      ...(now.airport === "ours" ? [AIRPORT.id] : []),
      ...(now.farm ? [FARM.id] : []),
    ];
    const says = `${now.squads} ${now.stay ? "squads that were at the headquarters" : "new squads"}, airport ${now.airport}, farm ${now.farm ? "ours" : "not ours"}, an enemy ${now.seen ? "seen" : "not seen"} at ${now.patrol ?? "no base"}: ${attacked.join(", ") || "none"} attacked, ${guarded.join(", ") || "none"} held`;
    assert(
      attacked.every((id) => id !== null && !ours.includes(id)),
      "no-base-of-its-own-is-attacked",
      says,
    );
    assert(
      now.patrol === null || guarded.includes(now.patrol),
      "its-own-base-with-an-enemy-in-it-is-held",
      says,
    );
    // One squad in three stays; the others go on with what can be taken.
    assert(
      now.squads === 2 || (now.airport === "open") === attacked.includes(AIRPORT.id),
      "a-patrol-at-home-stops-no-attack",
      says,
    );
    assert(
      now.squads === 2 || now.airport !== "open" || guarded.length === STAY_OF_FOUR,
      "the-doctrines-share-stays",
      says,
    );
    const places = raised(detail)
      .filter((row) => !judged.includes(row.command_id))
      .map(baseOf);
    assert(
      places.every((id) => id !== null && ours.includes(id) && id !== now.patrol),
      "no-squad-is-raised-where-an-enemy-is",
      `${says}; one raised at ${places.join(", ") || "none"}`,
    );
    assert(
      !now.farm || now.patrol === null || places.every((id) => id === FARM.id),
      "a-squad-is-raised-farthest-from-the-enemy",
      `${says}; one raised at ${places.join(", ") || "none"}`,
    );
  },
});
