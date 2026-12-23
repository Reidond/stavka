// Pass 1. The list of sessions is where the owner looks first, and it says the
// same as the session's own page: which game it is, who decides, whether the
// game is there and has ticked, how many groups it has, whether the mission is
// over and which grant stands. The list is a copy that every change must reach.
// A game that has sent nothing for a minute counts as gone in both; the model
// moves the clock past it.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { end } from "./mission.ts";
import { grant } from "./provider.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "restart" }
  /** The game process stops, and says so or not. */
  | { readonly op: "leave" }
  | { readonly op: "vanish" }
  | { readonly op: "owner"; readonly does: "grant" | "revoke" | "rule" | "end" }
  | { readonly op: "look" };

interface State {
  game: Game;
  /** Something changed since the owner last looked at the list. */
  changed: boolean;
  /** The game was heard within the last minute, and has not left. */
  heard: boolean;
}

type Summary = Detail["summary"];

const said = (summary: Summary) => ({
  game: summary.mission_epoch,
  decides: summary.mode,
  connected: summary.connected,
  ticked: summary.last_tick_id !== null,
  groups: summary.group_count,
  over: summary.mission_ended,
  budget: summary.grant?.request_budget ?? null,
});

const stack = stavkaHost({}, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sessions-list",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), changed: false, heard: false }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.epoch === 1 && state.game.next === 0) {
      return [choice<Act>({ op: "tick" }), choice<Act>({ op: "restart" })];
    }
    if (state.changed) return [choice<Act>({ op: "look" })];
    const { grant: shown, mission_ended: over } = (w.snapshots.stavka.detail as Detail).summary;
    if (over) return [choice<Act>({ op: "restart" }, 3), choice<Act>({ op: "leave" })];
    return [
      // A game that has just connected ticks at once.
      choice<Act>({ op: "tick" }, state.game.next === 0 ? 8 : 1),
      choice<Act>({ op: "restart" }),
      choice<Act>({ op: "leave" }),
      ...(state.heard ? [choice<Act>({ op: "vanish" }, 2)] : []),
      choice<Act>({ op: "owner", does: "end" }),
      choice<Act>({ op: "owner", does: "grant" }, 3),
      ...(shown === null
        ? []
        : (["revoke", "rule"] as const).map((does) => choice<Act>({ op: "owner", does }, 2))),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    state.changed = action.op !== "look";
    if (action.op === "tick" || action.op === "restart") state.heard = true;
    if (action.op === "leave" || action.op === "vanish") state.heard = false;
    if (action.op === "look") return send({ as: "operator", method: "GET", path: "/sessions" });
    if (action.op === "tick") return send(tick(game, {}));
    if (action.op === "restart") return send(restart(game));
    if (action.op === "vanish") return send({ as: "clock", seconds: 65 });
    if (action.op === "leave") {
      return send({ as: "game", call: "disconnect", body: disconnect(game.epoch, "shutdown") });
    }
    if (action.does === "end") return send(end(game.epoch));
    if (action.does === "grant") return send(grant(game.epoch, 20));
    send(
      action.does === "revoke"
        ? { as: "operator", method: "DELETE", path: "{session}/grant" }
        : { as: "operator", method: "PUT", path: "{session}/mode", body: { mode: "rule" } },
    );
  },
  reply(w, sent, reply) {
    const got = reply as { status: number; body: unknown };
    const call = sent.action as Call;
    if (call.as === "clock") return;
    assert(got.status === 200, "accepted", `answered ${JSON.stringify(got)}`);
    acknowledged(w.state.game, call, got);
    if (call.as !== "operator" || call.path !== "/sessions") return;
    const own = (w.snapshots.stavka.detail as { summary: Summary }).summary;
    const { sessions } = got.body as { sessions: ReadonlyArray<Summary> };
    expect(sessions.map(said), "the-list-says-what-the-session-says").toEqual([said(own)]);
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    expect(detail.summary.connected, "a-silent-game-is-gone").toEqual(w.state.heard);
  },
});
