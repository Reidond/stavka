// Pass 1. Where the next squad is raised (`PRODUCT.md` section 5.3): at the
// held base farthest from trouble, unless squads raised there get nowhere. The
// faction holds the headquarters and the farm, and only the airport can be
// taken; an enemy seen on the way to the farm is trouble too. In some trials
// the farm has no way out (issue 73): an order that sends a squad from there to
// another base ends `destination_not_reached`, and only a hold of the farm
// itself is carried out. One more squad there is one more that never fights.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { contact, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { report } from "./standing.ts";

const [HQ, , FARM] = OBJECTIVES;
const ISSUE = "https://github.com/Reidond/stavka/issues/285";

/** Out of the 300 m that would close the farm, and nearer to it than the airport is to the headquarters. */
const ENEMY: Vector3 = [FARM.position[0] - 350, 1.2, FARM.position[2]];

/** One report of the game; the first says whether the farm has a way out. */
interface Act {
  readonly op: "report";
  readonly shut: boolean;
  /** An enemy is seen 350 m from the farm. */
  readonly enemy: boolean;
}

interface State {
  game: Game;
  shut: boolean;
  enemy: boolean;
  squads: Row[];
  /** Orders the game received and has not answered yet. */
  unanswered: { readonly id: string; readonly squad: string | null; readonly to: Vector3 }[];
  /** The game has told that a squad at the farm could not leave it. */
  told: boolean;
  /** The orders to raise a squad shown before this step. */
  judged: string[];
}

const near = (left: Vector3, right: Vector3): boolean =>
  Math.hypot(left[0] - right[0], left[2] - right[2]) <= 150;

const spawnRows = (detail: Detail | null) =>
  detail === null ? [] : ordered(detail).filter((row) => row.order.command.type === "spawn_group");

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-raised-there",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    shut: false,
    enemy: false,
    // Two squads on the march, 240 m from the headquarters.
    squads: [0, 1].map((index) => ({
      ...group(`g-${index}`),
      position: [HQ.position[0] + 240 + index * 10, 1.2, HQ.position[2]],
      status: "moving",
    })),
    unanswered: [],
    told: false,
    judged: [],
  }),
  choices: (w): Choice<Act>[] =>
    w.state.game.next > 0
      ? [false, true].map((enemy) =>
          choice<Act>({ op: "report", shut: w.state.shut, enemy }, enemy ? 1 : 3),
        )
      : [true, false].flatMap((shut) =>
          [true, false].map((enemy) => choice<Act>({ op: "report", shut, enemy }, shut ? 3 : 1)),
        ),
  act(w, action) {
    const { state } = w;
    state.shut = action.shut;
    state.enemy = action.enemy;
    state.judged = spawnRows(w.snapshots.stavka.detail as Detail | null).map(
      (row) => row.command_id,
    );
    const receipts: Receipt[] = [];
    for (const { id, squad, to } of state.unanswered) {
      if (squad === null) {
        // The addon names a squad it raised after the command (`g-c1-3`).
        state.squads.push({ ...group(`g-${id}`), position: to });
        receipts.push({ command_id: id, status: "completed" });
        continue;
      }
      const row = state.squads.find((other) => other.id === squad);
      const lost =
        state.shut &&
        row !== undefined &&
        near(row.position, FARM.position) &&
        !near(to, FARM.position);
      if (lost) state.told = true;
      state.squads = state.squads.map((other) =>
        other.id === squad ? { ...other, status: lost ? "idle" : "engaged" } : other,
      );
      receipts.push(
        lost
          ? { command_id: id, status: "failed", reason: "destination_not_reached" }
          : { command_id: id, status: "accepted" },
      );
    }
    state.unanswered = [];
    w.hosts.stavka.send(
      report(
        state.game,
        {
          groups: state.squads,
          receipts,
          contacts: action.enemy ? [contact("e-1", "g-0", ENEMY)] : [],
        },
        { [FARM.id]: { status: "friendly" } },
      ),
    );
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { readonly status: number; readonly body: unknown };
    for (const command of acknowledged(state.game, sent.action as Call, answer)?.commands ?? []) {
      const { params } = command;
      state.unanswered.push({
        id: command.command_id,
        squad: command.type === "spawn_group" ? null : (params["group_id"] as string),
        to: (params["destination"] ?? params["position"]) as Vector3,
      });
    }
  },
  check(w) {
    const { state } = w;
    for (const { command_id: id, order } of spawnRows(w.snapshots.stavka.detail as Detail | null)) {
      if (state.judged.includes(id)) continue;
      const at = order.command.params["position"] as Vector3;
      if (state.told) {
        if (near(at, FARM.position)) {
          knownBug("squads-are-raised-where-none-can-leave", { issue: ISSUE });
        }
        assert(
          !near(at, FARM.position),
          "no-squad-is-raised-where-squads-cannot-leave",
          `${id} raises one at the farm, which a squad could not leave, and the headquarters is quiet`,
        );
      } else {
        assert(
          near(at, state.enemy ? HQ.position : FARM.position),
          "a-squad-is-raised-at-the-safest-base",
          `${id} raises one at ${at.join()}, and ${state.enemy ? "an enemy is 350 m from" : "nothing is known against"} the farm`,
        );
      }
    }
  },
});
