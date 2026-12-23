// Pass 1. The `stavka` command line against a stand-in origin
// (`apps/cli/README.md`): every command `stavka --help` lists reaches the
// endpoint of the operator API it stands for, as the signed-in owner and
// without printing the Access token; a destructive command that is not
// confirmed changes nothing, and one that `--yes` confirms still says what it
// does; the help names all of those, and no other asks; and without a
// `cloudflared` login nothing is sent.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { BUILD, DECISION, FACTION, NATIVE, RUN, SESSION } from "../support/operator-origin.ts";
import { type Batch, type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const ONE = [SESSION, FACTION];
const S = `/api/operator/sessions/${SESSION}/factions/${FACTION}`;
const H = "/api/operator/host";

interface Entry {
  /** Arguments that name what the stand-in origin has. */
  readonly args: ReadonlyArray<string>;
  /** The endpoint the command stands for, from `packages/operator-api/README.md`. */
  readonly endpoint: string;
}

/**
 * Every command, by the words after `stavka`. A command `stavka --help` lists
 * and this table does not have fails `help-lists-these-commands`: add it here
 * with its endpoint.
 */
const COMMANDS: Readonly<Record<string, Entry>> = {
  alarm: { args: [], endpoint: "GET /api/operator/alarm" },
  whoami: { args: [], endpoint: "GET /api/operator/me" },
  revision: { args: [], endpoint: "GET /api/operator/revision" },
  "sessions list": { args: [], endpoint: "GET /api/operator/sessions" },
  "sessions stop-ai": { args: [], endpoint: "DELETE /api/operator/sessions/grants" },
  "session show": { args: ONE, endpoint: `GET ${S}` },
  "session decisions": { args: [...ONE, "--limit", "5"], endpoint: `GET ${S}/decisions` },
  "session commands": { args: [...ONE, "--limit", "5"], endpoint: `GET ${S}/commands` },
  "session unmatched": { args: ONE, endpoint: `GET ${S}` },
  "session log": { args: ONE, endpoint: `GET ${S}` },
  "session matches": { args: ONE, endpoint: `GET ${S}/matches` },
  "session match": { args: [...ONE, "2"], endpoint: `GET ${S}/matches/2` },
  "session decision": { args: [...ONE, DECISION], endpoint: `GET ${S}/decisions/${DECISION}` },
  "session debrief": { args: ONE, endpoint: `GET ${S}/debrief` },
  "session export": { args: ONE, endpoint: `GET ${S}/debrief/export` },
  "session rewrite": { args: ONE, endpoint: `POST ${S}/debrief/rewrite` },
  "session grant": {
    args: [...ONE, "--budget", "50", "--minutes", "30"],
    endpoint: `PUT ${S}/grant`,
  },
  "session renew": { args: ONE, endpoint: `PUT ${S}/grant` },
  "session revoke": { args: ONE, endpoint: `DELETE ${S}/grant` },
  "session mode": { args: [...ONE, "rule"], endpoint: `PUT ${S}/mode` },
  "session end": { args: ONE, endpoint: `POST ${S}/end` },
  "session forget": { args: ONE, endpoint: `DELETE ${S}` },
  "models tiers": { args: [], endpoint: "GET /api/operator/models/tiers" },
  "models providers": { args: [], endpoint: "GET /api/operator/models/tiers" },
  "models probe": { args: ["commander"], endpoint: "POST /api/operator/models/probe" },
  "models save": { args: ["--commander-cap", "12"], endpoint: "PUT /api/operator/models/tiers" },
  "models usage": { args: [], endpoint: "GET /api/operator/models/usage" },
  "host status": { args: [], endpoint: `GET ${H}/status` },
  "host start": { args: [], endpoint: `POST ${H}/server/start` },
  "host stop": { args: [], endpoint: `POST ${H}/server/stop` },
  "host restart": { args: [], endpoint: `POST ${H}/server/restart` },
  "host builds": { args: [], endpoint: `GET ${H}/builds` },
  "host install": { args: [BUILD], endpoint: `POST ${H}/server/addon/start` },
  "host install-status": { args: [], endpoint: `GET ${H}/server/addon` },
  "host install-wait": { args: [BUILD], endpoint: `POST ${H}/server/addon` },
  "host check": { args: ["smoke"], endpoint: `POST ${H}/checks` },
  "host checks": { args: [], endpoint: `GET ${H}/checks` },
  "host check-result": { args: [RUN], endpoint: `GET ${H}/checks/${RUN}` },
  "host logs": { args: [], endpoint: `GET ${H}/logs` },
  "host doctor": { args: [], endpoint: `GET ${H}/doctor` },
};

const NAMES = Object.keys(COMMANDS);

/**
 * Runs started together in one action. Tear gives an action ten seconds and a
 * run costs about two seconds of one core, so two stay inside it even when
 * other models have the other cores.
 */
const TOGETHER = 2;
const GROUPS = Array.from({ length: Math.ceil(NAMES.length / TOGETHER) }, (_, index) => index);

/** The commands the README says ask before they act; `session mode` only on a native seat, to rules. */
const DESTRUCTIVE = [
  "host stop",
  "host restart",
  "host install",
  "host install-wait",
  "session end",
  "session forget",
  "session revoke",
  "sessions stop-ai",
  "session rewrite",
  "session mode",
];
/** A grant asks on a native seat with squads only, which the session of this table is not. */
const GRANTS = ["session grant", "session renew"];

type Act =
  /** The next few commands of the table; the ones that ask are confirmed with `--yes`. */
  | { readonly op: "commands"; readonly group: number }
  /** A destructive command without `--yes` and without a terminal to ask on. */
  | { readonly op: "unconfirmed"; readonly command: string }
  /** A command before `cloudflared access login`. */
  | { readonly op: "signed-out"; readonly command: string };

/** Only what the command line cannot tell: which groups this trial has run. */
interface State {
  groups: Array<number>;
}

const words = (command: string): ReadonlyArray<string> => [
  ...command.split(" "),
  ...(COMMANDS[command]?.args ?? []),
];

const batchOf = (action: Act): Batch => {
  if (action.op === "unconfirmed") {
    const args = words(action.command);
    return [
      {
        args:
          action.command === "session mode"
            ? args.map((word) => (word === SESSION ? NATIVE : word))
            : args,
        signedIn: true,
      },
    ];
  }
  if (action.op === "signed-out") {
    return [{ args: [...words(action.command), "--yes"], signedIn: false }];
  }
  return NAMES.slice(action.group * TOGETHER, (action.group + 1) * TOGETHER).map((command) => ({
    args: [...words(command), ...(DESTRUCTIVE.includes(command) ? ["--yes"] : [])],
    signedIn: true,
  }));
};

/** The command of a run: the longest name of the table its arguments start with. */
const commandOf = ([one = "", two = ""]: ReadonlyArray<string>): string =>
  `${one} ${two}` in COMMANDS ? `${one} ${two}` : one;

const said = (outcome: Outcome): string =>
  `\`stavka ${outcome.args.join(" ")}\` exited ${String(outcome.exit)}: ${outcome.stderr.trim().slice(0, 300)}`;

const cli = stavkaCli();

export default test<Act, State, { cli: typeof cli }>({
  id: "cli-commands",
  // One step for each pair of commands, then four tries at what must not go through.
  maxSteps: 24,
  hosts: { cli },
  state: () => ({ groups: [] }),
  choices(w): Choice<Act>[] {
    // Every trial runs every command once, in an order the seed picks, then tries what must not go through.
    const left = GROUPS.filter((group) => !w.state.groups.includes(group));
    if (left.length > 0) return left.map((group) => choice<Act>({ op: "commands", group }));
    return [
      ...DESTRUCTIVE.map((command) => choice<Act>({ op: "unconfirmed", command })),
      choice<Act>({ op: "signed-out", command: "whoami" }, 2),
      choice<Act>({ op: "signed-out", command: "sessions list" }, 2),
      choice<Act>({ op: "signed-out", command: "host stop" }, 2),
    ];
  },
  act(w, action) {
    if (action.op === "commands") w.state.groups.push(action.group);
    w.hosts.cli.send(batchOf(action));
  },
  reply(_w, sent, reply) {
    const batch = sent.action as Batch;
    const outcomes = reply as ReadonlyArray<Outcome>;
    batch.forEach((invocation, index) => {
      const outcome = outcomes[index];
      if (outcome === undefined) return;
      const sentTo = outcome.requests.map((request) => `${request.method} ${request.path}`);
      assert(!outcome.printedToken, "token-not-printed", said(outcome));
      if (!invocation.signedIn) {
        assert(
          outcome.exit === 3 && sentTo.length === 0,
          "signed-out-sends-nothing",
          `${said(outcome)}; sent ${sentTo.join(", ") || "nothing"}`,
        );
        return;
      }
      const command = commandOf(invocation.args);
      if (DESTRUCTIVE.includes(command) && !invocation.args.includes("--yes")) {
        const changes = sentTo.filter((request) => !request.startsWith("GET "));
        assert(
          outcome.exit === 5 && changes.length === 0,
          "unconfirmed-changes-nothing",
          `${said(outcome)}; sent ${changes.join(", ") || "no change"}`,
        );
        return;
      }
      const endpoint = COMMANDS[command]?.endpoint ?? "";
      assert(
        sentTo.includes(endpoint),
        "reaches-its-endpoint",
        `${said(outcome)}; it stands for ${endpoint}, the origin saw ${sentTo.join(", ") || "nothing"}`,
      );
      assert(
        outcome.requests.every((request) => request.origin === null && request.cookie === null),
        "no-browser-headers",
        said(outcome),
      );
      assert(outcome.exit === 0, "run-succeeds", said(outcome));
      // `session mode` ends nothing on the stand-in's session of squads.
      const name = invocation.args.slice(0, 2).join(" ");
      if (DESTRUCTIVE.includes(name) && name !== "session mode") {
        assert(outcome.stderr.trim() !== "", "yes-still-says-what-it-does", said(outcome));
      }
    });
  },
  check(w) {
    expect([...w.snapshots.cli.commands].sort(), "help-lists-these-commands").toEqual(
      [...NAMES].sort(),
    );
    expect([...w.snapshots.cli.asking].sort(), "help-names-what-asks").toEqual(
      [...DESTRUCTIVE, ...GRANTS].sort(),
    );
  },
});
