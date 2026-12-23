// Pass 1. What the general reads of its own past and of its squads (`PRODUCT.md`
// section 5.2): the notes it left itself, the last five of them; which squad it
// can order now and which a player has; whether a squad is under an order, as
// the war room shows it; and what it last allowed that squad's sergeant to do.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, sequence } from "../support/wire.ts";
import { full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { grant, tierOf } from "./provider.ts";
import { standing } from "./standing.ts";

const SQUADS = ["g-alpha", "g-bravo"] as const;
type Squad = (typeof SQUADS)[number];

type Act =
  /** `taken`: a player has g-alpha. */
  | { readonly op: "tick"; readonly taken: boolean }
  | { readonly op: "grant" }
  | {
      readonly op: "answer";
      readonly call: string;
      readonly note: string | null;
      /** What the sergeant of this squad may do from now on. */
      readonly squad: Squad;
      readonly may: ReadonlyArray<string>;
    };

/** What this test reads of the general's document. */
interface Document {
  readonly notes: ReadonlyArray<string>;
  readonly groups: ReadonlyArray<{
    readonly id: string;
    readonly controllable: boolean;
    readonly order: string | null;
    readonly sergeant_may: ReadonlyArray<string>;
  }>;
}

interface State {
  game: Game;
  taken: boolean;
  notes: string[];
  may: Record<Squad, ReadonlyArray<string>>;
  /** The newest call of the general before this step. */
  top: number;
}

/** Until the general says otherwise. */
const ANYTHING = ["press", "hold", "fall_back", "call_support"];
const NOTES = 5;

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-reads",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    taken: false,
    notes: [],
    may: { "g-alpha": ANYTHING, "g-bravo": ANYTHING },
    top: 0,
  }),
  choices(w): Choice<Act>[] {
    const { game, taken } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick", taken })];
    const [call] = generals(w.calls);
    if (call === undefined) return [choice<Act>({ op: "grant" })];
    const answers = SQUADS.flatMap((squad) =>
      [["hold"], ["press", "hold"]].map((may) =>
        choice<Act>({ op: "answer", call: call.id, note: `Note ${w.step}.`, squad, may }, 2),
      ),
    );
    return [
      ...answers,
      choice<Act>({ op: "answer", call: call.id, note: null, squad: "g-bravo", may: [] }),
      choice<Act>({ op: "tick", taken: !taken }, 3),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.top = Math.max(state.top, ...generals(w.calls).map((call) => sequence(call.id)));
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
    } else if (action.op === "tick") {
      state.taken = action.taken;
      const groups = SQUADS.map((id, index) => ({
        ...group(id, index),
        ...(id === "g-alpha" && action.taken ? { controllable: false as const } : {}),
      }));
      w.hosts.stavka.send(full(state.game, { groups }));
    } else {
      if (action.note !== null) state.notes = [...state.notes, action.note].slice(-NOTES);
      state.may[action.squad] = action.may;
      w.services["llm"]?.reply(
        action.call,
        answered({
          intent: "Go on as before.",
          orders: [],
          standing_orders: [{ group_id: action.squad, allowed: action.may }],
          ...(action.note === null ? {} : { memory_note: action.note }),
        }),
      );
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const asked = generals(w.calls).find((call) => sequence(call.id) > state.top);
    if (detail === null || asked === undefined) return;
    const { notes, groups } = documentOf(asked) as Document;
    const read = {
      notes,
      squads: groups.map(({ id, controllable, order, sergeant_may }) => ({
        id,
        controllable,
        ordered: order !== null,
        sergeant_may,
      })),
    };
    const rows = standing(detail);
    expect(read, "the-general-reads-what-is-so").toEqual({
      notes: state.notes,
      squads: SQUADS.map((id) => {
        const status = rows.find((row) => row.squad === id)?.status ?? "failed";
        return {
          id,
          controllable: id !== "g-alpha" || !state.taken,
          ordered: !["completed", "failed", "rejected"].includes(status),
          sergeant_may: state.may[id],
        };
      }),
    });
  },
});
