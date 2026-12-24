// Pass 1. What the general chooses for the native seat
// (`packages/protocol/README.md`, "The native commander seat"): it is asked
// for one choice at a time, never while the game still owes the answer to the
// last one; it is shown "its recent decisions of the same epoch", none of an
// earlier game; and "a revoke, a replacement grant or a mode switch voids a
// decision in flight", also when the owner switches the general on again
// before the answer comes.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, type Receipt, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { grant, seatDecision } from "./provider.ts";
import { seatCalls, seatConnect, seatTick, SEIZE_AIRPORT, SEIZE_FARM } from "./seat.ts";

type Act =
  | { readonly op: "connect" }
  /** The game reports the seat, and what became of the choices it was sent. */
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "owner"; readonly does: "rule" | "llm" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  connected: boolean;
  /** Choices the game was sent and has not answered. */
  sent: string[];
  /** The newest call when the epoch began, and when the owner last switched the general off. */
  epochAt: number;
  offAt: number;
  newest: number;
  /** The answer given in this step is void: the choices shown before it. */
  before: ReadonlyArray<string> | null;
}

const HQ = { revision: 1, seat: "vacant", options: [SEIZE_AIRPORT, SEIZE_FARM] } as const;

const seize = (epoch: number) =>
  seatDecision(`Take the airport in game ${epoch}.`, SEIZE_AIRPORT.option_id);

/** The choices of this epoch, by whether they still wait for the game or its answer. */
const choicesShown = (detail: Detail) => ({
  open: detail.receipts.filter((row) => !["completed", "failed", "rejected"].includes(row.status)),
  taken: detail.receipts.filter((row) => row.status !== "rejected").map((row) => row.command_id),
});

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-choice",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: { ...newGame(), epoch: 0 },
    connected: false,
    sent: [],
    epochAt: 0,
    offAt: 0,
    newest: 0,
    before: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.connected) return [choice<Act>({ op: "connect" })];
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const { mode, grant: shown } = (w.snapshots.stavka.detail as Detail).summary;
    const asked = seatCalls(w.calls).map(({ call }) =>
      choice<Act>({ op: "answer", call: call.id }, mode === "llm" ? 5 : 1),
    );
    if (shown === null) return [...asked, choice<Act>({ op: "grant" }, 12)];
    if (mode !== "llm") return [...asked, choice<Act>({ op: "owner", does: "llm" }, 6)];
    return [
      ...asked,
      choice<Act>({ op: "tick" }, asked.length > 0 ? 1 : 6),
      choice<Act>({ op: "owner", does: "rule" }, asked.length > 0 ? 3 : 1),
      choice<Act>({ op: "connect" }, state.newest > state.epochAt ? 2 : 1),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    state.newest = Math.max(state.newest, ...w.calls.map((call) => sequence(call.id)));
    state.before = null;
    switch (action.op) {
      case "connect":
        Object.assign(game, { epoch: game.epoch + 1, next: 0, acked: null });
        state.connected = true;
        state.sent = [];
        state.epochAt = state.newest;
        return send(seatConnect(game.epoch));
      case "tick": {
        const receipts = state.sent.map((id): Receipt => ({
          command_id: id,
          status: "completed",
          reason: `USSR_SeizeCampaignMilitaryBase_${id}`,
        }));
        state.sent = [];
        return send(seatTick(game, HQ, { receipts }));
      }
      case "grant":
        return send(grant(game.epoch, 20));
      case "owner":
        if (action.does === "rule") state.offAt = state.newest;
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/mode",
          body: { mode: action.does },
        });
      case "answer": {
        const number = sequence(action.call);
        if (number <= Math.max(state.offAt, state.epochAt)) {
          state.before = choicesShown(w.snapshots.stavka.detail as Detail).taken;
        }
        w.services["llm"]?.reply(action.call, seize(game.epoch));
      }
    }
  },
  reply(w, sent, reply) {
    const got = reply as { status: number; body: unknown };
    assert(got.status === 200, "accepted", `answered ${JSON.stringify(got)}`);
    const answered = acknowledged(w.state.game, sent.action as Call, got);
    w.state.sent.push(...(answered?.commands ?? []).map((command) => command.command_id));
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null) return;
    const { open, taken } = choicesShown(detail);
    for (const { call, shown } of seatCalls(w.calls)) {
      // One from before the owner switched the general off is void, and the next does not wait for it.
      if (sequence(call.id) <= Math.max(state.offAt, state.epochAt)) continue;
      assert(
        open.length === 0,
        "one-choice-at-a-time",
        `the general is asked for a choice while ${open.map((row) => `${row.command_id} is ${row.status}`).join(", ")}`,
      );
      for (const { intent } of shown.recent_decisions) {
        assert(
          intent === "" || intent.endsWith(`game ${state.game.epoch}.`),
          "shown-only-this-game",
          `in game ${state.game.epoch} the general is shown its decision "${intent}"`,
        );
      }
    }
    const { before } = state;
    if (before === null) return;
    const late = taken.filter((id) => !before.includes(id));
    assert(
      late.length === 0,
      "a-void-answer-chooses-nothing",
      `${late.join(", ")} came from an answer asked for before the owner switched the general off`,
    );
  },
});
