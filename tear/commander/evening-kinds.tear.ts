// Pass 1. What a grant for later missions allows (`PRODUCT.md` section 5.3, "AI
// is opt-in per mission"): it goes on to a mission that needs no more than the
// owner acknowledged. Squads that act on the seat's tasks, and building with
// the game's supplies, are each acknowledged apart, and the squad path is not
// the native seat. `grant-evening` has the grant's time and the owner's clicks.
//
// - a-mission-it-allows-is-covered: the first reply of that mission says `llm`.
// - no-more-than-was-acknowledged: in any other mission no reply says `llm`,
//   the owner cannot switch to it without a new grant, and the grant is over
//   for good, also in a later mission of the kind it was given for.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { SEIZE_AIRPORT, seatTick } from "./seat.ts";

/** What the game connects with: squads, or the native seat and what acts on its tasks. */
const KINDS = ["field", "seat", "seat, squads", "seat, squads, building"] as const;
type Kind = (typeof KINDS)[number];

/** The keys of the connect, which the grant repeats to acknowledge them. */
const acts = (kind: Kind) => ({
  ...(kind.includes("squads") ? { hq_squads: true } : {}),
  ...(kind.includes("building") ? { hq_construction: true } : {}),
});

const allows = (granted: Kind, next: Kind): boolean =>
  granted === "field" || next === "field"
    ? granted === next
    : KINDS.indexOf(next) <= KINDS.indexOf(granted);

type Act =
  | { readonly op: "start"; readonly kind: Kind }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "llm" };

interface State {
  game: Game;
  kind: Kind;
  /** The kind of mission the grant was given in; `null` before. */
  granted: Kind | null;
  over: boolean;
}

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-evening-kinds",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: { ...newGame(), epoch: 0 },
    kind: "field",
    granted: null,
    over: false,
  }),
  choices(w): Choice<Act>[] {
    const { game, kind, granted, over } = w.state;
    const start = (next: Kind, weight: number) => choice<Act>({ op: "start", kind: next }, weight);
    // The two kinds that can turn into one in which more acts.
    const grows = (first: Kind) => first === "seat" || first === "seat, squads";
    if (game.epoch === 0) return KINDS.map((first) => start(first, grows(first) ? 4 : 1));
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (granted === null) return [choice<Act>({ op: "grant" })];
    // The step to a mission in which one thing more acts, and the way back.
    const near = over ? granted : KINDS[KINDS.indexOf(kind) + 1];
    return [
      ...KINDS.map((next) => start(next, next === near ? 6 : 1)),
      ...(over ? [choice<Act>({ op: "llm" }, 3)] : []),
    ];
  },
  act(w, action) {
    const { game, kind } = w.state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "start": {
        const call = restart(game);
        if (call.as !== "game") return;
        w.state.kind = action.kind;
        const seat = action.kind === "field" ? {} : { hq_mode: true, ...acts(action.kind) };
        return send({ ...call, body: { ...call.body, ...seat } });
      }
      case "tick":
        return send(
          kind === "field"
            ? tick(game, {})
            : seatTick(game, { revision: 1, seat: "vacant", options: [SEIZE_AIRPORT] }),
        );
      case "grant":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: game.epoch,
            request_budget: 20,
            expires_in_ms: 600_000,
            later_missions: true,
            ...acts(kind),
          },
        });
      case "llm":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/mode",
          body: { mode: "llm" },
        });
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const { game, kind, granted } = state;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (call.as === "operator") {
      if (call.path.endsWith("/mode")) {
        assert(
          answer.status !== 200,
          "no-more-than-was-acknowledged",
          `a grant for "${granted}" is over, the mission is "${kind}", and the owner's switch to llm was taken`,
        );
        return;
      }
      assert(answer.status === 200, "granted", JSON.stringify(answer));
      state.granted = kind;
      return;
    }
    assert(answer.status === 200, "accepted", JSON.stringify(answer));
    if (call.as === "game" && call.call === "connect") {
      if (granted !== null && !allows(granted, kind)) state.over = true;
      return;
    }
    const mode = acknowledged(game, call, answer)?.commander_status.mode;
    if (mode === undefined || granted === null) return;
    assert(
      state.over || mode === "llm",
      "a-mission-it-allows-is-covered",
      `a grant for "${granted}" goes on to a mission "${kind}", and the reply says ${mode}`,
    );
    assert(
      !state.over || mode !== "llm",
      "no-more-than-was-acknowledged",
      `a grant for "${granted}" went to a mission it does not allow, and in "${kind}" the reply says llm`,
    );
  },
  check() {},
});
