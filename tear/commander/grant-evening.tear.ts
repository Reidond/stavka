// Pass 1. One permission for an evening (`PRODUCT.md` section 5.3, "AI is
// opt-in per mission"): the owner gives a grant for this mission only, or for
// the ones that start later too. What the game is told of it is the mode of a
// tick's reply, on the squad path and on the native commander seat alike.
//
// - a-grant-ends-with-its-game: one for this mission only is gone in the next.
// - the-evening-is-covered: under a grant for later missions the first reply
//   of the next one says `llm`, and the grant names every mission it covered.
// - rules-stay-rules: after the owner's switch to rules the next mission
//   starts with them, until the owner switches back.
// - nothing-starts-by-itself: with no grant, after a revoke, once the time is up
//   and in a mission of another kind, no reply says `llm`; a grant for a
//   mission that is over is refused.
// - no-grant-for-nothing: once the mission has ended a grant for it alone is
//   refused, with the way to the rewrite of its debrief, and the grant that ran
//   goes on.
// - the-end-is-told: a grant that did not reach the running mission says why.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, grantShown } from "./llm.ts";
import { end } from "./mission.ts";
import { isGrantCall } from "./provider.ts";
import { SEIZE_AIRPORT, seatTick } from "./seat.ts";

type Act =
  | { readonly op: "start"; readonly native: boolean }
  | { readonly op: "tick" }
  | { readonly op: "grant"; readonly later: boolean; readonly lasts: number }
  /** From a page that still shows the mission before. */
  | { readonly op: "late-grant" }
  | { readonly op: "revoke" }
  | { readonly op: "mode"; readonly mode: "rule" | "llm" }
  | { readonly op: "end" }
  | { readonly op: "evict" }
  /** Long enough for a `SHORT` grant to run out. */
  | { readonly op: "wait" };

const SHORT = 300;
const LONG = 600_000;

interface Permission {
  readonly later: boolean;
  /** `running` until a `SHORT` one has been waited for. */
  time: "long" | "running" | "expired";
  rules: boolean;
  covered: number[];
  ended: "expired" | "other_kind" | null;
}

interface State {
  game: Game;
  native: boolean | null;
  over: boolean;
  permission: Permission | null;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

const live = (permission: Readonly<Permission> | null): boolean =>
  permission !== null && permission.time === "long" && permission.ended === null;

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-evening",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: { ...newGame(), epoch: 0 },
    native: null,
    over: false,
    permission: null,
  }),
  choices(w): Choice<Act>[] {
    const { native, over, permission } = w.state;
    if (native === null) {
      return [
        choice<Act>({ op: "start", native: false }),
        choice<Act>({ op: "start", native: true }),
      ];
    }
    if (permission?.time === "running") return [choice<Act>({ op: "wait" })];
    const held = live(permission);
    return [
      // The first reply of a mission is what tells the game of the grant.
      choice<Act>({ op: "tick" }, w.state.game.acked === null ? 30 : 2),
      choice<Act>({ op: "grant", later: true, lasts: LONG }, held ? 1 : 6),
      choice<Act>({ op: "grant", later: false, lasts: LONG }, over ? 6 : held ? 1 : 2),
      ...(held ? [] : [choice<Act>({ op: "grant", later: true, lasts: SHORT }, 2)]),
      ...(w.state.game.epoch > 1 ? [choice<Act>({ op: "late-grant" })] : []),
      choice<Act>({ op: "start", native }, permission === null ? 1 : 6),
      ...(permission === null
        ? []
        : [
            choice<Act>({ op: "start", native: !native }),
            choice<Act>({ op: "revoke" }),
            choice<Act>({ op: "evict" }),
          ]),
      ...(held
        ? [
            permission?.rules === true
              ? choice<Act>({ op: "mode", mode: "llm" })
              : choice<Act>({ op: "mode", mode: "rule" }, 5),
          ]
        : []),
      ...(over ? [] : [choice<Act>({ op: "end" })]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "start": {
        const call = restart(game);
        if (call.as !== "game") return;
        return send(action.native ? { ...call, body: { ...call.body, hq_mode: true } } : call);
      }
      case "tick":
        return send(
          state.native === true
            ? seatTick(game, { revision: 1, seat: "vacant", options: [SEIZE_AIRPORT] })
            : tick(game, {}),
        );
      case "grant":
      case "late-grant":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: action.op === "grant" ? game.epoch : game.epoch - 1,
            request_budget: 20,
            expires_in_ms: action.op === "grant" ? action.lasts : LONG,
            ...(action.op === "late-grant" || action.later ? { later_missions: true } : {}),
          },
        });
      case "revoke":
        return send({ as: "operator", method: "DELETE", path: "{session}/grant" });
      case "mode":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/mode",
          body: { mode: action.mode },
        });
      case "end":
        return send(end(game.epoch));
      case "evict":
        return send({ as: "evict" });
      case "wait":
        return send({ as: "wait", ms: SHORT + 100 });
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const { game } = state;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (call.as === "evict") return;
    if (call.as === "wait") {
      if (state.permission !== null) state.permission.time = "expired";
      return;
    }
    if (call.as === "operator") {
      if (isGrantCall(call)) {
        const named = call.body?.["mission_epoch"];
        if (named === game.epoch && state.over && call.body?.["later_missions"] !== true) {
          assert(
            answer.status === 400 && JSON.stringify(answer.body).includes("rewritten"),
            "no-grant-for-nothing",
            `a grant for the ended mission alone was answered ${answer.status} ${JSON.stringify(answer.body)}`,
          );
          return;
        }
        assert(
          answer.status === (named === game.epoch ? 200 : 409),
          "nothing-starts-by-itself",
          `a grant for epoch ${named} in epoch ${game.epoch} was answered ${answer.status}`,
        );
      }
      if (answer.status !== 200) return;
      if (call.path.endsWith("/end")) state.over = true;
      else if (isGrantCall(call)) {
        const body = call.body as { later_missions?: true; expires_in_ms: number };
        state.permission = {
          later: body.later_missions === true,
          time: body.expires_in_ms === LONG ? "long" : "running",
          rules: false,
          covered: [game.epoch],
          ended: null,
        };
      } else if (call.method === "DELETE") state.permission = null;
      else if (state.permission !== null) {
        state.permission.rules = (call.body as { mode: string }).mode === "rule";
      }
      return;
    }
    if (answer.status !== 200) return;
    if (call.as === "game" && call.call === "connect") {
      const native = call.body["hq_mode"] === true;
      const other = state.native !== null && state.native !== native;
      state.native = native;
      state.over = false;
      const { permission } = state;
      if (permission === null) return;
      if (!permission.later) state.permission = null;
      else if (permission.ended !== null) return;
      else if (permission.time === "expired") permission.ended = "expired";
      else if (other) permission.ended = "other_kind";
      else permission.covered.push(game.epoch);
      return;
    }
    const told = acknowledged(game, call, answer);
    if (told === null) return;
    const { mode } = told.commander_status;
    const { permission } = state;
    if (!live(permission) || permission === null) {
      assert(
        mode !== "llm",
        "nothing-starts-by-itself",
        "no grant covers it, and the reply says llm",
      );
    } else if (permission.rules) {
      assert(
        mode === "rule",
        "rules-stay-rules",
        `the owner chose rules, and the reply says ${mode}`,
      );
    } else if (!state.over) {
      assert(
        mode === "llm",
        "the-evening-is-covered",
        `a grant covers it, and the reply says ${mode}`,
      );
    }
  },
  check(w) {
    const { game, permission } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const shown = grantShown(detail);
    if (permission === null) {
      assert(
        shown === null,
        "a-grant-ends-with-its-game",
        `epoch ${game.epoch} has no grant, and shows the one of epoch ${shown?.mission_epoch}`,
      );
      return;
    }
    const missions = shown?.missions?.map((mission) => mission.mission_epoch) ?? [];
    assert(
      shown !== null &&
        shown.mission_epoch === permission.covered.at(-1) &&
        missions.join() === (permission.later ? permission.covered.join() : ""),
      "the-evening-is-covered",
      `the grant covered ${permission.covered}, and shows epoch ${shown?.mission_epoch} and missions ${missions}`,
    );
    assert(
      (shown?.ended ?? null) === permission.ended,
      "the-end-is-told",
      `the grant did not reach epoch ${game.epoch} (${permission.ended}), and says ${shown?.ended}`,
    );
  },
});
