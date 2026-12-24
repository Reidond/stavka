// Pass 1. The list of sessions is where the owner looks first, and it says the
// same as the session's own page: which game it is, who decides, whether the
// game is there and has ticked, how many groups it has, whether the mission is
// over and which grant stands. The list is a copy that every change must reach.
// A game that has sent nothing for a minute counts as gone in both. A session
// leaves the list 60 days after its last change, and one that never ticked
// after a day, but neither while its grant lasts: "Stop all AI" asks the
// sessions of the list (`packages/commander-api/README.md`). A grant that is
// over keeps none. The model moves the clock.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect, fullTick } from "../support/wire.ts";
import { VICTORY } from "./field.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { end } from "./mission.ts";
import { grant } from "./provider.ts";

/** Three hours, two days and 61 days. */
const HOURS = [3, 48, 1_464] as const;
type Hours = (typeof HOURS)[number];
const DAY = 24;
/** A grant that outlasts the time a session stays listed, by two days. */
const LONG = { hours: 62 * DAY, budget: 21 } as const;

type Act =
  | { readonly op: "tick" }
  /** The game says on a tick that it is won. */
  | { readonly op: "won" }
  | { readonly op: "restart" }
  /** The game process stops, and says so or not. */
  | { readonly op: "leave" }
  | { readonly op: "vanish" }
  /** Nobody plays or looks for so long. */
  | { readonly op: "later"; readonly hours: Hours }
  | { readonly op: "owner"; readonly does: "grant" | "long" | "revoke" | "rule" | "end" }
  | { readonly op: "look" };

interface State {
  game: Game;
  /** Something changed since the owner last looked at the list. */
  changed: boolean;
  /** The game was heard within the last minute, and has not left. */
  heard: boolean;
  /** The hours since anything of the session changed. */
  hours: number;
  /** The hours a long grant still lasts; none or fewer once it is over. */
  lasts: number;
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
  state: () => ({ game: newGame(), changed: false, heard: false, hours: 0, lasts: 0 }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.epoch === 1 && state.game.next === 0) {
      return [choice<Act>({ op: "tick" }), choice<Act>({ op: "restart" })];
    }
    if (state.changed) return [choice<Act>({ op: "look" })];
    const { grant: shown, mission_ended: over } = (w.snapshots.stavka.detail as Detail).summary;
    // With a grant the Commander itself looks again when that is over.
    const long = shown?.request_budget === LONG.budget && w.calls.length === 0;
    const rest = HOURS.filter(() => shown === null || long).map((hours) =>
      // A game that never ticked has a day, not a minute; with a long grant, more.
      choice<Act>(
        { op: "later", hours },
        state.game.next > 0 ? 1 : long ? (hours > DAY ? 24 : 1) : hours < DAY ? 6 : 1,
      ),
    );
    if (over) return [choice<Act>({ op: "restart" }, 3), choice<Act>({ op: "leave" }), ...rest];
    return [
      // A game that has just connected ticks at once, and one that was gone comes back.
      choice<Act>({ op: "tick" }, state.game.next === 0 ? 4 : state.heard ? 1 : 12),
      choice<Act>({ op: "restart" }),
      ...rest,
      ...(state.heard
        ? [
            choice<Act>({ op: "leave" }, 2),
            choice<Act>({ op: "vanish" }, 2),
            ...(state.game.next === 0 ? [] : [choice<Act>({ op: "won" }, 5)]),
          ]
        : []),
      choice<Act>({ op: "owner", does: "end" }),
      choice<Act>({ op: "owner", does: "grant" }, 3),
      choice<Act>({ op: "owner", does: "long" }, state.game.next === 0 && !long ? 12 : 1),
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
    // Time that passes changes nothing of the session.
    if (state.changed && action.op !== "vanish" && action.op !== "later") state.hours = 0;
    if (["tick", "won", "restart"].includes(action.op)) state.heard = true;
    if (action.op === "leave" || action.op === "vanish") state.heard = false;
    if (action.op === "look") return send({ as: "operator", method: "GET", path: "/sessions" });
    if (action.op === "tick") return send(tick(game, {}));
    if (action.op === "won") {
      const body = fullTick({ epoch: game.epoch, tickId: game.next, groups: [] });
      game.next += 1;
      const mission = { ...body.snapshot.mission, outcome: VICTORY };
      const snapshot = { ...body.snapshot, mission };
      return send({ as: "game", call: "tick", body: { ...body, snapshot } });
    }
    if (action.op === "restart") return send(restart(game));
    if (action.op === "vanish") return send({ as: "clock", seconds: 65 });
    if (action.op === "later") {
      state.heard = false;
      state.hours += action.hours;
      state.lasts -= action.hours;
      return send({ as: "clock", seconds: action.hours * 3_600 });
    }
    if (action.op === "leave") {
      return send({ as: "game", call: "disconnect", body: disconnect(game.epoch, "shutdown") });
    }
    if (action.does === "end") return send(end(game.epoch));
    if (action.does === "grant") return send(grant(game.epoch, 20));
    if (action.does === "long") {
      state.lasts = LONG.hours;
      return send(grant(game.epoch, LONG.budget, LONG.hours * 3_600_000));
    }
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
    const kept =
      w.state.hours < (own.last_tick_id === null ? DAY : 60 * DAY) ||
      (own.grant?.request_budget === LONG.budget && w.state.lasts > 0);
    expect(sessions.length, "a-session-stays-listed-for-its-time").toEqual(kept ? 1 : 0);
    if (kept)
      expect(sessions.map(said), "the-list-says-what-the-session-says").toEqual([said(own)]);
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    expect(detail.summary.connected, "a-silent-game-is-gone").toEqual(w.state.heard);
  },
});
