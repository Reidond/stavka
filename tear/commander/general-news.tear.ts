// Pass 1. What makes the general look again (`PRODUCT.md` section 5.3, "The
// general is called only when there is something new"): beside what
// `general-notices` has, that a base is being taken or is found defended, that
// a player takes a squad, that many more enemies are known, or that one more
// squad can be raised or no longer can. The general decides on each report it is asked
// about and orders nothing; the next report says one other thing. A call that
// is missing leaves the squads with yesterday's plan; one too many is the
// owner's money. Every enemy is more than 600 m from the squads.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { contact, type Report } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import type { OpenCall } from "./llm.ts";
import { decision, grant, tierOf } from "./provider.ts";
import { report } from "./standing.ts";

const [, AIRPORT, FARM] = OBJECTIVES;
const OPEN_GROUND: Vector3 = [1700, 1.2, 2000];

interface Says {
  readonly capture?: true;
  readonly led?: true;
  readonly resources?: NonNullable<Report["resources"]>;
  readonly enemies?: readonly [count: number, at: Vector3];
}
const REPORTS = {
  "nothing much": {},
  "the airport is being taken": { capture: true },
  "manpower for no squad": { resources: { manpower: 17 } },
  "no squad for 40 s": { resources: { reinforcement_cooldown_seconds: 40 } },
  "a player leads a squad": { led: true },
  "an enemy in the open": { enemies: [1, OPEN_GROUND] },
  "six enemies in the open": { enemies: [6, OPEN_GROUND] },
  "an enemy at the farm": { enemies: [1, FARM.position] },
} as const satisfies Record<string, Says>;
type Name = keyof typeof REPORTS;
const NAMES = Object.keys(REPORTS) as Name[];

type Act =
  | { readonly op: "tick"; readonly says: Name }
  | { readonly op: "grant" }
  | { readonly op: "decide"; readonly call: string };

interface State {
  game: Game;
  says: Name;
  /** An enemy was seen at the farm: it counts as defended for ten minutes, longer than a trial. */
  defended: boolean;
  /** What the general last decided on; `null` before its first decision. */
  decided: string | null;
}

/** What there is to decide on: two reports with the same of it are the same to the general. */
const newsOf = ({ says, defended }: Pick<State, "says" | "defended">): string => {
  const { capture, led, resources, enemies }: Says = REPORTS[says];
  const known = enemies?.[0] ?? 0;
  return JSON.stringify({
    capture: capture === true,
    led: led === true,
    reinforce: resources === undefined,
    known: known === 0 ? "none" : known < 5 ? "few" : "many",
    defended,
  });
};

// The general looks every quarter second and calls only when something is new.
const stack = stavkaHost({ GENERAL_INTERVAL_SECONDS: "0.1" });

const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-news",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    says: "nothing much",
    defended: false,
    decided: null,
  }),
  choices(w): Choice<Act>[] {
    const { game, says } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick", says: "nothing much" })];
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    const [call] = generals(w.calls);
    if (call !== undefined) return [choice<Act>({ op: "decide", call: call.id })];
    // These two are news only after a report without them.
    const often: ReadonlyArray<Name> = ["the airport is being taken", "no squad for 40 s"];
    return NAMES.filter((name) => name !== says).map((name) =>
      choice<Act>({ op: "tick", says: name }, often.includes(name) ? 2 : 1),
    );
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "decide") {
      state.decided = newsOf(state);
      w.services["llm"]?.reply(action.call, decision([]));
      return;
    }
    state.says = action.says;
    state.defended ||= action.says === "an enemy at the farm";
    const { capture, led, resources, enemies }: Says = REPORTS[action.says];
    const groups = ["g-1", "g-2"].map((id, index) => ({
      ...group(id, index),
      status: "moving" as const,
      ...(index === 0 && led === true ? { controllable: false as const } : {}),
    }));
    const [count, at] = enemies ?? [0, OPEN_GROUND];
    const contacts = Array.from({ length: count }, (_, index) => contact(`e-${index}`, "g-1", at));
    const airport = capture === true ? { capture_progress: 0.4 } : {};
    const says = { groups, contacts, ...(resources === undefined ? {} : { resources }) };
    w.hosts.stavka.send(report(state.game, says, { [AIRPORT.id]: airport }));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || detail.summary.grant === null) return;
    const news = state.decided === null || newsOf(state) !== state.decided;
    const asked = generals(w.calls).length > 0;
    assert(
      asked === news,
      "asked-again-only-for-something-new",
      `the general decided on ${String(state.decided)}; now the game says "${state.says}", which is ${newsOf(state)}, and the general was ${asked ? "" : "not "}asked`,
    );
  },
});
