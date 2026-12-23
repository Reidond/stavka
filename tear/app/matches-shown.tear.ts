// Pass 1. The Matches tab of the war room (`apps/stavka/README.md`) through a
// night of matches: each one that is over has a row, and a match opened there
// shows its own log. The tab is the built client over the built Workers
// (`../support/owner-tab.ts`); the game restarts with and without an end.
//
// - every-match-that-is-over-has-a-row: the last played first, the running one
//   once it has ended.
// - a-match-is-shown-by-itself: a grant is told in the match it was given in,
//   and in no other, beside that match's debrief and timeline. A match nothing
//   ended has no debrief until the owner has the model write it there.
// - its-own-log-is-in-the-log-tab: that tab tells of the running match only.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { ownerTabHost } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "mission" | "grant" | "mission-ends" | "write" | "back" | "log" }
  | { readonly op: "open"; readonly epoch: number };

interface State {
  granted: number[];
  ended: boolean;
  /** The matches the game ended, those under a grant with a debrief of the model's. */
  over: number[];
  /** The matches the owner had the model write the debrief of. */
  written: number[];
  /** What the panel shows: the list, a match by its epoch, or the Log tab. */
  at: "list" | "log" | number;
  /** The match that is open in the Matches tab, also behind the Log tab. */
  open: number | null;
}

const page = ownerTabHost("{session}", 3);

const rowOf = (epoch: number): string => `Epoch ${epoch} · `;
const GRANTED = "llm mode: granted by";
/** A part of the log laid out as a debrief. */
const HEADING = "Order outcomes";
const WRITE = "Write the debrief with the model";
const REWRITE = "Rewrite the debrief with the model";
const modelOn = (epoch: number): string => `The model on match ${epoch}`;

/** What the owner may still have the model do in a match that is open. */
const offered = (
  {
    granted,
    over,
    written,
  }: Readonly<Record<"granted" | "over" | "written", ReadonlyArray<number>>>,
  epoch: number,
): string | null =>
  written.includes(epoch) || (over.includes(epoch) && granted.includes(epoch))
    ? null
    : over.includes(epoch)
      ? REWRITE
      : WRITE;

export default test<Act, State, { page: typeof page }>({
  id: "app-matches-shown",
  maxSteps: 9,
  hosts: { page },
  state: () => ({ granted: [], ended: false, over: [], written: [], at: "list", open: null }),
  choices(w): Choice<Act>[] {
    const { epoch } = w.snapshots.page;
    const { ended, granted, at } = w.state;
    if (epoch === 0) return [choice<Act>({ op: "mission" })];
    return [
      choice<Act>({ op: "mission" }, 2),
      ...(ended ? [] : [choice<Act>({ op: "mission-ends" })]),
      ...(ended || granted.includes(epoch) ? [] : [choice<Act>({ op: "grant" }, 3)]),
      ...(at === "log" ? [] : [choice<Act>({ op: "log" })]),
      ...(typeof at !== "number" || offered(w.state, at) === null
        ? []
        : [choice<Act>({ op: "write" }, 3)]),
      ...(at === "list"
        ? Array.from({ length: ended ? epoch : epoch - 1 }, (_, one) =>
            choice<Act>({ op: "open", epoch: one + 1 }, 2),
          )
        : [choice<Act>({ op: "back" }, 2)]),
    ];
  },
  act(w, action) {
    const { page: tab } = w.hosts;
    const { state } = w;
    const { epoch, look } = w.snapshots.page;
    switch (action.op) {
      case "mission":
      case "mission-ends":
        state.ended = action.op === "mission-ends";
        if (state.ended) state.over.push(epoch);
        tab.send(state.ended ? { as: "mission-ends" } : { as: "mission", seat: "squads" });
        if (epoch === 0) tab.send({ as: "press", name: "Matches" });
        // The list is read again: the match has its row once it is there.
        else if (state.at === "list") tab.send({ as: "shows", text: rowOf(epoch) });
        return;
      case "grant":
        state.granted.push(epoch);
        tab.send({ as: "grant" });
        return;
      case "write": {
        const open = Number(state.at);
        tab.send({ as: "debrief", markdown: modelOn(open) });
        tab.send({ as: "press", name: offered(state, open) ?? "" });
        state.written.push(open);
        tab.send({ as: "shows", text: modelOn(open) });
        return;
      }
      case "log":
        state.at = "log";
        tab.send({ as: "press", name: "Log" });
        return;
      case "back":
        // The tab keeps its place: a match that was open there is so again.
        if (state.at === "log") tab.send({ as: "press", name: "Matches" });
        if (state.open !== null) tab.send({ as: "press", name: "All matches" });
        state.at = "list";
        state.open = null;
        // It shows what it read last until it has read again.
        if (state.ended || epoch > 1) {
          tab.send({ as: "shows", text: rowOf(state.ended ? epoch : epoch - 1) });
        }
        return;
      case "open": {
        const row = look.controls.find((name) => name.startsWith(rowOf(action.epoch)));
        state.at = action.epoch;
        state.open = action.epoch;
        tab.send({ as: "press", name: row ?? rowOf(action.epoch) });
      }
    }
  },
  check(w) {
    const { epoch, look } = w.snapshots.page;
    const { ended, granted, written, at } = w.state;
    if (epoch === 0) return;
    if (at === "log") {
      expect(look.text.includes(GRANTED), "its-own-log-is-in-the-log-tab").toEqual(
        granted.includes(epoch),
      );
      return;
    }
    const shown = [...look.text.matchAll(/Epoch (\d+) · /g)].map(([, one]) => Number(one));
    if (at === "list") {
      const last = ended ? epoch : epoch - 1;
      expect(shown, "every-match-that-is-over-has-a-row").toEqual(
        Array.from({ length: last }, (_, one) => last - one),
      );
      return;
    }
    expect(
      {
        shown,
        granted: look.text.includes(GRANTED),
        log: look.text.includes(HEADING),
        model: /The model on match \d+/.exec(look.text)?.[0] ?? null,
        offers: look.controls.filter((name) => [WRITE, REWRITE].includes(name)),
        timeline: look.text.includes("What the game reported"),
      },
      "a-match-is-shown-by-itself",
    ).toEqual({
      shown: [at],
      granted: granted.includes(at),
      log: offered(w.state, at) === REWRITE,
      model: written.includes(at) ? modelOn(at) : null,
      offers: [offered(w.state, at)].filter((name) => name !== null),
      timeline: true,
    });
  },
});
