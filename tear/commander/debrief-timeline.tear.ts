// Pass 1. The debrief says what the game reported (`PRODUCT.md` section 5.4,
// "The debrief"): each time a base is known to change hands, and each squad
// that is no longer reported, in the order it happened. A base out of radio
// range reads `neutral` and says nothing about who holds it
// (`packages/protocol/README.md`), so going out of range is no change. Each
// entry has the squads and the men there were then. Nobody
// grants AI, so the text is the one written without a model; the owner then
// asks for the model's, and its log says the same. The log keeps the newest
// hundred facts of a long match: here a hundred and ten squads are gone at once.
// Both say how the game ended, when the game said so.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { FACTION } from "../support/stack.ts";
import { type Detail, fullTick, OBJECTIVES } from "../support/wire.ts";
import { acknowledged, type Game, newGame, squads } from "./game.ts";
import { documentOf } from "./llm.ts";
import { end } from "./mission.ts";
import { tierOf } from "./provider.ts";

const FARM = OBJECTIVES[2];

/** What the game says of the farm, and how the debrief names its holder. */
const FARMS = {
  ours: { status: "friendly", capture_progress: 1 },
  "the enemy's": { status: "enemy", capture_progress: 0, capturable: true },
  "out of range": { status: "neutral", capture_progress: 0, capturable: false },
} as const;
type Farm = keyof typeof FARMS;

type Act =
  | { readonly op: "tick"; readonly farm: Farm; readonly bravo: boolean }
  /** The game shows a hundred and ten squads more, which the next report no longer has. */
  | { readonly op: "muster" }
  /** The owner ends the mission, or the game does and says how. */
  | { readonly op: "end"; readonly result: Result | null }
  | { readonly op: "rewrite" };

/** How the game ends for the side, and how the debrief names it. */
const RESULTS = {
  won: { said: "won", winner_factions: [FACTION], own_result: "won" },
  lost: { said: "lost", winner_factions: ["BLUFOR"], own_result: "lost" },
  nobody: { said: "no winner", winner_factions: [], own_result: "none" },
} as const;
type Result = keyof typeof RESULTS;

interface State {
  game: Game;
  /** The last report had the hundred and ten squads. */
  mustered: boolean;
  result: Result | null;
  /** What was said last of the farm, who is known to hold it, and whether g-bravo was reported last. */
  farm: Farm;
  holder: Farm | null;
  bravo: boolean;
  /** What happened since the first report, as the debrief should tell it. */
  told: string[];
  over: boolean;
  asked: boolean;
}

const stack = stavkaHost();

/** g-alpha has lost a man, and g-bravo four. */
const ALIVE: Readonly<Record<string, number>> = { "g-alpha": 5, "g-bravo": 2 };
const force = (bravo: boolean): string => (bravo ? "2 squads, 7 men" : "1 squad, 5 men");

/** More squads than the log keeps facts. */
const MUSTERED = 110;

const outcome = (result: Result) => {
  const { winner_factions, own_result } = RESULTS[result];
  return { outcome: { winner_factions, own_result, end_reason: "FACTION_VICTORY_SCORE" } };
};

/** The entries of the timeline this test knows about, in order. */
const read = (lines: ReadonlyArray<string>): string[] =>
  lines.flatMap((line) => {
    const left = /\d+ squads?, \d+ m[ae]n/.exec(line)?.[0] ?? "nobody counted";
    const farm = /Farm \(base-Farm\) is (ours|the enemy's)/.exec(line);
    if (farm !== null) return [`the farm is ${farm[1]} (${left})`];
    return line.includes("squad g-bravo is no longer reported")
      ? [`g-bravo is gone (${left})`]
      : [];
  });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-debrief-timeline",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    mustered: false,
    result: null,
    farm: "the enemy's",
    holder: null,
    bravo: false,
    told: [],
    over: false,
    asked: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.over) return state.asked ? [] : [choice<Act>({ op: "rewrite" })];
    const { farm: last, bravo: there } = state;
    if (state.mustered) return [choice<Act>({ op: "tick", farm: last, bravo: there })];
    const out: Choice<Act>[] = (Object.keys(FARMS) as Farm[]).flatMap((farm) =>
      [true, false].map((bravo) =>
        choice<Act>({ op: "tick", farm, bravo }, farm === "out of range" ? 2 : 1),
      ),
    );
    // Late enough for the farm to go out of range and come back.
    if (state.game.next > 4 && state.told.length > 0) {
      out.push(choice<Act>({ op: "end", result: null }, 2));
      for (const result of Object.keys(RESULTS) as Result[]) {
        out.push(choice<Act>({ op: "end", result }, 2));
      }
    }
    if (state.told.length > 0) out.push(choice<Act>({ op: "muster" }));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const tick = (farm: Farm, ids: ReadonlyArray<string>, result: Result | null = null) => {
      const tickId = game.next;
      game.next += 1;
      const groups = squads(...ids).map((squad) => ({
        ...squad,
        strength: { current: ALIVE[squad.id] ?? 6, max: 6 },
      }));
      const body = fullTick({ epoch: game.epoch, tickId, groups });
      const objectives = OBJECTIVES.map((objective) => {
        if (objective.id !== FARM.id) return objective;
        const { capturable: _, ...base } = objective as typeof FARM;
        return { ...base, ...FARMS[farm] };
      });
      const mission = { ...body.snapshot.mission, ...(result === null ? {} : outcome(result)) };
      const snapshot = { ...body.snapshot, mission, objectives };
      w.hosts.stavka.send({ as: "game", call: "tick", body: { ...body, snapshot } });
      return tickId;
    };
    const own = (bravo: boolean) => ["g-alpha", ...(bravo ? ["g-bravo"] : [])];
    switch (action.op) {
      case "muster": {
        const more = Array.from({ length: MUSTERED }, (_, index) => `g-more-${index}`);
        tick(state.farm, [...own(state.bravo), ...more]);
        state.mustered = true;
        return;
      }
      case "tick": {
        const tickId = tick(action.farm, own(action.bravo));
        // The log is full of the squads that are gone.
        if (state.mustered) state.told = [];
        state.mustered = false;
        state.farm = action.farm;
        const first = tickId === 0;
        if (action.farm !== "out of range" && action.farm !== state.holder) {
          // One whose holder was not known is told once it is ours.
          if (!first && (state.holder !== null || action.farm === "ours")) {
            state.told.push(`the farm is ${action.farm} (${force(action.bravo)})`);
          }
          state.holder = action.farm;
        }
        if (state.bravo && !action.bravo) state.told.push(`g-bravo is gone (${force(false)})`);
        state.bravo = action.bravo;
        return;
      }
      case "end":
        state.over = true;
        state.result = action.result;
        if (action.result === null) w.hosts.stavka.send(end(game.epoch));
        else tick(state.farm, own(state.bravo), action.result);
        return;
      case "rewrite":
        state.asked = true;
        w.hosts.stavka.send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: game.epoch },
        });
    }
  },
  reply(w, sent, reply) {
    acknowledged(
      w.state.game,
      sent.action as Call,
      reply as { readonly status: number; readonly body: unknown },
    );
  },
  check(w) {
    const { state } = w;
    const want = state.told.join(", ");
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (!state.over || detail?.summary.mission_ended !== true) return;
    const debrief = w.snapshots.stavka.debrief as { markdown?: unknown } | null;
    if (typeof debrief?.markdown === "string") {
      const text = read(debrief.markdown.split("\n")).join(", ");
      assert(
        text === want,
        "the-debrief-tells-what-the-game-reported",
        `the debrief tells "${text}", and the game reported "${want}"`,
      );
      const said = /ended the mission: (won|lost|no winner)/.exec(debrief.markdown)?.[1] ?? null;
      const due = state.result === null ? null : RESULTS[state.result].said;
      assert(
        said === due,
        "the-debrief-says-who-won",
        `the game ended ${String(state.result)}, and the debrief says ${String(said)}`,
      );
    }
    for (const call of w.calls) {
      if (tierOf(call) !== "heavy") continue;
      const { timeline = [] } = documentOf(call) as { timeline?: { text: string }[] };
      const log = read(timeline.map((entry) => entry.text)).join(", ");
      assert(
        log === want,
        "the-model-is-told-what-the-game-reported",
        `the log for ${call.id} tells "${log}", and the game reported "${want}"`,
      );
    }
  },
});
