// Pass 1. What a run of `stavka` says about how it went (`apps/cli/README.md`
// "Output and exit codes"), whatever the origin answers: a refusal in the
// error envelope, the Access login page, an answer that reports a check, an
// install or a probe that did not go well, or an answer that cannot be written
// to the file it was asked for. Every run asks for `--json`, as a script would.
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
  "renew without a grant": {
    args: ["session", "renew", ...ONE],
    told: [{ route: `GET ${S}`, answers: [{ but: { summary: { grant: null } } }] }],
    exit: 5,
    says: { code: "NO_GRANT" },
  },
  "end of an ended mission": {
    args: ["session", "end", ...ONE, "--yes"],
    told: [{ route: `GET ${S}`, answers: [{ but: { summary: { mission_ended: true } } }] }],
    exit: 5,
    says: { code: "MISSION_ENDED" },
  },
  "grant for an ended mission alone": {
    args: ["session", "grant", ...ONE],
    told: [{ route: `GET ${S}`, answers: [{ but: { summary: { mission_ended: true } } }] }],
    exit: 5,
    says: { code: "MISSION_ENDED" },
  },
  "a file that cannot be written": {
    args: ["session", "export", ...ONE, "--out", "/no/such/directory/debrief.md"],
    told: [],
    exit: 1,
    says: { code: "WRITE_FAILED" },
  },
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
/** Run together in one step. */
const TOGETHER = 2;
const GROUPS = Array.from({ length: Math.ceil(NAMES.length / TOGETHER) }, (_, at) => at);
const inGroup = (group: number): ReadonlyArray<string> =>
  NAMES.slice(group * TOGETHER, (group + 1) * TOGETHER);

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return `not one JSON document: ${text.slice(0, 200)}`;
  }
};

const cli = stavkaCli();

/** Every trial sees every outcome, in an order the seed picks. */
export default test<number, { done: number[] }, { cli: typeof cli }>({
  id: "cli-outcomes",
  maxSteps: GROUPS.length,
  hosts: { cli },
  state: () => ({ done: [] }),
  choices: (w): Choice<number>[] =>
    GROUPS.filter((group) => !w.state.done.includes(group)).map((group) => choice(group)),
  act(w, group) {
    w.state.done.push(group);
    w.hosts.cli.send(
      inGroup(group).map((name) => {
        const { args, told } = CASES[name] as Case;
        return { args: [...args, "--json"], signedIn: true, told };
      }),
    );
  },
  reply(w, _sent, raw) {
    const outcomes = raw as ReadonlyArray<Outcome>;
    inGroup(w.state.done.at(-1) as number).forEach((name, at) => {
      const { exit, says } = CASES[name] as Case;
      const outcome = outcomes[at] as Outcome;
      expect({ name, exit: outcome.exit }, "exit-says-what-happened").toEqual({ name, exit });
      if ("code" in says) {
        const code = outcome.stderr.includes(`"${says.code}"`);
        expect({ name, stdout: outcome.stdout.trim(), code }, "stdout-is-the-answer").toEqual({
          name,
          stdout: "",
          code: true,
        });
      } else {
        const answer = jsonOf(outcome.stdout) as { status?: unknown };
        expect({ name, status: answer.status ?? answer }, "stdout-is-the-answer").toEqual({
          name,
          status: says.status,
        });
      }
    });
  },
  check() {},
});
