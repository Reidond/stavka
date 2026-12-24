// Pass 1. The owner stays unnamed (`PRODUCT.md` section 5.4, "The debrief").
// The session's log names who granted AI, ended the mission and asked for a
// rewrite, by the address Cloudflare Access verified. That is for the war
// room. A model provider is never sent the address, and the debrief, which is
// exported as Markdown, does not hold it, whoever wrote it; both say "the
// owner". The same on the native commander seat, whose log is laid out apart.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";
import { answered, documentOf } from "./llm.ts";
import { end } from "./mission.ts";
import { grant, outage, tierOf } from "./provider.ts";
import { seatConnect, seatTick } from "./seat.ts";

/** Who the test's Access says the owner is (`support/stack-process.mjs`). */
const ADDRESS = "owner@tear.test";

type Act =
  | { readonly op: "connect"; readonly seat: boolean }
  | { readonly op: "tick" }
  /** The general's first look uses one request: `budget` 1 leaves none for the debrief. */
  | { readonly op: "grant"; readonly budget: 1 | 3 }
  | { readonly op: "end" }
  | { readonly op: "rewrite" }
  /** `names`: a debrief that holds the address, as those written before this rule do. */
  | { readonly op: "answer"; readonly call: string; readonly how: "names" | "outage" };

interface State {
  game: Game;
  /** On the native seat; `null` before the game connects. */
  seat: boolean | null;
  /** The highest number of a model call seen when the owner ended the mission; `null` before. */
  top: number | null;
}

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-debrief-owner",
  maxSteps: 8,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), seat: null, top: null }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.seat === null) {
      return [
        choice<Act>({ op: "connect", seat: false }),
        choice<Act>({ op: "connect", seat: true }),
      ];
    }
    const out: Choice<Act>[] = [choice<Act>({ op: "tick" }, 2)];
    if (state.game.acked !== null && state.top === null) {
      out.push(
        choice<Act>({ op: "grant", budget: 1 }),
        choice<Act>({ op: "grant", budget: 3 }, 3),
        choice<Act>({ op: "end" }, 3),
      );
    }
    if (state.top !== null) out.push(choice<Act>({ op: "rewrite" }, 3));
    for (const call of w.calls) {
      const heavy = tierOf(call) === "heavy";
      if (heavy) out.push(choice<Act>({ op: "answer", call: call.id, how: "names" }, 3));
      out.push(choice<Act>({ op: "answer", call: call.id, how: "outage" }, heavy ? 3 : 1));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "connect":
        state.seat = action.seat;
        send(
          action.seat
            ? seatConnect(game.epoch)
            : { as: "game", call: "connect", body: connect(game.epoch) },
        );
        return;
      case "tick":
        send(
          state.seat === true
            ? seatTick(game, { revision: 0, seat: "vacant", options: [] })
            : tick(game, {}),
        );
        return;
      case "grant":
        send(grant(game.epoch, action.budget));
        return;
      case "end":
        state.top = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
        send(end(game.epoch));
        return;
      case "rewrite":
        send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: game.epoch },
        });
        return;
      case "answer":
        w.services["llm"]?.reply(
          action.call,
          action.how === "outage"
            ? outage()
            : answered({ markdown: `# Debrief\n\nThe mission was ended by ${ADDRESS}.` }),
        );
    }
  },
  reply(w, sent, reply) {
    acknowledged(
      w.state.game,
      sent.action as Call,
      reply as { readonly status: number; readonly body: unknown },
    );
  },
  check(w) {
    const { state } = w;
    for (const call of w.calls) {
      const sent = JSON.stringify(call.body);
      const at = sent.indexOf(ADDRESS);
      assert(
        at === -1,
        "no-model-is-sent-the-owners-address",
        `${call.id} (${tierOf(call)}) says "${sent.slice(Math.max(0, at - 60), at + 40)}"`,
      );
      if (tierOf(call) !== "heavy" || state.top === null || sequence(call.id) <= state.top)
        continue;
      const changes = JSON.stringify((documentOf(call) as { mode_changes?: unknown }).mode_changes);
      assert(
        changes.includes("ended by the owner"),
        "the-debrief-is-told-the-owner-ended-it",
        `the log for ${call.id} says ${changes}, and the owner ended the mission`,
      );
    }
    const { notes = [] } = (w.snapshots.stavka.detail ?? {}) as {
      notes?: ReadonlyArray<{ readonly text: string }>;
    };
    const unnamed = notes.find(
      ({ text }) => text.includes("to rewrite it") && !text.includes(ADDRESS),
    );
    assert(
      unnamed === undefined,
      "the-log-names-who-asked-for-a-rewrite",
      `the log says "${unnamed?.text}"`,
    );
    const debrief = w.snapshots.stavka.debrief as { markdown?: unknown } | null;
    if (typeof debrief?.markdown !== "string") return;
    const named = debrief.markdown.split("\n").find((line) => line.includes(ADDRESS));
    assert(
      named === undefined,
      "the-debrief-does-not-hold-the-owners-address",
      `the debrief says "${named}"`,
    );
  },
});
