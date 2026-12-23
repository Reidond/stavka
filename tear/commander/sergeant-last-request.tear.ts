// Pass 1. The last request of a grant's budget, asked by a sergeant
// (`PRODUCT.md` section 5.3, "AI is opt-in per mission"): it is paid when it
// is sent, so its answer is the owner's to have, whatever the game reports
// meanwhile. `grant-last-request.tear.ts` says the same of the general.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grantShown } from "./llm.ts";
import { chosen, grant, tierOf } from "./provider.ts";

type Act =
  /** One squad by the headquarters with an enemy 100 m away, always the same. */
  | { readonly op: "tick" }
  | { readonly op: "grant"; readonly budget: number }
  | { readonly op: "press"; readonly call: string };

interface State {
  game: Game;
}

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-last-request",
  maxSteps: 6,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame() }),
  choices(w): Choice<Act>[] {
    if (w.state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (grantShown(w.snapshots.stavka.detail) === null) {
      return [1, 2, 5].map((budget) => choice<Act>({ op: "grant", budget }, budget === 1 ? 3 : 1));
    }
    // A sergeant's call is given up after 2 s: an answer comes within two steps.
    const asked = w.calls.filter((call) => tierOf(call) === "sergeant");
    return [
      choice<Act>({ op: "tick" }),
      ...asked.map((call) => choice<Act>({ op: "press", call: call.id })),
    ];
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "press") {
      const call = w.calls.find((open) => open.id === action.call);
      if (call !== undefined) w.services["llm"]?.reply(call.id, chosen(call, "press", 0.9));
      return;
    }
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(game.epoch, action.budget));
      return;
    }
    const groups = [{ ...group("g-alpha"), position: [1160, 1.2, 3270] as const }];
    const contacts = [contact("e-1", "g-alpha", [1260, 1.2, 3270])];
    w.hosts.stavka.send(full(game, { groups, contacts }));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    const dropped = (detail?.decisions ?? []).filter(
      (entry) => entry.actor === "sergeant" && entry.status === "discarded",
    );
    const shown = grantShown(detail);
    if (dropped.length > 0 && shown !== null && shown.requests_used >= shown.request_budget) {
      knownBug("last-sergeant-answer-dropped", {
        issue: "https://github.com/Reidond/stavka/issues/201",
      });
    }
    assert(
      dropped.length === 0,
      "paid-answer-is-not-discarded",
      `the sergeant's ${dropped.map((entry) => entry.id).join(", ")} was paid for and discarded`,
    );
  },
});
