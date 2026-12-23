// Pass 1. What the text of `stavka` says of a state that the bare numbers do
// not (`apps/cli/README.md`, "Output and exit codes"), in the words of the war
// room and the Models page: where a grant stands, that a tier refuses calls,
// what the day's probes cost of their cap, that there was no usage, that the
// cost of a call was never learned, why a decision has no intent, what is from
// an earlier mission, and that a full list has left the older decisions out.
//
// - state-said: each thing shown carries the marks of its state, and no other.
// - cut-said: the text says that older decisions are not listed when the
//   session has more than its list, unless `--limit` ended it.
// - json-as-answered: with `--json` the decisions are the answer's, with no word added.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { FACTION, SESSION, type Told } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const ONE = [SESSION, FACTION];
const S = `GET ${O}/sessions/${SESSION}/factions/${FACTION}`;
/** One clock for every case, so that a run repeated in a later trial is the same run. */
const NOW = Date.now();
const MINUTE = 60_000;

const MARKS = [
  "about to end",
  "spent",
  "expired",
  "later missions too",
  "does not cover this mission",
  "This mission only",
  "they start with rules",
  "This mission is not covered",
  "Covered: from",
  "The cap is $0",
  "Cap reached",
  "Deciding…",
  "No decision: the model call ended as timeout.",
  "No decision: the call failed.",
  "No stated intent",
  "epoch 2",
  "epoch 3",
  "No usage",
  "2 calls, $0.42 of the $1.00",
  "2 calls, $1.00 of the $1.00",
  "The cost of 1 call was",
  "it timed out, lost its connection",
  "The cost of 2 calls was",
  "they timed out, lost their connection",
  "$0.39",
] as const;
type Mark = (typeof MARKS)[number];
const CUT = "Older decisions are not listed";

interface Case {
  readonly args: ReadonlyArray<string>;
  readonly told: ReadonlyArray<Told>;
  /** The text is read by the line, or by the paragraph. */
  readonly by: "\n" | "\n\n";
  /** The marks of each thing shown, by a text only its first line or paragraph has. */
  readonly marks: Readonly<Record<string, ReadonlyArray<Mark> | "not shown">>;
  /** For a list of decisions: whether it says that older ones are left out, and the ids `--json` prints. */
  readonly list?: { readonly cut: boolean; readonly ids: string[] };
}

/** The stand-in's grant: 500 requests, for the epoch that runs. */
const grant = (used: number, minutes: number, marks: ReadonlyArray<Mark>, ended = false): Case => ({
  args: ["session", "show", ...ONE],
  told: [
    {
      route: S,
      answers: [
        {
          but: {
            summary: {
              mission_ended: ended,
              grant: { requests_used: used, expires_at_ms: NOW + minutes * MINUTE },
            },
          },
        },
      ],
    },
  ],
  by: "\n",
  marks: { "AI grant:": marks, "Grant covers:": ["This mission only"] },
});

/** A grant for later missions too, given in epoch 2: 5 requests there and 7 in the next one. */
const evening = (
  extra: Record<string, unknown>,
  standing: ReadonlyArray<Mark>,
  covers: ReadonlyArray<Mark>,
): Case => ({
  args: ["session", "show", ...ONE],
  told: [
    {
      route: S,
      answers: [
        {
          but: {
            summary: {
              grant: {
                later_missions: true,
                missions: [
                  { mission_epoch: 2, since_ms: NOW - 90 * MINUTE, requests_used: 5 },
                  { mission_epoch: 3, since_ms: NOW - 30 * MINUTE, requests_used: 7 },
                ],
                ...extra,
              },
            },
          },
        },
      ],
    },
  ],
  by: "\n",
  marks: { "AI grant:": standing, "Grant covers:": covers },
});

const tier = (cap: number, spent: number, marks: ReadonlyArray<Mark>): Case => ({
  args: ["models", "tiers"],
  told: [
    {
      route: `GET ${O}/models/tiers`,
      answers: [{ but: { tiers: { "stavka/commander": { daily_spend_cap_usd: cap } } } }],
    },
    {
      route: `GET ${O}/models/usage`,
      answers: [
        {
          but: {
            // The next day too, for a run over midnight UTC.
            rows: [NOW, NOW + 1440 * MINUTE].map((at) => ({
              day: new Date(at).toISOString().slice(0, 10),
              tier: "stavka/commander",
              model: "anthropic/claude-x-1",
              calls: 1,
              input_tokens: 10,
              output_tokens: 5,
              spend_usd: spent,
            })),
          },
        },
      ],
    },
  ],
  by: "\n\n",
  marks: { "stavka/sergeant ·": [], "stavka/commander ·": marks, "stavka/heavy ·": [] },
});

/**
 * A day on which only probes called a model: two of one model, for this many
 * dollars; so many of the calls ended without telling what they cost.
 */
const probed = (
  command: "tiers" | "usage",
  spent: number,
  shown: Case["marks"],
  lost?: number,
): Case => ({
  args: ["models", command],
  told: [
    {
      route: `GET ${O}/models/usage`,
      answers: [
        {
          but: {
            probes: [NOW, NOW + 1440 * MINUTE].map((at) => ({
              day: new Date(at).toISOString().slice(0, 10),
              model: "anthropic/claude-x-1",
              calls: 2,
              input_tokens: 10,
              output_tokens: 5,
              spend_usd: spent,
            })),
            ...(lost === undefined ? {} : { lost: { calls: lost, spend_usd: 0.39 } }),
          },
        },
      ],
    },
  ],
  by: command === "tiers" ? "\n\n" : "\n",
  marks: shown,
});

/** Ids are `d<epoch>-<n>`; the stand-in's mission is epoch 3. */
const MIXED = [
  { id: "d3-5", status: "pending", intent: "", inference_status: null, orders: [] },
  { id: "d3-4", status: "failed", intent: "", inference_status: "timeout", orders: [] },
  { id: "d3-3", status: "failed", intent: "", inference_status: null, orders: [] },
  { id: "d3-2", status: "applied", intent: "", orders: [] },
  { id: "d3-1", status: "applied" },
  { id: "d2-9", status: "applied" },
  { id: "d2-8", status: "failed", intent: "", inference_status: "timeout", orders: [] },
];
const MIXED_MARKS: Case["marks"] = {
  "d3-5": ["Deciding…"],
  "d3-4": ["No decision: the model call ended as timeout."],
  "d3-3": ["No decision: the call failed."],
  "d3-2": ["No stated intent"],
  "d3-1": [],
  "d2-9": ["epoch 2"],
  "d2-8": ["No decision: the model call ended as timeout.", "epoch 2"],
};
/** As many decisions of the rules as a session lists, with older ones behind them. */
const FULL = Array.from({ length: 100 }, (_, at) => ({ id: `d3-${200 - at}`, actor: "rule" }));

const decisions = (
  rows: ReadonlyArray<{ readonly id: string }>,
  flags: ReadonlyArray<string>,
  marks: Case["marks"],
  cut: boolean,
  shown = rows.length,
): Case => ({
  args: ["session", "decisions", ...ONE, ...flags],
  told: [
    {
      route: S,
      answers: [
        {
          but: {
            // An ended mission, so that `--follow` prints the list and ends.
            summary: { mission_ended: true },
            decisions: rows,
            older: {
              decisions: { general: null, rule: cut ? rows.at(-1)?.id : null, sergeant: null },
              receipts: null,
            },
          },
        },
      ],
    },
    {
      route: `${S}/decisions`,
      answers: [{ but: { decisions: rows.slice(0, shown), next: rows[shown - 1]?.id } }],
    },
  ],
  by: "\n\n",
  marks,
  list: { cut, ids: rows.slice(0, shown).map(({ id }) => id) },
});

const CASES: Readonly<Record<string, Case>> = {
  "a live grant": grant(12, 60, []),
  "a grant for five more minutes": grant(12, 5, ["about to end"]),
  "a grant with few requests left": grant(460, 60, ["about to end"]),
  "a spent grant": grant(500, 60, ["spent"]),
  "an expired grant": grant(12, -5, ["expired"]),
  "the grant of an ended mission": grant(12, 5, [], true),
  "a grant for the evening": evening({}, ["later missions too"], ["Covered: from"]),
  "an evening that starts with rules": evening(
    { rules: true },
    ["later missions too"],
    ["they start with rules", "Covered: from"],
  ),
  "an evening whose time ran out before the mission": evening(
    { mission_epoch: 2, ended: "expired", expires_at_ms: NOW - 45 * MINUTE },
    ["does not cover this mission"],
    ["expired", "This mission is not covered", "Covered: from"],
  ),
  "an evening whose budget ran out before the mission": evening(
    { mission_epoch: 2, ended: "spent", requests_used: 500 },
    ["does not cover this mission"],
    ["spent", "This mission is not covered", "Covered: from"],
  ),
  "a tier under its cap": tier(10, 9.5, []),
  "a tier at its cap": tier(10, 10, ["Cap reached"]),
  "a closed tier": tier(0, 0, ["The cap is $0"]),
  "probes under their cap": probed("tiers", 0.42, {
    "Probes today": ["2 calls, $0.42 of the $1.00"],
    "stavka/commander ·": [],
  }),
  "probes at their cap": probed("tiers", 1, {
    "Probes today": ["Cap reached", "2 calls, $1.00 of the $1.00"],
    "stavka/commander ·": [],
  }),
  "a call of unknown cost": probed(
    "tiers",
    0.42,
    { "never learned": ["The cost of 1 call was", "it timed out, lost its connection", "$0.39"] },
    1,
  ),
  "usage with calls of unknown cost": probed(
    "usage",
    0.42,
    {
      "never learned": [
        "The cost of 2 calls was",
        "they timed out, lost their connection",
        "$0.39",
      ],
    },
    2,
  ),
  "usage without such calls": probed("usage", 0.42, { "never learned": "not shown" }, 0),
  "usage of probes alone": probed("usage", 0.42, { "Usage, ": [], "Probes ": [] }),
  /** The stand-in's own report has no `probes`, as one of a service that does not count them. */
  "no usage": {
    args: ["models", "usage"],
    told: [],
    by: "\n",
    marks: { "(UTC)": ["No usage"] },
  },
  decisions: decisions(MIXED, [], MIXED_MARKS, false),
  "decisions, followed": decisions(MIXED, ["--follow"], MIXED_MARKS, false),
  "a full list": decisions(FULL, [], { "d3-200": [], "d3-101": [] }, true),
  "a full list, followed": decisions(FULL, ["--follow"], { "d3-200": [], "d3-101": [] }, true),
  "the newest of a full list": decisions(FULL, ["--limit", "3"], { "d3-198": [] }, false, 3),
  commands: {
    args: ["session", "commands", ...ONE],
    told: [
      {
        route: S,
        answers: [
          { but: { receipts: [{ command_id: "c3-1" }, { command_id: "c2-7" }], decisions: [] } },
        ],
      },
    ],
    by: "\n",
    marks: { "c3-1": [], "c2-7": ["epoch 2"] },
  },
};
const NAMES = Object.keys(CASES);

const cli = stavkaCli();

export default test<string, { done: string[] }, { cli: typeof cli }>({
  id: "cli-states",
  maxSteps: 8,
  hosts: { cli },
  state: () => ({ done: [] }),
  choices: (w): Choice<string>[] =>
    NAMES.filter((name) => !w.state.done.includes(name)).map((name) => choice(name)),
  act(w, name) {
    w.state.done.push(name);
    const { args, told, list } = CASES[name] as Case;
    w.hosts.cli.send([
      { args, signedIn: true, told },
      ...(list === undefined ? [] : [{ args: [...args, "--json"], signedIn: true, told }]),
    ]);
  },
  reply(w, _sent, raw) {
    const { by, marks, list } = CASES[w.state.done.at(-1) ?? ""] as Case;
    const [text, json] = raw as ReadonlyArray<Outcome>;
    if (text === undefined) return;
    expect(text.exit, "run-succeeds").toEqual(0);
    const parts = text.stdout.split(by);
    const said = Object.keys(marks).map((thing) => {
      const part = parts.find((each) => each.includes(thing));
      return [
        thing,
        part === undefined ? "not shown" : MARKS.filter((mark) => part.includes(mark)),
      ];
    });
    expect(Object.fromEntries(said), "state-said").toEqual(marks);
    if (list === undefined || json === undefined) return;
    expect(`${text.stdout}${text.stderr}`.includes(CUT), "cut-said").toEqual(list.cut);
    const follows = json.args.includes("--follow");
    const rows = (
      follows
        ? json.stdout
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as unknown)
            .reverse()
        : (JSON.parse(json.stdout) as { readonly decisions: unknown }).decisions
    ) as ReadonlyArray<{ readonly id: string }>;
    expect(
      {
        exit: json.exit,
        ids: rows.map(({ id }) => id),
        worded: `${json.stdout}${json.stderr}`.includes(CUT),
      },
      "json-as-answered",
    ).toEqual({ exit: 0, ids: list.ids, worded: false });
  },
  check() {},
});
