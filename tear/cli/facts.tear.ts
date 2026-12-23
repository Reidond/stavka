// Pass 1. What the text of `stavka` tells the operator of a match (`apps/cli/README.md`),
// against what the operator API answered: how an install ended, whether the
// commander seat is lent to the game or gone, which counts nobody knows, how
// long a thing took, and that a list is not the whole of it.
//
// - each case names what the text must say and what it must not.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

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

/** The Commander's own answer to a game call it did not take. */
const REFUSAL = {
  call: "tick",
  status: 409,
  undecoded: false,
  message: "tick 7 was already answered",
  refused_at_ms: 1_700_000_000_000,
};

/** Inference's words for a tier that may spend nothing more today. */
const REFUSED = "tier stavka/heavy reached its daily spend cap of 5 USD";

/** As many commands as a session lists, newest first; the place of the last is told apart from them. */
const FULL = Array.from({ length: 200 }, (_, at) => ({ command_id: `c3-${240 - at}` }));

/** Two matches played before the one that runs; of the first an older Commander kept only the debrief. */
const NIGHT = [
  {
    mission_epoch: 2,
    map_name: "Arland",
    last_tick_at_ms: 1_700_000_000_000,
    outcome: {
      winner_factions: ["OPFOR"],
      end_reason: "SCORE",
      own_result: "won",
      reported_at_ms: 1_700_000_000_000,
    },
  },
  { mission_epoch: 1, map_name: null, last_tick_at_ms: null, outcome: undefined },
];

const OLDEST = "1700000000000-41";
const older = (receipts: string | null, rule: string | null) => ({
  decisions: { general: null, rule, sergeant: null },
  receipts,
});

const CASES: Readonly<Record<string, Case>> = {
  "an install the server crashed on": {
    args: ["host", "install-status"],
    told: answer(`GET ${O}/host/server/addon`, { install: CRASHED }),
    says: ["did not stay up"],
    never: ["the bridge stopped"],
  },
  "a seat lent to the game": {
    args: ["session", "show", NATIVE, FACTION],
    told: answer(N, LENT),
    says: ["Degraded: timeout"],
    never: ["since the grant ended", "The rule commander has the session"],
  },
  "a tier at its spend cap": {
    args: ["session", "show", ...ONE],
    told: answer(S, {
      summary: {
        mode: "degraded",
        degraded: { reason: "limited (spend_cap)", since_ms: 0, until_ms: 0, flagged: false },
      },
    }),
    says: [
      "out of money for today",
      "daily spend cap",
      "higher cap",
      "renew the grant",
      "00:00 UTC",
    ],
    never: ["spend_cap"],
  },
  "a debrief the cap refused": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, { without_model: "model_failed", model_error: REFUSED }),
    says: [REFUSED],
    never: ["was asked"],
  },
  "a grant that ran out": {
    args: ["session", "show", ...ONE],
    told: answer(S, { summary: { mode: "rule", grant: { requests_used: 500 } } }),
    says: ["The AI is not playing: the grant's 500 requests are spent", "Renew the grant"],
    never: [],
  },
  "a game server that stopped reporting": {
    args: ["session", "show", ...ONE],
    told: answer(S, { summary: { connected: false } }),
    says: ["The game server stopped sending ticks", "the last state it reported"],
    never: [],
  },
  "a seat that ticks": {
    args: ["session", "show", NATIVE, FACTION],
    // Read as the answer is sent: a slow machine comes to this case late.
    get told() {
      return answer(N, { summary: { last_tick_at_ms: Date.now() } });
    },
    says: ["Stavka can create HQ tasks"],
    never: ["sends no ticks"],
  },
  "a seat that ticks, read on a computer whose clock is a minute ahead": {
    args: ["session", "show", NATIVE, FACTION],
    get told(): ReadonlyArray<Told> {
      const but = { summary: { last_tick_at_ms: Date.now() - 60_000 } };
      return [{ route: N, answers: [{ but, aheadMs: -60_000 }] }];
    },
    says: ["Stavka can create HQ tasks"],
    never: ["sends no ticks"],
  },
  "a seat of a game that went silent": {
    args: ["session", "show", NATIVE, FACTION],
    told: answer(N, { summary: { last_tick_at_ms: Date.now() - 30_000 } }),
    says: ["sends no ticks"],
    never: ["Stavka can create HQ tasks"],
  },
  "a game that was refused": {
    args: ["session", "show", ...ONE],
    told: answer(S, { summary: { refusal: REFUSAL } }),
    says: ["REFUSED", "HTTP 409: tick 7 was already answered", "Restart the game server"],
    never: ["Connected", "commander commands"],
  },
  "a tick the app could not read": {
    args: ["session", "show", ...ONE],
    told: answer(S, { summary: { refusal: { ...REFUSAL, status: 400, undecoded: true } } }),
    says: ["TICK REFUSED", "builds the tick again by itself", "look at the server's log first"],
    never: ["Connected", "commander commands", "has stopped", "does not connect again"],
  },
  "a refused game that has been silent since": {
    args: ["session", "show", ...ONE],
    told: answer(S, { summary: { refusal: REFUSAL, connected: false } }),
    says: ["The game was refused at", "Restart the game server"],
    never: ["stopped sending ticks"],
  },
  "a refused game whose grant ran out": {
    args: ["session", "show", ...ONE],
    told: answer(S, {
      summary: { refusal: REFUSAL, mode: "rule", grant: { requests_used: 500 } },
    }),
    says: ["The game was refused at", "Restart the game server"],
    never: ["The AI is not playing", "commander has the session"],
  },
  "a refused game in the list": {
    args: ["sessions", "list"],
    told: answer(`GET ${O}/sessions`, { sessions: [{ refusal: REFUSAL }] }),
    says: [
      "Refused",
      "last mode",
      "HTTP 409: tick 7 was already answered",
      "Restart the game server",
    ],
    never: [],
  },
  "a seat whose game says where the win stands": {
    args: ["session", "show", NATIVE, FACTION],
    told: answer(N, {
      hq: {
        revision: 4,
        seat: "vacant",
        options: [],
        victory: { needed: 5, total: 7, hold_seconds: 900, held: 3 },
      },
    }),
    says: ["3 of the 5 control points a win needs are held (7 on the map)", "for 15 min 0 s"],
    never: ["of that are left"],
  },
  "a seat whose win is counting down": {
    args: ["session", "show", NATIVE, FACTION],
    told: answer(N, {
      hq: {
        revision: 4,
        seat: "vacant",
        options: [],
        victory: { needed: 5, total: 7, hold_seconds: 900, held: 5, seconds_left: 125 },
      },
    }),
    says: ["5 of the 5 control points a win needs are held", "2 min 5 s of that are left"],
    never: [],
  },
  "a seat whose game does not say where the win stands": {
    args: ["session", "show", NATIVE, FACTION],
    told: answer(N, LENT),
    says: ["Native commander seat"],
    never: ["control points a win needs"],
  },
  "an order nobody answered yet": {
    args: ["session", "decisions", ...ONE],
    told: answer(S, { decisions: [{ orders: [{ outcome: "queued" }] }] }),
    says: ["no answer yet"],
    never: ["queued"],
  },
  "players of a side nobody counts": {
    args: ["session", "show", ...ONE],
    told: [],
    says: ["2 friendly"],
    never: ["0 enemy"],
  },
  "a fast model": {
    args: ["session", "decisions", ...ONE],
    told: answer(S, { decisions: [{ latency_ms: 154 }] }),
    says: ["154 ms"],
    never: [],
  },
  "a decision's latency": {
    args: ["session", "decision", ...ONE, DECISION],
    told: [],
    says: ["4.2 s"],
    never: [],
  },
  "a probe's latency": {
    args: ["models", "tiers"],
    told: [],
    says: ["812 ms"],
    never: [],
  },
  "a full list of commands": {
    args: ["session", "commands", ...ONE],
    told: answer(S, { receipts: FULL, older: older(OLDEST, null) }),
    says: ["c3-240", "c3-41", "Older commands are not listed", `--before ${OLDEST}`],
    never: [],
  },
  "a short list of commands": {
    args: ["session", "commands", ...ONE],
    told: answer(S, { receipts: FULL.slice(-3), older: older(null, null) }),
    says: ["c3-41"],
    never: ["Older commands", "--before"],
  },
  "a page of commands": {
    args: ["session", "commands", ...ONE, "--limit", "3"],
    told: answer(`${S}/commands`, { receipts: FULL.slice(-3), next: OLDEST }),
    says: ["c3-41", `--before ${OLDEST}`],
    never: ["Older commands are not listed"],
  },
  "the matches before this one": {
    args: ["session", "matches", ...ONE],
    told: answer(`${S}/matches`, { matches: NIGHT }),
    says: ["Epoch 2 · Arland", "Won · winner OPFOR · SCORE", "Epoch 1 · only its debrief was kept"],
    never: ["null", "--before", "Not reported"],
  },
  "a page of matches": {
    args: ["session", "matches", ...ONE, "--limit", "1"],
    told: answer(`${S}/matches`, { matches: NIGHT.slice(0, 1), next: 2 }),
    says: ["Epoch 2", "--before 2"],
    never: ["Epoch 1"],
  },
  "the first match": {
    args: ["session", "matches", ...ONE],
    told: answer(`${S}/matches`, { matches: [] }),
    says: ["No match is over yet"],
    never: ["Epoch"],
  },
  "one match": {
    args: ["session", "match", ...ONE, "2"],
    told: [],
    says: [
      "Epoch 2",
      "Held the ridge",
      "rewrite --epoch 2",
      "Town: ours to enemy",
      "granted at ten",
    ],
    never: ["AI granted by"],
  },
  "a match that nothing ended": {
    args: ["session", "match", ...ONE, "2"],
    told: answer(`${S}/matches/2`, {
      outcome: undefined,
      debrief: {
        status: "unavailable",
        markdown: null,
        model: null,
        written_at_ms: null,
        rewritable: true,
      },
    }),
    says: ["Not reported", "never ended", "rewrite --epoch 2", "Town: ours to enemy"],
    never: ["Written", "null", "undefined"],
  },
  "a match nothing but the debrief is left of": {
    args: ["session", "match", ...ONE, "2"],
    told: answer(`${S}/matches/2`, { ...NIGHT[1], timeline: undefined, notes: [] }),
    says: ["Epoch 1", "Held the ridge", "Not kept"],
    never: ["null", "undefined"],
  },
  "a cut list of the rules": {
    args: ["session", "decisions", ...ONE, "--actor", "rule"],
    told: answer(S, { decisions: [{ id: "d3-8", actor: "rule" }], older: older(null, "d3-8") }),
    says: ["Older decisions are not listed", "--actor rule --before d3-8"],
    never: [],
  },
  "the last page of decisions": {
    args: ["session", "decisions", ...ONE, "--before", "d3-8"],
    told: answer(`${S}/decisions`, { decisions: [{ id: "d3-7" }], next: null }),
    says: ["d3-7"],
    never: ["Older decisions", "--before"],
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
    const { says, never } = CASES[w.state.done.at(-1) ?? ""] as Case;
    const [run] = raw as ReadonlyArray<Outcome>;
    if (run === undefined) return;
    expect(run.exit, "run-succeeds").toEqual(0);
    const wrong = {
      missing: says.filter((text) => !run.stdout.includes(text)),
      untrue: never.filter((text) => run.stdout.includes(text)),
    };
    expect(wrong, "told-as-answered").toEqual({ missing: [], untrue: [] });
  },
  check() {},
});
