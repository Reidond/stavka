// Pass 1. A mission epoch is the game host's clock in seconds or less, and a
// session never goes back to a lower one (`packages/protocol/README.md`, "The
// session a game names"). So the Commander takes no epoch more than a day
// ahead of its own clock, from a connect or from a tick: one such epoch would
// shut every later game process out of the session.
//
// - epoch-by-the-clock: a connect or a tick is accepted, refused as stale
//   (409) or refused as ahead of the clock (400), as the rule says.
// - epoch-shown-is-the-last-accepted: the epoch the owner sees is the highest
//   one that was accepted, and never one that was refused.
import { type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";

import { FACTION, type Stack, stavka } from "../support/stack.ts";
import { connect, errorCode, fullTick, group } from "../support/wire.ts";

const DAY = 86_400;

/** An epoch: a number of its own, or seconds from the clock as the trial began. */
const AT = {
  "an unstamped 1": { is: 1 },
  "an hour ago": { fromClock: -3600 },
  "the clock": { fromClock: 0 },
  "in an hour": { fromClock: 3600 },
  "two minutes short of a day": { fromClock: DAY - 120 },
  "two minutes past a day": { fromClock: DAY + 120 },
  "the last 32-bit second": { is: 2_147_483_647 },
  "the largest integer": { is: Number.MAX_SAFE_INTEGER },
} as const;
type At = keyof typeof AT;
const ORDER = Object.keys(AT) as ReadonlyArray<At>;
/** From here on an epoch is more than a day ahead. */
const AHEAD = ORDER.indexOf("two minutes past a day");

interface Send {
  readonly call: "connect" | "tick";
  readonly at: At;
  readonly tickId: number;
}

interface Answer {
  readonly status: number;
  readonly code: string | null;
  /** The epoch of the session as the owner sees it; `null` while there is no session. */
  readonly shown: At | "another" | null;
}

interface Trial {
  readonly stack: Stack;
  readonly session: string;
  /** The clock in seconds as the trial began. */
  readonly clock: number;
}

const epochOf = (trial: Trial, at: At): number => {
  const epoch = AT[at];
  return "is" in epoch ? epoch.is : trial.clock + epoch.fromClock;
};

const shownEpoch = async (trial: Trial): Promise<number | null> => {
  const detail = await trial.stack.operator(
    "GET",
    `/sessions/${trial.session}/factions/${FACTION}`,
  );
  const epoch = (detail.body as { summary?: { mission_epoch?: unknown } } | null)?.summary
    ?.mission_epoch;
  return detail.status === 200 && typeof epoch === "number" ? epoch : null;
};

const game = host<Trial, Send, Answer, Record<string, never>>({
  async open() {
    const stack = await stavka();
    return { stack, session: stack.nextSession(), clock: Math.floor(Date.now() / 1000) };
  },
  async act(trial, sent) {
    const epoch = epochOf(trial, sent.at);
    const body =
      sent.call === "connect"
        ? connect(epoch)
        : fullTick({ epoch, tickId: sent.tickId, groups: [group("g-alpha")] });
    const reply = await trial.stack.game(sent.call, { ...body, session_id: trial.session });
    const shown = await shownEpoch(trial);
    return {
      status: reply.status,
      code: errorCode(reply),
      shown:
        shown === null ? null : (ORDER.find((at) => epochOf(trial, at) === shown) ?? "another"),
    };
  },
  observe: () => Promise.resolve({}),
  async close(trial) {
    // A disconnect stops the session's alarms; the next trial has its own session.
    const epoch = await shownEpoch(trial);
    if (epoch === null) return;
    await trial.stack.game("disconnect", {
      protocol_version: 1,
      session_id: trial.session,
      faction: FACTION,
      mission_epoch: epoch,
      reason: "trial_over",
    });
  },
});

interface State {
  /** The highest epoch accepted so far. */
  top: At | null;
  /** The next tick id in that epoch. */
  next: number;
  expected: { status: number; code: string | null };
}

export default test<
  { readonly call: "connect" | "tick"; readonly at: At },
  State,
  { game: typeof game }
>({
  id: "commander-epoch-clock",
  maxSteps: 8,
  hosts: { game },
  state: () => ({ top: null, next: 0, expected: { status: 200, code: null } }),
  choices: (): Choice<{ readonly call: "connect" | "tick"; readonly at: At }>[] =>
    ORDER.flatMap((at) => [choice({ call: "connect", at }), choice({ call: "tick", at })]),
  act(w, action) {
    const { state } = w;
    const rank = ORDER.indexOf(action.at);
    const top = state.top === null ? -1 : ORDER.indexOf(state.top);
    let tickId = state.next;
    if (rank >= AHEAD) {
      state.expected = { status: 400, code: "BAD_REQUEST" };
    } else if (rank < top) {
      state.expected = { status: 409, code: "STALE_EPOCH" };
    } else {
      state.expected = { status: 200, code: null };
      if (rank > top) {
        state.top = action.at;
        state.next = 0;
        tickId = 0;
      }
      if (action.call === "tick") state.next = tickId + 1;
    }
    w.hosts.game.send({ ...action, tickId });
  },
  reply(w, _sent, raw) {
    const answer = raw as Answer;
    expect({ status: answer.status, code: answer.code }, "epoch-by-the-clock").toEqual(
      w.state.expected,
    );
    expect(answer.shown, "epoch-shown-is-the-last-accepted").toEqual(w.state.top);
  },
  check() {},
});
