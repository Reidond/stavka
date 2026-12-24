// Pass 1. The mission epoch the game host's image gives each server process
// (`host/README.md` "The mission epoch"): the Commander takes every match of
// every process, whatever the host's clock did before and however many matches
// the processes before played, as long as the clock is not more than a day
// ahead at the start.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, DAY, server, type Started } from "./support/server.ts";

const HOUR = 3600;
/** Local time taken for UTC; tomorrow's date; a wrong date; and an empty battery's date. */
const WRONG = [2 * HOUR, -2 * HOUR, DAY, 10 * DAY, -3650 * DAY];

const host = server();

export default test<Call, { wrong: number | null }, { host: typeof host }>({
  id: "host-mission-epoch",
  maxSteps: 8,
  hosts: { host },
  // What is wrong with this host's clock, once it was wrong.
  state: () => ({ wrong: null }),
  choices(w): Choice<Call>[] {
    const { ahead } = w.snapshots.host;
    const clocks = w.state.wrong === null ? WRONG : [ahead === 0 ? w.state.wrong : 0];
    return [
      ...[0, 1, 5].map((matches) => choice<Call>({ as: "start", matches })),
      ...clocks.map((to) => choice<Call>({ as: "clock", ahead: to })),
    ];
  },
  act(w, action) {
    if (action.as === "clock" && action.ahead !== 0) w.state.wrong = action.ahead;
    w.hosts.host.send(action);
  },
  reply(w, sent, raw) {
    if ((sent.action as Call).as !== "start" || w.snapshots.host.ahead > DAY) return;
    expect((raw as Started).refused, "every-match-is-taken").toEqual([]);
  },
});
