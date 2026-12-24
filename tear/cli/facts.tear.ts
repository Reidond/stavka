// Pass 1. What the text of `stavka` tells the operator of a match (`apps/cli/README.md`),
// against what the operator API answered: how an install ended, whether the
// commander seat is lent to the game or gone, which counts nobody knows, how
// long a thing took, and that a list is not the whole of it.
//
// - each case names what the text must say and what it must not;
// - printed-command-is-complete: a `stavka session …` command it tells the
//   operator to run names the session and the faction this one was given.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import {
  DECISION,
  FACTION,
  NATIVE,
  SESSION,
  SPACED,
  type Told,
} from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const ONE = [SESSION, FACTION];
/** `SPACED` as a shell must be given it. */
const SPACED_TYPED = String.raw`'friday'\''s game'`;
const S = `GET ${O}/sessions/${SESSION}/factions/${FACTION}`;
const N = `GET ${O}/sessions/${NATIVE}/factions/${FACTION}`;

interface Case {
  /** Where the text is, when not on stdout: what a command will do is said on stderr. */
  readonly on?: "stderr";
  readonly args: ReadonlyArray<string>;
  /** How it exits, when not with 0: what to do about a refusal is told as well. */
  readonly exit?: number;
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
/** Its words when the cap is not reached yet, and the calls on their way can reach it. */
const HELD =
  "tier stavka/heavy can reach its daily spend cap of 5 USD with the calls being made now; ask again when they have ended";
const HOUR = 3_600_000;
/** What lifts a cap that is reached: the pause says it, and a refused rewrite in the same words. */
const UNTIL_CAP_LIFTS = "until 00:00 UTC or until a higher cap is saved on the Models page";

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

/** One call of a day, without its tier and its price. */
const USED = {
  day: "2026-12-11",
  model: "anthropic/claude-x-1",
  calls: 1,
  input_tokens: 10,
  output_tokens: 5,
};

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
      `Calls to this tier are refused ${UNTIL_CAP_LIFTS}`,
      "renew the grant",
    ],
    never: ["spend_cap"],
  },
  "a tier whose key is rejected": {
    args: ["session", "show", ...ONE],
    told: answer(S, {
      summary: {
        mode: "degraded",
        degraded: { reason: "unauthenticated", since_ms: 0, until_ms: 0, flagged: true },
      },
    }),
    says: ["Inference rejected the key for this tier"],
    never: ["back in LLM mode"],
  },
  "the end of a mission without a grant": {
    on: "stderr",
    args: ["session", "end", ...ONE, "--yes"],
    told: answer(S, { summary: { mode: "rule", grant: null } }),
    says: ["Debrief without a model", "`stavka session rewrite tear-cli OPFOR --epoch 3`"],
    never: ["Debrief tab"],
  },
  "the end of a mission that has ended": {
    on: "stderr",
    args: ["session", "end", ...ONE, "--yes"],
    exit: 5,
    told: answer(S, { summary: { mission_ended: true } }),
    says: ["Read the debrief with: stavka session debrief tear-cli OPFOR\n"],
    never: [],
  },
  "a grant to renew that is not there": {
    on: "stderr",
    args: ["session", "renew", ...ONE],
    exit: 5,
    told: answer(S, { summary: { grant: null } }),
    says: ["Grant AI first: stavka session grant tear-cli OPFOR\n"],
    never: [],
  },
  "a mode the Commander refuses without a grant": {
    on: "stderr",
    args: ["session", "mode", ...ONE, "llm"],
    exit: 5,
    told: [
      {
        route: `PUT ${O}/sessions/${SESSION}/factions/${FACTION}/mode`,
        answers: [{ status: 409, code: "GRANT_REQUIRED" }],
      },
    ],
    says: ["Grant AI first: stavka session grant tear-cli OPFOR\n"],
    never: ["<session>"],
  },
  "a match that is not there": {
    on: "stderr",
    args: ["session", "match", ...ONE, "9"],
    exit: 4,
    told: [{ route: `${S}/matches/9`, answers: [{ status: 404, code: "MATCH_NOT_FOUND" }] }],
    says: ["List the matches with: stavka session matches tear-cli OPFOR\n"],
    never: ["<session>"],
  },
  "a debrief that is not written yet": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, { status: "unavailable", markdown: null }),
    says: ["No debrief yet", "`stavka session end tear-cli OPFOR`"],
    never: ["stavka session rewrite"],
  },
  "a debrief by the model": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, {
      model: "anthropic/claude-x-1",
      without_model: undefined,
      rewritable: false,
    }),
    says: ["Written by the model anthropic/claude-x-1"],
    never: ["stavka session rewrite"],
  },
  // The Commander offers this one although a model wrote it: the game reported after it.
  "an interim debrief by the model that the match outlived": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, {
      model: "anthropic/claude-x-1",
      without_model: undefined,
      cause: "timed_out",
    }),
    says: [
      "Written by the model anthropic/claude-x-1",
      "The match went on after this interim debrief was written",
      "stavka session rewrite",
    ],
    never: ["No model was used"],
  },
  "a debrief the cap refused": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, {
      without_model: "model_failed",
      model_error: REFUSED,
      // The cap's day ends in an hour.
      model_limit: { reason: "spend_cap", reset_at_ms: { ago_ms: -HOUR } },
    }),
    says: [
      REFUSED,
      "stavka session rewrite",
      `a rewrite is refused ${UNTIL_CAP_LIFTS}`,
      "A refused rewrite is not used up",
    ],
    never: ["was asked", "calls being made now"],
  },
  "a debrief the cap refused on a day that has ended": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, {
      written_at_ms: { ago_ms: 25 * HOUR },
      without_model: "model_failed",
      model_error: REFUSED,
      model_limit: { reason: "spend_cap", reset_at_ms: { ago_ms: HOUR } },
    }),
    says: [REFUSED, "stavka session rewrite"],
    // A rewrite asked for now would be made.
    never: ["a rewrite is refused", "not used up"],
  },
  "a debrief refused while other calls hold the cap": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, {
      written_at_ms: { ago_ms: 60_000 },
      without_model: "model_failed",
      model_error: HELD,
      model_limit: { reason: "spend_cap", reset_at_ms: null },
    }),
    says: [
      HELD,
      "a rewrite is refused until they have ended or until a higher cap is saved on the Models page",
      "A refused rewrite is not used up",
    ],
    never: ["was asked", "00:00 UTC"],
  },
  "a debrief other calls held the cap for, read a day later": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, {
      written_at_ms: { ago_ms: 24 * HOUR },
      without_model: "model_failed",
      model_error: HELD,
      model_limit: { reason: "spend_cap", reset_at_ms: null },
    }),
    says: [HELD, "stavka session rewrite"],
    // Those calls have ended long since.
    never: ["a rewrite is refused", "not used up"],
  },
  "a debrief the provider's outage left without a model": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, { without_model: "model_failed", model_error: "Internal error" }),
    says: ["did not write it: Internal error", "stavka session rewrite"],
    never: ["was asked", "spend cap", "higher cap"],
  },
  "a failed debrief no text was kept of": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, {
      status: "failed",
      markdown: null,
      without_model: "model_failed",
      model_error: REFUSED,
    }),
    says: [
      "The debrief could not be written",
      `did not write it: ${REFUSED}`,
      "No text of it was kept",
    ],
    // The tier was not asked, and no log stands in for the text.
    never: ["did not return a debrief", "kept as its text"],
  },
  "a debrief a rate limit stopped": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, {
      without_model: "model_failed",
      model_error: "rate limited",
      model_limit: { reason: "rate_limit", reset_at_ms: null },
    }),
    says: ["did not write it: rate limited"],
    never: ["spend cap", "higher cap"],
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
    told: answer(N, { summary: { last_tick_at_ms: { ago_ms: 0 } } }),
    says: ["Stavka can create HQ tasks"],
    never: ["sends no ticks"],
  },
  "a seat that ticks, read on a computer whose clock is a minute ahead": {
    args: ["session", "show", NATIVE, FACTION],
    told: [
      {
        route: N,
        answers: [{ but: { summary: { last_tick_at_ms: { ago_ms: 60_000 } } }, aheadMs: -60_000 }],
      },
    ],
    says: ["Stavka can create HQ tasks"],
    never: ["sends no ticks"],
  },
  "a seat of a game that went silent": {
    args: ["session", "show", NATIVE, FACTION],
    told: answer(N, { summary: { last_tick_at_ms: { ago_ms: 30_000 } } }),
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
  "an order nobody answered yet": {
    args: ["session", "decisions", ...ONE],
    told: answer(S, { decisions: [{ orders: [{ outcome: "queued" }] }] }),
    says: ["no answer yet"],
    never: ["queued"],
  },
  "a mission that ended before the game left": {
    args: ["session", "show", ...ONE],
    told: answer(S, { summary: { mission_ended: true } }),
    says: ["Mission ended"],
    never: ["Connected"],
  },
  "a player on the seat": {
    args: ["session", "show", NATIVE, FACTION],
    told: answer(N, { hq: { revision: 1, seat: "player", options: [] } }),
    says: ["PLAYER"],
    never: ["Stavka can create HQ tasks", "The model general commands"],
  },
  "a native seat in the list": {
    args: ["sessions", "list"],
    told: answer(`GET ${O}/sessions`, { sessions: [{ hq_mode: true }] }),
    says: ["None: native HQ"],
    never: [],
  },
  "the numbers of a mission": {
    args: ["session", "show", ...ONE],
    told: [],
    says: ["40, cap 12 groups", "7 / 8", "10, 20", "300, 400", "40%"],
    never: [],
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
  "an order the planner rejected": {
    args: ["session", "decision", ...ONE, DECISION],
    told: answer(`${S}/decisions/${DECISION}`, {
      orders: [{ verdict: "rejected", verdict_reason: "group_busy", command: null }],
    }),
    says: ["The planner rejected it, so no command was queued: group_busy."],
    never: ["queued a command"],
  },
  "a decision whose facts are cut": {
    args: ["session", "decision", ...ONE, DECISION],
    told: answer(`${S}/decisions/${DECISION}`, { input: { truncated: true } }),
    says: ["cut short"],
    never: [],
  },
  "a debrief the model can rewrite": {
    args: ["session", "debrief", ...ONE],
    told: [],
    says: ["Held the ridge.", "`stavka session rewrite tear-cli OPFOR --epoch 3`"],
    never: [],
  },
  "a debrief of a session whose id holds a space and a quote": {
    args: ["session", "debrief", SPACED, FACTION],
    told: [],
    says: [`\`stavka session rewrite ${SPACED_TYPED} OPFOR --epoch 3\``],
    never: [],
  },
  "a debrief that was rewritten": {
    args: ["session", "debrief", ...ONE],
    told: answer(`${S}/debrief`, { rewritable: false }),
    says: ["Held the ridge."],
    never: ["stavka session rewrite"],
  },
  "a week with a probe": {
    args: ["models", "usage"],
    told: answer(`GET ${O}/models/usage`, {
      rows: [{ ...USED, tier: "stavka/commander", spend_usd: 1.5 }],
      probes: [{ ...USED, spend_usd: 0.25 }],
      lost: { calls: 1, spend_usd: 0.1 },
    }),
    says: ["$1.75 in total", "never learned", "$0.10"],
    never: [],
  },
  "a save with a new model": {
    on: "stderr",
    args: ["models", "save", "--commander-model", "anthropic/claude-y-1", "--dry-run"],
    told: [],
    says: ["Saving probes anthropic/claude-y-1 first."],
    never: ["saving makes no model call"],
  },
  "a save with a new cap": {
    on: "stderr",
    args: ["models", "save", "--commander-cap", "3", "--dry-run"],
    told: [],
    says: ["saving makes no model call"],
    never: ["Saving probes"],
  },
  "a doctor with a failed finding": {
    args: ["host", "doctor"],
    told: answer(`GET ${O}/host/doctor`, {
      ok: false,
      findings: [{ name: "disk", status: "failed", message: "full" }],
    }),
    says: ["Doctor: a finding failed", "full"],
    never: ["Doctor: ok"],
  },
  "a log cut at its limit": {
    args: ["host", "logs", "--limit", "1"],
    told: answer(`GET ${O}/host/logs`, {
      lines: [{ at_ms: 0, level: "error", text: "the last one" }],
      truncated: true,
    }),
    says: ["the last one", "Older matching lines were dropped"],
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
      "`stavka session rewrite tear-cli OPFOR --epoch 2`",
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
    says: [
      "Not reported",
      "never ended",
      "`stavka session rewrite tear-cli OPFOR --epoch 2`",
      "Town: ours to enemy",
    ],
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

/** The `stavka session …` commands a run printed without the session and the faction it was given. */
const incomplete = (run: Outcome): ReadonlyArray<string> => {
  const [page, , session, faction] = run.args;
  if (page !== "session") return [];
  const typed = session === SPACED ? SPACED_TYPED : session;
  return [...`${run.stdout}${run.stderr}`.matchAll(/stavka session [a-z]+(.*)/g)]
    .filter(([, rest]) => !rest?.startsWith(` ${typed} ${faction}`))
    .map(([command]) => command);
};

const NAMES = Object.keys(CASES);
/** Run together in one step. */
const TOGETHER = 2;
const GROUPS = Array.from({ length: Math.ceil(NAMES.length / TOGETHER) }, (_, at) => at);
const inGroup = (group: number): ReadonlyArray<string> =>
  NAMES.slice(group * TOGETHER, (group + 1) * TOGETHER);

const cli = stavkaCli();

/** Every trial reads every case, in an order the seed picks. */
export default test<number, { done: number[] }, { cli: typeof cli }>({
  id: "cli-facts",
  maxSteps: GROUPS.length,
  hosts: { cli },
  state: () => ({ done: [] }),
  choices: (w): Choice<number>[] =>
    GROUPS.filter((group) => !w.state.done.includes(group)).map((group) => choice(group)),
  act(w, group) {
    w.state.done.push(group);
    w.hosts.cli.send(
      inGroup(group).map((name) => {
        const { args, told } = CASES[name] as Case;
        return { args, signedIn: true, told };
      }),
    );
  },
  reply(w, _sent, raw) {
    const runs = raw as ReadonlyArray<Outcome>;
    inGroup(w.state.done.at(-1) as number).forEach((name, at) => {
      const { on = "stdout", exit = 0, says, never } = CASES[name] as Case;
      const run = runs[at] as Outcome;
      expect({ name, exit: run.exit }, "exits-as-documented").toEqual({ name, exit });
      const missing = says.filter((text) => !run[on].includes(text));
      const untrue = never.filter((text) => run[on].includes(text));
      expect({ name, missing, untrue }, "told-as-answered").toEqual({
        name,
        missing: [],
        untrue: [],
      });
      expect({ name, incomplete: incomplete(run) }, "printed-command-is-complete").toEqual({
        name,
        incomplete: [],
      });
    });
  },
  check() {},
});
