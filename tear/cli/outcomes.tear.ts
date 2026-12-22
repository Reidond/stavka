// Pass 1. What a run of `stavka` says about how it went (`apps/cli/README.md`
// "Output and exit codes"), whatever the origin answers: a refusal in the
// error envelope, the Access login page, or an answer that reports a check, an
// install or a probe that did not go well. Every run asks for `--json`, as a
// script would.
//
// - exit-says-what-happened: the exit code is the README's for that outcome.
// - stdout-is-the-answer: stdout is the answer as one JSON document, and
//   nothing when there is no answer; the refusal's code is on stderr.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { BUILD, FACTION, RUN, SESSION, type Told } from "../support/operator-origin.ts";
import { type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const O = "/api/operator";
const H = `${O}/host`;
const ONE = [SESSION, FACTION];
const S = `${O}/sessions/${SESSION}/factions/${FACTION}`;

interface Case {
  readonly args: ReadonlyArray<string>;
  readonly told: ReadonlyArray<Told>;
  readonly exit: number;
  /** The refusal's code, or the `status` of the answer. */
  readonly says: { readonly code: string } | { readonly status: string };
}

const refused = (
  args: ReadonlyArray<string>,
  route: string,
  status: number,
  code: string,
  exit: number,
): Case => ({
  args,
  told: [
    { route, answers: [{ status, code, ...(code === "PROBE_REJECTED" ? { probes: true } : {}) }] },
  ],
  exit,
  says: { code },
});

const reported = (args: ReadonlyArray<string>, route: string, status: string): Case => ({
  args,
  told: [{ route, answers: [{ but: { status } }] }],
  // Passed, connected and answering are the good ends of a check, an install and a probe.
  exit: ["passed", "connected", "ok"].includes(status) ? 0 : 1,
  says: { status },
});

const check = (status: string): Case =>
  reported(["host", "check", "smoke"], `GET ${H}/checks/${RUN}`, status);
const install = (status: string): Case =>
  reported(["host", "install", BUILD, "--yes"], `POST ${H}/server/addon/start`, status);
const probe = (status: string): Case =>
  reported(["models", "probe", "commander"], `POST ${O}/models/probe`, status);

const CASES: Readonly<Record<string, Case>> = {
  "no such session": refused(["session", "show", ...ONE], `GET ${S}`, 404, "SESSION_NOT_FOUND", 4),
  "no such run": refused(
    ["host", "check-result", RUN],
    `GET ${H}/checks/${RUN}`,
    404,
    "RUN_NOT_FOUND",
    4,
  ),
  "stale epoch": refused(
    ["session", "end", ...ONE, "--yes"],
    `POST ${S}/end`,
    409,
    "STALE_EPOCH",
    5,
  ),
  "host busy": refused(["host", "restart", "--yes"], `POST ${H}/server/restart`, 409, "BUSY", 5),
  "probe rejected": refused(
    ["models", "save", "--commander-cap", "3"],
    `PUT ${O}/models/tiers`,
    409,
    "PROBE_REJECTED",
    5,
  ),
  "bad request": refused(
    ["session", "mode", ...ONE, "rule"],
    `PUT ${S}/mode`,
    400,
    "BAD_REQUEST",
    5,
  ),
  "not the owner": refused(["sessions", "list"], `GET ${O}/sessions`, 403, "OWNER_REQUIRED", 3),
  "host unreachable": refused(
    ["host", "start"],
    `POST ${H}/server/start`,
    502,
    "HOST_UNREACHABLE",
    1,
  ),
  "Access login page": {
    args: ["whoami"],
    told: [{ route: `GET ${O}/me`, answers: [{ redirect: "/cdn-cgi/access/login/stavka" }] }],
    exit: 3,
    says: { code: "ACCESS_REQUIRED" },
  },
  "check passed": check("passed"),
  "check failed": check("failed"),
  "check blocked": check("blocked"),
  "check timed out": check("timeout"),
  "install connected": install("connected"),
  "install without its bridge": install("installed"),
  "install failed": install("failed"),
  // The host's record is still the one of the install before this one when it is first read.
  "install after another": {
    args: ["host", "install", BUILD, "--yes"],
    told: [
      { route: `POST ${H}/server/addon/start`, answers: [{ but: { status: "running" } }] },
      {
        route: `GET ${H}/server/addon`,
        answers: [
          { but: { install: { build: "b-old", status: "connected", started_at_ms: 1 } } },
          { but: { install: { status: "failed" } } },
        ],
      },
    ],
    exit: 1,
    says: { status: "failed" },
  },
  "probe ok": probe("ok"),
  "probe refused": probe("unauthenticated"),
  "probe unusable": probe("invalid"),
};
const NAMES = Object.keys(CASES);

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return `not one JSON document: ${text.slice(0, 200)}`;
  }
};

const cli = stavkaCli();

export default test<string, { done: string[] }, { cli: typeof cli }>({
  id: "cli-outcomes",
  maxSteps: 8,
  hosts: { cli },
  state: () => ({ done: [] }),
  choices: (w): Choice<string>[] =>
    NAMES.filter((name) => !w.state.done.includes(name)).map((name) => choice(name)),
  act(w, name) {
    w.state.done.push(name);
    const { args, told } = CASES[name] as Case;
    w.hosts.cli.send([{ args: [...args, "--json"], signedIn: true, told }]);
  },
  reply(w, _sent, raw) {
    const { exit, says } = CASES[w.state.done.at(-1) ?? ""] as Case;
    const [outcome] = raw as ReadonlyArray<Outcome>;
    if (outcome === undefined) return;
    expect(outcome.exit, "exit-says-what-happened").toEqual(exit);
    if ("code" in says) {
      expect(
        { stdout: outcome.stdout.trim(), code: outcome.stderr.includes(`"${says.code}"`) },
        "stdout-is-the-answer",
      ).toEqual({ stdout: "", code: true });
    } else {
      const answer = jsonOf(outcome.stdout) as { status?: unknown };
      expect(answer.status ?? answer, "stdout-is-the-answer").toEqual(says.status);
    }
  },
  check() {},
});
