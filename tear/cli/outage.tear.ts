// Pass 1. What `stavka` says when the deployment is down (`apps/cli/README.md`,
// "Output and exit codes"): Cloudflare then answers in its place, with a page
// and a status of its own, whatever the call. The owner reads it in the middle
// of a match.
//
// - an-outage-is-named: with 502 to 504 and 520 to 530 the command says that the
//   deployment does not answer, with the status, and nothing of the contract;
//   with another status it does not call the deployment down.
// - says-what-to-do: it then says to leave the game server alone, and to try
//   again only of a read: a change may have been made.
// - a-failure-is-no-answer: it exits 1 and prints no answer.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { FACTION, SESSION } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const ONE = [SESSION, FACTION];

const CALLS = [
  // The contract has a 502 for this one, with a body that this page is not.
  { args: ["sessions", "list"], route: `GET ${O}/sessions`, changes: false },
  { args: ["whoami"], route: `GET ${O}/me`, changes: false },
  {
    args: ["session", "mode", ...ONE, "rule"],
    route: `PUT ${O}/sessions/${SESSION}/factions/${FACTION}/mode`,
    changes: true,
  },
] as const;

const DOWN = [502, 503, 504, 520, 522, 524, 530];
const OTHER = [500, 505, 519, 531];

const cli = stavkaCli();

/** An action is the status of every answer to the three commands. */
export default test<number, { status: number }, { cli: typeof cli }>({
  id: "cli-outage",
  maxSteps: 4,
  hosts: { cli },
  state: () => ({ status: 0 }),
  choices: (): Choice<number>[] => [...DOWN, ...OTHER].map((status) => choice(status)),
  act(w, status) {
    w.state.status = status;
    w.hosts.cli.send(
      CALLS.map(({ args, route }) => ({
        args,
        signedIn: true,
        told: [{ route, answers: [{ page: status }] }],
      })),
    );
  },
  reply(w, _sent, raw) {
    const { status } = w.state;
    const down = DOWN.includes(status);
    (raw as ReadonlyArray<Outcome>).forEach(({ args, exit, stdout, stderr }, at) => {
      const command = args.join(" ");
      const changes = CALLS[at]?.changes === true;
      expect({ command, status, exit, stdout }, "a-failure-is-no-answer").toEqual({
        command,
        status,
        exit: 1,
        stdout: "",
      });
      expect(
        {
          command,
          named: stderr.includes(`The deployment does not answer (HTTP ${status})`),
          contract: down && stderr.includes("does not declare"),
        },
        "an-outage-is-named",
      ).toEqual({ command, named: down, contract: false });
      expect(
        {
          command,
          status,
          leaveIt: stderr.includes("connects again by itself"),
          again: stderr.includes("Try again in a minute"),
          mayBeDone: stderr.includes("may still have been done"),
        },
        "says-what-to-do",
      ).toEqual({
        command,
        status,
        leaveIt: down,
        again: down && !changes,
        mayBeDone: down && changes,
      });
    });
  },
  check() {},
});
