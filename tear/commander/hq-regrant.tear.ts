// Pass 1. A second grant in the same mission of a native commander seat
// (`mods/Stavka/README.md`, "When a grant ends"): the addon gives the seat to
// the game when a tick reply stops saying `llm`, goes on ticking, and takes the
// seat again at the first reply that says it. That reply is all the game hears
// of a grant, so it may not lag behind the owner or the clock.
//
// - the-end-is-told: once the grant was revoked, ran out or was switched to
//   rules, the next reply does not say `llm`.
// - a-new-grant-is-told: once the owner granted, or switched back to `llm`
//   under a grant that still runs, the next reply says `llm`; the game never
//   connects again.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { SEIZE_AIRPORT, seatConnect, seatTick } from "./seat.ts";

type Act =
  | { readonly op: "connect" }
  | { readonly op: "tick" }
  | { readonly op: "grant"; readonly lasts: number }
  | { readonly op: "revoke" }
  | { readonly op: "mode"; readonly mode: "rule" | "llm" }
  /** Long enough for a `SHORT` grant to run out. */
  | { readonly op: "wait" };

const SHORT = 300;
const LONG = 600_000;

interface State {
  connected: boolean;
  game: Game;
  /** The time the last grant was given, or `null` once it was revoked or ran out. */
  grant: number | null;
  /** The owner's last word was a switch to rules. */
  rules: boolean;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-regrant",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ connected: false, game: newGame(), grant: null, rules: false }),
  choices(w): Choice<Act>[] {
    const { connected, grant, rules } = w.state;
    if (!connected) return [choice<Act>({ op: "connect" })];
    return [
      choice<Act>({ op: "tick" }, 4),
      choice<Act>({ op: "grant", lasts: LONG }, 2),
      choice<Act>({ op: "grant", lasts: SHORT }),
      ...(grant === null ? [] : [choice<Act>({ op: "revoke" })]),
      ...(grant === SHORT ? [choice<Act>({ op: "wait" }, 4)] : []),
      ...(grant === LONG
        ? [choice<Act>({ op: "mode", mode: rules ? "llm" : "rule" }, rules ? 2 : 1)]
        : []),
    ];
  },
  act(w, action) {
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "connect":
        return send(seatConnect(w.state.game.epoch));
      case "tick":
        return send(
          seatTick(w.state.game, { revision: 1, seat: "vacant", options: [SEIZE_AIRPORT] }),
        );
      case "grant":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: w.state.game.epoch,
            request_budget: 20,
            expires_in_ms: action.lasts,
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
      case "wait":
        return send({ as: "wait", ms: SHORT + 100 });
    }
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    if (call.as === "wait") {
      state.grant = null;
      return;
    }
    if (call.as === "operator") {
      if (got.status !== 200) return;
      if (call.path.endsWith("/mode")) {
        state.rules = (call.body as { mode: string }).mode === "rule";
      } else {
        state.rules = false;
        state.grant =
          call.method === "DELETE" ? null : (call.body as { expires_in_ms: number }).expires_in_ms;
      }
      return;
    }
    if (call.as === "game" && call.call === "connect") state.connected = got.status === 200;
    const told = acknowledged(state.game, call, got);
    if (told === null) return;
    const { mode } = told.commander_status;
    if (state.grant === null || state.rules) {
      assert(
        mode !== "llm",
        "the-end-is-told",
        "no grant lets the model select, and the reply says llm",
      );
    } else if (state.grant === LONG) {
      assert(mode === "llm", "a-new-grant-is-told", `a grant runs, and the reply says ${mode}`);
    }
  },
});
