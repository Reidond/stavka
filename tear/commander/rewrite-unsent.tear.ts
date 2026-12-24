// Pass 1. A rewrite whose call was never sent (`services/inference/README.md`,
// "Configuration"): inference sends a call from its alarm, an alarm can be
// late, and after 5 s the call fails as `not_started` with nothing sent to the
// provider. That was not the owner's one rewrite (`PRODUCT.md` section 5.3,
// "The debrief and the grant"): the debrief offers it again, and the next one
// is taken.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { end } from "./mission.ts";
import { arrive, type Arrived, arrived, debrief, tierOf } from "./provider.ts";

type Act =
  | { readonly op: "tick" | "end" | "rewrite" }
  /** The platform runs inference's alarms late from now on. */
  | { readonly op: "late" }
  /** Time passes: more than inference waits for its alarm. */
  | { readonly op: "wait" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  over: boolean;
  seen: Arrived;
  /** The alarms are late for the rewrite asked next. */
  late: boolean;
  /** A rewrite was asked with the alarms late; the wait for it is over; another was asked since. */
  unsent: "no" | "asked" | "waited" | "past";
  /** A model wrote the debrief. */
  written: boolean;
}

interface Shown {
  readonly status: string;
  readonly rewritable?: boolean;
  readonly model_error?: string;
}

/** Inference gives a call half its deadline to be sent, at most 5 s. */
const LATE_MS = 9_000;
const WAIT_MS = 6_500;

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rewrite-unsent",
  maxSteps: 8,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    over: false,
    seen: {},
    late: false,
    unsent: "no",
    written: false,
  }),
  choices(w): Choice<Act>[] {
    const { game, over, late, unsent, written } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!over) return [choice<Act>({ op: "end" })];
    const writing = w.calls.filter((call) => tierOf(call) === "heavy");
    if (writing.length > 0)
      return writing.map(({ id: call }) => choice<Act>({ op: "answer", call }));
    if (written) return [];
    // Its call waits for the alarm, or is on its way to the provider.
    const shown = w.snapshots.stavka.debrief as Shown | null;
    if (unsent === "asked" || shown?.status === "writing") return [choice<Act>({ op: "wait" })];
    return [
      choice<Act>({ op: "rewrite" }),
      ...(late || unsent !== "no" ? [] : [choice<Act>({ op: "late" }, 3)]),
    ];
  },
  act(w, action) {
    const { state } = w;
    arrive(state.seen, w.calls);
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "tick":
        return send(tick(state.game, { groups: SQUADS }));
      case "end":
        state.over = true;
        return send(end(state.game.epoch));
      case "late":
        state.late = true;
        return send({ as: "wait", ms: 0, lateAlarmsMs: LATE_MS });
      case "rewrite":
        if (state.late) state.unsent = "asked";
        else if (state.unsent === "waited") state.unsent = "past";
        state.late = false;
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: state.game.epoch },
        });
      case "wait":
        if (state.unsent === "asked") state.unsent = "waited";
        return send({ as: "wait", ms: WAIT_MS });
      case "answer":
        state.written = true;
        w.services["llm"]?.reply(action.call, debrief());
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    if (call.as !== "operator" || !call.path.endsWith("/rewrite")) return;
    assert(
      answer.status === 200,
      "a-rewrite-that-was-not-sent-is-not-used-up",
      `no model has answered a rewrite of this debrief, and one was answered ${JSON.stringify(answer)}`,
    );
  },
  check(w) {
    const { state } = w;
    if (state.unsent !== "waited") return;
    const shown = w.snapshots.stavka.debrief as Shown | null;
    if (shown === null || shown.status === "writing") return;
    // The model's own premise: the late alarm did keep the call from the provider.
    assert(
      !Object.values(arrived(w)).includes("heavy") && /not started/.test(shown.model_error ?? ""),
      "the-late-alarm-kept-the-call",
      `the alarms were late, and the debrief says ${JSON.stringify(shown.model_error)} with the calls ${JSON.stringify(arrived(w))}`,
    );
    assert(
      shown.rewritable === true,
      "a-rewrite-that-was-not-sent-is-not-used-up",
      `the rewrite's call was never sent, and the debrief offers ${shown.rewritable === true ? "a" : "no"} rewrite`,
    );
  },
});
