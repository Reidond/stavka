// Pass 1. A grant lasts (`PRODUCT.md` section 5.3, "Under fire the general is
// paced to its grant"): "by a share of the grant's time the requests used may
// not exceed six plus the same share of the budget", however eager the general
// and however fast the model. The sergeants "are asked in at most one classify
// round a minute", "one request for up to six squads", and only when the pace
// leaves one more for the general (`services/commander/README.md`, "a sergeant
// round one besides the general's"). Every look of either is a call here, the
// grant is for an hour, and a trial is over in seconds, but for one jump of the
// clock that pays for one request more. The sergeants' answers are scripted,
// because their call is cancelled after 2 s.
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
  /** So much time passes that the grant pays for one request more, and the game reports. */
  | { readonly op: "later" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  scripted: boolean;
  /** The rounds of sergeants before the clock was moved. */
  before: number | null;
}

const HOUR = 3_600_000;
/** The requests a grant pays for at once, and its budget. */
const BURST = 6;
const BUDGET = 40;
/** 1.1 requests of that budget. */
const LATER_SECONDS = 100;

/** Both squads have an enemy 100 m away. */
const FIGHT = {
  groups: SQUADS,
  contacts: SQUADS.map(({ id, position: [x, y, z] }) => contact(`e-${id}`, id, [x + 100, y, z])),
};

const stack = stavkaHost(
  { ...GENERAL_ALWAYS_CALLS, GENERAL_UNDER_FIRE_SECONDS: "0", SERGEANT_HEARTBEAT_SECONDS: "0.1" },
  undefined,
  true,
);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-grant-pace",
  maxSteps: 11,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), scripted: false, before: null }),
  choices(w): Choice<Act>[] {
    if (!w.state.scripted) return [choice<Act>({ op: "script" })];
    if (w.state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const shown = grantShown(w.snapshots.stavka.detail);
    if (shown === null) return [choice<Act>({ op: "grant" })];
    const asked = w.calls.filter((call) => tierOf(call) !== "heavy");
    return [
      choice<Act>({ op: "tick" }),
      ...(w.state.before === null && shown.requests_used >= BURST
        ? [choice<Act>({ op: "later" }, 15)]
        : []),
      ...asked.map((call) => choice<Act>({ op: "answer", call: call.id }, 15)),
    ];
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "script") {
      w.state.scripted = true;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: [sergeants("hold", 0.4)] });
    } else if (action.op === "later") {
      w.state.before = w.snapshots.stavka.scripted.length;
      w.hosts.stavka.send({ as: "clock", seconds: LATER_SECONDS });
      w.hosts.stavka.send(full(game, FIGHT));
    } else if (action.op === "tick") w.hosts.stavka.send(full(game, FIGHT));
    else if (action.op === "grant") w.hosts.stavka.send(grant(game.epoch, BUDGET, HOUR));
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
    const { before } = w.state;
    const rounds = w.snapshots.stavka.scripted.length;
    if (before === null) {
      assert(
        rounds <= 1,
        "one-round-of-sergeants-a-minute",
        `the sergeants of two squads were asked ${rounds} times within seconds`,
      );
    } else {
      assert(
        rounds === before,
        "the-last-request-is-the-generals",
        `the grant paid for one request more, and the sergeants' rounds went from ${before} to ${rounds}`,
      );
    }
    // A minute of the hour, which no trial lasts beside the jump, is a sixtieth of the budget.
    const minutes = 1 + (before === null ? 0 : LATER_SECONDS / 60);
    const allowed = Math.floor(BURST + (shown.request_budget * minutes) / 60);
    assert(
      shown.requests_used <= allowed,
      "requests-do-not-run-ahead-of-the-grant",
      `${shown.requests_used} of ${shown.request_budget} requests are used in the first ${minutes.toFixed(1)} minutes of an hour's grant, which pays for ${allowed}`,
    );
  },
});
