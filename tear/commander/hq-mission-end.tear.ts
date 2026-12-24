// Pass 1. The end of a native-seat mission (`packages/protocol/README.md`,
// "The native commander seat"; `PRODUCT.md` section 5.4): once the owner has
// ended the mission, or the game said so on disconnect, nothing more is
// decided in its epoch. No tick reply may still say `llm` (the addon keeps the
// commander seat for Stavka while it does) or carry a selection, and the
// owner's view says `rule`, also after a later grant; a request for `llm` is
// refused.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  deltaTick,
  type Detail,
  disconnect,
  errorCode,
  fullTick,
  tickReply,
} from "../support/wire.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { end } from "./mission.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "end" }
  | { readonly op: "game-end" }
  | { readonly op: "mode-llm" };

interface State {
  connected: boolean;
  next: number;
  acked: number | null;
  /** A grant the Commander accepted. */
  granted: boolean;
  /** The mission ended (by the owner or the game) after a grant was accepted. */
  endedGranted: boolean;
  /** The game said the mission ended: it sends no more ticks. */
  gameEnded: boolean;
}

const EPOCH = 1;

const HQ = {
  revision: 0,
  seat: "vacant",
  options: [
    { option_id: "seize:1", kind: "seize", target_id: "base-AirportNorth", label: "Airport Base" },
  ],
};

/** The seat goes back to the game on an ended mission (issue #82). */
const released = (holds: boolean, what: string): void => {
  assert(holds, "ended-mission-releases-the-seat", what);
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-mission-end",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    connected: false,
    next: 0,
    acked: null,
    granted: false,
    endedGranted: false,
    gameEnded: false,
  }),
  choices: (): Choice<Act>[] => [
    choice<Act>({ op: "tick" }, 4),
    choice<Act>({ op: "grant" }, 3),
    choice<Act>({ op: "end" }, 2),
    choice<Act>({ op: "game-end" }, 1),
    choice<Act>({ op: "mode-llm" }, 1),
  ],
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (!state.connected) {
      state.connected = true;
      send({ as: "game", call: "connect", body: { ...connect(EPOCH), hq_mode: true } });
      return;
    }
    switch (action.op) {
      case "grant":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          // An ended mission alone is granted nothing (`grant-evening`).
          body: {
            mission_epoch: EPOCH,
            request_budget: 4,
            expires_in_ms: 600_000,
            later_missions: true,
          },
        });
      case "end":
        return send(end(EPOCH));
      case "mode-llm":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/mode",
          body: { mode: "llm" },
        });
      case "game-end":
        if (state.gameEnded) return;
        return send({ as: "game", call: "disconnect", body: disconnect(EPOCH, "mission_ended") });
      case "tick": {
        if (state.gameEnded) return;
        const tickId = state.next;
        state.next += 1;
        const body =
          state.acked === null
            ? (() => {
                const full = fullTick({ epoch: EPOCH, tickId, groups: [] });
                return { ...full, snapshot: { ...full.snapshot, hq: HQ } };
              })()
            : (() => {
                const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked });
                return { ...delta, changes: { ...delta.changes, hq: HQ } };
              })();
        return send({ as: "game", call: "tick", body });
      }
    }
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    if (call.as === "operator") {
      if (call.path.endsWith("/grant")) {
        assert(got.status === 200, "grant-accepted", `a grant was answered ${got.status}`);
        state.granted = true;
      } else if (call.path.endsWith("/end")) {
        assert(got.status === 200, "end-accepted", `the owner's end was answered ${got.status}`);
        if (state.granted) state.endedGranted = true;
      } else {
        // A switch to llm needs a grant (409).
        released(
          !state.endedGranted || got.status === 400,
          `llm mode after the end was answered ${got.status}`,
        );
        assert(
          got.status === 200 || errorCode(got) !== null,
          "mode-answered",
          `a mode request was answered ${got.status} without an error code`,
        );
      }
    } else if (call.as !== "game") {
      return;
    } else if (call.call === "disconnect") {
      assert(got.status === 200, "game-end-accepted", `the game's end was answered ${got.status}`);
      state.gameEnded = true;
      if (state.granted) state.endedGranted = true;
    } else if (call.call === "tick") {
      assert(got.status === 200, "hq-tick-accepted", `an hq tick was answered ${got.status}`);
      const tick = tickReply(got);
      assert(
        tick !== null &&
          Array.isArray(tick.commands) &&
          typeof tick.commander_status?.mode === "string",
        "tick-reply-shape",
        `an hq tick reply was ${JSON.stringify(got.body)}`,
      );
      if (tick === null) return;
      state.acked = Math.max(state.acked ?? -1, call.body["tick_id"] as number);
      if (state.endedGranted) {
        assert(
          tick.commands.length === 0,
          "ended-mission-selects-nothing",
          `a tick after the end carried ${JSON.stringify(tick.commands)}`,
        );
        released(tick.commander_status.mode !== "llm", "a tick after the end was answered in llm");
      }
    }
    if (!state.endedGranted) return;
    const detail = w.snapshots.stavka.detail as Detail | null;
    assert(detail !== null, "owner-sees-the-session", "the owner's view of the session is gone");
    if (detail === null) return;
    released(detail.summary.mode !== "llm", "the owner's view says llm after the end");
  },
});
