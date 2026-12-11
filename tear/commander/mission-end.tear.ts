// Pass 1. The end of a mission (`PRODUCT.md` section 5.4, "The debrief"): the
// owner ends it from the war room or the game says `mission_ended` on
// disconnect; a debrief is stored; "the owner's end also stops the Commander
// deciding for the rest of that epoch". The game may come back in the same
// epoch (a reconnect) or in the next one (a restart).
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  deltaTick,
  type Detail,
  disconnect,
  fullTick,
  group,
  sequence,
  tickReply,
} from "../support/wire.ts";

type Act =
  /** A full snapshot; `squads` picks who is alive, so the rule commander has something to decide. */
  | { readonly op: "full"; readonly squads: number }
  | { readonly op: "delta" }
  /** The owner's "End mission". */
  | { readonly op: "end" }
  /** The game's own end: `disconnect` with reason `mission_ended`. */
  | { readonly op: "game-end" }
  /** `connect` again in the same epoch, as the addon does after a lost connection. */
  | { readonly op: "reconnect" }
  /** `connect` with the next epoch. */
  | { readonly op: "restart" };

const SQUADS: ReadonlyArray<ReadonlyArray<string>> = [
  ["g-alpha", "g-bravo"],
  ["g-charlie", "g-delta"],
  ["g-echo"],
];

interface State {
  epoch: number;
  next: number;
  acked: number | null;
  /** The epoch the owner ended, and the last decision the war room showed once that had settled. */
  ended: { epoch: number; lastDecision: number; step: number } | null;
  /** The epoch in which some end (the owner's or the game's) was acknowledged. */
  debriefDue: number | null;
  /** The step of the last `connect` the game sent in the epoch it was already in. */
  reconnectStep: number;
}

const RECONNECT_ISSUE = "https://github.com/Reidond/stavka/issues/57";

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const lastDecision = (detail: Detail, epoch: number): number =>
  Math.max(
    0,
    ...detail.decisions
      .filter((decision) => decision.id.startsWith(`d${epoch}-`))
      .map((decision) => sequence(decision.id)),
  );

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-mission-end",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({
    epoch: 1,
    next: 0,
    acked: null,
    ended: null,
    debriefDue: null,
    reconnectStep: -1,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "full", squads: 0 }, 2),
      choice<Act>({ op: "full", squads: 1 }, 2),
      choice<Act>({ op: "full", squads: 2 }),
      choice<Act>({ op: "end" }, 2),
      choice<Act>({ op: "game-end" }),
      choice<Act>({ op: "reconnect" }, 2),
      choice<Act>({ op: "restart" }),
    ];
    if (w.state.acked !== null) out.push(choice<Act>({ op: "delta" }, 2));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "full":
        send({
          as: "game",
          call: "tick",
          body: fullTick({
            epoch: state.epoch,
            tickId: state.next,
            groups: (SQUADS[action.squads] ?? []).map((id, index) => group(id, index)),
          }),
        });
        state.next += 1;
        return;
      case "delta":
        if (state.acked === null) return;
        send({
          as: "game",
          call: "tick",
          body: deltaTick({ epoch: state.epoch, tickId: state.next, sinceTick: state.acked }),
        });
        state.next += 1;
        return;
      case "end":
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/end",
          body: { mission_epoch: state.epoch },
        });
      case "game-end":
        return send({
          as: "game",
          call: "disconnect",
          body: disconnect(state.epoch, "mission_ended"),
        });
      case "reconnect":
        state.reconnectStep = w.step;
        return send({ as: "game", call: "connect", body: connect(state.epoch) });
      case "restart":
        state.epoch += 1;
        state.next = 0;
        state.acked = null;
        return send({ as: "game", call: "connect", body: connect(state.epoch) });
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (answer.status !== 200 || call.as === "wait") return;
    const epoch = call.body?.["mission_epoch"] as number;
    if (call.as === "game" && call.call === "tick") {
      if (tickReply(answer) !== null && epoch === state.epoch) {
        state.acked = Math.max(state.acked ?? -1, call.body["tick_id"] as number);
      }
      return;
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    const ends =
      (call.as === "operator" && call.path.endsWith("/end")) ||
      (call.as === "game" && call.call === "disconnect");
    // An end for a session the Commander has never seen stores nothing.
    if (ends && epoch === state.epoch && detail?.summary.mission_ended === true) {
      state.debriefDue = epoch;
    }
    if (call.as === "operator" && call.path.endsWith("/end") && detail !== null) {
      // The war room as it is after this round went quiet: whatever was being
      // decided while the click was on the wire is in it.
      if (state.ended?.epoch !== epoch) {
        state.ended = { epoch, lastDecision: lastDecision(detail, epoch), step: w.step };
      }
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const ended = state.ended;
    if (ended !== null && detail.summary.mission_epoch === ended.epoch && w.step > ended.step) {
      const last = lastDecision(detail, ended.epoch);
      // Known: a connect in the ended epoch lets the Commander decide again.
      if (last > ended.lastDecision && state.reconnectStep >= ended.step) {
        knownBug("reconnect-revives-ended-epoch", { issue: RECONNECT_ISSUE });
      }
      assert(
        last <= ended.lastDecision,
        "no-decision-after-owner-end",
        `decision d${ended.epoch}-${last} was made after the owner ended epoch ${ended.epoch} at d${ended.epoch}-${ended.lastDecision}`,
      );
    }
    if (state.debriefDue !== null && detail.summary.mission_epoch === state.debriefDue) {
      const debrief = w.snapshots.stavka.debrief as { markdown?: unknown } | null;
      assert(
        typeof debrief?.markdown === "string" && debrief.markdown.length > 0,
        "debrief-after-end",
        `no debrief is stored for epoch ${state.debriefDue} after its mission ended`,
      );
    }
  },
});
