// Pass 1. Reading back through the two lists of a session (`packages/commander-api/README.md`,
// "Lists that go on"): the decisions, of all deciders or of one, and the
// commands, a page at a time, while the mission goes on.
//
// - pages-in-order: read to the end, the pages together hold every decision
//   there was at the start, newest first and each once; and every command, when
//   none changed meanwhile.
// - ends-when-read: only the last page has no next one, no page is longer than
//   asked, and a next page that was named holds something, unless the commands
//   left for it changed meanwhile and moved to the front.
// - no-such-place: a place that is none, or a page of none or of more than 100,
//   is refused.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";

type List = "decisions" | "commands";
type Act =
  /** A tick with two squads the Commander never saw: the rules order them at once. */
  | { readonly op: "tick" }
  | { readonly op: "restart" }
  | {
      readonly op: "read";
      readonly list: List;
      readonly actor: "rule" | "general" | null;
      readonly limit: number;
    }
  /** The next page of the list that is being read. */
  | { readonly op: "older"; readonly limit: number }
  | { readonly op: "refused"; readonly query: string };

interface Reading {
  readonly list: List;
  readonly actor: string | null;
  /** The ids there were when it began. */
  readonly there: ReadonlyArray<string>;
  /** Whether the mission went on since. */
  moved: boolean;
  read: ReadonlyArray<string>;
  next: string | null;
}

interface State {
  game: Game;
  born: number;
  reading: Reading | null;
  asked: number;
}

interface Page {
  readonly decisions?: ReadonlyArray<{ readonly id: string; readonly actor: string }>;
  readonly receipts?: ReadonlyArray<{ readonly command_id: string }>;
  readonly next: string | null;
}

const REFUSED = [
  "decisions?before=x",
  "decisions?limit=0",
  "commands?limit=101",
  "commands?before=d1-1",
];

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const listed = (detail: Detail | null, list: List, actor: string | null): ReadonlyArray<string> =>
  list === "commands"
    ? (detail?.receipts ?? []).map((row) => row.command_id)
    : (detail?.decisions ?? [])
        .filter((row) => actor === null || row.actor === actor)
        .map((row) => row.id);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-list-pages",
  maxSteps: 14,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, reading: null, asked: 0 }),
  choices(w): Choice<Act>[] {
    const { game, reading, born } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    const reads = (["decisions", "commands"] as const).flatMap((list) =>
      [1, 2, 5].map((limit) => choice<Act>({ op: "read", list, actor: null, limit }, 3)),
    );
    return [
      choice<Act>({ op: "tick" }, born < 6 ? 40 : 6),
      ...(born < 4 ? [] : reads),
      ...(["rule", "general"] as const).map((actor) =>
        choice<Act>({ op: "read", list: "decisions", actor, limit: 2 }, 2),
      ),
      ...(reading?.next == null
        ? []
        : [1, 3].map((limit) => choice<Act>({ op: "older", limit }, 50))),
      ...REFUSED.map((query) => choice<Act>({ op: "refused", query })),
      ...(born < 4 ? [] : [choice<Act>({ op: "restart" }, 3)]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => void w.hosts.stavka.send(call);
    const read = (path: string): void =>
      send({ as: "operator", method: "GET", path: `{session}/${path}` });
    switch (action.op) {
      case "tick":
        state.born += 2;
        if (state.reading !== null) state.reading.moved = true;
        return send(
          tick(game, { groups: [group(`g-${state.born - 2}`), group(`g-${state.born - 1}`, 1)] }),
        );
      case "restart":
        if (state.reading !== null) state.reading.moved = true;
        return send(restart(game));
      case "read": {
        const { list, actor, limit } = action;
        const detail = w.snapshots.stavka.detail as Detail | null;
        state.reading = {
          list,
          actor,
          there: listed(detail, list, actor),
          moved: false,
          read: [],
          next: null,
        };
        state.asked = limit;
        return read(`${list}?limit=${limit}${actor === null ? "" : `&actor=${actor}`}`);
      }
      case "older": {
        const { reading } = state;
        if (reading === null) return;
        const actor = reading.actor === null ? "" : `&actor=${reading.actor}`;
        state.asked = action.limit;
        return read(`${reading.list}?limit=${action.limit}&before=${reading.next}${actor}`);
      }
      case "refused":
        return read(action.query);
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { readonly status: number; readonly body: unknown };
    acknowledged(state.game, call, answer);
    if (call.as !== "operator") return;
    if (REFUSED.some((query) => call.path.endsWith(`/${query}`))) {
      expect(answer.status, "no-such-place").toEqual(400);
      return;
    }
    const { reading, asked } = state;
    assert(answer.status === 200, "answered", JSON.stringify(answer));
    if (reading === null) return;
    const page = answer.body as Page;
    const ids = (page.decisions ?? []).map((row) => row.id);
    ids.push(...(page.receipts ?? []).map((row) => row.command_id));
    assert(
      ids.length > 0 || reading.next === null || (reading.list === "commands" && reading.moved),
      "ends-when-read",
      `the page before named a next one at ${reading.next}, and there is nothing on it`,
    );
    reading.read = [...reading.read, ...ids];
    reading.next = page.next;
    assert(
      ids.length === asked || (ids.length < asked && page.next === null),
      "ends-when-read",
      `${ids.length} of ${asked} asked for, and the next page is at ${page.next}`,
    );
    const { read, there, list } = reading;
    expect(new Set(read).size, "pages-in-order").toEqual(read.length);
    if (list === "decisions") {
      // One number counts the decisions and the commands of every epoch.
      const numbers = read.map(sequence);
      expect(numbers, "pages-in-order").toEqual([...numbers].sort((a, b) => b - a));
    }
    if (page.next !== null || (list === "commands" && reading.moved)) return;
    expect(
      there.filter((id) => !read.includes(id)),
      "pages-in-order",
    ).toEqual([]);
    if (!reading.moved) expect(read, "pages-in-order").toEqual(there);
  },
  check() {},
});
