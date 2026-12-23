// Pass 1. One budget for all missions of an evening (`PRODUCT.md` section 5.3,
// "AI is opt-in per mission"): a grant for later missions is never refilled by
// a new one, and what is left of it is there for the next. Every look of the
// general is a call here (`GENERAL_MAX_SILENCE_SECONDS`).
//
// - one-budget-for-the-evening: the requests shown used are the calls made
//   since the grant, over all its missions, and never more than its budget.
// - each-mission-its-own-calls: each mission it covered shows the calls made
//   in it, the debrief that ended it among them.
// - what-is-left-is-used: with budget left the general is asked in the next
//   mission; with none, the grant says that it was spent before it.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, grantShown, type OpenCall } from "./llm.ts";
import { end } from "./mission.ts";
import { type Arrived, arrive, debrief, decision, newest, tierOf } from "./provider.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "grant"; readonly budget: number }
  | { readonly op: "answer"; readonly call: string }
  | { readonly op: "end" }
  | { readonly op: "restart" }
  | { readonly op: "evict" };

interface State {
  game: Game;
  over: boolean;
  /** The calls that arrived in each epoch the grant covered, by their numbers. */
  calls: Record<string, Arrived>;
  budget: number | null;
  /** The newest call when the grant was given. */
  grantedAt: number;
  spentBefore: boolean;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

/** The calls of every epoch, those open now counted to the one that runs. */
const callsNow = (w: {
  readonly state: { readonly game: { readonly epoch: number }; readonly calls: State["calls"] };
  readonly calls: ReadonlyArray<OpenCall>;
}): Record<string, Arrived> => {
  const all = Object.fromEntries(
    Object.entries(w.state.calls).map(([epoch, seen]) => [epoch, { ...seen }]),
  );
  const known = new Set(Object.values(all).flatMap((seen) => Object.keys(seen)));
  const open: Arrived = {};
  arrive(open, w.calls);
  const here = (all[String(w.state.game.epoch)] ??= {});
  for (const [number, tier] of Object.entries(open)) if (!known.has(number)) here[number] = tier;
  return all;
};

const madeAfter = (seen: Readonly<Arrived> | undefined, since: number): number =>
  Object.keys(seen ?? {}).filter((number) => Number(number) > since).length;

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-evening-budget",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    over: false,
    calls: {},
    budget: null,
    grantedAt: 0,
    spentBefore: false,
  }),
  choices(w): Choice<Act>[] {
    const { game, budget, over } = w.state;
    if (game.next === 0) return [choice<Act>({ op: "tick" })];
    return [
      choice<Act>({ op: "tick" }),
      choice<Act>({ op: "grant", budget: 2 }, budget === null ? 4 : 1),
      choice<Act>({ op: "grant", budget: 4 }, budget === null ? 4 : 1),
      ...(over ? [] : [choice<Act>({ op: "end" })]),
      choice<Act>({ op: "restart" }, over ? 4 : 2),
      // A call in flight when the object goes is given up only after its deadline.
      ...(w.calls.length === 0 ? [choice<Act>({ op: "evict" }, 2)] : []),
      ...w.calls.map((call) => choice<Act>({ op: "answer", call: call.id }, 5)),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    state.calls = callsNow(w);
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "tick":
        return send(tick(game, {}));
      case "grant":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: game.epoch,
            request_budget: action.budget,
            expires_in_ms: 600_000,
            later_missions: true,
          },
        });
      case "end":
        return send(end(game.epoch));
      case "restart":
        return send(restart(game));
      case "evict":
        return send({ as: "evict" });
      case "answer": {
        const open = w.calls.find((call) => call.id === action.call);
        if (open === undefined) return;
        w.services["llm"]?.reply(open.id, tierOf(open) === "heavy" ? debrief() : decision([]));
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    if (answer.status !== 200) return;
    if (call.as === "operator") {
      if (call.path.endsWith("/end")) state.over = true;
      else {
        state.budget = (call.body as { request_budget: number }).request_budget;
        // `calls` still holds what had arrived before this step.
        state.grantedAt = Math.max(0, ...Object.values(state.calls).map(newest));
        state.spentBefore = false;
      }
    }
    if (call.as === "game" && call.call === "connect") {
      state.over = false;
      const used = Object.values(state.calls).reduce(
        (sum, seen) => sum + madeAfter(seen, state.grantedAt),
        0,
      );
      if (state.budget !== null && used >= state.budget) state.spentBefore = true;
    }
  },
  check(w) {
    const { budget, game, grantedAt, over, spentBefore } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || budget === null) return;
    const shown = grantShown(detail);
    const calls = callsNow(w);
    const made = Object.values(calls).reduce((sum, seen) => sum + madeAfter(seen, grantedAt), 0);
    assert(
      shown?.requests_used === made && made <= budget && shown.request_budget === budget,
      "one-budget-for-the-evening",
      `${shown?.requests_used} of ${shown?.request_budget} request(s) are shown used; ${made} call(s) were made under a grant of ${budget}`,
    );
    for (const mission of shown?.missions ?? []) {
      const own = madeAfter(calls[String(mission.mission_epoch)], grantedAt);
      assert(
        mission.requests_used === own,
        "each-mission-its-own-calls",
        `epoch ${mission.mission_epoch} shows ${mission.requests_used} request(s) and made ${own} call(s)`,
      );
    }
    assert(
      (shown?.ended === "spent") === spentBefore,
      "what-is-left-is-used",
      `the budget was ${spentBefore ? "" : "not "}spent before epoch ${game.epoch}, and the grant says ${shown?.ended}`,
    );
    if (made >= budget || over || game.acked === null) return;
    assert(
      w.calls.some((call) => tierOf(call) === "general"),
      "what-is-left-is-used",
      `${made} of ${budget} request(s) used in epoch ${game.epoch}, and the general is not asked`,
    );
  },
});
