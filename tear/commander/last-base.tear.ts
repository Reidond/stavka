// Pass 1. A side with no quiet base left and no squad fit to fight still raises
// one (`PRODUCT.md` section 5.3). "Raises no squad where a known enemy is within
// 300 m of where it would appear, and none at a base that reads `contested`":
// with one enemy who stays near the last base that was no squad for the rest of
// the match, however much manpower there was. Then it appears at the held base
// with the fewest enemies known. With a quiet base, or a squad above half
// strength, nothing changes. Each report is of squads the Commander never saw.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt } from "../support/wire.ts";
import { contact, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { type Base, baseOf, type Bases, report } from "./standing.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;

/** What the side knows of a base it holds, and how many enemies that counts as. */
const ENEMIES = { quiet: 0, unseen: 1, one: 1, three: 3 } as const;
type Enemies = keyof typeof ENEMIES;
const SEEN = { quiet: 0, unseen: 0, one: 1, three: 3 } as const;

/** The squads in the field: soldiers left of six. A player leads the last kind. */
const FORCES = {
  none: [],
  worn: [3, 1],
  "a player's": [6],
  fit: [6, 2],
} as const;
type Force = keyof typeof FORCES;

interface Act {
  readonly force: Force;
  readonly headquarters: Enemies;
  /** `null`: the enemy holds the airport, and it cannot be taken. */
  readonly airport: Enemies | null;
  readonly paid: boolean;
}

interface State {
  game: Game;
  born: number;
  now: Act | null;
  /** Orders to raise a squad the game received and has not answered yet. */
  raising: string[];
  /** The orders to raise a squad shown before this step. */
  judged: string[];
}

const raised = (detail: Detail | null) =>
  detail === null ? [] : ordered(detail).filter((row) => row.order.command.type === "spawn_group");
const isOpen = (row: ReturnType<typeof raised>[number]): boolean =>
  ["queued", "sent", "resent", "accepted"].includes(row.order.state);

const says = (enemies: Enemies | null) =>
  enemies === null
    ? ({ status: "enemy", capture_progress: 0, capturable: false } as const)
    : ({
        status: enemies === "quiet" ? "friendly" : "contested",
        capture_progress: 1,
        capturable: undefined,
      } as const);

/** Where the next squad belongs; none: nowhere. */
const places = ({ force, headquarters, airport }: Act): Base[] => {
  const held: ReadonlyArray<readonly [Base, number]> = [
    [HQ.id, ENEMIES[headquarters]],
    ...(airport === null ? [] : [[AIRPORT.id, ENEMIES[airport]] as const]),
  ];
  const fewest = Math.min(...held.map(([, enemies]) => enemies));
  if (fewest > 0 && force === "fit") return [];
  return held.filter(([, enemies]) => enemies === fewest).map(([id]) => id);
};

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-last-base",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, now: null, raising: [], judged: [] }),
  choices: () =>
    (Object.keys(FORCES) as Force[]).flatMap((force) =>
      (Object.keys(ENEMIES) as Enemies[]).flatMap((headquarters) =>
        ([null, "quiet", "one", "three"] as const).flatMap((airport) =>
          [true, false].map((paid): Choice<Act> => {
            const last = headquarters !== "quiet" && airport !== "quiet";
            return choice<Act>({ force, headquarters, airport, paid }, last && paid ? 4 : 1);
          }),
        ),
      ),
    ),
  act(w, action) {
    const { state } = w;
    state.now = action;
    state.born += 2;
    // Between the bases, so that none stands idle where a new one would appear.
    const groups = FORCES[action.force].map((current, index): Row => {
      const row: Row = {
        ...group(`g-${state.born + index}`, index),
        status: "moving",
        strength: { current, max: 6 },
      };
      return action.force === "a player's" ? { ...row, controllable: false } : row;
    });
    state.judged = raised(w.snapshots.stavka.detail as Detail | null).map((row) => row.command_id);
    const receipts = state.raising.map((id): Receipt => ({ command_id: id, status: "completed" }));
    state.raising = [];
    const contacts = [
      { base: HQ, enemies: action.headquarters },
      { base: AIRPORT, enemies: action.airport },
    ].flatMap(({ base: { id, position }, enemies }) =>
      Array.from({ length: enemies === null ? 0 : SEEN[enemies] }, (_, index) =>
        contact(`e-${id}-${index}`, groups[0]?.id ?? "g-gone", [
          position[0] + 60 + index,
          position[1],
          position[2],
        ]),
      ),
    );
    const bases: Bases = {
      [HQ.id]: says(action.headquarters),
      [AIRPORT.id]: says(action.airport),
      [FARM.id]: says(null),
    };
    const resources = { manpower: action.paid ? 100 : 0, max_active_units: 8 };
    w.hosts.stavka.send(report(state.game, { groups, contacts, receipts, resources }, bases));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    for (const command of acknowledged(w.state.game, sent.action as Call, answer)?.commands ?? []) {
      if (command.type === "spawn_group") w.state.raising.push(command.command_id);
    }
  },
  check(w) {
    const { now, judged } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || now === null) return;
    const at = raised(detail)
      .filter((row) => !judged.includes(row.command_id))
      .map(baseOf);
    const open = raised(detail).filter(isOpen).length;
    const may = places(now);
    const shown = `squads: ${now.force}; enemies at the headquarters: ${now.headquarters}, at the airport: ${now.airport ?? "it is theirs"}; ${now.paid ? "paid" : "no manpower"}; one raised at ${at.join(", ") || "none"}, on their way: ${open}`;
    assert(
      at.every((id) => id !== null && may.includes(id)),
      "a-squad-appears-where-the-fewest-enemies-are",
      shown,
    );
    assert(
      now.paid && may.length > 0 ? open === 1 : at.length === 0,
      "a-side-without-squads-raises-one",
      shown,
    );
  },
});
