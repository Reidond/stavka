// Pass 1. The game client's keyboard and mouse (`host/README.md` "Driving the
// game", `host/client/hand.py`): a list with a mistake in it moves nothing; a
// step that fails lets go of everything; one caller has the devices at a time;
// and nothing stays down once its caller is gone, also when it dies in the
// middle of a long press.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, hand, type Who } from "./support/hand.ts";

const game = hand();
const WHO: ReadonlyArray<Who> = ["one", "two"];

/** What is asked, and what of it stays down when it is done. */
const GOOD = {
  steps: ["down w", "click left 20", "turn 90 0 30", "text  a"],
  turned: 90,
  stays: "w",
  /** The button, a space, an a: a password may begin with a space. */
  pressed: "272 57 30",
};
const W = 17;
/** The first step is good: it must not be done before the last is read. */
const BAD = ["down shift", "turn 40 0", "click sideways"];
/** It needs a picture of the display, which the stand-in does not give. */
const FAILS = ["down ctrl", "settle 50"];
const LONG = ["down shift", "hold s 60000"];

export default test<Call, undefined, { game: typeof game }>({
  id: "host-client-hand",
  maxSteps: 9,
  hosts: { game },
  choices(w): Choice<Call>[] {
    const { busy, callers } = w.snapshots.game;
    return WHO.flatMap((who): Choice<Call>[] => [
      ...(busy.includes(who)
        ? []
        : [
            choice<Call>({ as: "ask", who, steps: GOOD.steps }),
            choice<Call>({ as: "ask", who, steps: BAD }),
            choice<Call>({ as: "ask", who, steps: FAILS }),
            // Only one of them holds something down for long: the other is refused.
            ...(busy.length === 0 ? [choice<Call>({ as: "begin", who, steps: LONG })] : []),
          ]),
      ...(callers.includes(who) ? [choice<Call>({ as: "die", who })] : []),
    ]);
  },
  act(w, action) {
    w.hosts.game.send(action);
  },
  check(w) {
    const { alive, asked, callers, held, odd } = w.snapshots.game;
    const now = `down ${held.join(" ") || "nothing"}; callers ${callers.join(" ") || "none"}; ${JSON.stringify(asked)}`;
    assert(alive, "the-hand-stays", now);
    assert(callers.length > 0 || held.length === 0, "nobody-there-nothing-down", now);
    assert(odd === 0, "one-release-for-each-press", now);
    if (asked === null) return;
    const { answer, arrived, pressed, turned } = asked;
    assert(answer !== null, "every-line-is-answered", now);
    if (answer.refused !== undefined) assert(arrived === 0, "refused-moves-nothing", now);
    else if (answer.ok)
      assert(
        turned === GOOD.turned &&
          pressed.filter((code) => code !== W).join(" ") === GOOD.pressed &&
          answer.held?.join() === GOOD.stays &&
          held.length === 1,
        "done-is-done",
        now,
      );
    else assert(held.length === 0, "failed-lets-go", now);
  },
});
