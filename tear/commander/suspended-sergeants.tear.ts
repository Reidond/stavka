// Pass 1. "A failing sergeant tier suspends only the sergeants" (`PRODUCT.md`
// section 5.3): after a rejected key at once, after other failures the fifth
// time in a row, they are not asked for two minutes, then for twice as long
// after a retry that fails; one answer, or the owner's new grant, ends it. The
// Commander asks its sergeants when it wakes for the general, so each decision
// of the general brings a round of a squad in contact. The model moves the
// clock past the pauses. What the sergeants' provider does is scripted for the
// whole trial, because their call is cancelled after 2 s.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { decision, grant, tierOf } from "./provider.ts";
import { sergeants } from "./scripted.ts";

const SQUAD = "g-alpha";
const LIMIT = 5;
const PAUSE_SECONDS = 120;

/** What the provider does with the sergeants' calls, one after the other, and then from the start. */
const PLANS = {
  "always fails": ["fails"],
  "fails four times in a row": ["fails", "fails", "fails", "fails", "answers"],
  "is back after five failures": ["fails", "fails", "fails", "fails", "fails", "answers"],
  "rejects the key": ["rejected"],
  "rejects the key once": ["rejected", "answers"],
  "rejects the key and fails": ["rejected", "fails"],
} as const;
type Plan = keyof typeof PLANS;
type How = "answers" | "fails" | "rejected";

/** More calls than a trial makes. */
const CALLS = 60;

const howOf = (plan: Plan, call: number): How => PLANS[plan][call % PLANS[plan].length]!;

const ANSWER = {
  // Too unsure to be acted on.
  answers: sergeants("hold", 0.3).answer,
  fails: { status: 500, json: { success: false, errors: [{ code: 7000, message: "Internal" }] } },
  rejected: { status: 401, json: { success: false, errors: [{ code: 2009, message: "No" }] } },
} as const;

type Act =
  /** The first action of every trial. */
  | { readonly op: "script"; readonly plan: Plan }
  | { readonly op: "report" }
  | { readonly op: "grant" }
  /** Time passes, the game reports, and the general decides. */
  | { readonly op: "general"; readonly call: string; readonly seconds: number };

/** Where the sergeants stand. */
interface Tier {
  readonly failures: number;
  /** How long they are out, and until when; it stands until one of them answers. */
  readonly pause: { readonly seconds: number; readonly until: number } | null;
}

const SOUND: Tier = { failures: 0, pause: null };

interface State {
  game: Game;
  plan: Plan | null;
  /** Seconds the clock was moved. */
  clock: number;
  /** The sergeants before this step, and how often they had been asked. */
  tier: Tier;
  asked: number;
  /** The general decided in this step. */
  decided: boolean;
}

/** The sergeants after one more call. */
const after = ({ failures, pause }: Tier, how: How, clock: number): Tier => {
  if (how === "answers") return SOUND;
  if (how === "fails" && pause === null && failures + 1 < LIMIT) {
    return { failures: failures + 1, pause };
  }
  const seconds = pause === null ? PAUSE_SECONDS : pause.seconds * 2;
  return { failures: 0, pause: { seconds, until: clock + seconds } };
};

/** The sergeants after the calls the provider got in this step. */
const now = (state: Readonly<State>, calls: number): Tier => {
  const { plan, clock, asked } = state;
  if (plan === null) return state.tier;
  return Array.from({ length: calls - asked }, (_, index) =>
    howOf(plan, asked + index),
  ).reduce<Tier>((tier, how) => after(tier, how, clock), state.tier);
};

const stack = stavkaHost(
  {
    ...GENERAL_ALWAYS_CALLS,
    GENERAL_UNDER_FIRE_SECONDS: "0",
    SERGEANT_HEARTBEAT_SECONDS: "0.1",
    SERGEANT_ROUND_SECONDS: "0",
  },
  undefined,
  true,
);

const granted = grant(1, 1000, 3_500_000);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-suspended-sergeants",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    plan: null,
    clock: 0,
    tier: SOUND,
    asked: 0,
    decided: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.plan === null) {
      return (Object.keys(PLANS) as Plan[]).map((plan) =>
        choice<Act>({ op: "script", plan }, plan === "fails four times in a row" ? 2 : 1),
      );
    }
    if (state.game.acked === null) return [choice<Act>({ op: "report" })];
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    const call = w.calls.find((open) => tierOf(open) === "general")?.id;
    if (call === undefined) return [choice<Act>({ op: "report" })];
    // The pace of the grant lets three requests out in this time.
    const soon = choice<Act>({ op: "general", call, seconds: 10 }, 2);
    const { pause } = now(state, w.snapshots.stavka.scripted.length);
    if (pause === null || state.clock >= pause.until) return [soon];
    const again = choice<Act>({ op: "grant" });
    // A fifth pause in a row would outlast the grant.
    if (pause.seconds > 8 * PAUSE_SECONDS) return [again];
    const seconds = pause.until - state.clock + 5;
    return [soon, choice<Act>({ op: "general", call, seconds }, 4), again];
  },
  act(w, action) {
    const { state } = w;
    const asked = w.snapshots.stavka.scripted.length;
    state.tier = now(state, asked);
    state.asked = asked;
    state.decided = action.op === "general";
    if (action.op === "script") {
      state.plan = action.plan;
      const provider = Array.from({ length: CALLS }, (_, call) => ({
        model: "typesafe/jev",
        times: 1,
        answer: ANSWER[howOf(action.plan, call)],
      }));
      w.hosts.stavka.send({ as: "wait", ms: 0, provider });
      return;
    }
    if (action.op === "grant") {
      state.tier = SOUND;
      w.hosts.stavka.send(granted);
      return;
    }
    if (action.op === "general") {
      w.hosts.stavka.send({ as: "clock", seconds: action.seconds });
      state.clock += action.seconds;
    }
    const squad = group(SQUAD);
    const [x, y, z] = squad.position;
    const contacts = [contact("e-1", SQUAD, [x + 100, y, z])];
    w.hosts.stavka.send(full(state.game, { groups: [squad], contacts }));
    if (action.op === "general") w.services["llm"]?.reply(action.call, decision([]));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const calls = w.snapshots.stavka.scripted.length;
    const detail = w.snapshots.stavka.detail as {
      readonly summary: { readonly sergeants_suspended: unknown };
    } | null;
    if (detail === null || state.plan === null) return;
    const { summary } = detail;
    const { pause } = now(state, calls);
    assert(
      (summary.sergeants_suspended !== null) === (pause !== null),
      "the-war-room-says-whether-the-sergeants-are-out",
      `${state.clock} s in, the sergeants are shown ${summary.sergeants_suspended === null ? "at work" : "suspended"}; they are ${pause === null ? "not" : `until ${pause.until} s`}; the provider ${state.plan}, and was asked ${calls} time(s)`,
    );
    if (!state.decided) return;
    const { pause: before } = state.tier;
    const out = before !== null && state.clock < before.until;
    assert(
      calls > state.asked === !out,
      "suspended-sergeants-are-not-asked",
      `${state.clock} s in, a sergeant was ${out ? "" : "not "}asked; they are out until ${String(before?.until)} s`,
    );
  },
});
