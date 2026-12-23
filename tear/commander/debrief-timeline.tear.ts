// Pass 1. The debrief says what the game reported (`PRODUCT.md` section 5.4,
// "The debrief"): each time a base is known to change hands, and each squad
// that is no longer reported, in the order it happened. A base out of radio
// range reads `neutral` and says nothing about who holds it
// (`packages/protocol/README.md`), so going out of range is no change. Each
// entry has the squads and the men there were then. Nobody
// grants AI, so the text is the one written without a model; the owner then
// asks for the model's, and its log says the same.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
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
  | { readonly op: "end" }
  | { readonly op: "rewrite" };

interface State {
  game: Game;
  /** Who is known to hold the farm, and whether g-bravo was reported last. */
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
    holder: null,
    bravo: false,
    told: [],
    over: false,
    asked: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.over) return state.asked ? [] : [choice<Act>({ op: "rewrite" })];
    const out: Choice<Act>[] = (Object.keys(FARMS) as Farm[]).flatMap((farm) =>
      [true, false].map((bravo) =>
        choice<Act>({ op: "tick", farm, bravo }, farm === "out of range" ? 2 : 1),
      ),
    );
    // Late enough for the farm to go out of range and come back.
    if (state.game.next > 4 && state.told.length > 0) out.push(choice<Act>({ op: "end" }, 6));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    switch (action.op) {
      case "tick": {
        const tickId = game.next;
        game.next += 1;
        const groups = squads("g-alpha", ...(action.bravo ? ["g-bravo"] : [])).map((squad) => ({
          ...squad,
          strength: { current: ALIVE[squad.id] ?? 6, max: 6 },
        }));
        const body = fullTick({ epoch: game.epoch, tickId, groups });
        const objectives = OBJECTIVES.map((objective) => {
          if (objective.id !== FARM.id) return objective;
          const { capturable: _, ...base } = objective as typeof FARM;
          return { ...base, ...FARMS[action.farm] };
        });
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
        w.hosts.stavka.send({
          as: "game",
          call: "tick",
          body: { ...body, snapshot: { ...body.snapshot, objectives } },
        });
        return;
      }
      case "end":
        state.over = true;
        w.hosts.stavka.send(end(game.epoch));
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
