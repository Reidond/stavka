// Pass 1. "Stop all AI" (`PRODUCT.md` section 5.3; `packages/commander-api/README.md`,
// "`stopAllAi`"): one request ends the grant of every session. The trial's game
// plays both sides, each a session of its own: BLUFOR the native commander seat,
// OPFOR squads. Every grant has a budget no other has, so an answer says which
// one it means, and covers later missions.
//
// - every-live-grant-is-named: the answer lists as stopped each side that had a
//   live grant, and as not stopped the side whose session failed or was silent,
//   with its grant. One broken side keeps the other from nothing. A side whose
//   game has left can be granted while its row in the list of sessions cannot be
//   written: the list then shows neither, and the side is named all the same.
// - silence-is-not-waited-for: a session that is silent for 7 s is given up
//   before it says anything.
// - stopped-is-stopped: a side that stopped has no grant and is in `rule`, and so
//   it stays, in the next mission too, until the owner grants anew.
// - named-or-standing: a grant sent together with the stop is either named by the
//   answer, and gone, or it stands: none is lost without a word.
// - what-it-used-is-told: the requests used that the answer gives are all the
//   model calls the side ever makes under that grant, the open ones included:
//   none comes after.
// - the-game-goes-on: every tick is answered, and without a grant the seat is
//   given nothing to select, whatever a late model answer said.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, STOP_ALL, stavkaHost } from "../support/host.ts";
import type { Fault } from "../support/stack.ts";
import { connect, type Detail, disconnect, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, grantShown, type OpenCall } from "./llm.ts";
import { decision, seatDecision, tierOf } from "./provider.ts";
import { SEIZE_AIRPORT, seatConnect, seatTick } from "./seat.ts";

const SIDES = ["BLUFOR", "OPFOR"] as const;
type Side = (typeof SIDES)[number];

/** Each side reports the airport by a name of its own, so a model call shows whose it is. */
const AIRPORT: Record<Side, string> = { BLUFOR: "Blue Airport", OPFOR: "Red Airport" };
const from = (side: Side, call: Call): Call => ({
  ...(JSON.parse(JSON.stringify(call).replaceAll("Airport Base", AIRPORT[side])) as Call & {
    as: "game";
  }),
  faction: side,
});

type Act =
  | { readonly op: "start" }
  | { readonly op: "tick"; readonly side: Side }
  /** `unlisted`: the session cannot write its row in the list of sessions meanwhile. */
  | { readonly op: "grant"; readonly side: Side; readonly unlisted?: true }
  /** The game process stops and says so; its next tick or connect brings it back. */
  | { readonly op: "leave"; readonly side: Side }
  /** The next mission of the running game; its connect again when the last one met a broken session. */
  | { readonly op: "restart"; readonly side: Side }
  | { readonly op: "stop"; readonly broken: Side | null; readonly how: Fault }
  | { readonly op: "answer"; readonly call: string };

interface SideState {
  game: Game;
  /** The connect of the running mission did not reach the session: until it does, the game sends nothing else. */
  refused: boolean;
  /** The game has left. */
  left: boolean;
  /** The row of the side in the list of sessions may lack its grant. */
  unlisted: boolean;
  /** The budget of the grant that stands, as far as the answers so far tell. */
  budget: number | null;
  /** A grant the last round took while it also stopped everything: what the session shows says which came first. */
  raced: number | null;
  /** The side's model calls before that grant; `null` when some may still belong to an earlier one. */
  since: number | null;
  /** The model calls the side may ever have made, once a stop has told what its grant used. */
  most: number | null;
}

interface State {
  started: boolean;
  sides: Record<Side, SideState>;
  budgets: number;
  /** Every model call so far, by its arrival number. */
  seen: Record<string, Side>;
  round: {
    step: number;
    /** It answers model calls; otherwise it sends requests. */
    answers: boolean;
    stops: boolean;
    /** The sides whose game sends something: one request at a time, as the addon does. */
    played: Side[];
    /** The sides it sends a grant for. */
    granted: Side[];
    /** Each side's model calls before it. */
    before: Record<Side, number>;
    /** The budget of the grant its stop named, by side. */
    named: Partial<Record<Side, number>>;
  };
}

interface StoppedAi {
  readonly stopped: ReadonlyArray<{
    readonly summary: Detail["summary"] & { readonly faction: Side };
    readonly grant: { readonly request_budget: number; readonly requests_used: number };
  }>;
  readonly not_stopped: ReadonlyArray<{
    readonly faction: Side;
    readonly grant: { readonly request_budget: number } | null;
    readonly message: string;
  }>;
}

const SEAT = { revision: 1, seat: "vacant", options: [SEIZE_AIRPORT] } as const;

const newSide = (): SideState => ({
  game: newGame(),
  refused: false,
  left: false,
  unlisted: false,
  budget: null,
  raced: null,
  since: null,
  most: null,
});

/** The general's calls; a mission that a restart ended also asks for its debrief. */
const generals = <C extends OpenCall>(calls: ReadonlyArray<C>): C[] =>
  calls.filter((call) => tierOf(call) === "general");

const sideOf = (call: OpenCall): Side =>
  JSON.stringify(call.body).includes(AIRPORT.BLUFOR) ? "BLUFOR" : "OPFOR";

/** Every call so far, those open now included, counted by side. */
const callsOf = (w: {
  readonly state: { readonly seen: Readonly<Record<string, Side>> };
  readonly calls: ReadonlyArray<OpenCall>;
}): { readonly all: Record<string, Side>; readonly count: Record<Side, number> } => {
  const all = { ...w.state.seen };
  for (const call of w.calls) all[String(sequence(call.id))] ??= sideOf(call);
  const count = { BLUFOR: 0, OPFOR: 0 };
  for (const side of Object.values(all)) count[side] += 1;
  return { all, count };
};

const budgetShown = (detail: unknown): number | null => grantShown(detail)?.request_budget ?? null;

const stack = stavkaHost(GENERAL_ALWAYS_CALLS, SIDES);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-stop-all",
  maxSteps: 10,
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    started: false,
    sides: { BLUFOR: newSide(), OPFOR: newSide() },
    budgets: 0,
    seen: {},
    round: {
      step: -1,
      answers: false,
      stops: false,
      played: [],
      granted: [],
      before: { BLUFOR: 0, OPFOR: 0 },
      named: {},
    },
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.started) return [choice<Act>({ op: "start" })];
    const live = SIDES.filter((side) => state.sides[side].budget !== null);
    const out: Choice<Act>[] = SIDES.flatMap((side) => {
      const { game, budget, refused, left } = state.sides[side];
      const stop = choice<Act>({ op: "stop", broken: side, how: "fails" }, 1 + live.length);
      if (refused) return [choice<Act>({ op: "restart", side }, 6), stop];
      if (left) {
        return [
          choice<Act>({ op: "tick", side }),
          choice<Act>({ op: "restart", side }),
          choice<Act>({ op: "grant", side, unlisted: true }, budget === null ? 8 : 1),
          stop,
        ];
      }
      return [
        choice<Act>({ op: "tick", side }, game.acked === null ? 6 : 2),
        choice<Act>({ op: "grant", side }, budget === null ? 5 : 1),
        choice<Act>({ op: "restart", side }),
        choice<Act>({ op: "leave", side }, budget === null ? 3 : 1),
        stop,
      ];
    });
    const unlisted = SIDES.some((side) => state.sides[side].unlisted);
    out.push(
      choice<Act>(
        { op: "stop", broken: null, how: "fails" },
        1 + 2 * live.length + (unlisted ? 8 : 0),
      ),
    );
    // Five seconds each time.
    out.push(choice<Act>({ op: "stop", broken: "OPFOR", how: "hangs" }));
    for (const call of generals(w.calls)) out.push(choice<Act>({ op: "answer", call: call.id }, 2));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const answers = action.op === "answer";
    if (state.round.step !== w.step) {
      const { all, count } = callsOf(w);
      state.seen = all;
      state.round = {
        step: w.step,
        answers,
        stops: false,
        played: [],
        granted: [],
        before: count,
        named: {},
      };
      for (const side of SIDES) {
        const own = state.sides[side];
        if (own.raced === null) continue;
        own.budget = budgetShown(w.snapshots.stavka.sides[side]?.detail);
        own.raced = null;
      }
    }
    // Tear cannot put a request and an answer to a model call in one round.
    if (state.round.answers !== answers) return;
    if (action.op === "tick" || action.op === "restart" || action.op === "leave") {
      if (state.round.played.includes(action.side)) return;
      state.round.played.push(action.side);
    }
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "answer": {
        const open = w.calls.find((call) => call.id === action.call);
        if (open === undefined) return;
        w.services["llm"]?.reply(
          action.call,
          sideOf(open) === "BLUFOR"
            ? seatDecision("Take the airport.", SEIZE_AIRPORT.option_id)
            : decision([
                { action: "attack", group_id: "g-alpha", objective_id: "base-AirportNorth" },
              ]),
        );
        return;
      }
      case "start":
        if (state.started) return;
        state.started = true;
        send(from("BLUFOR", seatConnect(1)));
        return send(from("OPFOR", { as: "game", call: "connect", body: connect(1) }));
      case "tick": {
        const { game } = state.sides[action.side];
        return send(
          from(action.side, action.side === "BLUFOR" ? seatTick(game, SEAT) : tick(game, {})),
        );
      }
      case "restart": {
        // The mission a grant names, or a tick counts for, must be the running one.
        if (state.round.granted.includes(action.side)) return;
        const { game, refused } = state.sides[action.side];
        if (!refused) restart(game);
        return send(
          from(
            action.side,
            action.side === "BLUFOR"
              ? seatConnect(game.epoch)
              : { as: "game", call: "connect", body: connect(game.epoch) },
          ),
        );
      }
      case "leave": {
        const { epoch } = state.sides[action.side].game;
        const body = disconnect(epoch, "shutdown");
        return send(from(action.side, { as: "game", call: "disconnect", body }));
      }
      case "grant":
        if (state.round.granted.includes(action.side)) return;
        state.round.granted.push(action.side);
        state.budgets += 1;
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          faction: action.side,
          ...(action.unlisted === undefined ? {} : { unlisted: true }),
          body: {
            mission_epoch: state.sides[action.side].game.epoch,
            request_budget: 100 + state.budgets,
            expires_in_ms: 600_000,
            later_missions: true,
          },
        });
      case "stop":
        if (state.round.stops) return;
        state.round.stops = true;
        return send({
          as: "operator",
          method: "DELETE",
          path: STOP_ALL,
          ...(action.broken === null
            ? {}
            : { broken: { faction: action.broken, how: action.how } }),
        });
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const got = reply as { status: number; body: unknown };
    if (call.as === "operator" && call.path === STOP_ALL) {
      assert(got.status === 200, "every-live-grant-is-named", `the stop answered ${got.status}`);
      if (got.status !== 200) return;
      const { stopped, not_stopped } = got.body as StoppedAi;
      const broken = call.broken?.faction as Side | undefined;
      expect(
        not_stopped.map(({ faction }) => faction),
        "every-live-grant-is-named",
      ).toEqual(broken === undefined ? [] : [broken]);
      for (const { faction, grant, message } of not_stopped) {
        const { budget } = state.sides[faction];
        assert(
          call.broken?.how !== "hangs" || message.includes("no answer within 5 seconds"),
          "silence-is-not-waited-for",
          `${faction} was silent, and the answer says: ${message}`,
        );
        if (state.round.granted.includes(faction) || state.sides[faction].unlisted) continue;
        assert(
          (grant?.request_budget ?? null) === budget,
          "every-live-grant-is-named",
          `${faction} did not stop: its grant is of ${budget} requests, and the answer says ${grant?.request_budget}`,
        );
      }
      for (const { summary, grant } of stopped) {
        const own = state.sides[summary.faction];
        if (!state.round.granted.includes(summary.faction)) own.unlisted = false;
        state.round.named[summary.faction] = grant.request_budget;
        if (own.since !== null && !state.round.granted.includes(summary.faction)) {
          const made = state.round.before[summary.faction] - own.since;
          assert(
            made <= grant.requests_used,
            "what-it-used-is-told",
            `${summary.faction} had made ${made} model calls under its grant, and the stop says ${grant.requests_used}`,
          );
          own.most = own.since + grant.requests_used;
        }
        assert(
          summary.grant === null && summary.mode === "rule",
          "stopped-is-stopped",
          `${summary.faction} stopped, and its summary has ${JSON.stringify(summary.grant)} in ${summary.mode}`,
        );
      }
      for (const side of SIDES) {
        const own = state.sides[side];
        const names = stopped.filter(({ summary }) => summary.faction === side).length;
        if (!state.round.granted.includes(side)) {
          assert(
            names === (own.budget === null || side === broken ? 0 : 1),
            "every-live-grant-is-named",
            `${side} had ${own.budget === null ? "no grant" : `a grant of ${own.budget}`}${own.unlisted ? " that its row does not show" : ""}${side === broken ? " and was broken" : ""}, and is named ${names} time(s)`,
          );
        }
        if (side !== broken && !state.round.granted.includes(side)) own.budget = null;
      }
      return;
    }
    if (call.as !== "game" && call.as !== "operator") return;
    const side = call.faction as Side;
    const own = state.sides[side];
    if (call.as === "operator") {
      // A session that is broken takes no grant either.
      if (got.status !== 200) return;
      const budget = call.body?.["request_budget"] as number;
      own.since = own.budget === null && !state.round.stops ? state.round.before[side] : null;
      own.most = null;
      own.budget = budget;
      own.unlisted = call.unlisted === true;
      if (state.round.stops) own.raced = budget;
      return;
    }
    // A connect or a tick may meet the session while it is broken.
    const met = got.status === 500 && state.round.stops;
    if (call.call === "connect") own.refused = met;
    if (met) return;
    own.left = call.call === "disconnect";
    assert(got.status === 200, "the-game-goes-on", `${side}'s ${call.call} answered ${got.status}`);
    const told = acknowledged(own.game, call, got);
    if (told === null || own.budget !== null) return;
    if (state.round.stops || state.round.granted.includes(side)) return;
    assert(
      told.commander_status.mode === "rule",
      "stopped-is-stopped",
      `${side} has no grant, and its tick says ${told.commander_status.mode}`,
    );
    if (side === "BLUFOR") {
      expect(told.commands, "the-game-goes-on").toEqual([]);
    }
  },
  check(w) {
    const { state } = w;
    const { count } = callsOf(w);
    for (const side of SIDES) {
      const own = state.sides[side];
      const detail = w.snapshots.stavka.sides[side]?.detail as Detail | null | undefined;
      if (detail == null) continue;
      const shown = budgetShown(detail);
      if (own.raced !== null) {
        const named = state.round.named[side];
        assert(
          shown === (named === own.raced ? null : own.raced),
          "named-or-standing",
          `${side}'s grant of ${own.raced} came with the stop, which named ${named ?? "none"}; the session shows ${shown}`,
        );
      } else {
        assert(
          shown === own.budget,
          "stopped-is-stopped",
          `${side} shows a grant of ${shown}, and ${own.budget} stands`,
        );
      }
      if (shown === null) expect(detail.summary.mode, "stopped-is-stopped").toEqual("rule");
      if (own.most !== null) {
        assert(
          count[side] <= own.most,
          "what-it-used-is-told",
          `${side} has made ${count[side]} model calls, and may have made ${own.most} when it was stopped`,
        );
      }
    }
  },
});
