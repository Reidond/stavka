// Pass 1. Who writes the debrief (`PRODUCT.md` sections 5.3, "The debrief and
// the grant", and 5.4): the owner's or the game's end always writes the final
// one, in place of an interim one; the model writes it when a grant has
// requests left, also after its expiry; otherwise it says why no model did,
// and the owner may have the model rewrite it once, outside any grant. A
// session nobody granted that only goes away has none (`interim-debrief`).
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, disconnect, sequence } from "../support/wire.ts";
import { full } from "./field.ts";
import { acknowledged, type Game, newGame, SQUADS } from "./game.ts";
import { grantShown } from "./llm.ts";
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
  tierOf,
} from "./provider.ts";

type Act =
  | { readonly op: "tick" }
  /** The first look of the general spends one request; `short` expires before the next step. */
  | { readonly op: "grant"; readonly budget: number; readonly short: boolean }
  /** The game goes away without an end, or the mission ends. */
  | { readonly op: "stop"; readonly how: "leaves" | "game" | "owner" }
  | { readonly op: "rewrite" }
  | { readonly op: "answer"; readonly call: string; readonly well: boolean };

interface State {
  game: Game;
  seen: Arrived;
  granted: boolean;
  left: boolean;
  /** The first end: whose it was, the newest call then, and why no model may write, if so. */
  over: { cause: string; at: number; without: string | null } | null;
  rewrites: number;
  /** The grant's requests used when the owner first asked for a rewrite. */
  used: number | null;
}

interface Debrief {
  readonly status: "unavailable" | "writing" | "ready" | "failed";
  readonly markdown: string | null;
  readonly model: string | null;
  readonly cause?: string;
  readonly without_model?: string;
}

// The general keeps its default 45 s: a grant's first look is its only call.
const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-debrief",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    seen: {},
    granted: false,
    left: false,
    over: null,
    rewrites: 0,
    used: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const out: Choice<Act>[] = [];
    // An interim debrief still being written when the end comes is answered next.
    const { over } = state;
    const late = w.calls.filter(
      (call) => over !== null && tierOf(call) === "heavy" && sequence(call.id) <= over.at,
    );
    if (late.length > 0) {
      return late.map(({ id: call }) => choice<Act>({ op: "answer", call, well: true }));
    }
    if (over === null) {
      out.push(choice<Act>({ op: "tick" }), choice<Act>({ op: "stop", how: "game" }));
      if (!state.granted) {
        out.push(
          choice<Act>({ op: "grant", budget: 1, short: false }, 3),
          choice<Act>({ op: "grant", budget: 3, short: false }, 4),
          choice<Act>({ op: "grant", budget: 3, short: true }),
        );
      }
    } else out.push(choice<Act>({ op: "rewrite" }, 5));
    const leaving = state.granted && over === null ? 8 : 2;
    if (!state.left) out.push(choice<Act>({ op: "stop", how: "leaves" }, leaving));
    const interim = over === null && w.calls.some((call) => tierOf(call) === "heavy");
    out.push(choice<Act>({ op: "stop", how: "owner" }, interim ? 12 : 1));
    for (const call of w.calls) {
      const well = choice<Act>({ op: "answer", call: call.id, well: true }, 2);
      out.push(...(tierOf(call) === "heavy" ? [well] : []));
      out.push(choice<Act>({ op: "answer", call: call.id, well: false }, 2));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    arrive(state.seen, w.calls);
    switch (action.op) {
      case "tick":
        state.left = false;
        w.hosts.stavka.send(full(game, { groups: SQUADS }));
        return;
      case "grant":
        w.hosts.stavka.send(grant(game.epoch, action.budget, action.short ? 300 : 600_000));
        return;
      case "stop": {
        const shown = grantShown(w.snapshots.stavka.detail);
        if (action.how !== "owner") state.left = true;
        if (action.how !== "leaves") {
          state.over ??= {
            cause: action.how === "owner" ? "operator" : "mission_ended",
            at: newest(state.seen),
            without:
              shown === null
                ? "no_grant"
                : shown.requests_used >= shown.request_budget
                  ? "budget_spent"
                  : null,
          };
        }
        const reason = action.how === "game" ? "mission_ended" : "server_closed";
        w.hosts.stavka.send(
          action.how === "owner"
            ? end(game.epoch)
            : { as: "game", call: "disconnect", body: disconnect(game.epoch, reason) },
        );
        return;
      }
      case "rewrite":
        state.used ??= grantShown(w.snapshots.stavka.detail)?.requests_used ?? null;
        w.hosts.stavka.send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: game.epoch },
        });
        return;
      case "answer": {
        const open = w.calls.find((call) => call.id === action.call);
        if (open === undefined) return;
        // Each text says which call wrote it.
        const good =
          tierOf(open) === "heavy" ? debrief(`# Debrief ${sequence(open.id)}`) : decision([]);
        w.services["llm"]?.reply(open.id, action.well ? good : outage());
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    // A short grant can be over before it arrives, and is refused then.
    if (isGrantCall(call) && answer.status === 200) state.granted = true;
    if (call.as === "operator" && call.path.endsWith("/rewrite") && answer.status === 200) {
      state.rewrites += 1;
    }
  },
  check(w) {
    const { state } = w;
    const shown = w.snapshots.stavka.debrief as Debrief | null;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (shown === null || detail === null || state.game.acked === null) return;
    const { over } = state;
    const { connected, mission_ended: ended } = detail.summary;
    assert(
      connected === !state.left && ended === (over !== null),
      "the-war-room-says-whether-the-game-is-there-and-over",
      `the session is shown ${connected ? "" : "not "}connected and ${ended ? "" : "not "}ended; the game ${state.left ? "left" : "is there"} and is ${over === null ? "not " : ""}over`,
    );
    const gaveUp = shown.without_model === "model_failed";
    assert(
      shown.status === "writing" || (shown.status === "failed") === gaveUp,
      "a-debrief-the-model-could-not-write-says-so",
      `the debrief is ${shown.status}, without a model because ${String(shown.without_model)}`,
    );
    if (over === null) {
      assert(
        state.granted || shown.status === "unavailable",
        "no-debrief-of-a-game-nobody-granted-that-only-left",
        `the debrief is ${shown.status} (${String(shown.cause)})`,
      );
      return;
    }
    const calls = after(arrived(w), over.at).filter((tier) => tier === "heavy").length;
    const paid = over.without === null ? 1 : 0;
    assert(
      calls === paid + state.rewrites && state.rewrites <= 1,
      "the-model-writes-it-when-paid-and-once-more-when-asked",
      `${calls} debrief call(s) after the end, with ${over.without ?? "a grant that has requests left"} and ${state.rewrites} rewrite(s) accepted`,
    );
    const used = grantShown(detail)?.requests_used ?? null;
    assert(
      state.used === null || used === state.used,
      "a-rewrite-is-charged-to-no-grant",
      `the grant had ${state.used} request(s) used before the owner asked for a rewrite, and has ${used} after it`,
    );
    const writing = w.calls.some((call) => tierOf(call) === "heavy");
    const told = shown.model !== null || shown.without_model !== undefined;
    const by = /^# Debrief (\d+)/.exec(shown.markdown ?? "");
    assert(
      by === null || Number(by[1]) > over.at,
      "a-late-interim-text-is-not-the-final-debrief",
      `the debrief shown after the end is the answer to llm#${String(by?.[1])}, asked before it`,
    );
    assert(
      shown.cause === over.cause &&
        (writing ||
          (["ready", "failed"].includes(shown.status) && (shown.markdown ?? "") !== "" && told)) &&
        (paid === 1 || state.rewrites > 0 || shown.without_model === over.without),
      "the-end-writes-the-final-debrief",
      `after the end by ${over.cause} the debrief is ${JSON.stringify(shown)}, and the model is ${writing ? "" : "not "}writing`,
    );
  },
});
