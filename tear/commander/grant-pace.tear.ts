// Pass 1. A grant lasts (`PRODUCT.md` section 5.3, "Under fire the general is
// paced to its grant"): "by a share of the grant's time the requests used may
// not exceed six plus the same share of the budget", however eager the general
// and however fast the model. The sergeants "are asked in at most one classify
// round a minute", "one request for up to six squads". Every look of either is
// a call here, the grant is for an hour, and a trial is over in seconds. The
// sergeants' answers are scripted, because their call is cancelled after 2 s.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame, SQUADS } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, grantShown } from "./llm.ts";
import { decision, grant, tierOf } from "./provider.ts";
import { sergeants } from "./scripted.ts";

type Act =
  /** The sergeants' answers for the whole trial, too unsure to be acted on: its first action. */
  | { readonly op: "script" }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  scripted: boolean;
}

const HOUR = 3_600_000;

/** Both squads have an enemy 100 m away. */
const FIGHT = {
  groups: SQUADS,
  contacts: SQUADS.map(({ id, position: [x, y, z] }) => contact(`e-${id}`, id, [x + 100, y, z])),
};

const stack = stavkaHost({
  ...GENERAL_ALWAYS_CALLS,
  GENERAL_UNDER_FIRE_SECONDS: "0",
  SERGEANT_HEARTBEAT_SECONDS: "0.1",
});

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-pace",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), scripted: false }),
  choices(w): Choice<Act>[] {
    if (!w.state.scripted) return [choice<Act>({ op: "script" })];
    if (w.state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (grantShown(w.snapshots.stavka.detail) === null) {
      return [choice<Act>({ op: "grant" })];
    }
    const asked = w.calls.filter((call) => tierOf(call) !== "heavy");
    return [
      choice<Act>({ op: "tick" }),
      ...asked.map((call) => choice<Act>({ op: "answer", call: call.id }, 15)),
    ];
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "script") {
      w.state.scripted = true;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: [sergeants("hold", 0.4)] });
    } else if (action.op === "tick") w.hosts.stavka.send(full(game, FIGHT));
    else if (action.op === "grant") w.hosts.stavka.send(grant(game.epoch, 40, HOUR));
    else {
      const call = w.calls.find((open) => open.id === action.call);
      if (call !== undefined) w.services["llm"]?.reply(call.id, decision([]));
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const shown = grantShown(w.snapshots.stavka.detail);
    if (shown === null) return;
    const rounds = w.snapshots.stavka.scripted.length;
    assert(
      rounds <= 1,
      "one-round-of-sergeants-a-minute",
      `the sergeants of two squads were asked ${rounds} times within seconds`,
    );
    // A minute of the hour, which no trial lasts, is a sixtieth of the budget.
    const allowed = Math.floor(6 + shown.request_budget / 60);
    assert(
      shown.requests_used <= allowed,
      "requests-do-not-run-ahead-of-the-grant",
      `${shown.requests_used} of ${shown.request_budget} requests are used in the first minute of an hour's grant, which pays for ${allowed}`,
    );
  },
});
