// Pass 1. The game host's test slots (`host/README.md` "Test slots"): at most
// three offline tests run at once, each in a slot of its own; work that takes
// `~/stavka/lock` for itself runs with nothing beside it and is not overtaken
// by tests while it waits; a free slot is given to a waiting test; a test's
// exit code is its command's; and none starts while the host is busy, beside the
// live server.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, type GaveUp, slots } from "./support/slots.ts";

const SLOTS = 3;

const game = slots();

export default test<Call, undefined, { game: typeof game }>({
  id: "host-test-slot",
  maxSteps: 9,
  hosts: { game },
  choices(w): Choice<Call>[] {
    const snap = w.snapshots.game;
    return [
      ...(snap.waiting.test === 0
        ? [
            choice<Call>({ as: "start", kind: "test", count: 1 }),
            choice<Call>({ as: "start", kind: "test", count: SLOTS }),
          ]
        : []),
      ...(snap.waiting.alone === 0 ? [choice<Call>({ as: "start", kind: "alone", count: 1 })] : []),
      choice<Call>({ as: "start-busy" }),
      ...snap.running.map((slot) => choice<Call>({ as: "end", slot })),
    ];
  },
  act(w, action) {
    w.hosts.game.send(action);
  },
  reply(_w, sent, raw) {
    if ((sent.action as Call).as !== "start-busy") return;
    const { exit, ran } = raw as GaveUp;
    expect({ exit, ran }, "nothing-starts-on-a-busy-host").toEqual({ exit: 75, ran: false });
  },
  check(w) {
    const { running, waiting, overtaken, wrongExits } = w.snapshots.game;
    const now = `running ${running.join(", ") || "nothing"}; waiting ${JSON.stringify(waiting)}`;
    assert(
      running.length <= SLOTS && new Set(running).size === running.length,
      "one-test-a-slot",
      now,
    );
    assert(!running.includes("alone") || running.length === 1, "alone-is-alone", now);
    assert(!overtaken, "alone-is-not-overtaken", now);
    assert(waiting.alone === 0 || running.length > 0, "alone-gets-the-host", now);
    assert(
      waiting.test === 0 ||
        waiting.alone > 0 ||
        running.includes("alone") ||
        running.length === SLOTS,
      "free-slot-is-given",
      now,
    );
    assert(wrongExits.length === 0, "exit-code-is-the-command's", wrongExits.join(", "));
  },
});
