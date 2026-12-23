// Pass 1. What the words of a `stavka` command mean (`stavka <command>
// --help`, `packages/operator-api/README.md`): the owner grants AI, ends a
// mission, saves caps, reads usage and logs, narrows a list or writes a file.
//
// - sent-as-asked: the request that changes or reads something carries what
//   the flags name, and the documented default for a flag left out; with
//   `--dry-run` nothing is sent.
// - shown-as-asked: a list holds the entries the flags ask for, and `--out`
//   the file.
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
  /** The route the flags are about, and what it is sent: `null` for no request at all. */
  readonly sent?: { readonly route: string; readonly holds: object | null };
  /** What the run shows: the ids of a list, or the text of the file. */
  readonly shows?: unknown;
}

const day = (back: number): string =>
  new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);

/** Decisions newest first, as the origin lists them. */
const DECISIONS: ReadonlyArray<Told> = [
  {
    route: `GET ${S}`,
    answers: [
      {
        but: {
          decisions: [
            { id: "d-5", actor: "rule" },
            { id: "d-4", actor: "general" },
            { id: "d-3", actor: "rule" },
            { id: "d-2", actor: "general" },
            { id: "d-1", actor: "general" },
          ],
        },
      },
    ],
  },
];
const decisions = (flags: ReadonlyArray<string>, shows: ReadonlyArray<string>): Case => ({
  args: ["session", "decisions", ...ONE, ...flags],
  told: DECISIONS,
  shows,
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
  "renew for an epoch": {
    args: ["session", "renew", ...ONE, "--budget", "7", "--minutes", "5", "--epoch", "9"],
    sent: {
      route: `PUT ${S}/grant`,
      holds: { mission_epoch: 9, request_budget: 7, expires_in_minutes: 5 },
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
    sent: { route: `GET ${O}/models/usage`, holds: { from: day(6), to: day(0) } },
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
  "all decisions": decisions([], ["d-5", "d-4", "d-3", "d-2", "d-1"]),
  "newest decisions": decisions(["--limit", "2"], ["d-5", "d-4"]),
  "newest of the general": decisions(["--actor", "general", "--limit", "2"], ["d-4", "d-2"]),
  "debrief in a file": {
    args: ["session", "export", ...ONE],
    out: true,
    shows: "# Debrief\n\nHeld the ridge.\n",
  },
};
const NAMES = Object.keys(CASES);

const shown = (outcome: Outcome): unknown => {
  if (outcome.written !== null) return outcome.written;
  const rows = JSON.parse(outcome.stdout) as unknown;
  return Array.isArray(rows) ? rows.map((row: { id?: unknown }) => row.id) : rows;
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
    const { sent, shows } = CASES[w.state.done.at(-1) ?? ""] as Case;
    const [outcome] = raw as ReadonlyArray<Outcome>;
    if (outcome === undefined) return;
    expect(outcome.exit, "run-succeeds").toEqual(0);
    if (sent !== undefined) {
      const request = outcome.requests.find(
        ({ method, path }) => `${method} ${path}` === sent.route,
      );
      expect(
        request === undefined ? null : (request.body ?? request.query),
        "sent-as-asked",
      ).toEqual(sent.holds);
    }
    if (shows !== undefined) expect(shown(outcome), "shown-as-asked").toEqual(shows);
  },
  check() {},
});
