// Pass 1. `mission_epoch` fences out a previous game process (`PRODUCT.md`
// section 5.1): whatever a game or a page that still lives in an earlier epoch
// sends is refused with `STALE_EPOCH` (`packages/commander-api/src/api.ts`,
// HTTP 409) and changes nothing the owner sees of the new game. A game of a
// later epoch that goes away before anything of it arrived closes nothing either.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail, disconnect, errorCode, fullTick } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";
import { end } from "./mission.ts";
import { grant } from "./provider.ts";

const LATE = ["connect", "tick", "leave", "game-over", "end", "grant"] as const;

type Act =
  | { readonly op: "full" }
  | { readonly op: "restart" }
  /** The owner grants on the epoch that runs, so there is something to lose. */
  | { readonly op: "grant" }
  /** The process or the page of the epoch before sends `what`. */
  | { readonly op: "late"; readonly what: (typeof LATE)[number] }
  /** The next process goes away; its connect never arrived. */
  | { readonly op: "unheard"; readonly what: "leave" | "game-over" };

interface State {
  game: Game;
  /** What the war room showed before this step. */
  before: unknown;
}

const late = (what: (typeof LATE)[number], epoch: number): Call => {
  switch (what) {
    case "connect":
      return { as: "game", call: "connect", body: connect(epoch) };
    case "tick":
      return {
        as: "game",
        call: "tick",
        body: fullTick({ epoch, tickId: 900, groups: SQUADS.slice(0, 1) }),
      };
    case "leave":
      return { as: "game", call: "disconnect", body: disconnect(epoch, "server_closed") };
    case "game-over":
      return { as: "game", call: "disconnect", body: disconnect(epoch, "mission_ended") };
    case "end":
      return end(epoch);
    case "grant":
      return grant(epoch, 5);
  }
};

const epochOf = (call: Call): unknown =>
  call.as === "game" || call.as === "operator" ? call.body?.["mission_epoch"] : undefined;

/** The rule commander and the general keep their default 45 s: nothing moves by itself. */
const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-old-game",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), before: null }),
  choices(w): Choice<Act>[] {
    const { game } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "full" })];
    const out: Choice<Act>[] = [
      choice<Act>({ op: "restart" }, 2),
      choice<Act>({ op: "grant" }),
      choice<Act>({ op: "unheard", what: "leave" }),
      choice<Act>({ op: "unheard", what: "game-over" }),
    ];
    if (game.epoch > 1) out.push(...LATE.map((what) => choice<Act>({ op: "late", what }, 2)));
    return out;
  },
  act(w, action) {
    const { game } = w.state;
    w.state.before = (w.snapshots.stavka.detail as Detail | null)?.summary;
    switch (action.op) {
      case "full":
        w.hosts.stavka.send(tick(game, { groups: SQUADS }));
        return;
      case "restart":
        w.hosts.stavka.send(restart(game));
        return;
      case "grant":
        w.hosts.stavka.send(grant(game.epoch, 5));
        return;
      case "late":
        w.hosts.stavka.send(late(action.what, game.epoch - 1));
        return;
      case "unheard":
        w.hosts.stavka.send(late(action.what, game.epoch + 1));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    const epoch = Number(epochOf(call));
    if (epoch === state.game.epoch) return;
    const shown: unknown = (w.snapshots.stavka.detail as Detail | null)?.summary;
    if (epoch > state.game.epoch) {
      expect(shown, "a-game-never-heard-of-closes-nothing").toEqual(state.before);
      return;
    }
    assert(
      answer.status === 409 && errorCode(answer) === "STALE_EPOCH",
      "earlier-epoch-refused",
      `a call of epoch ${epoch} was answered ${answer.status} ${String(errorCode(answer))} in epoch ${state.game.epoch}`,
    );
    expect(shown, "earlier-epoch-changes-nothing").toEqual(state.before);
  },
});
