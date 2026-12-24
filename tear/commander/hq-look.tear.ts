// Pass 1. What the native seat's look watches besides options and tasks
// (`services/commander/README.md`, "When the general is called"): whether a new seize
// task would get a squad, since one is free or the supplies beyond what the
// bases keep pay for one, and whether the game's win timer runs for the
// faction. When either answer has changed since the model decided, its next
// look is a call: a general that created nothing because nothing could be
// raised is asked again when the supplies have come in. More or fewer
// supplies on the same side of that line, and a timer that counts down,
// change neither answer, and every call is the owner's money.
//
// The model decides up to three times, so an answer can also change back to
// what it was when the model created nothing before: supplies that were there,
// went and came in again. The seat remembers the lists of options it answered
// with no choice, and that memory is not of what the bases can pay.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { documentOf, type OpenCall } from "./llm.ts";
import { seatDecision } from "./provider.ts";
import { seatConnect, seatTick, SEIZE_AIRPORT } from "./seat.ts";

/** The bases keep 170 back and a squad costs 300: 470 pays for one, 469 does not. */
const KEPT = 170;
const PRICE = 300;

/** What the game says: squads that wait for a task, supplies at the bases, and what is left of the win timer. */
const SAID = {
  "no squad, one supply short": { free: 0, available: 469, left: null },
  "no squad, fewer supplies": { free: 0, available: 200, left: null },
  "no squad, supplies for one": { free: 0, available: 470, left: null },
  "a free squad": { free: 1, available: 469, left: null },
  "a free squad, more supplies": { free: 1, available: 2000, left: null },
  "the win timer runs": { free: 0, available: 469, left: 900 },
  "the win timer has counted down": { free: 0, available: 469, left: 840 },
} as const;
type Said = keyof typeof SAID;
const ALL = Object.keys(SAID) as Said[];

/** The two answers the look watches. */
const watched = (said: Said) => {
  const { free, available, left } = SAID[said];
  return { ready: free > 0 || available - KEPT >= PRICE, winning: left !== null };
};
const differs = (before: Said, after: Said): boolean =>
  watched(before).ready !== watched(after).ready ||
  watched(before).winning !== watched(after).winning;

type Act =
  | { readonly op: "connect" | "grant" | "wait" | "later" }
  /** The game reports. */
  | { readonly op: "report"; readonly said: Said }
  /** The model creates nothing, and then the game says this. */
  | { readonly op: "decide"; readonly next: Said };

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  game: Game;
  connected: boolean;
  granted: boolean;
  before: Said | null;
  after: Said | null;
  /** The game has said `after`. */
  told: boolean;
  /** How often the model has decided, and the newest call when it last had. */
  decisions: number;
  decided: number;
  later: boolean;
}

const DECISIONS = 3;

/** Long enough for several looks, which come every tenth of a second. */
const LATER_MS = 1_200;

const mine = (calls: ReadonlyArray<OpenCall>, nonce: string): OpenCall[] =>
  calls.filter((call) => {
    const shown = documentOf(call) as { options?: ReadonlyArray<{ label?: string }> } | null;
    return shown?.options?.some((option) => option.label?.includes(nonce) === true) === true;
  });

/** The calls since the model last decided. */
const asked = (calls: ReadonlyArray<OpenCall>, { nonce, decided }: State): OpenCall[] =>
  mine(calls, nonce).filter((call) => sequence(call.id) > decided);

const report = (game: Game, nonce: string, said: Said): Call => {
  const { free, available, left } = SAID[said];
  return seatTick(game, {
    revision: 1,
    seat: "vacant",
    options: [{ ...SEIZE_AIRPORT, label: `Airport ${nonce}` }],
    victory: {
      needed: 5,
      total: 7,
      hold_seconds: 900,
      held: left === null ? 3 : 5,
      ...(left === null ? {} : { seconds_left: left }),
    },
    squads: { total: 2, free },
    supplies: { available, kept: KEPT, squad_price: PRICE },
  } as Parameters<typeof seatTick>[1]);
};

// The looks come ten times a second; the longest silence stays at its five minutes.
const stack = stavkaHost({ GENERAL_INTERVAL_SECONDS: "0.1", HQ_QUIET_SECONDS: "0" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-look",
  maxSteps: 16,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    game: newGame(),
    connected: false,
    granted: false,
    before: null,
    after: null,
    told: false,
    decisions: 0,
    decided: 0,
    later: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.connected) return [choice<Act>({ op: "connect" })];
    if (state.before === null) return ALL.map((said) => choice<Act>({ op: "report", said }));
    if (state.game.acked === null) return [choice<Act>({ op: "wait" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    if (state.after === null) {
      // The model is asked once the grant is there; then it decides.
      if (mine(w.calls, state.nonce).length === 0) return [choice<Act>({ op: "wait" })];
      return ALL.map((next) => choice<Act>({ op: "decide", next }));
    }
    if (!state.told) return [choice<Act>({ op: "report", said: state.after })];
    if (!state.later) return [choice<Act>({ op: "later" })];
    // Asked again, it decides again.
    if (state.decisions === DECISIONS || asked(w.calls, state).length === 0) return [];
    return ALL.map((next) => choice<Act>({ op: "decide", next }));
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "connect") {
      state.connected = true;
      const connect = seatConnect(state.game.epoch) as Extract<Call, { as: "game" }>;
      // Squads and supplies are said only in an epoch that runs squads.
      send({ ...connect, body: { ...connect.body, hq_squads: true } });
    } else if (action.op === "grant") {
      state.granted = true;
      send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: {
          mission_epoch: state.game.epoch,
          request_budget: 20,
          expires_in_ms: 600_000,
          hq_squads: true,
        },
      });
    } else if (action.op === "decide") {
      const open = asked(w.calls, state);
      // What the game said last is what this decision was made on.
      state.before = state.after ?? state.before;
      state.after = action.next;
      state.told = false;
      state.later = false;
      state.decisions += 1;
      state.decided = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      for (const call of open) {
        w.services["llm"]?.reply(call.id, seatDecision("Wait for supplies.", null));
      }
    } else if (action.op === "report") {
      if (state.before === null) state.before = action.said;
      else state.told = true;
      send(report(state.game, state.nonce, action.said));
    } else {
      if (action.op === "later") state.later = true;
      send({ as: "wait", ms: action.op === "later" ? LATER_MS : 300 });
    }
  },
  reply(w, sent, reply) {
    const got = reply as { status: number; body: unknown };
    const call = sent.action as Call;
    if (call.as !== "game" && call.as !== "operator") return;
    assert(got.status === 200, "accepted", `answered ${JSON.stringify(got)}`);
    acknowledged(w.state.game, call, got);
  },
  check(w) {
    const { state } = w;
    if (state.before === null || state.after === null) return;
    const again = asked(w.calls, state).length;
    const news = differs(state.before, state.after);
    // A call that is due comes within the looks of `later`; one that is not never comes.
    if (news && !state.later) return;
    assert(
      again > 0 === (news && state.told),
      "asked-again-when-its-means-or-the-win-timer-changed",
      `the model created nothing with "${state.before}"; the game then said "${state.after}"${state.told ? "" : " (not yet)"}, and ${state.later ? `${LATER_MS} ms later ` : ""}the model was ${again > 0 ? "" : "not "}asked again`,
    );
  },
});
