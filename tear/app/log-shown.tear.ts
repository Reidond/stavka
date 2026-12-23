// Pass 1. The Log tab of the war room (`apps/stavka/README.md`) after a night
// of matches: below the log of the running one, each earlier match with its
// own log. The tab is the built client over the built Workers
// (`../support/owner-tab.ts`); the game restarts with and without an end.
//
// - every-earlier-match-has-a-heading: one for each, the last played first.
// - a-log-is-under-its-own-match: a grant is told where its match is, and
//   nowhere else.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { ownerTabHost } from "../support/owner-tab.ts";

type Act = "mission" | "grant" | "mission-ends";

const page = ownerTabHost("{session}", 3);

export default test<Act, { granted: number[]; ended: boolean }, { page: typeof page }>({
  id: "app-log-shown",
  maxSteps: 7,
  hosts: { page },
  state: () => ({ granted: [], ended: false }),
  choices(w): Choice<Act>[] {
    const { epoch } = w.snapshots.page;
    if (epoch === 0) return [choice<Act>("mission")];
    return [
      choice<Act>("mission", 2),
      ...(w.state.ended ? [] : [choice<Act>("mission-ends")]),
      ...(w.state.ended || w.state.granted.includes(epoch) ? [] : [choice<Act>("grant", 2)]),
    ];
  },
  act(w, op) {
    const { page: tab } = w.hosts;
    const { epoch } = w.snapshots.page;
    if (op === "grant") w.state.granted.push(epoch);
    w.state.ended = op === "mission-ends";
    tab.send(op === "mission" ? { as: op, seat: "squads" } : { as: op });
    if (epoch === 0) tab.send({ as: "press", name: "Log" });
  },
  check(w) {
    const { epoch, look } = w.snapshots.page;
    if (epoch === 0) return;
    const [, ...parts] = look.text.split(/Epoch (\d+) · /);
    const shown = parts.filter((_, at) => at % 2 === 0).map(Number);
    expect(shown, "every-earlier-match-has-a-heading").toEqual(
      Array.from({ length: epoch - 1 }, (_, at) => epoch - 1 - at),
    );
    expect(
      shown.filter((_, at) => parts[at * 2 + 1]?.includes("llm mode: granted by")),
      "a-log-is-under-its-own-match",
    ).toEqual(shown.filter((one) => w.state.granted.includes(one)));
  },
});
