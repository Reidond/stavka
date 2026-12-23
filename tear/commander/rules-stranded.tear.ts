// Pass 1. "The rules reinforce one squad at a time, and not while a squad
// stands idle [...] where the new one would appear" (`PRODUCT.md` section 5.3):
// that squad is the reinforcement, and gets its order first. A squad that can
// get nowhere (issue 73: the engine finds it no way out, for hours) gets no
// order, so it must not hold the next one back either. In this game a stranded
// squad stands at the headquarters and each of its orders ends
// `destination_not_reached`; the others carry out what they are told.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, type Receipt } from "../support/wire.ts";
import { full, type Ordered, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";

type Act =
  /** The squads the trial has, all of them at the headquarters. */
  | { readonly op: "arrive"; readonly stranded: number; readonly sound: number }
  | { readonly op: "report" };

interface State {
  game: Game;
  stranded: string[];
  sound: string[];
  /** Orders the game received and has not answered yet. */
  unanswered: { readonly id: string; readonly group: string }[];
  /** What each squad with an order carries out. */
  status: Record<string, Row["status"]>;
  /** The squads the last report showed idle. */
  idle: string[];
  /** The reinforcements ordered before the last report. */
  raised: number;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const spawns = (detail: Detail): number =>
  ordered(detail).filter((row) => row.order.command.type === "spawn_group").length;

/** The squad failed to take the only base it can take, and to hold the only one it could hold. */
const nowhereToGo = (rows: ReadonlyArray<Ordered>, id: string): boolean =>
  ["attack_group", "defend_group"].every((type) =>
    rows.some(
      (row) =>
        row.order.group_id === id &&
        row.order.command.type === type &&
        row.reason === "destination_not_reached",
    ),
  );

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-stranded",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    stranded: [],
    sound: [],
    unanswered: [],
    status: {},
    idle: [],
    raised: 0,
  }),
  choices(w): Choice<Act>[] {
    if (w.state.game.acked !== null) return [choice<Act>({ op: "report" })];
    return [
      [1, 0],
      [2, 0],
      [1, 1],
      [0, 2],
    ].map(([stranded = 0, sound = 0]) => choice<Act>({ op: "arrive", stranded, sound }));
  },
  act(w, action) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (action.op === "arrive") {
      state.stranded = Array.from({ length: action.stranded }, (_, index) => `g-stuck-${index}`);
      state.sound = Array.from({ length: action.sound }, (_, index) => `g-sound-${index}`);
    }
    state.raised = detail === null ? 0 : spawns(detail);
    const receipts: Receipt[] = [];
    for (const { id, group: squad } of state.unanswered) {
      const lost = state.stranded.includes(squad);
      receipts.push(
        lost
          ? { command_id: id, status: "failed", reason: "destination_not_reached" }
          : { command_id: id, status: "accepted" },
      );
      state.status[squad] = lost ? "idle" : "engaged";
    }
    state.unanswered = [];
    const squads = [...state.stranded, ...state.sound].map((id, index) => ({
      ...group(id, index),
      status: state.status[id] ?? ("idle" as const),
    }));
    state.idle = squads.filter((squad) => squad.status === "idle").map((squad) => squad.id);
    w.hosts.stavka.send(full(state.game, { groups: squads, receipts }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { readonly status: number; readonly body: unknown };
    for (const command of acknowledged(state.game, sent.action as Call, answer)?.commands ?? []) {
      const squad = command.params["group_id"];
      if (typeof squad === "string") {
        state.unanswered.push({ id: command.command_id, group: squad });
      }
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const rows = ordered(detail);
    const useful = state.idle.filter((id) => !nowhereToGo(rows, id));
    const now = spawns(detail);
    const shown = `${state.idle.join(", ") || "nobody"} idle at the headquarters`;
    if (useful.length > 0) {
      assert(
        now === state.raised,
        "an-idle-squad-is-used-before-another-is-raised",
        `a reinforcement was ordered with ${shown}, and ${useful.join(", ")} can still be sent somewhere`,
      );
      return;
    }
    if (now === 0) {
      knownBug("a-stranded-squad-holds-reinforcements-back", {
        issue: "https://github.com/Reidond/stavka/issues/227",
      });
    }
    assert(
      now > 0,
      "a-stranded-squad-holds-nothing-back",
      `no reinforcement was ordered with ${shown}, who can get nowhere, and manpower for five squads`,
    );
  },
});
