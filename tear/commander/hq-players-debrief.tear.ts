// Pass 1. What the players read after the match (`packages/protocol/README.md`,
// "What the players read after the match"): only the answer to a tick that
// carries the game's own result holds `commander_status.players_debrief`, never
// one while the match runs, also after the owner ended the mission. It is at
// most three plain lines of at most 160 characters: the first plan the model
// stated in the seat, the game's result for the side, and the last plan when it
// is another. A match the model decided nothing in has none.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { FACTION } from "../support/stack.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { end } from "./mission.ts";
import { seatConnect, seatTick, SEIZE_FARM } from "./seat.ts";

type Result = "won" | "lost";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "end"; readonly result: Result }
  | { readonly op: "owner-end" }
  | { readonly op: "answer"; readonly call: string; readonly says: number };

interface Shown {
  readonly recent_decisions: ReadonlyArray<{ readonly intent: string; readonly status: string }>;
  readonly options?: ReadonlyArray<{ readonly label: string }>;
}

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  game: Game;
  step: "connect" | "first-tick" | "grant" | "play";
  /** The result the game gave, once it has: every later tick carries it. */
  result: Result | null;
  /** The owner ended the mission; the game goes on. */
  ownerEnded: boolean;
  /** What the model answered, as the players may read it. */
  said: string[];
  /** Of each tick with the result: the plans that were surely applied by then, oldest first. */
  known: Record<number, ReadonlyArray<string> | null>;
  /** Ticks and answers of one round would race: the first decides which it is. */
  round: { step: number; op: Act["op"] };
}

/** What a model may write as its intent, and what the players read of it. */
const INTENTS = [
  { written: "Take Farm before the enemy does.", read: "Take Farm before the enemy does." },
  { written: "Hold Régina — it’s “ours”.", read: `Hold Regina - it's "ours".` },
  { written: "Push <b>north</b> at 50% #AR-Map\nnow", read: "Push b north /b at 50 AR-Map now" },
  { written: "Hold on ".repeat(30).trim(), read: "Hold on ".repeat(30).trim() },
] as const;

const readOf = (written: string): string | null =>
  INTENTS.find((intent) => intent.written === written)?.read ?? null;

/** A line of at most 160 characters: a longer one is cut at a word, with `...`. */
const line = (text: string): string => {
  if (text.length <= 160) return text;
  const cut = text.slice(0, 157);
  const word = text[157] === " " ? 157 : cut.lastIndexOf(" ");
  return `${cut.slice(0, word).trimEnd()}...`;
};

const PLAIN = /^[A-Za-z0-9 .,;:!?'"()/+-]+$/;
const RESULT: Readonly<Record<Result, string>> = { won: "It won.", lost: "It lost." };

const outcomeOf = (result: Result) => ({
  winner_factions: [result === "won" ? FACTION : "BLUFOR"],
  end_reason: "ENDREASON_SCORELIMIT",
  own_result: result,
});

const shownIn = (call: OpenCall, nonce: string): Shown | null => {
  const shown = documentOf(call) as Shown | null;
  return shown?.options?.some((option) => option.label.includes(nonce)) === true ? shown : null;
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-players-debrief",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    game: newGame(),
    step: "connect",
    result: null,
    ownerEnded: false,
    said: [],
    known: {},
    round: { step: -1, op: "tick" },
  }),
  choices(w): Choice<Act>[] {
    const { step, result, nonce, ownerEnded } = w.state;
    if (step !== "play") return [choice<Act>({ op: "tick" })];
    const answers = w.calls
      .filter((call) => shownIn(call, nonce) !== null)
      .flatMap((call) =>
        INTENTS.map((_, says) => choice<Act>({ op: "answer", call: call.id, says }, 2)),
      );
    // The game is over: the addon sends the result until a tick is answered.
    if (result !== null) return [choice<Act>({ op: "end", result }), ...answers];
    return [
      choice<Act>({ op: "tick" }, 4),
      choice<Act>({ op: "end", result: "won" }),
      choice<Act>({ op: "end", result: "lost" }),
      ...(ownerEnded ? [] : [choice<Act>({ op: "owner-end" })]),
      ...answers,
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (state.step === "connect") {
      state.step = "first-tick";
      return void send(seatConnect(state.game.epoch));
    }
    if (state.step === "grant") {
      state.step = "play";
      return void send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: { mission_epoch: state.game.epoch, request_budget: 20, expires_in_ms: 600_000 },
      });
    }
    if (state.round.step === w.step && state.round.op !== action.op) return;
    state.round = { step: w.step, op: action.op };
    if (action.op === "answer") {
      const { written, read } = INTENTS[action.says]!;
      state.said.push(read);
      w.services["llm"]?.reply(action.call, answered({ intent: written }));
      return;
    }
    if (action.op === "owner-end") {
      state.ownerEnded = true;
      return void send(end(state.game.epoch));
    }
    const tick = seatTick(state.game, {
      revision: 1,
      seat: "vacant",
      options: [{ ...SEIZE_FARM, label: `Farm ${state.nonce}` }],
    }) as Extract<Call, { as: "game" }>;
    if (action.op === "tick") return void send(tick);
    state.result = action.result;
    // An open question shows every answer that was applied before it was asked.
    const open = w.calls.flatMap((call) => shownIn(call, state.nonce) ?? []).at(-1);
    const applied = open?.recent_decisions
      .filter((decision) => decision.status === "applied")
      .map((decision) => readOf(decision.intent));
    state.known[tick.body["tick_id"] as number] =
      applied === undefined || applied.length === 0 || applied.length >= 6
        ? null
        : (applied.filter((read) => read !== null) as string[]).reverse();
    const key = "snapshot" in tick.body ? "snapshot" : "changes";
    const part = tick.body[key] as { readonly mission: Readonly<Record<string, unknown>> };
    send({
      ...tick,
      body: {
        ...tick.body,
        [key]: { ...part, mission: { ...part.mission, outcome: outcomeOf(action.result) } },
      },
    });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    const told = acknowledged(state.game, call, answer);
    if (told === null) return;
    if (state.step === "first-tick") state.step = "grant";
    const tickId = told.tick_id;
    const lines = told.commander_status.players_debrief;
    const body = (call as Extract<Call, { as: "game" }>).body;
    const part = (body["snapshot"] ?? body["changes"]) as { mission: { outcome?: unknown } };
    if (part.mission.outcome === undefined || told.request_full_snapshot) {
      assert(
        lines === undefined,
        "nothing-while-the-match-runs",
        `tick ${tickId} carried no result and was answered with ${JSON.stringify(lines)}`,
      );
      return;
    }
    const result = state.result!;
    const plans = state.said.flatMap((read) => [
      line(`Opening plan: ${read}`),
      line(`Last plan: ${read}`),
    ]);
    const [opening, ground, last, ...more] = lines ?? [];
    assert(
      lines === undefined ||
        (more.length === 0 &&
          lines.every((one) => one.length <= 160 && one === one.trim() && PLAIN.test(one)) &&
          opening?.startsWith("Opening plan: ") === true &&
          plans.includes(opening) &&
          ground?.startsWith(`${RESULT[result]} `) === true &&
          (last === undefined || (last.startsWith("Last plan: ") && plans.includes(last)))),
      "only-the-model's-own-plans-in-plain-lines",
      `the game ended ${result}; the model said ${JSON.stringify(state.said)}; tick ${tickId} was answered with ${JSON.stringify(lines)}`,
    );
    const known = state.known[tickId] ?? null;
    if (known === null) return;
    const first = known[0]!;
    const newest = known.at(-1)!;
    assert(
      lines !== undefined &&
        opening === line(`Opening plan: ${first}`) &&
        last === (newest === first ? undefined : line(`Last plan: ${newest}`)),
      "the-first-and-the-last-applied-plan-are-told",
      `applied, oldest first: ${JSON.stringify(known)}; tick ${tickId} was answered with ${JSON.stringify(lines)}`,
    );
  },
});
