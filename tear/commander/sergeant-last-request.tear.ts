// Pass 1. The last request of a grant's budget, asked by a sergeant
// (`PRODUCT.md` section 5.3, "AI is opt-in per mission"): it is paid when it
// is sent, so its answer is the owner's to have, whatever the game reports
// meanwhile. `grant-last-request.tear.ts` says the same of the general. The
// answers are scripted, because a sergeant's call is cancelled after 2 s, and
// come late, so that the game reports while the call is open.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grantShown } from "./llm.ts";
import { grant } from "./provider.ts";
import { CARRY_ON, LATE_MS, script } from "./scripted.ts";

type Act =
  /** The provider's answers for the whole trial: the first action of every trial. */
  | { readonly op: "script" }
  /** One squad by the headquarters with an enemy 100 m away, always the same. */
  | { readonly op: "tick" }
  | { readonly op: "grant"; readonly budget: number };

interface State {
  game: Game;
  scripted: boolean;
}

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-last-request",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), scripted: false }),
  choices(w): Choice<Act>[] {
    if (!w.state.scripted) return [choice<Act>({ op: "script" })];
    if (w.state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (grantShown(w.snapshots.stavka.detail) === null) {
      return [1, 2, 5].map((budget) => choice<Act>({ op: "grant", budget }, budget === 1 ? 3 : 1));
    }
    return [choice<Act>({ op: "tick" })];
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "script") {
      w.state.scripted = true;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(CARRY_ON, "press", LATE_MS) });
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
    if ((sent.action as Call).as === "wait") return;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    const dropped = (detail?.decisions ?? []).filter(
      (entry) => entry.actor === "sergeant" && entry.status === "discarded",
    );
    assert(
      dropped.length === 0,
      "paid-answer-is-not-discarded",
      `the sergeant's ${dropped.map((entry) => entry.id).join(", ")} was paid for and discarded`,
    );
  },
});
