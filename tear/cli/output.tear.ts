// Pass 1. What a program that runs `stavka` reads when a command does not
// succeed (`apps/cli/README.md`, "Output and exit codes"): stdout carries
// answers only, so it stays empty; stderr says what happened and what to run
// next, with `--json` as one JSON document per line, the last one
// `{ error: { code, message, kind } }` with the kind of the exit code. A
// machine that is offline is not told to sign in again, a reader that stops
// early (`| head -1`) is no failure of the command, and a question is never
// asked into a file.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { FACTION, SESSION } from "../support/operator-origin.ts";
import { type Batch, type Invocation, type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/116";

/** Issue #116: a failed command does not say what is wrong or what to run next. */
function holds(condition: unknown, name: string, what: string): asserts condition {
  if (!condition) knownBug(`${name}: ${what}`, { issue: ISSUE });
}

/** The exit codes of the README's table. */
const EXIT = { failure: 1, usage: 2, unauthorized: 3, not_found: 4, refused: 5 } as const;

interface Case {
  readonly run: Invocation;
  readonly kind: keyof typeof EXIT;
  /** What stderr must name for the caller to go on. */
  readonly next: string;
  readonly never?: string;
}

const LOGIN = "cloudflared access login http";
const failing = (args: ReadonlyArray<string>, kind: keyof typeof EXIT, next: string): Case => ({
  run: { args, signedIn: true },
  kind,
  next,
});

const CASES = {
  "unknown-command": failing(["session", "foo"], "usage", "stavka session --help"),
  "missing-argument": failing(["session", "show", SESSION], "usage", "stavka session show --help"),
  "bad-value": failing(
    ["session", "decisions", SESSION, FACTION, "--limit", "0"],
    "usage",
    "stavka session decisions --help",
  ),
  "part-of-an-id": failing(
    ["session", "show", SESSION.slice(0, 4), FACTION],
    "not_found",
    "stavka sessions list",
  ),
  "unknown-run": failing(["host", "check-result", "r-none"], "not_found", "stavka host checks"),
  unconfirmed: failing(["session", "revoke", SESSION, FACTION], "refused", "--yes"),
  "signed-out": {
    run: { args: ["sessions", "list"], signedIn: false },
    kind: "unauthorized",
    next: LOGIN,
  },
  offline: {
    run: { args: ["sessions", "list"], signedIn: true, offline: true },
    kind: "failure",
    next: "STAVKA_ORIGIN",
    never: "access login",
  },
} as const satisfies Record<string, Case>;
type CaseName = keyof typeof CASES;

type Act =
  /** A command that cannot succeed, as text and with `--json`. */
  | { readonly op: "fails"; readonly name: CaseName }
  /** A command whose reader has gone. */
  | { readonly op: "reader-gone"; readonly args: ReadonlyArray<string>; readonly exit: number }
  /** A command that asks, run by a person with stdout sent to a file. */
  | { readonly op: "asks-into-a-file" };

const batchOf = (action: Act): Batch => {
  if (action.op === "fails") {
    const { run } = CASES[action.name];
    return [run, { ...run, args: [...run.args, "--json"] }];
  }
  if (action.op === "reader-gone") {
    return [{ args: action.args, signedIn: true, stdout: "closed" }];
  }
  return [
    {
      args: ["session", "revoke", SESSION, FACTION, "--json"],
      signedIn: true,
      stdout: "redirected",
    },
  ];
};

const ACTS: ReadonlyArray<Act> = [
  ...(Object.keys(CASES) as CaseName[]).map((name) => ({ op: "fails", name }) as const),
  { op: "reader-gone", args: ["whoami"], exit: 0 },
  { op: "reader-gone", args: ["session", "show", SESSION, "none"], exit: 4 },
  { op: "asks-into-a-file" },
];

/** The action a batch was made for: a reply comes back with what was sent only. */
const actOf = (batch: Batch): Act => {
  const sent = JSON.stringify(batch);
  return ACTS.find((act) => JSON.stringify(batchOf(act)) === sent)!;
};

const parsed = (line: string): unknown => {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
};

const said = (outcome: Outcome): string =>
  `\`stavka ${outcome.args.join(" ")}\` exited ${String(outcome.exit)}; stdout ${JSON.stringify(outcome.stdout.slice(0, 120))}; stderr ${JSON.stringify(outcome.stderr.slice(0, 300))}`;

const cli = stavkaCli();

export default test<Act, undefined, { cli: typeof cli }>({
  id: "cli-output",
  maxSteps: 8,
  hosts: { cli },
  choices: (): Choice<Act>[] => ACTS.map((act) => choice(act)),
  act(w, action) {
    w.hosts.cli.send(batchOf(action));
  },
  reply(_w, sent, raw) {
    const action = actOf(sent.action as Batch);
    const outcomes = raw as ReadonlyArray<Outcome>;
    for (const outcome of outcomes) {
      assert(!outcome.printedToken, "token-not-printed", said(outcome));
      if (action.op === "reader-gone") {
        holds(outcome.exit === action.exit, "reader-gone-is-no-failure", said(outcome));
        holds(!outcome.stderr.includes("EPIPE"), "reader-gone-is-no-failure", said(outcome));
        continue;
      }
      const { kind, next, never }: Case =
        action.op === "fails"
          ? CASES[action.name]
          : { run: { args: [], signedIn: true }, kind: "refused", next: "--yes" };
      holds(outcome.exit === EXIT[kind], "exit-code", said(outcome));
      holds(outcome.stdout === "", "stdout-is-for-answers", said(outcome));
      holds(outcome.stderr.includes(next), "says-what-next", `${said(outcome)}; wanted ${next}`);
      holds(
        never === undefined || !outcome.stderr.includes(never),
        "offline-is-not-signed-out",
        said(outcome),
      );
      if (!outcome.args.includes("--json")) continue;
      const documents = outcome.stderr.trim().split(/\r?\n/).map(parsed);
      const last = documents.at(-1) as { error?: Record<string, unknown> } | undefined;
      holds(
        documents.every((document) => typeof document === "object" && document !== null) &&
          last?.error?.["kind"] === kind &&
          typeof last.error["code"] === "string" &&
          typeof last.error["message"] === "string",
        "json-on-stderr",
        said(outcome),
      );
    }
  },
});
