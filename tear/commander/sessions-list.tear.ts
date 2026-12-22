// Pass 1. The list of sessions is where the owner looks first, and it says the
// same as the session's own page: which game it is, who decides, whether the
// game is there, whether the mission is over and which grant stands. The list
// is a copy that every change must reach.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { end } from "./mission.ts";
import { grant } from "./provider.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "restart" }
  /** The game process stops. */
  | { readonly op: "leave" }
  | { readonly op: "owner"; readonly does: "grant" | "revoke" | "rule" | "end" }
  | { readonly op: "look" };

interface State {
  game: Game;
  /** Something changed since the owner last looked at the list. */
  changed: boolean;
}

type Summary = Detail["summary"] & { readonly session_id: string };

const said = (summary: Summary | undefined) =>
  summary === undefined
    ? null
    : {
        game: summary.mission_epoch,
        decides: summary.mode,
        connected: summary.connected,
        over: summary.mission_ended,
        budget: summary.grant?.request_budget ?? null,
      };

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sessions-list",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), changed: false }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.epoch === 1 && state.game.next === 0) return [choice<Act>({ op: "tick" })];
    if (state.changed) return [choice<Act>({ op: "look" })];
    const { grant: shown, mission_ended: over } = (w.snapshots.stavka.detail as Detail).summary;
    if (over) return [choice<Act>({ op: "restart" }, 3), choice<Act>({ op: "leave" })];
    return [
      choice<Act>({ op: "tick" }),
      choice<Act>({ op: "restart" }),
      choice<Act>({ op: "leave" }),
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
    if (action.op === "look") return send({ as: "operator", method: "GET", path: "/sessions" });
    if (action.op === "tick") return send(tick(game, {}));
    if (action.op === "restart") return send(restart(game));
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
    assert(got.status === 200, "accepted", `answered ${JSON.stringify(got)}`);
    acknowledged(w.state.game, call, got);
    if (call.as !== "operator" || call.path !== "/sessions") return;
    const own = (w.snapshots.stavka.detail as { summary: Summary }).summary;
    const row = (got.body as { sessions: ReadonlyArray<Summary> }).sessions.find(
      (one) => one.session_id === own.session_id,
    );
    expect(said(row), "the-list-says-what-the-session-says").toEqual(said(own));
  },
});
