// Pass 1. What `stavka` says when the connection breaks before the answer
// (`apps/cli/README.md`, "Output and exit codes"): the request has arrived, so a
// restart or a grant may have been made, and an owner who reads that it was not
// repeats it. Every write of the operator API, and some reads.
//
// - a-write-may-be-done: it says that what was asked may still have been done,
//   and names the command that shows it; of a read it says neither.
// - a-lost-answer-is-no-answer: it exits 1 and prints no answer.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { BUILD, FACTION, SESSION } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const ONE = [SESSION, FACTION];
const S = `${O}/sessions/${SESSION}/factions/${FACTION}`;
const SHOW = "stavka session show";
const LIST = "stavka sessions list";
const STATUS = "stavka host status";
const INSTALLED = "stavka host install-status";

interface Lost {
  readonly args: ReadonlyArray<string>;
  /** The request whose answer is lost. */
  readonly route: string;
  /** The command that shows whether it was done; `null` for a read. */
  readonly shownBy: string | null;
}

const lost = (args: ReadonlyArray<string>, route: string, shownBy: string | null): Lost => ({
  args,
  route,
  shownBy,
});

const CALLS: ReadonlyArray<Lost> = [
  lost(["host", "restart", "--yes"], `POST ${O}/host/server/restart`, STATUS),
  lost(["session", "grant", ...ONE], `PUT ${S}/grant`, SHOW),
  lost(["host", "start"], `POST ${O}/host/server/start`, STATUS),
  lost(["host", "stop", "--yes"], `POST ${O}/host/server/stop`, STATUS),
  lost(["host", "install", BUILD, "--yes"], `POST ${O}/host/server/addon/start`, INSTALLED),
  lost(["host", "install-wait", BUILD, "--yes"], `POST ${O}/host/server/addon`, INSTALLED),
  lost(["host", "check", "smoke"], `POST ${O}/host/checks`, "stavka host checks"),
  lost(["session", "renew", ...ONE], `PUT ${S}/grant`, SHOW),
  lost(["session", "revoke", ...ONE, "--yes"], `DELETE ${S}/grant`, SHOW),
  lost(["session", "mode", ...ONE, "rule"], `PUT ${S}/mode`, SHOW),
  lost(["session", "end", ...ONE, "--yes"], `POST ${S}/end`, SHOW),
  // Of an earlier match too, which `session debrief` does not show.
  lost(
    ["session", "rewrite", ...ONE, "--yes"],
    `POST ${S}/debrief/rewrite`,
    "stavka session match ",
  ),
  lost(["session", "forget", ...ONE, "--yes"], `DELETE ${S}`, LIST),
  lost(["sessions", "stop-ai", "--yes"], `DELETE ${O}/sessions/grants`, LIST),
  lost(["models", "save", "--heavy-cap", "0"], `PUT ${O}/models/tiers`, "stavka models tiers"),
  lost(["models", "probe", "commander"], `POST ${O}/models/probe`, "stavka models tiers"),
  // Nothing was asked for yet when the read before a write is lost.
  lost(["session", "grant", ...ONE], `GET ${S}`, null),
  lost(["host", "status"], `GET ${O}/host/status`, null),
];

const cli = stavkaCli();

/** An action is a pair of these calls, by the place of the first. */
export default test<number, { at: number }, { cli: typeof cli }>({
  id: "cli-lost-answer",
  maxSteps: 6,
  hosts: { cli },
  state: () => ({ at: 0 }),
  choices: (): Choice<number>[] => CALLS.flatMap((_, at) => (at % 2 === 0 ? [choice(at)] : [])),
  act(w, at) {
    w.state.at = at;
    w.hosts.cli.send(
      CALLS.slice(at, at + 2).map(({ args, route }) => ({
        args,
        signedIn: true,
        told: [{ route, answers: [{ lost: true }] }],
      })),
    );
  },
  reply(w, _sent, raw) {
    (raw as ReadonlyArray<Outcome>).forEach(({ args, exit, stdout, stderr }, place) => {
      const { route, shownBy } = CALLS[w.state.at + place] as Lost;
      const command = args.join(" ");
      expect({ command, route, exit, stdout }, "a-lost-answer-is-no-answer").toEqual({
        command,
        route,
        exit: 1,
        stdout: "",
      });
      expect(
        {
          command,
          mayBeDone: stderr.includes("may still have been done"),
          shown: shownBy === null || stderr.includes(`\`${shownBy}`),
        },
        "a-write-may-be-done",
      ).toEqual({ command, mayBeDone: shownBy !== null, shown: true });
    });
  },
  check() {},
});
