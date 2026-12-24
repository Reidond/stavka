// Pass 1. The list of sessions is where the owner finds a game that plays, and
// where "Stop all AI" and the alarm find a grant. It lists every connected
// session first, then the others with a grant that lasts, and only then the
// rest, the newest 200 (`packages/commander-api/README.md`, "`listSessions`"),
// so no number of other sessions takes one of the first two kinds off it.
//
// - playing-is-listed: a session whose last tick is under half a minute old is
//   on the list, whatever else connected since.
// - granted-is-listed: so is one whose game has stopped, with its grant, while a
//   grant for the evening lasts, whatever else connected and stopped since.
// - the-last-to-stop-is-listed: of the rest it is the newest that stay, so one
//   that has just stopped is on the list.
// - connected-first: no session that reads as not connected stands before one
//   that reads as connected.
import { type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";

import { FACTION, type Stack, stavka } from "../support/stack.ts";
import { connect, disconnect, fullTick, group } from "../support/wire.ts";

/** More than the list holds of sessions that are not connected. */
const CROWD = 205;

type Send =
  /** The trial's own game sends its next tick. */
  | { readonly op: "tick" }
  /** Other games connect, all at once; with `ticks` each also sends one tick. */
  | { readonly op: "crowd"; readonly ticks: boolean }
  /** Those games stop, all at once. */
  | { readonly op: "leave" }
  /** Another game of the trial connects, ticks and stops; `granted`: under a grant for the evening. */
  | { readonly op: "stopped"; readonly granted: boolean };

interface Answer {
  /** Whether every request of the action was accepted. */
  readonly accepted: boolean;
  /** Whether the trial's own game sent a tick in the last half minute. */
  readonly playing: boolean;
  readonly listed: boolean;
  /** The stopped sessions with a grant that are not on the list with it. */
  readonly lost: ReadonlyArray<string>;
  /** Whether the session that stopped in this step is on the list; `null` when none did. */
  readonly last: boolean | null;
  /** How many rows that read as not connected stand before one that reads as connected. */
  readonly misplaced: number;
}

interface Trial {
  readonly stack: Stack;
  readonly own: string;
  /** The epoch in which the trial's crowds connect. */
  readonly epoch: number;
  next: number;
  heardAt: number | null;
  /** The other sessions of the trial that are still connected. */
  others: string[];
  /** Those that stopped with a grant. */
  readonly granted: string[];
  made: number;
  crowds: number;
}

/**
 * The trials of this process so far. The crowds are the same sessions in each
 * of them: new ones every time would be thousands, over a gigabyte in memory.
 */
let trials = 0;

const on = (session: string, body: object) => ({ ...body, session_id: session });
const tickOf = (tickId: number, epoch = 1) =>
  fullTick({ epoch, tickId, groups: [group("g-alpha")] });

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
    trials += 1;
    return {
      stack,
      own,
      epoch: trials,
      next: 0,
      heardAt: null,
      others: [],
      granted: [],
      made: 0,
      crowds: 0,
    };
  },
  async act(trial, sent) {
    const { stack, own, epoch } = trial;
    let accepted: boolean;
    let last: string | null = null;
    if (sent.op === "tick") {
      accepted = (await stack.game("tick", on(own, tickOf(trial.next)))).status === 200;
      trial.next += 1;
      if (accepted) trial.heardAt = Date.now();
    } else if (sent.op === "stopped") {
      trial.made += 1;
      const session = `${own}-stopped-${trial.made}`;
      last = session;
      const replies = [
        await stack.game("connect", on(session, connect(1))),
        await stack.game("tick", on(session, tickOf(0))),
        ...(sent.granted
          ? [
              await stack.operator("PUT", `/sessions/${session}/factions/${FACTION}/grant`, {
                mission_epoch: 1,
                request_budget: 5,
                expires_at_ms: Date.now() + 3_600_000,
                later_missions: true,
              }),
            ]
          : []),
        await stack.game("disconnect", on(session, disconnect(1, "shutdown"))),
      ];
      accepted = replies.every((reply) => reply.status === 200);
      if (sent.granted) trial.granted.push(session);
    } else if (sent.op === "leave") {
      accepted = await each(trial.others, (session) =>
        stack.game("disconnect", on(session, disconnect(epoch, "shutdown"))),
      );
      trial.others = [];
    } else {
      trial.crowds += 1;
      const crowd = Array.from({ length: CROWD }, (_, at) => `crowd-${trial.crowds}-${at}`);
      trial.others.push(...crowd);
      accepted = await each(crowd, (session) => stack.game("connect", on(session, connect(epoch))));
      if (sent.ticks) {
        accepted &&= await each(crowd, (session) =>
          stack.game("tick", on(session, tickOf(0, epoch))),
        );
      }
    }
    const list = await stack.operator("GET", "/sessions");
    const rows = (
      list.body as {
        sessions?: ReadonlyArray<{ session_id: string; connected: boolean; grant: unknown }>;
      }
    ).sessions;
    const lastConnected = rows?.map((row) => row.connected).lastIndexOf(true) ?? -1;
    return {
      accepted: accepted && list.status === 200,
      playing: trial.heardAt !== null && Date.now() - trial.heardAt < 30_000,
      listed: rows?.some((row) => row.session_id === own) ?? false,
      lost: trial.granted.filter(
        (session) => rows?.find((row) => row.session_id === session)?.grant == null,
      ),
      last: last === null ? null : (rows?.some((row) => row.session_id === last) ?? false),
      misplaced: rows?.slice(0, lastConnected + 1).filter((row) => !row.connected).length ?? 0,
    };
  },
  observe: () => Promise.resolve({}),
  async close(trial) {
    // A disconnect stops a session's alarms and takes it out of the next trial's connected rows.
    const leave = (epoch: number) => (session: string) =>
      trial.stack.game(
        "disconnect",
        on(session, { ...disconnect(epoch, "trial_over"), faction: FACTION }),
      );
    await leave(1)(trial.own);
    await each(trial.others, leave(trial.epoch));
    await trial.stack.evict();
  },
});

export default test<
  Send,
  { ticked: boolean; crowds: number; here: boolean },
  { game: typeof game }
>({
  id: "commander-sessions-crowd",
  maxSteps: 6,
  hosts: { game },
  state: () => ({ ticked: false, crowds: 0, here: false }),
  choices: (w): Choice<Send>[] =>
    w.state.ticked
      ? [
          choice<Send>({ op: "tick" }),
          choice<Send>({ op: "stopped", granted: false }),
          choice<Send>({ op: "stopped", granted: true }, 2),
          ...(w.state.here ? [choice<Send>({ op: "leave" }, 4)] : []),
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
    if (action.op === "crowd" || action.op === "leave") w.state.here = action.op === "crowd";
    w.hosts.game.send(action);
  },
  reply(_w, _sent, raw) {
    const answer = raw as Answer;
    expect(answer.accepted, "accepted").toEqual(true);
    if (answer.playing) expect(answer.listed, "playing-is-listed").toEqual(true);
    expect(answer.lost, "granted-is-listed").toEqual([]);
    if (answer.last !== null) expect(answer.last, "the-last-to-stop-is-listed").toEqual(true);
    expect(answer.misplaced, "connected-first").toEqual(0);
  },
  check() {},
});
