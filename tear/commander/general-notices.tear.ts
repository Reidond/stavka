// Pass 1. When the general is asked again (`PRODUCT.md` section 5.3, "The
// general is called only when there is something new" and "Under fire the
// general is paced to its grant"): after its decision, as soon as a base
// changes hands or can be taken, or a squad falls to half strength; not for a
// clock and positions that moved on; and with an enemy within 600 m of a squad
// not before 90 s are over, which is longer than a trial. A call that is due
// and missing leaves the squads with yesterday's plan; one too many is the
// owner's money.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, sequence } from "../support/wire.ts";
import { contact } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import type { OpenCall } from "./llm.ts";
import { chosen, decision, grant, tierOf } from "./provider.ts";
import { type Bases, report } from "./standing.ts";

const [, AIRPORT] = OBJECTIVES;

/** What the general is asked about: the airport, one squad's strength, an enemy in the open. */
interface Facts {
  readonly airport: "closed" | "open" | "nobody's" | "ours";
  readonly weak: boolean;
  readonly fire: boolean;
}

type Act =
  | ({ readonly op: "tick" } & Facts)
  | { readonly op: "grant" }
  | { readonly op: "decide"; readonly call: string }
  | { readonly op: "sergeant"; readonly call: string };

interface State {
  game: Game;
  now: Facts;
  /** The facts each call of the general was made with, by its number. */
  given: Record<string, string>;
  /** The facts of the general's last decision; `null` before the first. */
  decided: string | null;
}

const SAYS: Readonly<Record<Facts["airport"], Bases>> = {
  closed: { [AIRPORT.id]: { status: "enemy", capturable: false } },
  open: { [AIRPORT.id]: { status: "enemy", capturable: true } },
  "nobody's": { [AIRPORT.id]: { status: "neutral", capturable: true } },
  ours: { [AIRPORT.id]: { status: "friendly" } },
};

// The general looks every quarter second and calls only when something is new.
const stack = stavkaHost({ GENERAL_INTERVAL_SECONDS: "0.1" });

const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-notices",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    now: { airport: "closed", weak: false, fire: false },
    given: {},
    decided: null,
  }),
  choices(w): Choice<Act>[] {
    const { now, game } = w.state;
    const same = choice<Act>({ op: "tick", ...now }, 3);
    if (game.acked === null) return [same];
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    // A sergeant's call is given up after 2 s: an open one is answered next.
    const sergeants = w.calls.filter((call) => tierOf(call) === "sergeant");
    if (sergeants.length > 0) {
      return sergeants.map((call) => choice<Act>({ op: "sergeant", call: call.id }));
    }
    const open = generals(w.calls);
    // A base of the faction's that is lost is a hard event with a pace of its own (`wakes`).
    const airports =
      now.airport === "ours" ? [] : (["closed", "open", "nobody's", "ours"] as const);
    return [
      ...open.map((call) => choice<Act>({ op: "decide", call: call.id }, 12)),
      same,
      choice<Act>({ op: "tick", ...now, weak: !now.weak }, 2),
      choice<Act>({ op: "tick", ...now, fire: !now.fire }, 2),
      ...airports
        .filter((airport) => airport !== now.airport)
        .map((airport) => choice<Act>({ op: "tick", ...now, airport })),
    ];
  },
  act(w, action) {
    const { state } = w;
    for (const call of generals(w.calls)) {
      state.given[String(sequence(call.id))] ??= JSON.stringify(state.now);
    }
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "decide") {
      state.decided = state.given[String(sequence(action.call))] ?? null;
      w.services["llm"]?.reply(action.call, decision([]));
      return;
    }
    if (action.op === "sergeant") {
      const open = w.calls.find((call) => call.id === action.call);
      // Too unsure to be acted on.
      if (open !== undefined) w.services["llm"]?.reply(open.id, chosen(open, "hold", 0.3));
      return;
    }
    const { op: _, ...facts } = action;
    state.now = facts;
    // The squads walk on a little with every tick.
    const x = 1170 + state.game.next * 5;
    const groups = ["g-1", "g-2"].map((id, index) => ({
      ...group(id),
      position: [x + index * 10, 1.2, 3270] as const,
      status: "moving" as const,
      strength: { current: index === 1 && facts.weak ? 3 : 6, max: 6 },
    }));
    const contacts = facts.fire ? [contact("e-1", "g-1", [1600, 1.2, 3270])] : [];
    w.hosts.stavka.send(report(state.game, { groups, contacts }, SAYS[facts.airport]));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { now, decided, given } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || detail.summary.grant === null) return;
    const news = decided === null || (!now.fire && JSON.stringify(now) !== decided);
    const open = generals(w.calls);
    const fresh = open.filter((call) => given[String(sequence(call.id))] === undefined);
    assert(
      news ? open.length === 1 : fresh.length === 0,
      "asked-again-only-for-something-new",
      `the general decided on ${String(decided)}; now it is ${JSON.stringify(now)}, and the general was ${fresh.length > 0 ? "" : "not "}asked`,
    );
  },
});
