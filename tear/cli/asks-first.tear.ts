// Pass 1. A destructive command on a terminal (`apps/cli/README.md`,
// "Confirmation"): it says what it will do and asks, and the owner types an
// answer. `cli-commands` runs the same commands without a terminal, with
// `--yes` and without.
//
// - only-yes-does-it: the change is sent after a typed `y`, and not after
//   Enter alone or Ctrl-C.
// - says-first-what-it-does: whichever it is, the consequences were printed.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { BUILD, FACTION, NATIVE, SESSION, type Told } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const ONE = [SESSION, FACTION];
const S = `${O}/sessions/${SESSION}/factions/${FACTION}`;
const N = `${O}/sessions/${NATIVE}/factions/${FACTION}`;

interface Asking {
  readonly args: ReadonlyArray<string>;
  readonly told?: ReadonlyArray<Told>;
  /** The request that changes something. */
  readonly sends: string;
  /** What the owner has to know before the answer. */
  readonly says: string;
}

const COMMANDS: Readonly<Record<string, Asking>> = {
  stop: {
    args: ["host", "stop"],
    sends: `POST ${O}/host/server/stop`,
    says: "the running mission ends",
  },
  restart: {
    args: ["host", "restart"],
    sends: `POST ${O}/host/server/restart`,
    says: "2 connected players are dropped",
  },
  install: {
    args: ["host", "install", BUILD],
    sends: `POST ${O}/host/server/addon/start`,
    says: "anyone connected is dropped and the running mission ends",
  },
  "install and wait": {
    args: ["host", "install-wait", BUILD],
    sends: `POST ${O}/host/server/addon`,
    says: "anyone connected is dropped and the running mission ends",
  },
  end: {
    args: ["session", "end", ...ONE],
    sends: `POST ${S}/end`,
    says: "groups keep their last orders",
  },
  forget: {
    args: ["session", "forget", ...ONE],
    sends: `DELETE ${S}`,
    says: "its debrief, its earlier matches",
  },
  revoke: {
    args: ["session", "revoke", ...ONE],
    sends: `DELETE ${S}/grant`,
    says: "The rule commander takes over",
  },
  "stop all AI": {
    args: ["sessions", "stop-ai"],
    sends: `DELETE ${O}/sessions/grants`,
    says: "The game goes on",
  },
  rewrite: {
    args: ["session", "rewrite", ...ONE],
    sends: `POST ${S}/debrief/rewrite`,
    says: "with the model",
  },
  "give the seat away": {
    args: ["session", "mode", NATIVE, FACTION, "rule"],
    sends: `PUT ${N}/mode`,
    says: "goes back to the game's own AI commander",
  },
  "grant with squads": {
    args: ["session", "grant", NATIVE, FACTION],
    told: [{ route: `GET ${N}`, answers: [{ but: { summary: { hq_squads: true } } }] }],
    sends: `PUT ${N}/grant`,
    says: "Stavka recruits AI squads",
  },
};

/** What the owner types. */
const ANSWERS = { enter: "\r", "ctrl-c": "\u0003", yes: "y" } as const;

interface Act {
  readonly command: string;
  readonly answer: keyof typeof ANSWERS;
}

const cli = stavkaCli();

export default test<Act, { done: Act[] }, { cli: typeof cli }>({
  id: "cli-asks-first",
  maxSteps: Object.keys(COMMANDS).length,
  hosts: { cli },
  state: () => ({ done: [] }),
  /** Every trial runs each command once. */
  choices: (w): Choice<Act>[] =>
    Object.keys(COMMANDS)
      .filter((command) => !w.state.done.some((act) => act.command === command))
      .flatMap((command) => [
        choice<Act>({ command, answer: "enter" }, 2),
        choice<Act>({ command, answer: "ctrl-c" }),
        choice<Act>({ command, answer: "yes" }),
      ]),
  act(w, act) {
    w.state.done.push(act);
    const { args, told = [] } = COMMANDS[act.command] as Asking;
    w.hosts.cli.send([{ args, signedIn: true, told, typed: ANSWERS[act.answer] }]);
  },
  reply(w, _sent, raw) {
    const act = w.state.done.at(-1) as Act;
    const { sends, says } = COMMANDS[act.command] as Asking;
    const [outcome] = raw as ReadonlyArray<Outcome>;
    if (outcome === undefined) return;
    const yes = act.answer === "yes";
    expect(
      {
        ...act,
        sent: outcome.requests
          .map(({ method, path }) => `${method} ${path}`)
          .filter((request) => !request.startsWith("GET ")),
        exit: outcome.exit,
      },
      "only-yes-does-it",
    ).toEqual({ ...act, sent: yes ? [sends] : [], exit: yes ? 0 : 5 });
    // A terminal breaks its lines where it likes.
    const printed = outcome.stdout.replaceAll(/\s+/g, " ");
    expect(
      { ...act, said: printed.includes(says) ? says : printed.slice(0, 600) },
      "says-first-what-it-does",
    ).toEqual({ ...act, said: says });
  },
  check() {},
});
