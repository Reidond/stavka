// Pass 1. "A spent squad makes room for a new one" (`PRODUCT.md` section 5.3).
// The game raises and removes the squads it is asked to and says what became of
// it. Once they fill the cap they are worn down, an enemy comes near or into
// the base (which then reads `contested`, seen by a squad or not, for two
// minutes and more), a player takes a squad, the game refuses to remove one
// because a player would see it, or has no room for another in the place of one
// that left. A worn squad goes when none of that stands against it, and never
// otherwise; away from every base only once it has stood still for two minutes.
// That a player is in the game does not: where they are only the game knows.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { contact, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame, receiptsOf } from "./game.ts";
import { report } from "./standing.ts";

/** The faction holds the headquarters and the farm, 1.1 km apart; the airport cannot be taken. */
const [HQ, AIRPORT, FARM] = OBJECTIVES;
const ENEMY: Vector3 = [FARM.position[0] - 200, FARM.position[1], FARM.position[2]];
const CAP = 2;
/** Less than a minute: a game silent for longer counts as gone. */
const LATER_SECONDS = 40;
/** Two minutes and more, and less than the five for which a refusal counts. */
const LATER_MOST = 4;
/** So often the clock moves until a squad has stood still for two minutes. */
const STOOD_STILL = 3;
/** Half a kilometre from the headquarters, and farther from the farm. */
const FIELD: Vector3 = [HQ.position[0], 1.2, HQ.position[2] + 500];

type Enemy = "seen" | "unseen" | null;

type Act =
  | { readonly op: "tick" }
  /** The next report comes `LATER_SECONDS` after the last. */
  | { readonly op: "later" }
  /** Every squad leaves its base and stops at `FIELD`. */
  | { readonly op: "out" }
  /** Every squad in the field is left with one or two of its six. */
  | { readonly op: "wear" }
  /** An enemy is seen 200 m from the farm, is in the farm and no squad sees him, or is gone. */
  | { readonly op: "enemy"; readonly enemy: Enemy }
  /** A player of the faction joins the game, or leaves it. */
  | { readonly op: "player"; readonly inGame: boolean }
  /** A player takes the weakest squad, and gives it back. */
  | { readonly op: "hold"; readonly squad: string | null }
  /** The game refuses to remove a squad, or no longer. */
  | { readonly op: "refuse"; readonly refuses: boolean }
  /** The game has room for the squads there are and no more, or for the whole cap. */
  | { readonly op: "crowd"; readonly crowded: boolean };

interface State {
  game: Game;
  squads: {
    readonly id: string;
    position: Vector3;
    strength: number;
    /** How often the clock had moved when it stopped at `FIELD`; `null` at a base. */
    stopped: number | null;
  }[];
  enemy: Enemy;
  inGame: boolean;
  held: string | null;
  refuses: boolean;
  crowded: boolean;
  /** How often the clock was moved. */
  later: number;
  /** A squad left and no new one has come since. */
  awaited: boolean;
  /** The squads the game would not remove. */
  refused: string[];
  /** Orders shown before this step, and those the game has answered for good. */
  judged: string[];
  done: string[];
}

const rows = (detail: Detail | null, type: string) =>
  detail === null ? [] : ordered(detail).filter((row) => row.order.command.type === type);

/** The squads that may go, by what the game last said. */
const spent = (state: State): string[] =>
  (state.squads.length < CAP && !state.crowded) || state.awaited
    ? []
    : state.squads
        .filter(
          ({ id, position, strength, stopped }) =>
            strength <= 3 &&
            (stopped === null || state.later - stopped >= STOOD_STILL) &&
            id !== state.held &&
            !state.refused.includes(id) &&
            !(
              state.enemy !== null &&
              Math.hypot(position[0] - ENEMY[0], position[2] - ENEMY[2]) <= 300
            ),
        )
        .map(({ id }) => id);

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-spent-squads",
  maxSteps: 14,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    squads: [],
    enemy: null,
    inGame: false,
    held: null,
    refuses: false,
    crowded: false,
    later: 0,
    awaited: false,
    refused: [],
    judged: [],
    done: [],
  }),
  choices({ state }): Choice<Act>[] {
    if (state.squads.length < CAP && !state.crowded) return [choice<Act>({ op: "tick" })];
    if (!state.squads.some(({ strength }) => strength <= 3)) {
      return [
        choice<Act>({ op: "wear" }, 2),
        ...(state.squads.every(({ stopped }) => stopped === null)
          ? [choice<Act>({ op: "out" })]
          : []),
      ];
    }
    const weakest = [...state.squads].sort((left, right) => left.strength - right.strength)[0];
    return [
      choice<Act>({ op: "tick" }, 3),
      // Two minutes are what makes a squad one that stands still, at its post too.
      ...((state.enemy === "unseen" || state.squads.some(({ stopped }) => stopped !== null)) &&
      state.later < LATER_MOST
        ? [choice<Act>({ op: "later" }, 12)]
        : []),
      choice<Act>({ op: "wear" }, 1),
      ...(state.enemy === null
        ? [
            choice<Act>({ op: "enemy", enemy: "seen" }, 1),
            choice<Act>({ op: "enemy", enemy: "unseen" }, 1),
          ]
        : [choice<Act>({ op: "enemy", enemy: null }, 3)]),
      choice<Act>({ op: "player", inGame: !state.inGame }, 1),
      choice<Act>({ op: "hold", squad: state.held === null ? (weakest?.id ?? null) : null }, 1),
      choice<Act>({ op: "refuse", refuses: !state.refuses }, 2),
      choice<Act>({ op: "crowd", crowded: !state.crowded }, state.crowded ? 1 : 3),
    ];
  },
  act(w, action) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (action.op === "later") {
      w.hosts.stavka.send({ as: "clock", seconds: LATER_SECONDS });
      state.later += 1;
    }
    if (action.op === "out") {
      for (const squad of state.squads) {
        squad.position = FIELD;
        squad.stopped = state.later;
      }
    }
    if (action.op === "enemy") state.enemy = action.enemy;
    if (action.op === "player") state.inGame = action.inGame;
    if (action.op === "hold") state.held = action.squad;
    if (action.op === "refuse") state.refuses = action.refuses;
    if (action.op === "crowd") state.crowded = action.crowded;
    // The game carries out what has reached it.
    const receipts: Receipt[] = [];
    for (const row of [...rows(detail, "spawn_group"), ...rows(detail, "despawn_group")]) {
      const { command_id, order } = row;
      if (order.state !== "sent" || state.done.includes(command_id)) continue;
      const squad = order.group_id;
      if (squad === null) {
        state.squads.push({
          id: `g-${command_id}`,
          position: order.command.params["position"] as Vector3,
          strength: 6,
          stopped: null,
        });
        state.awaited = false;
        receipts.push({ command_id, status: "completed" });
      } else if (state.refuses || squad === state.held) {
        state.refused.push(squad);
        receipts.push({ command_id, status: "failed", reason: "cannot_despawn_now" });
      } else {
        state.squads = state.squads.filter(({ id }) => id !== squad);
        state.awaited = true;
        receipts.push({ command_id, status: "completed" });
      }
    }
    if (action.op === "wear") {
      state.squads.forEach((squad, index) => {
        squad.strength = Math.min(squad.strength, 1 + (index % 2));
      });
    }
    state.judged = rows(detail, "despawn_group").map((row) => row.command_id);
    const groups = state.squads.map(({ id, position, strength }): Row => {
      const row: Row = {
        ...group(id),
        position,
        status: "moving",
        strength: { current: strength, max: 6 },
      };
      return id === state.held ? { ...row, controllable: false } : row;
    });
    const call = report(
      state.game,
      {
        groups,
        receipts,
        contacts: state.enemy === "seen" ? [contact("e-1", groups[0]?.id ?? "g-none", ENEMY)] : [],
        resources: { max_active_units: state.crowded ? state.squads.length : CAP },
      },
      {
        [AIRPORT.id]: { capturable: false },
        [FARM.id]:
          state.enemy === "unseen"
            ? { status: "contested", capture_progress: 1, capturable: undefined }
            : { status: "friendly" },
      },
    ) as Extract<Call, { as: "game" }>;
    const snapshot = call.body["snapshot"] as { readonly mission: object };
    const mission = {
      ...snapshot.mission,
      player_count: { friendly: state.inGame ? 1 : 0, enemy: 0 },
    };
    w.hosts.stavka.send({ ...call, body: { ...call.body, snapshot: { ...snapshot, mission } } });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { readonly status: number; readonly body: unknown };
    if (acknowledged(state.game, call, answer) === null) return;
    state.done.push(...receiptsOf(call).map((receipt) => receipt.command_id));
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null) return;
    const all = rows(detail, "despawn_group");
    const now = all
      .filter((row) => !state.judged.includes(row.command_id))
      .map((row) => row.order.group_id);
    const open = all.filter((row) => ["queued", "sent"].includes(row.order.state));
    const may = spent(state as State);
    const shown = `squads ${state.squads.map(({ id, strength, stopped }) => `${id} (${strength}${stopped === null ? "" : `, in the field for ${(state.later - stopped) * LATER_SECONDS} s`})`).join(", ")}; enemy at the farm ${state.enemy ?? "none"}, player in the game ${state.inGame}, held ${state.held}, room for no other ${state.crowded}, a new one awaited ${state.awaited}, refused ${state.refused.join() || "none"}`;
    assert(
      now.every((squad) => squad !== null && may.includes(squad)),
      "only-a-spent-squad-is-retired",
      `${now.join()} was to go: ${shown}`,
    );
    assert(open.length <= 1, "one-squad-is-retired-at-a-time", `${open.length} are to go`);
    assert(
      may.length === 0 || open.length === 1,
      "a-spent-squad-makes-room",
      `none was to go of ${may.join()}: ${shown}`,
    );
  },
});
