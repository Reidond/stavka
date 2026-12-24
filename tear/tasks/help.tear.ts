// Pass 1. Asking what a command does never does it (`AGENTS.md`, "Tooling
// architecture"): `--help` behind a root command of `@stavka/tasks` or a script
// of `host/bin` prints what it is for, its options and whether it changes
// anything live, and exits 0; a flag the command does not have is refused; and
// neither starts, copies, writes or asks anything, whatever stands before the
// flag. The two that change production above all: `pnpm run deploy:production`
// and `pnpm mod:deploy`.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, type Outcome, typed } from "./support/help.ts";

interface Command {
  readonly options: ReadonlyArray<string>;
  readonly live?: true;
  /** Words that may stand before the flag; without any it is typed alone. */
  readonly before?: ReadonlyArray<string>;
}

const TASKS: Readonly<Record<string, Command>> = {
  "pnpm run deploy:production": { options: ["--dry-run"], live: true, before: ["--dry-run"] },
  "pnpm mod:deploy": {
    options: ["--wait", "--label", "--yes"],
    live: true,
    // The flag in the place of a label: `--label --help` is no label.
    before: ["--wait 5", "--label", "-- --wait 5", "--wrong"],
  },
  "pnpm session:replay": {
    options: [
      "--capture",
      "--faction",
      "--pace",
      "--session-id",
      "--origin",
      "--timeout",
      "--retries",
    ],
    live: true,
  },
  "pnpm mod:check": { options: ["--scenario", "--scenarios", "--timeout", "--addon", "--host"] },
  "pnpm mod:logs": { options: ["--source", "--level", "--limit", "--contains"] },
  "pnpm mod:pack": { options: ["--out"] },
  "pnpm mod:doctor": { options: [] },
  "pnpm verify": { options: [] },
  "pnpm test:tear": { options: [] },
  "pnpm lint:tailwind": { options: [] },
  "pnpm eval": { options: ["--replay", "--fixtures"], before: ["--replay", "--wrong"] },
};

const SCRIPTS: Readonly<Record<string, Command>> = {
  "host/bin/agent-update": {
    options: [],
    before: ["--build-only", "--rollback", "HEAD", "--wrong"],
  },
  "host/bin/host-setup": { options: [], before: ["--install-game", "--server", "--wrong"] },
  "host/bin/mod-check": { options: ["--addon"], before: ["--scenario compile", "--wrong"] },
  "host/bin/boat-arena": { options: ["--limit"], before: ["--keep", "--prepare", "--wrong"] },
  "host/bin/game-client": {
    options: [],
    before: ["start", "stop", "restart", "build", "logs", "--wrong"],
  },
  "host/bin/game-host": { options: [], before: ["--wrong"] },
  "host/bin/player-server": { options: [], before: [] },
  "host/bin/test-slot": { options: ["--wait"], before: ["--wait 5", "--wait", "--wrong"] },
  "host/bin/host-ssh": { options: [], before: [] },
};

/**
 * Where the next word may be anything, an option's value or another program's
 * word: only `--help` is this script's then.
 */
const ANY_WORD: ReadonlyArray<readonly [string, string]> = [
  ["host/bin/game-client", "steam"],
  ["host/bin/game-client", "play"],
  ["host/bin/game-client", "exec"],
  ["host/bin/game-client", "act"],
  ["host/bin/game-client", "act click"],
  ["host/bin/game-client", "shot name"],
  ["host/bin/boat-arena", "--world"],
  ["host/bin/mod-check", "--groups"],
  ["host/bin/player-server", "a-run"],
  ["host/bin/host-ssh", ""],
  ["host/bin/host-ssh", "-o BatchMode=yes"],
  ["host/bin/host-ssh", "-T -l somebody"],
];

const words = (text: string): ReadonlyArray<string> => text.split(" ").filter(Boolean);
const CALLS: ReadonlyArray<Call> = [
  ...Object.entries(TASKS).flatMap(([command, { before = [] }]) =>
    ["", ...before].map((first) => ({
      command,
      before: words(first),
      last: ["--help", "--bogus"],
    })),
  ),
  ...Object.entries(SCRIPTS)
    .filter(([command]) => command !== "host/bin/host-ssh")
    .flatMap(([command, { before = [] }]) =>
      ["", ...before].map((first) => ({
        command,
        before: words(first),
        last: ["--help", "-h", "--bogus"],
      })),
    ),
  ...ANY_WORD.map(([command, first]) => ({
    command,
    before: words(first),
    last: ["--help", "-h"],
  })),
];

const shell = typed();
const same = (one: Call, other: Call): boolean =>
  one.command === other.command && one.before.join() === other.before.join();

export default test<Call, { typed: ReadonlyArray<Call> }, { shell: typeof shell }>({
  id: "tasks-help",
  maxSteps: 8,
  hosts: { shell },
  state: () => ({ typed: [] }),
  choices: (w): Choice<Call>[] =>
    CALLS.filter((call) => !w.state.typed.some((done) => same(done, call))).map((call) =>
      choice<Call>(call, /:production|mod:deploy/.test(call.command) ? 4 : 1),
    ),
  act(w, call) {
    w.state.typed = [...w.state.typed, call];
    w.hosts.shell.send(call);
  },
  reply(_w, sent, reply) {
    const { command, before } = sent.action as Call;
    const { runs, calls, files } = reply as Outcome;
    const line = [command, ...before].join(" ");
    expect({ calls, files }, "asking-does-nothing").toEqual({ calls: [], files: [] });
    for (const { last, exit, stdout, stderr } of runs) {
      const said = `\`${line} ${last}\` exited ${String(exit)} and said: ${(stdout + stderr).trim().slice(0, 700)}`;
      if (last === "--bogus") {
        assert(exit !== 0 && exit !== null, "an-unknown-flag-is-refused", said);
        continue;
      }
      assert(exit === 0, "help-is-no-failure", said);
      const task = TASKS[command];
      const { options, live = false } = task ?? SCRIPTS[command] ?? { options: [] };
      const name = task === undefined ? command.replace("host/bin/", "") : command;
      const missing = [name, ...options].filter((word) => !stdout.includes(word));
      assert(
        missing.length === 0,
        "help-names-the-command-and-its-options",
        `${said}\nnot ${missing.join(", ")}`,
      );
      if (task === undefined) continue;
      assert(
        /^Changes something live: (YES|no)/m.exec(stdout)?.[1] === (live ? "YES" : "no"),
        "help-says-whether-it-changes-anything-live",
        said,
      );
    }
  },
});
