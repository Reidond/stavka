// Pass 1. What the text of `stavka` tells the operator of a match (`apps/cli/README.md`),
// against what the operator API answered: how an install ended, whether the
// commander seat is lent to the game or gone, which counts nobody knows, how
// long a thing took, and that a list is not the whole of it.
//
// - each case names what the text must say and what it must not.
import { type Choice, choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { DECISION, FACTION, NATIVE, SESSION, type Told } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const ONE = [SESSION, FACTION];
const S = `GET ${O}/sessions/${SESSION}/factions/${FACTION}`;
const N = `GET ${O}/sessions/${NATIVE}/factions/${FACTION}`;

interface Case {
  readonly args: ReadonlyArray<string>;
  readonly told: ReadonlyArray<Told>;
  readonly says: ReadonlyArray<string>;
  readonly never: ReadonlyArray<string>;
  /** The confirmed bug that makes the case fail, and its issue. */
  readonly bug?: readonly [name: string, issue: number];
}

const answer = (route: string, but: unknown): ReadonlyArray<Told> => [
  { route, answers: [{ but }] },
];

/** The install as the host agent records it once the game server crashed on the build. */
const CRASHED = {
  status: "installed",
  message: "The game server did not stay up after the restart: it is failed. Read the server log.",
};

/** A native seat whose model does not answer: the game plays it until it does (`mods/Stavka/README.md`). */
const LENT = {
  summary: {
    mode: "degraded",
    degraded: { reason: "timeout", since_ms: 0, until_ms: 0, flagged: false },
  },
  hq: { revision: 4, seat: "vacant", options: [] },
};

/** As many commands as a session lists, newest first. */
const FULL = Array.from({ length: 200 }, (_, at) => ({ command_id: `c3-${240 - at}` }));

const CASES: Readonly<Record<string, Case>> = {
  "an install the server crashed on": {
    args: ["host", "install-status"],
    told: answer(`GET ${O}/host/server/addon`, { install: CRASHED }),
    says: ["did not stay up"],
    never: ["the bridge stopped"],
    bug: ["a-crash-is-no-bridge-stop", 168],
  },
  "a seat lent to the game": {
    args: ["session", "show", NATIVE, FACTION],
    told: answer(N, LENT),
    says: ["Degraded: timeout"],
    never: ["does not take it back", "The rule commander has the session"],
    bug: ["a-lent-seat-is-not-lost", 189],
  },
  "players of a side nobody counts": {
    args: ["session", "show", ...ONE],
    told: [],
    says: ["2 friendly"],
    never: ["0 enemy"],
    bug: ["an-unknown-count-is-not-zero", 190],
  },
  "a fast model": {
    args: ["session", "decisions", ...ONE],
    told: answer(S, { decisions: [{ latency_ms: 154 }] }),
    says: ["154 ms"],
    never: [],
    bug: ["a-latency-is-not-rounded-away", 192],
  },
  "a decision's latency": {
    args: ["session", "decision", ...ONE, DECISION],
    told: [],
    says: ["4.2 s"],
    never: [],
    bug: ["a-latency-is-not-rounded-away", 192],
  },
  "a probe's latency": {
    args: ["models", "tiers"],
    told: [],
    says: ["812 ms"],
    never: [],
    bug: ["a-latency-is-not-rounded-away", 192],
  },
  "a full list of commands": {
    args: ["session", "commands", ...ONE],
    told: answer(S, { receipts: FULL }),
    says: ["c3-240", "c3-41", "Older commands are not listed"],
    never: [],
    bug: ["a-cut-list-says-so", 188],
  },
  "a short list of commands": {
    args: ["session", "commands", ...ONE],
    told: answer(S, { receipts: FULL.slice(-3) }),
    says: ["c3-41"],
    never: ["Older commands are not listed"],
  },
};

const cli = stavkaCli();

export default test<string, { done: string[] }, { cli: typeof cli }>({
  id: "cli-facts",
  maxSteps: 8,
  hosts: { cli },
  state: () => ({ done: [] }),
  choices: (w): Choice<string>[] =>
    Object.keys(CASES)
      .filter((name) => !w.state.done.includes(name))
      .map((name) => choice(name)),
  act(w, name) {
    w.state.done.push(name);
    const { args, told } = CASES[name] as Case;
    w.hosts.cli.send([{ args, signedIn: true, told }]);
  },
  reply(w, _sent, raw) {
    const { says, never, bug } = CASES[w.state.done.at(-1) ?? ""] as Case;
    const [run] = raw as ReadonlyArray<Outcome>;
    if (run === undefined) return;
    expect(run.exit, "run-succeeds").toEqual(0);
    const wrong = {
      missing: says.filter((text) => !run.stdout.includes(text)),
      untrue: never.filter((text) => run.stdout.includes(text)),
    };
    if (bug !== undefined && wrong.missing.length + wrong.untrue.length > 0) {
      knownBug(bug[0], { issue: `https://github.com/Reidond/stavka/issues/${bug[1]}` });
    }
    expect(wrong, "told-as-answered").toEqual({ missing: [], untrue: [] });
  },
  check() {},
});
