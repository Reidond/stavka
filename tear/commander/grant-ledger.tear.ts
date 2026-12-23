// Pass 1. What a grant buys (`PRODUCT.md` section 5.3, "AI is opt-in per
// mission": "The budget counts model calls that reached a provider"): the
// requests the owner sees used are the calls that were made, the general's,
// the sergeants' and the debrief's; and a general with budget left is asked,
// in every epoch and whatever its last call came to. Every look is a call here
// (`GENERAL_MAX_SILENCE_SECONDS`). Every grant here is for one mission only;
// `evening-budget` has the ones for later missions too.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, sequence } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame, restart, SQUADS } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, grantShown } from "./llm.ts";
import { end } from "./mission.ts";
import {
  after,
  arrive,
  type Arrived,
  arrived,
  debrief,
  decision,
  grant,
  isGrantCall,
  newest,
  outage,
  prose,
  tierOf,
} from "./provider.ts";

type Act =
  | { readonly op: "tick"; readonly contact: boolean }
  | { readonly op: "grant"; readonly budget: number }
  /** `prose` is asked for once more; with the provider down the call has failed. */
  | { readonly op: "answer"; readonly call: string; readonly how: "well" | "prose" | "down" }
  /** The game restarts, or the owner ends the mission. */
  | { readonly op: "restart" }
  | { readonly op: "end" };

interface State {
  game: Game;
  seen: Arrived;
  /** The newest call when the grant shown was given, and when the epoch began. */
  grantedAt: number;
  epochAt: number;
  /** A grant was given in the epoch that runs. */
  granted: boolean;
}

const stack = stavkaHost({ ...GENERAL_ALWAYS_CALLS, GENERAL_UNDER_FIRE_SECONDS: "0" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-ledger",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), seen: {}, grantedAt: 0, epochAt: 0, granted: false }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick", contact: false })];
    const out: Choice<Act>[] = [
      choice<Act>({ op: "tick", contact: false }),
      choice<Act>({ op: "tick", contact: true }),
      choice<Act>({ op: "grant", budget: 2 }),
      choice<Act>({ op: "grant", budget: 4 }, 2),
      choice<Act>({ op: "restart" }),
      choice<Act>({ op: "end" }),
    ];
    for (const call of w.calls) {
      if (tierOf(call) === "sergeant") continue;
      out.push(choice<Act>({ op: "answer", call: call.id, how: "well" }, 4));
      out.push(choice<Act>({ op: "answer", call: call.id, how: "prose" }));
      out.push(choice<Act>({ op: "answer", call: call.id, how: "down" }, 3));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    arrive(state.seen, w.calls);
    switch (action.op) {
      case "tick": {
        const contacts = action.contact ? [contact("e-1", "g-alpha", [1160, 1, 3500])] : [];
        w.hosts.stavka.send(full(game, { groups: SQUADS, contacts }));
        return;
      }
      case "grant":
        w.hosts.stavka.send(grant(game.epoch, action.budget));
        return;
      case "restart":
        w.hosts.stavka.send(restart(game));
        return;
      case "end":
        w.hosts.stavka.send(end(game.epoch));
        return;
      case "answer": {
        const open = w.calls.find((call) => call.id === action.call);
        if (open === undefined) return;
        const well = () => (tierOf(open) === "heavy" ? debrief() : decision([]));
        w.services["llm"]?.reply(open.id, { well, prose, down: outage }[action.how]());
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    // The general is asked after the epoch's first tick, never on the connect.
    if (call.as === "game" && call.call === "connect") {
      state.epochAt = newest(arrived(w));
      state.granted = false;
    }
    if (isGrantCall(call) && answer.status === 200) {
      // `seen` still holds what had arrived before this step.
      state.grantedAt = newest(state.seen);
      state.granted = true;
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const shown = grantShown(detail);
    if (detail === null) return;
    if (shown === null) {
      const unpaid = after(arrived(w), state.epochAt).filter((tier) => tier === "general");
      assert(
        unpaid.length === 0,
        "no-general-before-the-epochs-grant",
        `${unpaid.length} call(s) of the general in epoch ${state.game.epoch}, which nobody granted`,
      );
      return;
    }
    assert(
      state.granted && shown.mission_epoch === state.game.epoch,
      "a-grant-ends-with-its-game",
      `epoch ${state.game.epoch} was ${state.granted ? "" : "not "}granted, and shows a grant of epoch ${shown.mission_epoch}`,
    );
    const seen = arrived(w);
    const calls = after(seen, state.grantedAt);
    const made = calls.filter((tier) => tier !== "repair");
    // A sergeant's call is given up after 2 s, so on a slow machine it can come and go
    // within one step: a number nobody saw open may be one of those.
    const unseen = newest(seen) - state.grantedAt - calls.length;
    assert(
      shown.requests_used >= made.length &&
        shown.requests_used <= made.length + unseen &&
        shown.requests_used <= shown.request_budget,
      "requests-used-are-the-calls-made",
      `${shown.requests_used} of ${shown.request_budget} request(s) are shown used; the grant's calls were ${made.join(", ") || "none"}, and ${unseen} nobody saw open`,
    );
    const { mode, connected, mission_ended: ended } = detail.summary;
    if (mode !== "llm" || !connected || ended || state.game.acked === null) return;
    if (shown.requests_used >= shown.request_budget) return;
    // The general waits for a round of sergeants, two seconds at most.
    if (w.calls.some((call) => tierOf(call) === "sergeant")) return;
    const asked = w.calls.some(
      (call) => ["general", "repair"].includes(tierOf(call)) && sequence(call.id) > state.epochAt,
    );
    assert(
      asked,
      "a-granted-general-is-asked",
      `${shown.requests_used} of ${shown.request_budget} request(s) used and no decision of the general is being made`,
    );
  },
});
