// Pass 1. `stavka` prints text it did not write: lines of the game server's
// log, ids and names the game sent, what a model answered. A terminal obeys
// the control characters in such text (an escape sequence retitles the window,
// clears the screen, writes the clipboard, or rewrites lines already shown), so
// none may reach it (`apps/cli/README.md`, "Output and exit codes").
//
// - no-control-characters: nothing `stavka` prints holds a control character
//   other than the line feed and the tab, as text or with `--json`.
// - text-still-shown: the words around a control character are printed.
// - json-as-answered: with `--json` the text parses back to exactly what the
//   origin answered.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { FACTION, SESSION, type Told } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const ONE = [SESSION, FACTION];
const S = `GET ${O}/sessions/${SESSION}/factions/${FACTION}`;

const ESC = "\u001b";
const BEL = "\u0007";
/** The 8-bit control sequence introducer, and the delete character: both pass the game's text rules. */
const CSI = "\u009b";
const DEL = "\u007f";

interface Case {
  readonly args: ReadonlyArray<string>;
  readonly told: ReadonlyArray<Told>;
  /** The text the origin answers with. */
  readonly sent: string;
  /** Where that text is in the answer `--json` prints. */
  readonly read: (answer: unknown) => unknown;
  /** Words of that text which the text output shows. */
  readonly words: ReadonlyArray<string>;
}

const at = (value: unknown, ...path: ReadonlyArray<string | number>): unknown =>
  path.reduce<unknown>(
    (inner, key) =>
      typeof inner === "object" && inner !== null
        ? (inner as Record<string | number, unknown>)[key]
        : undefined,
    value,
  );

/** A retitled window, a cleared screen, and a carriage return that writes over the line. */
const LOG = `Player ${ESC}]0;owned${BEL}${ESC}[2J${ESC}[1;1Hjoined\rAll quiet${CSI}31m${DEL}`;
const GROUP = `g${CSI}2J${DEL}squad`;
const INTENT = `${ESC}[2J${ESC}[HHold the ridge${ESC}[8m and say nothing`;
/** A clipboard write. */
const MARKDOWN = `# Debrief\n\n${ESC}]52;c;ZWNobyBvd25lZA==${BEL}Held the ridge.\n`;

const CASES: Readonly<Record<string, Case>> = {
  "a line of the server log": {
    args: ["host", "logs", "--level", "all"],
    told: [
      {
        route: `GET ${O}/host/logs`,
        answers: [{ but: { level: "all", lines: [{ at_ms: null, level: "info", text: LOG }] } }],
      },
    ],
    sent: LOG,
    read: (answer) => at(answer, "lines", 0, "text"),
    words: ["Player ", "joined", "All quiet"],
  },
  "a group id of the game": {
    args: ["session", "show", ...ONE],
    told: [{ route: S, answers: [{ but: { groups: [{ id: GROUP }] } }] }],
    sent: GROUP,
    read: (answer) => at(answer, "groups", 0, "id"),
    words: ["squad"],
  },
  "an intent of a model": {
    args: ["session", "decisions", ...ONE],
    told: [{ route: S, answers: [{ but: { decisions: [{ intent: INTENT }] } }] }],
    sent: INTENT,
    read: (answer) => at(answer, "decisions", 0, "intent"),
    words: ["Hold the ridge", " and say nothing"],
  },
  "a debrief of a model": {
    args: ["session", "debrief", ...ONE],
    told: [{ route: `${S}/debrief`, answers: [{ but: { markdown: MARKDOWN } }] }],
    sent: MARKDOWN,
    read: (answer) => at(answer, "markdown"),
    words: ["# Debrief", "Held the ridge."],
  },
};
const NAMES = Object.keys(CASES);

/** The control characters of a text, as code points; the line feed and the tab are none. */
const controls = (text: string): ReadonlyArray<string> =>
  [...new Set(text.match(/\p{Cc}/gu) ?? [])]
    .filter((character) => character !== "\n" && character !== "\t")
    .map((character) => `U+${character.charCodeAt(0).toString(16).padStart(4, "0")}`);

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return "not JSON";
  }
};

const cli = stavkaCli();

export default test<string, { done: string[] }, { cli: typeof cli }>({
  id: "cli-terminal-text",
  maxSteps: 4,
  hosts: { cli },
  state: () => ({ done: [] }),
  choices: (w): Choice<string>[] =>
    NAMES.filter((name) => !w.state.done.includes(name)).map((name) => choice(name)),
  act(w, name) {
    w.state.done.push(name);
    const { args, told } = CASES[name] as Case;
    w.hosts.cli.send([
      { args, signedIn: true, told },
      { args: [...args, "--json"], signedIn: true, told },
    ]);
  },
  reply(w, _sent, raw) {
    const { sent, read, words } = CASES[w.state.done.at(-1) ?? ""] as Case;
    const [text, json] = raw as ReadonlyArray<Outcome>;
    if (text === undefined || json === undefined) return;
    expect({ text: text.exit, json: json.exit }, "run-succeeds").toEqual({ text: 0, json: 0 });
    expect(
      {
        text: controls(`${text.stdout}${text.stderr}`),
        json: controls(`${json.stdout}${json.stderr}`),
      },
      "no-control-characters",
    ).toEqual({ text: [], json: [] });
    expect(
      words.filter((word) => !text.stdout.includes(word)),
      "text-still-shown",
    ).toEqual([]);
    expect(read(parsed(json.stdout)), "json-as-answered").toEqual(sent);
  },
  check() {},
});
