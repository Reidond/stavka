// Pass 1. A call to the general has 60 seconds (`PRODUCT.md` section 4.5).
// One that brought no answer half a minute after that is given up: the session
// shows its decision as failed ("no result came back from inference") and asks
// the general again. The answer to the call that was given up can still come,
// while the next call is out.
//
// - a-call-given-up-decides-nothing: a decision the session showed as failed
//   is never shown as applied afterwards.
// - one-call-out: the session shows at most one decision of the general as
//   pending.
//
// Known bug (#322): the late answer is applied all the same, and it takes
// the next call's place as the one in flight, so a third call starts while
// the second is still out.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { decision, grant, tierOf } from "./provider.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/322";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  /** Time passes beyond the general's deadline and the half minute after it. */
  | { readonly op: "late" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  /** The decisions of the general that the session has shown as failed. */
  givenUp: string[];
  /** An answer was given after a call had been given up. */
  answeredLate: boolean;
}

/** The deadline of a call to the general is 60 s; it is given up 30 s later. */
const LATE_SECONDS = 95;

const [, AIRPORT] = OBJECTIVES;
const ATTACK = decision(
  SQUADS.map((squad) => ({ action: "attack", group_id: squad.id, objective_id: AIRPORT.id })),
);

const ofTheGeneral = (detail: Detail) =>
  detail.decisions.filter((entry) => entry.actor === "general");

const stack = stavkaHost(GENERAL_ALWAYS_CALLS, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-lost-call",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), givenUp: [], answeredLate: false }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const { grant: shown } = (w.snapshots.stavka.detail as Detail).summary;
    if (shown === null) return [choice<Act>({ op: "grant" })];
    const asked = w.calls.filter((call) => tierOf(call) === "general");
    return [
      choice<Act>({ op: "tick" }, 4),
      ...asked.map((call) => choice<Act>({ op: "answer", call: call.id }, 3)),
      ...(asked.length > 0 ? [choice<Act>({ op: "late" }, 6)] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    const detail = w.snapshots.stavka.detail as Detail | null;
    for (const entry of detail === null ? [] : ofTheGeneral(detail)) {
      if (entry.status === "failed" && !state.givenUp.includes(entry.id)) {
        state.givenUp.push(entry.id);
      }
    }
    if (action.op === "tick") return send(tick(state.game, { groups: SQUADS }));
    if (action.op === "grant") return send(grant(state.game.epoch, 20));
    if (action.op === "late") return send({ as: "clock", seconds: LATE_SECONDS });
    if (state.givenUp.length > 0) state.answeredLate = true;
    w.services["llm"]?.reply(action.call, ATTACK);
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as === "clock") return;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const decisions = ofTheGeneral(detail);
    const revived = decisions.filter(
      (entry) => state.givenUp.includes(entry.id) && entry.status === "applied",
    );
    const pending = decisions.filter((entry) => entry.status === "pending");
    if (state.answeredLate && (revived.length > 0 || pending.length > 1)) {
      knownBug("a-late-answer-is-applied-and-frees-the-next-call", { issue: ISSUE });
    }
    assert(
      revived.length === 0,
      "a-call-given-up-decides-nothing",
      `${revived.map((entry) => entry.id).join(", ")} was shown as failed and is now shown as applied`,
    );
    assert(
      pending.length <= 1,
      "one-call-out",
      `${pending.map((entry) => entry.id).join(", ")} are all pending: the general was asked again while its call was out`,
    );
  },
});
