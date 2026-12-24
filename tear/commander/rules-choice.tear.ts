// Pass 1. Which base the rules go for (`PRODUCT.md` section 5.3): "only
// objectives that are not held and do not say `capturable: false`, nearest
// first, and holds what it has when none is left"; squads too few for a
// defended base gather "at the held objective nearest the target". Two things
// follow for a side that has a choice: it takes an empty base rather than wait
// at a defended one, and it does not send every squad to one of two bases that
// are as near. Each report is of squads the Commander never saw, so none has an
// order, and nobody can raise another: there is no manpower, or no base where
// one could appear, because an enemy is near the only one the side holds or it
// has lost them all. An enemy base with the side's own squads in it reads
// `contested`, as its own does with an enemy in it: only its own is held.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { contact, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, type Base, baseOf, type Bases, defends, report, standing } from "./standing.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;
type Target = typeof AIRPORT.id | typeof FARM.id;

/** Beside the headquarters, as far from the airport as from the farm, and beside the farm. */
const PLACES = {
  home: [1160, 1.2, 3270],
  between: [1575, 1.2, 2900],
  east: [1900, 1.2, 3000],
} as const satisfies Record<string, Vector3>;

const HOLDERS = {
  ours: { status: "friendly", capture_progress: 1 },
  open: { status: "enemy", capturable: true },
  closed: { status: "enemy", capturable: false },
  /** Open as well: the squads that are near are what it says "contested" for. */
  entered: { status: "contested", capturable: true },
} as const;
type Holder = keyof typeof HOLDERS;

/** Too many for four squads of six, too. */
const DEFENDERS = 13;

interface Act {
  readonly at: keyof typeof PLACES;
  /** Of two squads one attacks, of six four: enough for two to go to each base. */
  readonly squads: 2 | 6;
  readonly airport: Holder;
  readonly farm: Holder;
  /** The base where the defenders are seen. */
  readonly seen: Target | null;
  /**
   * `besieged`: there is manpower, and an enemy 250 m from the headquarters, the only base of the
   * side. `lost`: the enemy has it, and the side has none.
   */
  readonly home: "ours" | "besieged" | "lost";
}

interface State {
  game: Game;
  born: number;
  now: Act | null;
  squads: string[];
  /**
   * Bases where defenders were seen: they are remembered for ten minutes, longer than a trial,
   * unless the side takes the base from them.
   */
  defended: Target[];
}

const metres = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);
const positionOf = (id: Base): Vector3 => OBJECTIVES.find((base) => base.id === id)!.position;
const nearest = (from: Vector3, bases: ReadonlyArray<Base>): Base | undefined =>
  [...bases].sort((a, b) => metres(from, positionOf(a)) - metres(from, positionOf(b)))[0];

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-choice",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, now: null, squads: [], defended: [] }),
  choices: ({ state }): Choice<Act>[] =>
    (Object.keys(PLACES) as Act["at"][]).flatMap((at) =>
      ([2, 6] as const).flatMap((squads) =>
        (Object.keys(HOLDERS) as Holder[]).flatMap((airport) =>
          (Object.keys(HOLDERS) as Holder[]).flatMap((farm) =>
            [
              null,
              ...(airport === "ours" ? [] : [AIRPORT.id]),
              ...(farm === "ours" ? [] : [FARM.id]),
            ].flatMap((seen) =>
              (airport === "ours" || farm === "ours"
                ? (["ours"] as const)
                : (["ours", "besieged", "lost"] as const)
              ).map((home) =>
                choice<Act>(
                  { at, squads, airport, farm, seen, home },
                  // What is seen once stays known: a trial is of no use without an empty base.
                  (seen === null || state.defended.includes(seen) ? 5 : 1) *
                    // The held base nearest to the squads is not the one nearest to the target.
                    (airport === "open" && farm === "ours" && at === "east" ? 6 : 1) *
                    (airport === "open" ? 2 : 1) *
                    (farm === "open" ? 2 : 1),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  act(w, action) {
    const { state } = w;
    state.now = action;
    const { seen, home } = action;
    const besieged = home === "besieged";
    const ours = { [AIRPORT.id]: action.airport, [FARM.id]: action.farm } as Record<Target, Holder>;
    state.defended = state.defended.filter((id) => ours[id] !== "ours");
    if (seen !== null && !state.defended.includes(seen)) state.defended.push(seen);
    const groups = Array.from({ length: action.squads }, (_, index): Row => {
      const [x, y, z] = PLACES[action.at];
      return { ...group(`g-${state.born + index}`), position: [x, y, z + index], status: "moving" };
    });
    state.born += action.squads;
    state.squads = groups.map(({ id }) => id);
    const contacts =
      seen === null
        ? []
        : Array.from({ length: DEFENDERS }, (_, index) => {
            const [x, y, z] = positionOf(seen);
            return contact(`e-${seen}-${index}`, state.squads[0]!, [x + index, y, z - 100]);
          });
    if (besieged) {
      const [x, y, z] = HQ.position;
      contacts.push(contact("e-home", state.squads[0]!, [x - 250, y, z]));
    }
    const says = { groups, contacts, resources: { manpower: besieged ? 48 : 0 } };
    const bases: Bases = {
      [HQ.id]: home === "lost" ? { status: "enemy", capture_progress: 0, capturable: false } : {},
      [AIRPORT.id]: HOLDERS[action.airport],
      [FARM.id]: HOLDERS[action.farm],
    };
    w.hosts.stavka.send(report(state.game, says, bases));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { now, squads, defended } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || now === null) return;
    const orders = standing(detail).filter((row) => squads.includes(row.squad));
    const attacked = orders.filter(attacks).map(baseOf);
    const held = orders.filter(defends).map(baseOf);
    const says = `${now.squads} squads ${now.at}, airport ${now.airport}, farm ${now.farm}, defenders seen at ${defended.join(", ") || "no base"}, headquarters ${now.home}: ${attacked.length === 0 ? "none attacks" : `${attacked.join(", ")} attacked`}, ${held.join(", ")} held`;
    const holder = { [AIRPORT.id]: now.airport, [FARM.id]: now.farm } as Record<Target, Holder>;
    const bases: Target[] = [AIRPORT.id, FARM.id];
    const open = bases.filter((id) => holder[id] === "open" || holder[id] === "entered");
    const empty = open.filter((id) => !defended.includes(id));
    const ours: Base[] = [
      ...(now.home === "lost" ? [] : [HQ.id]),
      ...bases.filter((id) => holder[id] === "ours"),
    ];
    // With nothing to take and nothing to hold there is no order to give.
    const ordered = open.length + ours.length === 0 ? 0 : squads.length;
    assert(
      orders.length === ordered && attacked.every((id) => open.includes(id as Target)),
      "only-a-base-that-can-be-taken-is-attacked",
      says,
    );
    assert(
      held.every((id) => id !== null && ours.includes(id)),
      "only-a-base-of-its-own-is-held",
      says,
    );
    if (now.squads === 2 && empty.length > 0 && ours.length > 0) {
      const first = nearest(PLACES[now.at], empty);
      assert(attacked.length === 1 && attacked[0] === first, "the-nearest-empty-base-first", says);
    }
    if (now.squads === 6 && now.at === "between" && empty.length === 2) {
      assert(new Set(attacked).size === 2, "bases-as-near-are-attacked-at-once", says);
    }
    const [target] = open;
    if (
      now.squads === 2 &&
      empty.length === 0 &&
      open.length === 1 &&
      target !== undefined &&
      ours.length > 0
    ) {
      assert(
        held.includes(nearest(positionOf(target), ours)!),
        "squads-gather-at-the-held-base-nearest-the-target",
        says,
      );
    }
  },
});
