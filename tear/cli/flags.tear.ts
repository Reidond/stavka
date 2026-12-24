// Pass 1. What the words of a `stavka` command mean (`stavka <command>
// --help`, `packages/operator-api/README.md`): the owner grants AI, ends a
// mission, saves caps, reads usage and logs, narrows a list or writes a file.
//
// - sent-as-asked: the request that changes or reads something carries what
//   the flags name, and the documented default for a flag left out; with
//   `--dry-run` nothing is sent.
// - shown-as-asked: a list holds the entries the flags ask for, and `--out`
//   the file.
// - reads-on: `--json` says where a list goes on, or that it does not.
import { isDeepStrictEqual } from "node:util";

import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { BUILD, FACTION, SESSION, type Told } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const H = `${O}/host`;
const ONE = [SESSION, FACTION];
const S = `${O}/sessions/${SESSION}/factions/${FACTION}`;
/** The epoch and the caps the stand-in origin has. */
const EPOCH = 3;
const SAVED = {
  "stavka/sergeant": { model: "typesafe/jev-1.13.0", daily_spend_cap_usd: 2 },
  "stavka/commander": { model: "anthropic/claude-x-1", daily_spend_cap_usd: 10 },
  "stavka/heavy": null,
};

interface Case {
  readonly args: ReadonlyArray<string>;
  readonly told?: ReadonlyArray<Told>;
  readonly out?: true;
  /** The route the flags are about, and what it is sent, by the time of the run: `null` for no request at all. */
  readonly sent?: {
    readonly route: string;
    readonly holds: object | null | ((now: number) => object);
  };
  /** The queries of every request to a route that is read page by page. */
  readonly asked?: { readonly route: string; readonly queries: ReadonlyArray<object> };
  /** What the run shows: the ids of a list, or the text of the file. */
  readonly shows?: unknown;
  /** Where a list says that it goes on; `null` at the end. */
  readonly next?: string | null;
}

const day = (at: number, back: number): string =>
  new Date(at - back * 86_400_000).toISOString().slice(0, 10);

/** The whole list of decisions, newest first, as the session itself answers it. */
const DECISIONS: Case = {
  args: ["session", "decisions", ...ONE],
  told: [
    {
      route: `GET ${S}`,
      answers: [
        {
          but: {
            decisions: [
              { id: "d3-5", actor: "rule" },
              { id: "d3-4", actor: "general" },
              { id: "d3-3", actor: "rule" },
            ],
          },
        },
      ],
    },
  ],
  shows: ["d3-5", "d3-4", "d3-3"],
  next: null,
};
/**
 * The session's own lists, cut: of the rules it left out d3-4 and older, of
 * the general nothing, and so the log goes on before the last decision shown.
 */
const CUT: ReadonlyArray<Told> = [
  {
    route: `GET ${S}`,
    answers: [
      {
        but: {
          decisions: [
            { id: "d3-6", actor: "rule" },
            { id: "d3-5", actor: "rule" },
            { id: "d3-1", actor: "general" },
          ],
          receipts: [{ command_id: "c3-9" }],
          older: {
            decisions: { general: null, rule: "d3-5", sergeant: null },
            receipts: "1700-9",
          },
        },
      },
    ],
  },
];
/** Pages of the decision log, each as [its ids, where the next begins], and what they were asked with. */
const pages = (
  flags: ReadonlyArray<string>,
  answers: ReadonlyArray<readonly [ids: ReadonlyArray<string>, next: string | null]>,
  asked: ReadonlyArray<Readonly<Record<string, string>>>,
): Case => ({
  args: ["session", "decisions", ...ONE, ...flags],
  told: [
    {
      route: `GET ${S}/decisions`,
      answers: answers.map(([ids, next]) => ({
        but: { decisions: ids.map((id) => ({ id })), next },
      })),
    },
  ],
  asked: { route: `GET ${S}/decisions`, queries: asked },
  shows: answers.flatMap(([ids]) => ids),
  next: answers.at(-1)?.[1] ?? null,
});
const save = (flags: ReadonlyArray<string>, holds: object | null): Case => ({
  args: ["models", "save", ...flags],
  sent: { route: `PUT ${O}/models/tiers`, holds },
});

const CASES: Readonly<Record<string, Case>> = {
  grant: {
    args: ["session", "grant", ...ONE, "--budget", "40", "--minutes", "120"],
    sent: {
      route: `PUT ${S}/grant`,
      holds: { mission_epoch: EPOCH, request_budget: 40, expires_in_minutes: 120 },
    },
  },
  "grant for later missions": {
    args: ["session", "grant", ...ONE, "--budget", "40", "--later-missions"],
    sent: {
      route: `PUT ${S}/grant`,
      holds: {
        mission_epoch: EPOCH,
        request_budget: 40,
        expires_in_minutes: 120,
        later_missions: true,
      },
    },
  },
  "renew for an epoch": {
    args: ["session", "renew", ...ONE, "--budget", "7", "--minutes", "5", "--epoch", "9"],
    sent: {
      route: `PUT ${S}/grant`,
      holds: { mission_epoch: 9, request_budget: 7, expires_in_minutes: 5 },
    },
  },
  "renew the grant of an evening": {
    args: ["session", "renew", ...ONE, "--budget", "7"],
    told: [
      { route: `GET ${S}`, answers: [{ but: { summary: { grant: { later_missions: true } } } }] },
    ],
    sent: {
      route: `PUT ${S}/grant`,
      holds: {
        mission_epoch: EPOCH,
        request_budget: 7,
        expires_in_minutes: 120,
        later_missions: true,
      },
    },
  },
  end: {
    args: ["session", "end", ...ONE],
    sent: { route: `POST ${S}/end`, holds: { mission_epoch: EPOCH } },
  },
  "end an epoch": {
    args: ["session", "end", ...ONE, "--epoch", "2"],
    sent: { route: `POST ${S}/end`, holds: { mission_epoch: 2 } },
  },
  "rewrite an epoch": {
    args: ["session", "rewrite", ...ONE, "--epoch", "2"],
    sent: { route: `POST ${S}/debrief/rewrite`, holds: { mission_epoch: 2 } },
  },
  "change a cap": save(["--commander-cap", "12.5"], {
    ...SAVED,
    "stavka/commander": { ...SAVED["stavka/commander"], daily_spend_cap_usd: 12.5 },
  }),
  "close a tier, unmap another": save(["--commander-cap", "0", "--unmap-sergeant"], {
    ...SAVED,
    "stavka/sergeant": null,
    "stavka/commander": { ...SAVED["stavka/commander"], daily_spend_cap_usd: 0 },
  }),
  "map a tier": save(["--heavy-model", "anthropic/claude-x-2", "--heavy-cap", "4"], {
    ...SAVED,
    "stavka/heavy": { model: "anthropic/claude-x-2", daily_spend_cap_usd: 4 },
  }),
  "try a save": save(["--commander-cap", "12.5", "--dry-run"], null),
  usage: {
    args: ["models", "usage"],
    sent: {
      route: `GET ${O}/models/usage`,
      holds: (now) => ({ from: day(now, 6), to: day(now, 0) }),
    },
  },
  "usage up to a day": {
    args: ["models", "usage", "--to", "2026-03-03"],
    sent: { route: `GET ${O}/models/usage`, holds: { from: "2026-02-25", to: "2026-03-03" } },
  },
  "check a build": {
    args: ["host", "check", "capture", "--build", BUILD, "--no-wait"],
    sent: {
      route: `POST ${H}/checks`,
      holds: { kind: "smoke", scenario: "capture", build: BUILD },
    },
  },
  "install with a wait": {
    args: ["host", "install", BUILD, "--wait-seconds", "30", "--no-follow"],
    sent: { route: `POST ${H}/server/addon/start`, holds: { build: BUILD, wait_seconds: 30 } },
  },
  "server log": {
    args: ["host", "logs", "--level", "warning", "--limit", "5", "--contains", "Depot"],
    sent: {
      route: `GET ${H}/logs`,
      holds: { source: "server", level: "warning", limit: "5", contains: "Depot" },
    },
  },
  "all decisions": DECISIONS,
  "decisions of the rules": {
    ...DECISIONS,
    args: [...DECISIONS.args, "--actor", "rule"],
    shows: ["d3-5", "d3-3"],
  },
  "decisions of a cut list": {
    args: DECISIONS.args,
    told: CUT,
    shows: ["d3-6", "d3-5", "d3-1"],
    next: "d3-5",
  },
  "the general's of a cut list": {
    args: [...DECISIONS.args, "--actor", "general"],
    told: CUT,
    shows: ["d3-1"],
    next: null,
  },
  "commands of a cut list": {
    args: ["session", "commands", ...ONE],
    told: CUT,
    shows: ["c3-9"],
    next: "1700-9",
  },
  "newest decisions": pages(["--limit", "2"], [[["d3-5", "d3-4"], "d3-4"]], [{ limit: "2" }]),
  "newest of the general": pages(
    ["--actor", "general", "--limit", "2"],
    [[["d3-4", "d3-2"], null]],
    [{ actor: "general", limit: "2" }],
  ),
  "older decisions": pages(
    ["--before", "d3-4"],
    [[["d3-3", "d3-1"], null]],
    [{ before: "d3-4", limit: "100" }],
  ),
  // No page is longer than 100.
  "more decisions than a page": pages(
    ["--limit", "150"],
    [
      [["d3-9", "d3-8"], "d3-8"],
      [["d3-7"], null],
    ],
    [{ limit: "100" }, { before: "d3-8", limit: "100" }],
  ),
  "older commands": {
    args: ["session", "commands", ...ONE, "--before", "1700-4", "--limit", "1"],
    told: [
      {
        route: `GET ${S}/commands`,
        answers: [{ but: { receipts: [{ command_id: "c3-2" }], next: "1699-2" } }],
      },
    ],
    asked: { route: `GET ${S}/commands`, queries: [{ before: "1700-4", limit: "1" }] },
    shows: ["c3-2"],
    next: "1699-2",
  },
  "debrief in a file": {
    args: ["session", "export", ...ONE],
    out: true,
    shows: "# Debrief\n\nHeld the ridge.\n",
  },
};
const NAMES = Object.keys(CASES);

interface Listed {
  readonly decisions?: ReadonlyArray<{ readonly id: string }>;
  readonly receipts?: ReadonlyArray<{ readonly command_id: string }>;
  readonly next?: unknown;
}

const shown = (outcome: Outcome): unknown => {
  if (outcome.written !== null) return outcome.written;
  const { decisions, receipts } = JSON.parse(outcome.stdout) as Listed;
  return decisions?.map(({ id }) => id) ?? receipts?.map((row) => row.command_id);
};

const cli = stavkaCli();

export default test<string, { done: string[] }, { cli: typeof cli }>({
  id: "cli-flags",
  maxSteps: 8,
  hosts: { cli },
  state: () => ({ done: [] }),
  choices: (w): Choice<string>[] =>
    NAMES.filter((name) => !w.state.done.includes(name)).map((name) => choice(name)),
  act(w, name) {
    w.state.done.push(name);
    const { args, told, out } = CASES[name] as Case;
    w.hosts.cli.send([
      {
        args: [...args, "--json", "--yes"],
        signedIn: true,
        ...(told === undefined ? {} : { told }),
        ...(out === undefined ? {} : { out }),
      },
    ]);
  },
  reply(w, _sent, raw) {
    const { sent, asked, shows, next } = CASES[w.state.done.at(-1) ?? ""] as Case;
    const [outcome] = raw as ReadonlyArray<Outcome>;
    if (outcome === undefined) return;
    expect(outcome.exit, "run-succeeds").toEqual(0);
    if (sent !== undefined) {
      const request = outcome.requests.find(
        ({ method, path }) => `${method} ${path}` === sent.route,
      );
      const got = request === undefined ? null : (request.body ?? request.query);
      const { holds } = sent;
      // Midnight may have passed since the command read the clock.
      const wanted =
        typeof holds === "function" ? [0, 60_000].map((ago) => holds(Date.now() - ago)) : [holds];
      expect(got, "sent-as-asked").toEqual(
        wanted.find((each) => isDeepStrictEqual(each, got)) ?? wanted[0],
      );
    }
    if (asked !== undefined) {
      const queries = outcome.requests
        .filter(({ method, path }) => `${method} ${path}` === asked.route)
        .map(({ query }) => query);
      expect<ReadonlyArray<object>>(queries, "read-page-by-page").toEqual(asked.queries);
    }
    if (shows !== undefined) expect(shown(outcome), "shown-as-asked").toEqual(shows);
    if (next !== undefined) {
      expect((JSON.parse(outcome.stdout) as Listed).next, "reads-on").toEqual(next);
    }
  },
  check() {},
});
