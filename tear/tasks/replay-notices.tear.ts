// Pass 1. The Commander's replay evaluation (`AGENTS.md`: "Run `pnpm verify`
// and `pnpm eval -- --replay` before commit") is what notices a change of what
// the Commander does in a recorded session or an engine capture, and of what
// the model is asked. A check that lets everything pass looks the same as one
// that found nothing, so a recording that says something else must fail it.
//
// - passes-only-what-the-recording-says: it passes the recording as it is, and
//   none in which one thing is changed.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { CHANGES, type Outcome, RECORDINGS, recorded, type Replay } from "./support/recorded.ts";

const task = recorded();

export default test<Replay, { asked: Replay | null }, { task: typeof task }>({
  id: "tasks-replay-notices",
  // A run takes a second or two.
  maxSteps: 4,
  hosts: { task },
  state: () => ({ asked: null }),
  choices: (): Choice<Replay>[] => [
    generated<Replay>(
      "eval",
      g.object({ recording: g.element(RECORDINGS), changed: g.element(CHANGES) }) as never,
    ),
  ],
  act(w, asked) {
    w.state.asked = asked;
    w.hosts.task.send(asked);
  },
  reply(w, _sent, raw) {
    const { changed } = w.state.asked as Replay;
    const { exit, printed } = raw as Outcome;
    expect(
      { passed: exit === 0, says: /commander replay failed/.test(printed) },
      "passes-only-what-the-recording-says",
    ).toEqual({ passed: changed === "nothing", says: changed !== "nothing" });
  },
});
