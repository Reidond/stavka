// Pass 1. The list of sessions is where the owner finds a game that plays, so
// no number of other sessions may take a playing one off it, and the connected
// ones stand first. The list is the 200 rows that changed last, which keeps
// neither: both invariants are known bugs (issue 240).
//
// - playing-is-listed: a session whose last tick is under half a minute old is
//   on the list, whatever else connected since.
// - connected-first: no session that reads as not connected stands before one
//   that reads as connected.
import { type Choice, choice, expect, host, knownBug, test } from "@anomaly/tear/mbt";

import { FACTION, type Stack, stavka } from "../support/stack.ts";
import { connect, disconnect, fullTick, group } from "../support/wire.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/240";

/** More than the list holds of sessions that are not connected. */
const CROWD = 205;

type Send =
  /** The trial's own game sends its next tick. */
  | { readonly op: "tick" }
  /** Other games connect, all at once; with `ticks` each also sends one tick. */
  | { readonly op: "crowd"; readonly ticks: boolean }
  /** Another game of the trial connects, ticks and stops. */
  | { readonly op: "stopped" };

interface Answer {
  /** Whether every request of the action was accepted. */
  readonly accepted: boolean;
  /** Whether the trial's own game sent a tick in the last half minute. */
  readonly playing: boolean;
  readonly listed: boolean;
  /** How many rows that read as not connected stand before one that reads as connected. */
  readonly misplaced: number;
}

interface Trial {
  readonly stack: Stack;
  readonly own: string;
  next: number;
  heardAt: number | null;
  /** The other sessions of the trial that are still connected. */
  readonly others: string[];
  made: number;
}

const on = (session: string, body: object) => ({ ...body, session_id: session });
const tickOf = (tickId: number) => fullTick({ epoch: 1, tickId, groups: [group("g-alpha")] });

/** Requests a few at a time, as many games would send them. */
const each = async (
  sessions: ReadonlyArray<string>,
  request: (session: string) => Promise<{ readonly status: number }>,
): Promise<boolean> => {
  let accepted = true;
  for (let at = 0; at < sessions.length; at += 25) {
    const replies = await Promise.all(sessions.slice(at, at + 25).map(request));
    accepted &&= replies.every((reply) => reply.status === 200);
  }
  return accepted;
};

const game = host<Trial, Send, Answer, Record<string, never>>({
  async open() {
    const stack = await stavka();
    const own = stack.nextSession();
    await stack.game("connect", on(own, connect(1)));
    return { stack, own, next: 0, heardAt: null, others: [], made: 0 };
  },
  async act(trial, sent) {
    const { stack, own } = trial;
    let accepted: boolean;
    if (sent.op === "tick") {
      accepted = (await stack.game("tick", on(own, tickOf(trial.next)))).status === 200;
      trial.next += 1;
      if (accepted) trial.heardAt = Date.now();
    } else if (sent.op === "stopped") {
      trial.made += 1;
      const session = `${own}-stopped-${trial.made}`;
      const replies = [
        await stack.game("connect", on(session, connect(1))),
        await stack.game("tick", on(session, tickOf(0))),
        await stack.game("disconnect", on(session, disconnect(1, "shutdown"))),
      ];
      accepted = replies.every((reply) => reply.status === 200);
    } else {
      trial.made += 1;
      const crowd = Array.from({ length: CROWD }, (_, at) => `${own}-crowd-${trial.made}-${at}`);
      trial.others.push(...crowd);
      accepted = await each(crowd, (session) => stack.game("connect", on(session, connect(1))));
      if (sent.ticks) {
        accepted &&= await each(crowd, (session) => stack.game("tick", on(session, tickOf(0))));
      }
    }
    const list = await stack.operator("GET", "/sessions");
    const rows = (
      list.body as { sessions?: ReadonlyArray<{ session_id: string; connected: boolean }> }
    ).sessions;
    const lastConnected = rows?.map((row) => row.connected).lastIndexOf(true) ?? -1;
    return {
      accepted: accepted && list.status === 200,
      playing: trial.heardAt !== null && Date.now() - trial.heardAt < 30_000,
      listed: rows?.some((row) => row.session_id === own) ?? false,
      misplaced: rows?.slice(0, lastConnected + 1).filter((row) => !row.connected).length ?? 0,
    };
  },
  observe: () => Promise.resolve({}),
  async close(trial) {
    // A disconnect stops a session's alarms and takes it out of the next trial's connected rows.
    await each([trial.own, ...trial.others], (session) =>
      trial.stack.game(
        "disconnect",
        on(session, { ...disconnect(1, "trial_over"), faction: FACTION }),
      ),
    );
  },
});

export default test<Send, { ticked: boolean; crowds: number }, { game: typeof game }>({
  id: "commander-sessions-crowd",
  maxSteps: 6,
  hosts: { game },
  state: () => ({ ticked: false, crowds: 0 }),
  choices: (w): Choice<Send>[] =>
    w.state.ticked
      ? [
          choice<Send>({ op: "tick" }),
          choice<Send>({ op: "stopped" }),
          // Two crowds in a trial are enough to follow one with the other kind.
          ...(w.state.crowds < 2
            ? [
                choice<Send>({ op: "crowd", ticks: false }, 2),
                choice<Send>({ op: "crowd", ticks: true }, 2),
              ]
            : []),
        ]
      : [choice<Send>({ op: "tick" })],
  act(w, action) {
    w.state.ticked = true;
    if (action.op === "crowd") w.state.crowds += 1;
    w.hosts.game.send(action);
  },
  reply(_w, _sent, raw) {
    const answer = raw as Answer;
    expect(answer.accepted, "accepted").toEqual(true);
    if (answer.playing && !answer.listed) knownBug("playing-is-listed", { issue: ISSUE });
    if (answer.playing) expect(answer.listed, "playing-is-listed").toEqual(true);
    if (answer.misplaced > 0) knownBug("connected-first", { issue: ISSUE });
    expect(answer.misplaced, "connected-first").toEqual(0);
  },
  check() {},
});
