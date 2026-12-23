// Pass 1. The debrief of the last mission (`PRODUCT.md` section 5.4, "The
// debrief"). The game loads the world again about a minute after a mission
// ends, and that starts the next mission epoch. The debrief the owner paid
// for is still there to read then, also when the model was still writing it,
// and it is about the mission that ended.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, disconnect, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { documentOf, type OpenCall } from "./llm.ts";
import { arrive, type Arrived, debrief, grant, newest, refusal, tierOf } from "./provider.ts";

type Act =
  /** The world loads: `connect` with the next epoch, for a mission with a name of its own. */
  | { readonly op: "load" }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "end" }
  | { readonly op: "write"; readonly call: string; readonly well: boolean };

interface State {
  game: Game;
  over: boolean;
  seen: Arrived;
  /** The mission that ended last, and the newest call then: its debrief is asked for after that. */
  last: { id: string; at: number } | null;
}

interface Debrief {
  readonly status: "unavailable" | "writing" | "ready" | "failed";
  readonly markdown: string | null;
  /** The epoch it is of, when the session is in a later one. */
  readonly earlier_mission_epoch?: number;
}

const missionOf = (epoch: number): string => `tear-mission-${epoch}`;

const heavy = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "heavy");

/** The mission a debrief call was given the log of. */
const askedAbout = (call: OpenCall): string =>
  (documentOf(call) as { mission: { id: string } }).mission.id;

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-debrief-epochs",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: { ...newGame(), epoch: 0 }, over: true, seen: {}, last: null }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const writing = heavy(w.calls).flatMap((call) => [
      choice<Act>({ op: "write", call: call.id, well: true }),
      choice<Act>({ op: "write", call: call.id, well: false }, 2),
    ]);
    if (state.over) return [...writing, choice<Act>({ op: "load" }, 4)];
    if (state.game.acked === null) return [...writing, choice<Act>({ op: "tick" }, 3)];
    return [
      ...writing,
      choice<Act>({ op: "tick" }),
      choice<Act>({ op: "grant" }, 6),
      choice<Act>({ op: "end" }, 3),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    arrive(state.seen, w.calls);
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "load":
        state.game = { ...newGame(), epoch: game.epoch + 1 };
        state.over = false;
        return send({
          as: "game",
          call: "connect",
          body: { ...connect(state.game.epoch), mission_id: missionOf(state.game.epoch) },
        });
      case "tick":
        return send(tick(game, { groups: SQUADS }));
      case "grant":
        return send(grant(game.epoch, 5));
      case "end":
        state.over = true;
        state.last = { id: missionOf(game.epoch), at: newest(state.seen) };
        return send({
          as: "game",
          call: "disconnect",
          body: disconnect(game.epoch, "mission_ended"),
        });
      case "write": {
        const call = w.calls.find((open) => open.id === action.call);
        if (call === undefined) return;
        const written = debrief(`# Debrief of ${askedAbout(call)}`);
        w.services["llm"]?.reply(call.id, action.well ? written : refusal());
      }
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { game, last, over } = w.state;
    const shown = w.snapshots.stavka.debrief as Debrief | null;
    if (shown === null || last === null) return;
    const writing = heavy(w.calls).some((call) => sequence(call.id) > last.at);
    assert(
      writing
        ? shown.status === "writing"
        : ["ready", "failed"].includes(shown.status) && (shown.markdown ?? "").includes(last.id),
      "the-last-debrief-stays",
      `${last.id} ended last, the model is ${writing ? "" : "not "}writing, and the debrief is ${JSON.stringify(shown)}`,
    );
    const earlier = shown.earlier_mission_epoch;
    assert(
      over ? earlier === undefined : earlier !== undefined && missionOf(earlier) === last.id,
      "it-says-which-mission-it-is-of",
      `the session is in epoch ${game.epoch}, ${last.id} ended last, and the debrief says ${String(earlier)}`,
    );
  },
});
