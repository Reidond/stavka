// Pass 1. What the players read after the match (`packages/protocol/README.md`,
// "What the players read after the match"): only the answer to a tick that
// carries the game's own result holds `commander_status.players_debrief`, never
// one while the match runs, also after the owner ended the mission. It is at
// most three plain lines of at most 160 characters: the first plan the model
// stated in the seat, the game's result for the side with the bases its map
// showed, and the last plan when it is another. A match the model decided
// nothing in has none. The second line never says less than the map showed:
// the most bases of any tick since the first plan, also of one between two
// decisions, and the bases of the tick that ended the game. When the game
// starts the next match (the next mission epoch), nothing of the one before is
// told in it: not its plans, also not from an answer that comes late, and not
// its ground.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { FACTION } from "../support/stack.ts";
import { OBJECTIVES } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { end } from "./mission.ts";
import { seatConnect, seatTick, SEIZE_FARM } from "./seat.ts";

type Result = "won" | "lost";
/** How many bases a tick's map shows as the faction's: its headquarters, and up to two more. */
type Bases = 1 | 2 | 3;

type Act =
  | { readonly op: "tick"; readonly bases: Bases }
  | { readonly op: "end"; readonly result: Result; readonly bases: Bases }
  | { readonly op: "owner-end" }
  | { readonly op: "restart" }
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
  /** What the model answered, as the players may read it, and in which match it was asked. */
  said: { readonly epoch: number; readonly read: string }[];
  /** Of each tick with the result: the plans that were surely applied by then, oldest first. */
  known: Record<number, ReadonlyArray<string> | null>;
  /** Of each tick sent: the bases its map showed as the faction's. */
  sent: Record<number, Bases>;
  /** Of each tick the Commander applied: whether its answer already carried a plan of the model. */
  applied: Record<number, boolean>;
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

/** Every answer names the match its question was asked in, so that one of another match shows. */
const MATCH = /^Match (\d+): /;
const inMatch = (epoch: number, text: string): string => `Match ${epoch}: ${text}`;

/** What the players read of a written intent, and the match it names. */
const readOf = (written: string): { readonly epoch: number; readonly read: string } | null => {
  const epoch = MATCH.exec(written)?.[1];
  const intent = INTENTS.find((one) => inMatch(Number(epoch), one.written) === written);
  return epoch === undefined || intent === undefined
    ? null
    : { epoch: Number(epoch), read: inMatch(Number(epoch), intent.read) };
};

/** A line of at most 160 characters: a longer one is cut at a word, with `...`. */
const line = (text: string): string => {
  if (text.length <= 160) return text;
  const cut = text.slice(0, 157);
  const word = text[157] === " " ? 157 : cut.lastIndexOf(" ");
  return `${cut.slice(0, word).trimEnd()}...`;
};

const PLAIN = /^[A-Za-z0-9 .,;:!?'"()/+-]+$/;

const [HQ, AIRPORT, FARM] = OBJECTIVES;
/** The two bases the side takes and loses; the second is this model's own. */
const TAKEN = [
  { id: AIRPORT.id, name: AIRPORT.name, position: AIRPORT.position, capturable: true },
  { id: "base-Mill", name: "Mill", position: [1620.5, 31.4, 3040.2], capturable: true },
] as const;

/** Those two as a tick reports them when the faction holds `bases` in all. */
const ground = (bases: Bases) =>
  TAKEN.map((base, index) =>
    index < bases - 1
      ? { ...base, status: "friendly", capture_progress: 1 }
      : { ...base, status: "enemy", capture_progress: 0 },
  );

/** The game's clock in a tick, in minutes: another in every tick. */
const minuteOf = (tickId: number): number => 2 + 3 * tickId;

/** What the second line says of the ground, after the result. */
const HIGH = /^Its high point came after (\d+) min with (\d+) bases?\. It ended with (\d+)\.$/;
const GREW = /^It grew from (\d+) bases? to (\d+) and was never stronger than at the end\.$/;
const HELD = /^It held (\d+) bases? at its first decision and at the end\.$/;

interface Claim {
  readonly most: number;
  readonly end: number;
  /** When it names a high point: the minute of it. */
  readonly minute?: number;
  /** When it says the side grew: from how many. */
  readonly from?: number;
}

const claimOf = (said: string): Claim | null => {
  const high = HIGH.exec(said);
  if (high !== null)
    return { most: Number(high[2]), end: Number(high[3]), minute: Number(high[1]) };
  const grew = GREW.exec(said);
  if (grew !== null) return { most: Number(grew[2]), end: Number(grew[2]), from: Number(grew[1]) };
  const held = HELD.exec(said);
  return held === null ? null : { most: Number(held[1]), end: Number(held[1]) };
};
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

/** The option's label in one match of a trial: it tells which match a question was asked in. */
const labelOf = (nonce: string, epoch: number): string => `Farm ${nonce}-${epoch}.`;

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-players-debrief",
  maxSteps: 14,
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
    sent: {},
    applied: {},
    round: { step: -1, op: "tick" },
  }),
  choices(w): Choice<Act>[] {
    const { step, result, nonce, ownerEnded, game } = w.state;
    if (step !== "play") return [choice<Act>({ op: "tick", bases: 1 })];
    const answers = w.calls
      .filter((call) => shownIn(call, nonce) !== null)
      .flatMap((call) =>
        INTENTS.map((_, says) => choice<Act>({ op: "answer", call: call.id, says }, 6)),
      );
    const levels: ReadonlyArray<Bases> = [1, 2, 3];
    // The game starts the next match, once in a trial: at any time, mostly after an end.
    const again = (weight: number) =>
      game.epoch === 1 ? [choice<Act>({ op: "restart" }, weight)] : [];
    // The game is over: the addon sends the result until a tick is answered.
    if (result !== null) {
      return [
        ...levels.map((bases) => choice<Act>({ op: "end", result, bases })),
        ...again(30),
        ...answers,
      ];
    }
    // The second match is there for its end.
    const ends = game.epoch === 1 ? 1 : 4;
    return [
      ...again(6),
      ...levels.map((bases) => choice<Act>({ op: "tick", bases }, 4)),
      // The tick that ends the game shows its own map: often the base that decided it.
      ...levels.flatMap((bases) => [
        choice<Act>({ op: "end", result: "won", bases }, ends),
        choice<Act>({ op: "end", result: "lost", bases }, ends),
      ]),
      ...(ownerEnded ? [] : [choice<Act>({ op: "owner-end" }, 3)]),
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
      // Also a question of the match before, answered late.
      const call = w.calls.find((one) => one.id === action.call);
      const epoch = [1, 2].find(
        (one) => call !== undefined && shownIn(call, labelOf(state.nonce, one)) !== null,
      );
      if (epoch === undefined) return;
      const { written, read } = INTENTS[action.says]!;
      state.said.push({ epoch, read: inMatch(epoch, read) });
      w.services["llm"]?.reply(action.call, answered({ intent: inMatch(epoch, written) }));
      return;
    }
    if (action.op === "restart") {
      if (state.game.epoch !== 1) return;
      restart(state.game);
      state.step = "first-tick";
      state.result = null;
      state.ownerEnded = false;
      state.known = {};
      state.sent = {};
      state.applied = {};
      return void send(seatConnect(state.game.epoch));
    }
    if (action.op === "owner-end") {
      state.ownerEnded = true;
      return void send(end(state.game.epoch));
    }
    const built = seatTick(state.game, {
      revision: 1,
      seat: "vacant",
      options: [{ ...SEIZE_FARM, label: labelOf(state.nonce, state.game.epoch) }],
    }) as Extract<Call, { as: "game" }>;
    const tickId = built.body["tick_id"] as number;
    state.sent[tickId] = action.bases;
    if (action.op === "end") {
      state.result = action.result;
      // An open question shows every answer that was applied before it was asked.
      const { epoch } = state.game;
      const open = w.calls
        .flatMap((call) => shownIn(call, labelOf(state.nonce, epoch)) ?? [])
        .at(-1);
      const applied = open?.recent_decisions
        .filter((decision) => decision.status === "applied")
        .map((decision) => readOf(decision.intent));
      const own = (applied ?? []).flatMap((one) => (one?.epoch === epoch ? [one.read] : []));
      state.known[tickId] =
        applied === undefined || own.length === 0 || applied.length >= 6 ? null : own.reverse();
    }
    // Every tick says where the two bases stand and what the game's clock shows.
    const key = "snapshot" in built.body ? "snapshot" : "changes";
    const part = built.body[key] as { readonly mission: Readonly<Record<string, unknown>> };
    send({
      ...built,
      body: {
        ...built.body,
        [key]: {
          ...part,
          mission: {
            ...part.mission,
            time_elapsed_seconds: 60 * minuteOf(tickId),
            ...(action.op === "end" ? { outcome: outcomeOf(action.result) } : {}),
          },
          ...(key === "snapshot"
            ? { objectives: [HQ, ...ground(action.bases), FARM] }
            : { objectives_upserted: ground(action.bases) }),
        },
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
    if (!told.request_full_snapshot) {
      state.applied[tickId] = told.commander_status.intent !== undefined;
    }
    if (part.mission.outcome === undefined || told.request_full_snapshot) {
      assert(
        lines === undefined,
        "nothing-while-the-match-runs",
        `tick ${tickId} carried no result and was answered with ${JSON.stringify(lines)}`,
      );
      return;
    }
    const result = state.result!;
    const { epoch } = state.game;
    const plansOf = (match: (asked: number) => boolean) =>
      state.said
        .filter((one) => match(one.epoch))
        .flatMap(({ read }) => [line(`Opening plan: ${read}`), line(`Last plan: ${read}`)]);
    const other = plansOf((asked) => asked !== epoch);
    assert(
      !(lines ?? []).some((one) => other.includes(one)),
      "another-match-is-not-told",
      `in match ${epoch} the model said ${JSON.stringify(state.said)}; tick ${tickId} was answered with ${JSON.stringify(lines)}`,
    );
    const plans = plansOf((asked) => asked === epoch);
    const [opening, second, last, ...more] = lines ?? [];
    assert(
      lines === undefined ||
        (more.length === 0 &&
          lines.every((one) => one.length <= 160 && one === one.trim() && PLAIN.test(one)) &&
          opening?.startsWith("Opening plan: ") === true &&
          plans.includes(opening) &&
          second?.startsWith(`${RESULT[result]} `) === true &&
          (last === undefined || (last.startsWith("Last plan: ") && plans.includes(last)))),
      "only-the-model's-own-plans-in-plain-lines",
      `the game ended ${result}; the model said ${JSON.stringify(state.said)}; tick ${tickId} was answered with ${JSON.stringify(lines)}`,
    );
    if (second !== undefined) {
      const ended = state.sent[tickId]!;
      const claim = claimOf(second.slice(RESULT[result].length + 1));
      const ticks = Object.keys(state.applied)
        .map(Number)
        .filter((id) => id <= tickId);
      // The first plan was applied by the first tick whose answer carried one:
      // the map of that tick and of every applied one after it counts.
      const since = Math.min(...ticks.filter((id) => state.applied[id] === true));
      const most = Math.max(
        ended,
        ...ticks.filter((id) => id >= since).map((id) => state.sent[id]!),
      );
      const shown = Object.entries(state.sent).filter(([id]) => Number(id) <= tickId);
      assert(
        claim !== null &&
          claim.end === ended &&
          claim.most >= most &&
          shown.some(([, bases]) => bases === claim.most) &&
          (claim.minute === undefined ||
            (claim.most > claim.end &&
              shown.some(
                ([id, bases]) => bases === claim.most && minuteOf(Number(id)) === claim.minute,
              ))) &&
          (claim.from === undefined ||
            (claim.from < claim.end && shown.some(([, bases]) => bases === claim.from))),
        "the-ground-told-is-what-the-map-showed",
        `the map showed ${JSON.stringify(state.sent)} (tick: bases; minute ${minuteOf(0)} + 3 a tick), surely ${most} at most since the first plan and ${ended} in tick ${tickId}; it was answered with ${JSON.stringify(second)}`,
      );
    }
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
