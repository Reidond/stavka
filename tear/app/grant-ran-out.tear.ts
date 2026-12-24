// Pass 1. What the owner is told when a grant runs out in the middle of a match
// (`apps/stavka/README.md`, "The alarm"): from then on no model plays, and a
// grant that ran out is easily taken for one that goes on. The built app over
// the built Commander; the clock of the stack is moved from outside
// (`support/clock.ts`). There is no game host, which is a trouble of its own
// only while the alarm watches a session.
//
// - told-while-new: for fifteen minutes after its end, while the match it was
//   for still runs, the alarm names it, on the Sessions page and in `stavka
//   alarm`, and a run of the schedule fails.
// - no-news: a grant that ended after its match, or that was revoked, or under
//   which the owner had chosen the rules, is not told, and neither is one whose
//   game has gone; the run of the schedule is good then.
// - says-who-plays: it says whether the rules play or the game's own commander,
//   and what the owner can do.
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { accepted, HQ, type Seat, startMission } from "../support/owner-tab.ts";
import { FACTION, stavka, type Stack } from "../support/stack.ts";
import { Follow } from "../support/stavka-follow.ts";
import { Edge, settled, Tab } from "../support/war-room.ts";
import { deltaTick, type Detail, disconnect } from "../support/wire.ts";

const MINUTE_MS = 60_000;
/** How long the grants of this test last, and how long the end of one is news. */
const GRANT_MINUTES = 30;
const NEWS_MINUTES = 15;

type Act =
  /** The next match begins. */
  | { readonly op: "match"; readonly seat: Seat }
  | { readonly op: "grant"; readonly later: boolean }
  | { readonly op: "revoke" | "rules" }
  /** So much time passes, and the game ticks again, unless it has gone. */
  | { readonly op: "pass"; readonly minutes: 10 | 32 }
  /** The match ends, or the server goes away in the middle of it. */
  | { readonly op: "leave"; readonly reason: "mission_ended" | "server_shutdown" }
  | { readonly op: "stavka alarm" };

interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly edge: Edge;
  readonly tab: Tab;
  epoch: number;
  tickId: number;
  native: boolean;
  playing: boolean;
}

interface Snap {
  readonly summary: Detail["summary"] | null;
  /** The minutes since the grant ran out; `null` without one that has. */
  readonly over: number | null;
  /** What the alarm says of the grant, and whether the Sessions page says the same. */
  readonly told: string | null;
  readonly onPage: boolean;
  readonly watched: number;
  readonly outcome: string;
}

const path = (trial: Trial) => `/sessions/${trial.session}/factions/${FACTION}`;

const summaryOf = async (trial: Trial): Promise<Detail["summary"] | null> =>
  trial.epoch === 0
    ? null
    : ((await trial.stack.operator("GET", path(trial))).body as Detail).summary;

const OF_THE_GRANT = /[^.]*: the grant ran out.*/;

const tick = async (trial: Trial): Promise<void> => {
  const { epoch, tickId, stack, session, native } = trial;
  const delta = deltaTick({ epoch, tickId: tickId + 1, sinceTick: tickId });
  await accepted(
    "a tick",
    stack.game("tick", {
      ...delta,
      session_id: session,
      ...(native ? { changes: { ...delta.changes, hq: HQ } } : {}),
    }),
  );
  trial.tickId += 1;
};

const evening = host<Trial, Act, string | null, Snap>({
  async open() {
    const stack = await stavka({}, true);
    const session = stack.nextSession();
    const edge = await Edge.open(stack, session);
    const tab = await Tab.open(`${edge.origin}/`);
    return { stack, session, edge, tab, epoch: 0, tickId: 0, native: false, playing: false };
  },
  async act(trial, action) {
    const { stack, session } = trial;
    switch (action.op) {
      case "match":
        await startMission(trial, action.seat);
        Object.assign(trial, { tickId: 0, native: action.seat === "native", playing: true });
        break;
      case "grant":
        await accepted(
          "the grant",
          stack.operator("PUT", `${path(trial)}/grant`, {
            mission_epoch: trial.epoch,
            request_budget: 1000,
            expires_at_ms: stack.now() + GRANT_MINUTES * MINUTE_MS,
            ...(action.later ? { later_missions: true } : {}),
          }),
        );
        break;
      case "revoke":
        await accepted("the revoke", stack.operator("DELETE", `${path(trial)}/grant`));
        break;
      case "rules":
        await accepted("rules", stack.operator("PUT", `${path(trial)}/mode`, { mode: "rule" }));
        break;
      case "pass":
        stack.clock?.forward(action.minutes * 60);
        if (trial.playing) await tick(trial);
        break;
      case "leave":
        await accepted(
          "disconnect",
          stack.game("disconnect", {
            ...disconnect(trial.epoch, action.reason),
            session_id: session,
          }),
        );
        trial.playing = false;
        break;
      case "stavka alarm": {
        const run = await Follow.start(stack, ["alarm"]);
        while (run.exit === null) await new Promise((done) => setTimeout(done, 10));
        await run.close();
        if (run.exit !== 0) throw new Error(run.stderr);
        return OF_THE_GRANT.exec(run.stdout)?.[0] ?? null;
      }
    }
    return null;
  },
  async settle(trial) {
    await trial.stack.quiet(async () => {
      const summary = await summaryOf(trial);
      return JSON.stringify([summary?.mode, summary?.connected, summary?.grant?.requests_used]);
    });
  },
  async observe(trial) {
    const summary = await summaryOf(trial);
    const { watched, troubles } = (await trial.stack.operator("GET", "/alarm")).body as {
      watched: ReadonlyArray<unknown>;
      troubles: ReadonlyArray<{ readonly name: string; readonly message: string }>;
    };
    const outcome = await trial.stack.scheduledRun();
    await trial.tab.press("Refresh");
    await settled(trial);
    const { text } = await trial.tab.look();
    const told = troubles.find(({ name }) => name === "grant")?.message ?? null;
    const until = (summary?.grant as { expires_at_ms?: number } | null | undefined)?.expires_at_ms;
    const over = until === undefined ? null : (trial.stack.now() - until) / MINUTE_MS;
    return {
      summary,
      over: over === null || over < 0 ? null : over,
      told,
      onPage: told === null ? !text.includes("the grant ran out") : text.includes(told),
      watched: watched.length,
      outcome,
    };
  },
  async close(trial) {
    await trial.tab.close();
    await trial.edge.close();
    if (trial.epoch > 0) await trial.stack.operator("DELETE", `${path(trial)}/grant`);
    if (trial.playing) {
      await trial.stack.game("disconnect", {
        ...disconnect(trial.epoch, "trial_over"),
        session_id: trial.session,
      });
    }
  },
});

/** Whether the match the grant ran out in still runs, and it was not long ago. */
const isNews = ({ summary, over }: Snap): boolean =>
  summary !== null &&
  over !== null &&
  over < NEWS_MINUTES &&
  summary.connected &&
  !summary.mission_ended &&
  summary.grant?.mission_epoch === summary.mission_epoch &&
  summary.grant.rules !== true;

export default test<Act, object, { evening: typeof evening }>({
  id: "app-grant-ran-out",
  maxSteps: 9,
  hosts: { evening },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.evening as Snap | undefined;
    const summary = snap?.summary ?? null;
    if (summary === null || !summary.connected) {
      return [
        choice<Act>({ op: "match", seat: "squads" }, 2),
        choice<Act>({ op: "match", seat: "native" }, 2),
        ...(summary === null ? [] : [choice<Act>({ op: "pass", minutes: 10 })]),
      ];
    }
    const live = summary.grant !== null && snap?.over === null;
    return [
      choice<Act>({ op: "grant", later: false }, live ? 1 : 3),
      choice<Act>({ op: "grant", later: true }, live ? 1 : 3),
      ...(summary.grant === null ? [] : [choice<Act>({ op: "revoke" })]),
      // Of a grant for one mission the Commander does not say that the owner chose the rules.
      ...(live && summary.grant?.later_missions === true ? [choice<Act>({ op: "rules" })] : []),
      choice<Act>({ op: "pass", minutes: 32 }, live ? 6 : 1),
      choice<Act>({ op: "pass", minutes: 10 }, 2),
      choice<Act>({ op: "leave", reason: "mission_ended" }),
      choice<Act>({ op: "leave", reason: "server_shutdown" }),
      choice<Act>({ op: "stavka alarm" }, 2),
    ];
  },
  act(w, action) {
    w.hosts.evening.send(action);
  },
  reply(w, sent, raw) {
    if ((sent.action as Act).op !== "stavka alarm") return;
    const { evening: before } = w.snapshots;
    expect(raw !== null, "told-while-new").toEqual(isNews(before));
  },
  check(w) {
    const snap = w.snapshots.evening;
    const { summary, over, told, onPage, watched, outcome } = snap;
    // With a grant that has time left, or used up, the alarm has more to say (`alarm.tear.ts`).
    if (summary === null || (summary.grant !== null && over === null)) return;
    const news = isNews(snap);
    expect({ told: told !== null, onPage }, news ? "told-while-new" : "no-news").toEqual({
      told: news,
      onPage: true,
    });
    expect({ watched, outcome }, news ? "told-while-new" : "no-news").toEqual(
      news ? { watched: 1, outcome: "exception" } : { watched: 0, outcome: "ok" },
    );
    if (told === null) return;
    const native = summary.hq_mode === true;
    expect(
      {
        rules: told.includes("The rule commander has the session"),
        game: told.includes("The game's AI commander has the seat"),
        renew: told.includes("Renew the grant"),
      },
      "says-who-plays",
    ).toEqual({ rules: !native, game: native, renew: true });
  },
});
