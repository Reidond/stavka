// Pass 1. A final debrief the model did not write says why (`PRODUCT.md`
// section 5.3, "The debrief and the grant"). `stavka/heavy` has a daily spend
// cap of its own, and at the cap it is not asked at all; or the provider is
// down; or it answers, and what it answers is no debrief, also when asked once
// more (`invalid` in section 4.4). The owner reads which of the three it was,
// and a rewrite the cap refused can be asked for again once there is a higher
// cap. The decision log stands in for the text and is exported like any debrief
// (section 5.4), below the reason.
//
// - a-debrief-without-a-model-says-why: inference's words are in its state.
// - the-cap-is-named-when-it-refused-the-last-call: `model_limit` says
//   `spend_cap` (`packages/commander-api/README.md`) after a call the cap
//   refused, and is gone once a later call failed for another reason: the page
//   and the CLI tell the owner by it that a rewrite is refused the same way.
// - an-export-says-who-did-not-write-it: the file has the text the page shows and,
//   unless a model wrote it, why none did.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { TIERS } from "../support/stack.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";
import { end } from "./mission.ts";
import { debrief, grant, outage, prose, tierOf } from "./provider.ts";

type Act =
  /** The owner saves the cap of `stavka/heavy`: nothing may be spent, or 50 USD. */
  | { readonly op: "cap"; readonly usd: 0 | 50 }
  | { readonly op: "tick" | "grant" | "end" | "rewrite" }
  /** The owner exports the debrief: the last one there is, or that of this match by its epoch. */
  | { readonly op: "export"; readonly byEpoch: boolean }
  /** `prose`: an answer that is no debrief; inference asks once more, and that call is answered too. */
  | { readonly op: "answer"; readonly call: string; readonly how: "well" | "down" | "prose" };

interface State {
  game: Game;
  /** `null` until saved in this trial: the stack keeps the last trial's. */
  cap: 0 | 50 | null;
  granted: boolean;
  ended: boolean;
  /** What the debrief's last call came to: the cap refused it, the provider was down, its answer was no debrief, or it wrote. */
  last: "cap" | "down" | "prose" | "well" | null;
}

/** What the owner has to find in the debrief's own state. */
const WHY = {
  cap: "daily spend cap",
  down: "Internal error",
  prose: "the output failed its schema after one repair attempt",
} as const;

/** The debrief's call, or the one more inference makes after an answer it could not read. */
const asked = (calls: ReadonlyArray<Parameters<typeof tierOf>[0]>) =>
  calls.find((call) => ["heavy", "repair"].includes(tierOf(call)));

const EXPORT = "{session}/debrief/export";

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-debrief-refused",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), cap: null, granted: false, ended: false, last: null }),
  choices(w): Choice<Act>[] {
    const { game, cap, granted, ended, last } = w.state;
    if (cap === null) {
      return [choice<Act>({ op: "cap", usd: 0 }), choice<Act>({ op: "cap", usd: 50 })];
    }
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!granted) return [choice<Act>({ op: "grant" })];
    const heavy = asked(w.calls);
    if (heavy !== undefined) {
      // The call made once more is mostly answered as the first was: only then was no debrief the answer.
      const again = tierOf(heavy) === "repair";
      return [
        choice<Act>({ op: "answer", call: heavy.id, how: "down" }, again ? 1 : 2),
        choice<Act>({ op: "answer", call: heavy.id, how: "prose" }, again ? 4 : 3),
        choice<Act>({ op: "answer", call: heavy.id, how: "well" }),
      ];
    }
    if (!ended) return [choice<Act>({ op: "end" })];
    return [
      choice<Act>({ op: "cap", usd: cap === 0 ? 50 : 0 }),
      ...(last === "cap" ? [choice<Act>({ op: "rewrite" }, 2)] : []),
      ...[true, false].map((byEpoch) => choice<Act>({ op: "export", byEpoch }, 2)),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { epoch } = state.game;
    if (action.op === "answer") {
      state.last = action.how;
      w.services["llm"]?.reply(action.call, { well: debrief, down: outage, prose }[action.how]());
      return;
    }
    if (action.op === "cap") {
      state.cap = action.usd;
      const heavy = { ...TIERS["stavka/heavy"], daily_spend_cap_usd: action.usd };
      w.hosts.stavka.send({
        as: "operator",
        method: "PUT",
        path: "/models/tiers",
        body: { ...TIERS, "stavka/heavy": heavy },
      });
      return;
    }
    if (action.op === "tick") {
      w.hosts.stavka.send(tick(state.game, {}));
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      w.hosts.stavka.send(grant(epoch, 6));
      return;
    }
    if (action.op === "export") {
      const query = action.byEpoch ? `?mission_epoch=${epoch}` : "";
      w.hosts.stavka.send({ as: "operator", method: "GET", path: `${EXPORT}${query}` });
      return;
    }
    state.ended = true;
    if (state.cap === 0) state.last = "cap";
    w.hosts.stavka.send(
      action.op === "end"
        ? end(epoch)
        : {
            as: "operator",
            method: "POST",
            path: "{session}/debrief/rewrite",
            body: { mission_epoch: epoch },
          },
    );
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    // A rewrite the cap refused was not the owner's one: the next is accepted too.
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, call, answer);
    const { last } = w.state;
    if (call.as !== "operator" || !call.path.startsWith(EXPORT) || last === null) return;
    const { markdown } = w.snapshots.stavka.debrief as { markdown: string };
    const file = String(answer.body);
    assert(
      file.includes(markdown) &&
        (last === "well" || (file.includes("did not write it") && file.includes(WHY[last]))),
      "an-export-says-who-did-not-write-it",
      `the last call for it went "${last}", and the file is ${JSON.stringify(file)}`,
    );
  },
  check(w) {
    const { ended, last } = w.state;
    if (!ended || last === null || last === "well") return;
    if (asked(w.calls) !== undefined) return;
    const shown = JSON.stringify(w.snapshots.stavka.debrief);
    const { markdown: _markdown, ...rest } = w.snapshots.stavka.debrief as {
      markdown: unknown;
      model_limit?: { reason?: unknown };
    };
    assert(
      JSON.stringify(rest).includes(WHY[last]),
      "a-debrief-without-a-model-says-why",
      `nothing in it says "${WHY[last]}": ${shown}`,
    );
    assert(
      rest.model_limit?.reason === (last === "cap" ? "spend_cap" : undefined),
      "the-cap-is-named-when-it-refused-the-last-call",
      `the last call ${{ cap: "was refused at the cap", down: "failed at the provider", prose: "was answered with no debrief" }[last]}: ${shown}`,
    );
  },
});
