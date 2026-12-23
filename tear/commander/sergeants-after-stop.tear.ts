// Pass 1. The owner ends the AI while a round of the sergeants is on its way
// (`PRODUCT.md` section 5.3, "Stop all AI": "No model is called again until
// the owner grants anew"). Thirteen squads near an enemy are three requests,
// and a round goes out two at a time: the third leaves when one of the first
// two is answered. The answers are scripted and come late, so the first two
// are open when the stop is sent. A call that is open may end; no new one
// starts.
//
// - no-call-starts-after-the-stop: after a revoke, "Stop all AI" or the change
//   to rule mode, the provider gets no sergeant's call it had not got by the
//   look that followed the stop.
// - a-round-under-its-grant-is-asked-whole: without a stop all three requests
//   reach the provider.
// - the-grant-counts-what-reached-the-provider: a grant that stands (none was
//   stopped, or the session went to rule mode) has used as many requests as
//   the provider got calls, once the round is over.
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, STOP_ALL, stavkaHost } from "../support/host.ts";
import { group, OBJECTIVES } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grantShown } from "./llm.ts";
import { grant } from "./provider.ts";
import { CARRY_ON, script } from "./scripted.ts";

type Stop = "revoke" | "all" | "rule";

type Act =
  /** The provider's answers for the whole trial: the first action of every trial. */
  | { readonly op: "script" }
  /** Thirteen squads by the headquarters and one enemy near them, always the same. */
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  /** Sent right after the grant, while the first two requests of the round are open. */
  | { readonly op: "stop"; readonly how: Stop }
  | { readonly op: "wait" };

interface State {
  game: Game;
  scripted: boolean;
  granted: boolean;
  stopped: Stop | null;
  /** The sergeants' calls the provider had got at the look after the stop. */
  atStop: number | null;
  waits: number;
}

const ISSUE = "https://github.com/Reidond/stavka/issues/399";
/** Two requests of six squads and a third of one. */
const SQUADS = 13;
const REQUESTS = 3;
/** Inside the 2 s a sergeant has, and longer than the two steps a stop takes. */
const SLOW_MS = 1_500;
/** By then a request that waited for a free place has left, and the round is over. */
const ROUND_OVER_WAITS = 2;

const [HQ] = OBJECTIVES;
const [x, y, z] = HQ.position;
const fighting = Array.from({ length: SQUADS }, (_, index) => ({
  ...group(`g-${index}`),
  position: [x + index * 3, y, z] as const,
}));
const enemy = contact("e-1", "g-0", [x + 100, y, z + 200]);

const STOPS: Record<Stop, Call> = {
  revoke: { as: "operator", method: "DELETE", path: "{session}/grant" },
  all: { as: "operator", method: "DELETE", path: STOP_ALL },
  rule: { as: "operator", method: "PUT", path: "{session}/mode", body: { mode: "rule" } },
};

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeants-after-stop",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    scripted: false,
    granted: false,
    stopped: null,
    atStop: null,
    waits: 0,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.scripted) return [choice<Act>({ op: "script" })];
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    if (state.stopped !== null || state.waits > 0) return [choice<Act>({ op: "wait" })];
    return [
      ...(["revoke", "all", "rule"] as const).map((how) => choice<Act>({ op: "stop", how }, 2)),
      choice<Act>({ op: "wait" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "script") {
      state.scripted = true;
      return send({ as: "wait", ms: 0, provider: script(CARRY_ON, "press", SLOW_MS) });
    }
    if (action.op === "tick") {
      return send(full(state.game, { groups: fighting, contacts: [enemy] }));
    }
    if (action.op === "grant") {
      state.granted = true;
      return send(grant(state.game.epoch, 20));
    }
    if (action.op === "stop") {
      state.stopped = action.how;
      return send(STOPS[action.how]);
    }
    if (state.stopped !== null) state.atStop ??= asked(w.snapshots.stavka.scripted);
    state.waits += 1;
    send({ as: "wait", ms: SLOW_MS });
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as === "wait") return;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, call, answer);
  },
  check(w) {
    const { atStop, stopped, waits } = w.state;
    const { scripted, detail } = w.snapshots.stavka;
    if (atStop !== null) {
      if (asked(scripted) > atStop) {
        knownBug("a-stop-lets-the-waiting-sergeants-leave", { issue: ISSUE });
      }
      expect(asked(scripted), "no-call-starts-after-the-stop").toEqual(atStop);
    }
    if (waits < ROUND_OVER_WAITS) return;
    if (stopped === null) {
      expect(asked(scripted), "a-round-under-its-grant-is-asked-whole").toEqual(REQUESTS);
    }
    const shown = grantShown(detail);
    if (shown !== null) {
      expect(shown.requests_used, "the-grant-counts-what-reached-the-provider").toEqual(
        scripted.length,
      );
    }
  },
});

/** How many calls of the sergeants' model the provider has got. */
function asked(calls: ReadonlyArray<{ readonly model: string }>): number {
  return calls.filter((call) => call.model.startsWith("typesafe/jev")).length;
}
