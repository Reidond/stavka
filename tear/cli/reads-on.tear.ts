// Pass 1. Under a list that goes on, `stavka` prints the command that reads on
// (`apps/cli/README.md`, "Output and exit codes"): "Older decisions: stavka …".
// The owner pastes it into a shell as it stands. The game server's settings
// choose a session's id and faction, and nearly any text can be one
// (`packages/protocol/README.md`): it may start with a dash or hold a space.
//
// - the-printed-command-reads-on: pasted, it exits 0 and asks for the rows
//   before the place it names, of the same session and the same decider.
import { execFileSync } from "node:child_process";

import { type Choice, choice, expect, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import { FACTION, SESSION } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

/** No issue could be filed: GitHub's sign-in was down on 2026-12-24. The fix follows on this branch. */
const ISSUE = "not filed (branch cli/older-decisions-dashed)";

const LISTS = ["decisions", "commands", "matches"] as const;
type List = (typeof LISTS)[number];
/** Where each list goes on, in the form the operator API has for it. */
const PLACE: Readonly<Record<List, string | number>> = {
  decisions: "d3-8",
  commands: "1700000000000-41",
  matches: 2,
};
/** The field of a page that holds its rows. */
const ROWS: Readonly<Record<List, string>> = {
  decisions: "decisions",
  commands: "receipts",
  matches: "matches",
};

interface Listed {
  readonly op: "list";
  readonly list: List;
  readonly session: string;
  readonly faction: string;
  /** `--actor rule`, which only the decisions have. */
  readonly rules: boolean;
}
type Act = Listed | { readonly op: "paste" };

interface State {
  /** The last list read, and the command printed under it. */
  read: { readonly of: Listed; readonly command: string } | null;
  pasted: boolean;
}

const pathOf = ({ list, session, faction }: Listed): string =>
  `/api/operator/sessions/${encodeURIComponent(session)}/factions/${encodeURIComponent(faction)}/${list}`;

/** The origin has the session, and one row of the list; `next` is where older ones begin. */
const told = (listed: Listed, next: string | number | null) => [
  {
    route: `GET ${pathOf(listed)}`,
    answers: [
      {
        like: pathOf({ ...listed, session: SESSION, faction: FACTION }),
        but: { [ROWS[listed.list]]: [{}], next },
      },
    ],
  },
];

const filter = ({ list, rules }: Listed): ReadonlyArray<string> =>
  list === "decisions" && rules ? ["--actor", "rule"] : [];

/** The words a shell gives `stavka` for a line; `null` when it cannot read the line. */
const words = (line: string): ReadonlyArray<string> | null => {
  try {
    return execFileSync("sh", ["-c", `stavka() { printf '%s\\n' "$@"; }\n${line}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\n")
      .slice(0, -1);
  } catch {
    return null;
  }
};

const cli = stavkaCli();

export default test<Act, State, { cli: typeof cli }>({
  id: "cli-reads-on",
  maxSteps: 6,
  hosts: { cli },
  state: () => ({ read: null, pasted: false }),
  choices: (w): Choice<Act>[] => [
    w.state.read === null || w.state.pasted
      ? generated<Act>(
          "list",
          g.object({
            op: "list" as const,
            list: g.element(LISTS),
            session: g.element([SESSION, "-friday", "friday night", "it's late"]),
            faction: g.element([FACTION, "--us"]),
            rules: g.bool(),
          }) as never,
        )
      : choice<Act>({ op: "paste" }),
  ],
  act(w, action) {
    if (action.op === "list") {
      w.state.read = { of: action, command: "" };
      w.state.pasted = false;
      const { list, session, faction } = action;
      w.hosts.cli.send([
        {
          args: ["session", list, ...filter(action), "--limit", "1", "--", session, faction],
          signedIn: true,
          told: told(action, PLACE[list]),
        },
      ]);
      return;
    }
    if (w.state.read === null) return;
    w.state.pasted = true;
    const { of, command } = w.state.read;
    w.hosts.cli.send([
      { args: words(command) ?? ["unreadable"], signedIn: true, told: told(of, null) },
    ]);
  },
  reply(w, _sent, raw) {
    const [run] = raw as ReadonlyArray<Outcome>;
    const { read, pasted } = w.state;
    if (run === undefined || read === null) return;
    const { of } = read;
    if (!pasted) {
      expect(run.exit, "the-list-is-read").toEqual(0);
      const command = /^Older \w+: (stavka .*)$/m.exec(run.stdout)?.[1] ?? "";
      w.state.read = { of, command };
      return;
    }
    if (run.exit !== 0 && /^-|[ ']/m.test(`${of.session}\n${of.faction}`)) {
      knownBug("the-printed-command-loses-the-session", { issue: ISSUE });
    }
    expect(
      {
        exit: run.exit,
        asked: run.requests.map(({ method, path, query }) => ({
          method,
          path,
          before: query["before"],
          actor: query["actor"],
        })),
      },
      "the-printed-command-reads-on",
    ).toEqual({
      exit: 0,
      asked: [
        {
          method: "GET",
          path: pathOf(of),
          before: String(PLACE[of.list]),
          actor: filter(of)[1],
        },
      ],
    });
  },
  check() {},
});
