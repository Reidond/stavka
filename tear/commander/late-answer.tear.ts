// Pass 1. An answer of the general can come long after it was asked. By then
// the owner may have revoked the grant, switched to the rule commander or
// ended the mission, or the game may be in its next epoch, with a grant of
// its own (`PRODUCT.md` section 5.3, "AI is opt-in per mission"). Nothing
// that such an answer says is carried out.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { end } from "./mission.ts";
import { arrive, type Arrived, decision, grant, newest, tierOf } from "./provider.ts";

type Stop = "revoke" | "rule" | "end" | "restart";
type Act =
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "stop"; readonly how: Stop }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  seen: Arrived;
  /** The newest call when the epoch began. */
  epochAt: number;
  /** The answer given in this step came too late: the general's orders shown before it. */
  late: ReadonlyArray<string> | null;
}

const [, AIRPORT] = OBJECTIVES;
const ATTACK = decision(
  SQUADS.map((squad) => ({ action: "attack", group_id: squad.id, objective_id: AIRPORT.id })),
);

/** The orders of the general that went to the game or are about to. */
const ordersOfTheGeneral = (detail: Detail): string[] =>
  detail.decisions
    .filter((entry) => entry.actor === "general")
    .flatMap((entry) => entry.orders)
    .filter((order) => order.outcome !== "rejected" && order.command_id !== null)
    .map((order) => String(order.command_id));

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-late-answer",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), seen: {}, epochAt: 0, late: null }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const {
      mode,
      grant: shown,
      mission_ended: over,
    } = (w.snapshots.stavka.detail as Detail).summary;
    const asked = w.calls.filter((call) => tierOf(call) === "general");
    const answers = asked.map((call) =>
      choice<Act>({ op: "answer", call: call.id }, sequence(call.id) > state.epochAt ? 2 : 6),
    );
    // Now and then the last game's call is still open when this one has its grant.
    const old = asked.some((call) => sequence(call.id) <= state.epochAt);
    if (over) return [...answers, choice<Act>({ op: "stop", how: "restart" }, 2)];
    if (shown === null) return [...answers, choice<Act>({ op: "grant" }, 12)];
    if (mode !== "llm") return [...answers, choice<Act>({ op: "tick" })];
    const stops = (["revoke", "rule", "end"] as const).map((how) =>
      choice<Act>({ op: "stop", how }, 2),
    );
    return old ? answers : [...answers, ...stops, choice<Act>({ op: "stop", how: "restart" }, 6)];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    arrive(state.seen, w.calls);
    state.late = null;
    if (action.op === "tick") return send(tick(game, { groups: SQUADS }));
    if (action.op === "grant") return send(grant(game.epoch, 20));
    if (action.op === "answer") {
      const detail = w.snapshots.stavka.detail as Detail;
      const { mode, mission_ended: over } = detail.summary;
      const inTime = mode === "llm" && !over && sequence(action.call) > state.epochAt;
      if (!inTime) state.late = ordersOfTheGeneral(detail);
      w.services["llm"]?.reply(action.call, ATTACK);
      return;
    }
    if (action.how === "restart") {
      state.epochAt = newest(state.seen);
      return send(restart(game));
    }
    if (action.how === "end") return send(end(game.epoch));
    send(
      action.how === "revoke"
        ? { as: "operator", method: "DELETE", path: "{session}/grant" }
        : { as: "operator", method: "PUT", path: "{session}/mode", body: { mode: "rule" } },
    );
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { late } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || late === null) return;
    const carriedOut = ordersOfTheGeneral(detail).filter((id) => !late.includes(id));
    assert(
      carriedOut.length === 0,
      "a-late-answer-orders-nothing",
      `${carriedOut.join(", ")} came from an answer the general gave too late`,
    );
  },
});
