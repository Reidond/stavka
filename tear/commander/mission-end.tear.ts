// Pass 1. The end of a mission (`PRODUCT.md` section 5.4, "The debrief"): the
// owner ends it from the war room or the game says `mission_ended` on
// disconnect; a debrief is stored, and "the owner's end also stops the
// Commander deciding for the rest of that epoch".
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, squads, tick } from "./game.ts";
import { end, isEnd, lastDecision } from "./mission.ts";

type Act =
  /** A full snapshot; `set` picks who is alive, so the rule commander has something to decide. */
  | { readonly op: "full"; readonly set: number }
  | { readonly op: "delta" }
  /** The owner's "End mission". */
  | { readonly op: "end" }
  /** The game's own end: `disconnect` with reason `mission_ended`. */
  | { readonly op: "game-end" };

const SETS = [squads("g-alpha", "g-bravo"), squads("g-charlie", "g-delta"), squads("g-echo")];

interface State {
  game: Game;
  /** The last decision the war room showed once the owner's end had settled, and its step. */
  ended: { lastDecision: number; step: number } | null;
  /** Whether some end (the owner's or the game's) was acknowledged and shown. */
  debriefDue: boolean;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-mission-end",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), ended: null, debriefDue: false }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      ...SETS.map((_, set) => choice<Act>({ op: "full", set }, 2)),
      choice<Act>({ op: "end" }, 2),
      choice<Act>({ op: "game-end" }),
    ];
    if (w.state.game.acked !== null) out.push(choice<Act>({ op: "delta" }, 2));
    return out;
  },
  act(w, action) {
    const { game } = w.state;
    switch (action.op) {
      case "full":
        w.hosts.stavka.send(tick(game, { groups: SETS[action.set] ?? [] }));
        return;
      case "delta":
        w.hosts.stavka.send(tick(game, {}));
        return;
      case "end":
        w.hosts.stavka.send(end(game.epoch));
        return;
      case "game-end":
        w.hosts.stavka.send({
          as: "game",
          call: "disconnect",
          body: disconnect(game.epoch, "mission_ended"),
        });
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (acknowledged(state.game, call, answer) !== null || answer.status !== 200) return;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const ends = isEnd(call) || (call.as === "game" && call.call === "disconnect");
    // An end for a session the Commander has never seen stores nothing.
    if (ends && detail?.summary.mission_ended === true) state.debriefDue = true;
    // The war room as it is after this round went quiet: whatever was being
    // decided while the click was on the wire is in it.
    if (isEnd(call) && detail !== null && state.ended === null) {
      state.ended = { lastDecision: lastDecision(detail, state.game.epoch), step: w.step };
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const { notes } = detail as Detail & { readonly notes: ReadonlyArray<{ text: string }> };
    const ends = notes.filter(({ text }) => text.startsWith("mission ended by ")).length;
    assert(ends <= 1, "the-log-tells-of-one-end", `the log says ${ends} times that it ended`);
    const ended = state.ended;
    if (ended !== null && w.step > ended.step) {
      const last = lastDecision(detail, state.game.epoch);
      assert(
        last <= ended.lastDecision,
        "no-decision-after-owner-end",
        `decision d1-${last} was made after the owner ended the mission at d1-${ended.lastDecision}`,
      );
    }
    if (state.debriefDue) {
      const debrief = w.snapshots.stavka.debrief as { markdown?: unknown } | null;
      assert(
        typeof debrief?.markdown === "string" && debrief.markdown.length > 0,
        "debrief-after-end",
        "no debrief is stored after the mission ended",
      );
    }
  },
});
