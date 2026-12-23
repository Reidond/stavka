// Pass 1. What the war room's map says of who holds the mission's objectives,
// in the built client over the built Workers (`../support/owner-tab.ts`). The
// game reports each objective as friendly, enemy, neutral or contested
// (`packages/protocol/README.md`), and the owner reads the match from it.
//
// - holder-is-named: every objective the Commander reports is on the map under
//   a name that says who holds it.
// - key-counts-holders: the map's key counts the objectives of every holder as
//   the Commander reports them.
//
// The holders change in a mission of the Commander's own squads only: the
// host's later ticks carry no `hq`, which a mission of the game's seat needs.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";
import type { Holder } from "../support/wire.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  /** The match moves on: the game reports the three bases anew. */
  | { readonly op: "holders"; readonly holders: readonly [Holder, Holder, Holder] };

const page = ownerTabHost("{session}", 3);

/** The key's word for each holder. */
const KEY: ReadonlyArray<readonly [Holder, string]> = [
  ["friendly", "Friendly"],
  ["enemy", "Enemy"],
  ["contested", "Contested"],
  ["neutral", "Neutral"],
];

const MATCHES: ReadonlyArray<readonly [Holder, Holder, Holder]> = [
  ["friendly", "contested", "enemy"],
  ["friendly", "friendly", "neutral"],
  ["contested", "enemy", "enemy"],
  ["neutral", "neutral", "neutral"],
  ["friendly", "friendly", "friendly"],
];

export default test<Act, Record<string, never>, { page: typeof page }>({
  id: "app-map-told",
  maxSteps: 6,
  hosts: { page },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return [
        choice<Act>({ op: "start", seat: "native" }),
        choice<Act>({ op: "start", seat: "squads" }),
      ];
    }
    return [
      ...(snap.summary?.hq_mode === true
        ? []
        : MATCHES.map((holders) => choice<Act>({ op: "holders", holders }, 2))),
      choice<Act>({ op: "start", seat: "native" }),
      choice<Act>({ op: "start", seat: "squads" }),
    ];
  },
  act(w, action) {
    const { page: tab } = w.hosts;
    if (action.op === "start") {
      tab.send({ as: "mission", seat: action.seat });
      // The page shows a mission from its connect on; the objectives come with the first tick.
      tab.send({ as: "shows", text: "(tick 0)" });
    } else {
      tab.send({ as: "holders", holders: action.holders });
    }
  },
  check(w) {
    const { look, epoch, objectives } = w.snapshots.page;
    if (epoch === 0) return;
    for (const objective of objectives) {
      const name = `${objective.name}, ${objective.status}`;
      assert(
        look.text.includes(name),
        "holder-is-named",
        `the Commander has ${name}, and the map does not say so: ${look.text}`,
      );
    }
    for (const [holder, word] of KEY) {
      const count = objectives.filter((objective) => objective.status === holder).length;
      if (count === 0) continue;
      assert(
        look.text.includes(`${word} ${count}`),
        "key-counts-holders",
        `the Commander has ${count} ${holder}, and the key does not say "${word} ${count}": ${look.text}`,
      );
    }
  },
});
