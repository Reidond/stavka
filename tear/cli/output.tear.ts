// Pass 1. What a program that runs `stavka` reads when a command does not
// succeed (`apps/cli/README.md`, "Output and exit codes"): stdout carries
// answers only, so it stays empty; stderr says what happened and what to run
// next, with `--json` as one JSON document per line, the last one
// `{ error: { code, message, kind } }` with the kind of the exit code. A
// machine that is offline is not told to sign in again, but that the sign-in
// helper could not reach the deployment. A command line or a setting that is
// wrong sends nothing: so the owner's token never goes over plain `http` to
// another computer. A session id that starts with `-` can be named, and the
// refusal says how; one that names no session says nothing of it. A reader that
// stops early (`| head -1`) is no failure of the command, and a question is
// never asked into a file.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { FACTION, SESSION } from "../support/operator-origin.ts";
import { type Batch, type Invocation, type Outcome, stavkaCli } from "../support/stavka-cli.ts";

/** The exit codes of the README's table. */
const EXIT = { failure: 1, usage: 2, unauthorized: 3, not_found: 4, refused: 5 } as const;

interface Case {
  readonly run: Invocation;
  readonly kind: keyof typeof EXIT;
  /** What stderr must name for the caller to go on. */
  readonly next: string;
  /** What it says has happened. */
  readonly says?: string;
  /** Advice that does not fit. */
  readonly never?: string;
}

/** An id the game server's settings may choose. */
const DASHED = "-west";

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
  "unknown-flag": {
    ...failing(["sessions", "list", "--nope"], "usage", "stavka sessions list --help"),
    never: "session id",
  },
  "part-of-an-id": failing(
    ["session", "show", SESSION.slice(0, 4), FACTION],
    "not_found",
    "stavka sessions list",
  ),
  "unknown-run": failing(["host", "check-result", "r-none"], "not_found", "stavka host checks"),
  "dashed-id": failing(
    ["session", "show", DASHED, FACTION],
    "usage",
    "stavka session show [flags] -- <session> <faction>",
  ),
  // Nobody plays under that id here: the origin is asked about it, and says so.
  "dashed-id-named": failing(
    ["session", "show", "--", DASHED, FACTION],
    "not_found",
    `/sessions/${DASHED}/factions/${FACTION}`,
  ),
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
    says: "sign-in helper (cloudflared) could not reach the deployment",
    never: "access login",
  },
  "plain-http": {
    run: { args: ["sessions", "list"], signedIn: true, plainHttp: true },
    kind: "usage",
    next: "https://",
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
    // After `--` it would be an argument.
    return [run, { ...run, args: [...run.args.slice(0, 2), "--json", ...run.args.slice(2)] }];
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
        expect(outcome.exit, "reader-gone-is-no-failure").toEqual(action.exit);
        assert(!outcome.stderr.includes("EPIPE"), "reader-gone-is-no-failure", said(outcome));
        continue;
      }
      const { kind, next, says, never }: Case =
        action.op === "fails"
          ? CASES[action.name]
          : { run: { args: [], signedIn: true }, kind: "refused", next: "--yes" };
      assert(outcome.exit === EXIT[kind], "exit-code", said(outcome));
      assert(outcome.stdout === "", "stdout-is-for-answers", said(outcome));
      assert(outcome.stderr.includes(next), "says-what-next", `${said(outcome)}; wanted ${next}`);
      assert(
        says === undefined || outcome.stderr.includes(says),
        "says-what-happened",
        `${said(outcome)}; wanted ${says}`,
      );
      assert(
        kind !== "usage" || outcome.requests.length === 0,
        "wrong-usage-sends-nothing",
        `${said(outcome)}; the origin was asked for ${outcome.requests.map(({ path }) => path).join(", ")}`,
      );
      assert(
        never === undefined || !outcome.stderr.includes(never),
        "no-advice-that-does-not-fit",
        said(outcome),
      );
      if (!outcome.args.includes("--json")) continue;
      const documents = outcome.stderr.trim().split(/\r?\n/).map(parsed);
      const last = documents.at(-1) as { error?: Record<string, unknown> } | undefined;
      assert(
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
