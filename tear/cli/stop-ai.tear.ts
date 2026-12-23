// Pass 1. `stavka sessions stop-ai` against a stand-in origin
// (`apps/cli/README.md`, "Confirmation"): the owner stops every model from a
// terminal, or a script does. What it prints and how it exits must not call a
// session stopped that was not.
//
// - one-request: it sends the stop once, and nothing else that changes something.
// - each-session-is-told: stdout names every session of the answer, with what its
//   grant had used, and every one that did not stop apart from those, with why.
// - who-commands-is-told: of a stopped session it says that the rule commander goes
//   on, but not of one whose game was refused: nobody commands that.
// - exit-says-all-stopped: 0 only when every session stopped; else 1, with
//   `AI_NOT_STOPPED` and what helps on stderr.
// - the-game-goes-on-is-said: before it acts it says that the game does.
// - json-is-the-answer: with `--json`, stdout is the answer of the operator API.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import type { Told } from "../support/operator-origin.ts";
import { type Batch, type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const ROUTE = "DELETE /api/operator/sessions/grants";

interface Session {
  readonly id: string;
  readonly side: string;
  readonly used: number;
  readonly refused?: true;
}
const RED: Session = { id: "night-1", side: "OPFOR", used: 37 };
const BLUE: Session = { id: "night-1", side: "BLUFOR", used: 4 };
const REFUSED: Session = { id: "night-2", side: "OPFOR", used: 12, refused: true };
const STUCK: Session = { id: "old-match", side: "OPFOR", used: 91 };
const WHY = "no answer within 5 seconds";

const stopped = ({ id, side, used, refused }: Session) => ({
  summary: {
    session_id: id,
    faction: side,
    connected: true,
    ...(refused && {
      refusal: {
        call: "tick",
        status: 409,
        undecoded: false,
        message: "stale mission epoch",
        refused_at_ms: 1_797_995_000_000,
      },
    }),
  },
  grant: { requests_used: used },
});
const stuck = ({ id, side, used }: Session, known: boolean) => ({
  session_id: id,
  faction: side,
  grant: known
    ? {
        mission_epoch: 3,
        request_budget: 500,
        expires_at_ms: 1_798_000_000_000,
        granted_by: "owner@tear.test",
        granted_at_ms: 1_797_990_000_000,
        requests_used: used,
      }
    : null,
  message: WHY,
});

/** What the origin answers, and so what the command must say. */
const ANSWERS = {
  all: { stopped: [RED, BLUE], stuck: [], known: true },
  "one of a refused game": { stopped: [RED, REFUSED], stuck: [], known: true },
  "all but one": { stopped: [RED], stuck: [STUCK], known: true },
  "none, one unknown": { stopped: [], stuck: [STUCK], known: false },
  nothing: { stopped: [], stuck: [], known: true },
  /** The Commander itself did not answer. */
  down: null,
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly stopped: ReadonlyArray<Session>;
      readonly stuck: ReadonlyArray<Session>;
      readonly known: boolean;
    } | null
  >
>;
type Case = keyof typeof ANSWERS;

const told = (named: Case): Told => {
  const answer = ANSWERS[named];
  return {
    route: ROUTE,
    answers: [
      answer === null
        ? { status: 500, code: "INTERNAL" }
        : {
            but: {
              stopped: answer.stopped.map(stopped),
              not_stopped: answer.stuck.map((each) => stuck(each, answer.known)),
            },
          },
    ],
  };
};

const cli = stavkaCli();

export default test<Case, { asked: Case }, { cli: typeof cli }>({
  id: "cli-stop-ai",
  maxSteps: 5,
  hosts: { cli },
  state: () => ({ asked: "all" }),
  choices: (): Choice<Case>[] => (Object.keys(ANSWERS) as Case[]).map((named) => choice(named)),
  act(w, named) {
    w.state.asked = named;
    const args = ["sessions", "stop-ai", "--yes"];
    w.hosts.cli.send([
      { args, signedIn: true, told: [told(named)] },
      { args: [...args, "--json"], signedIn: true, told: [told(named)] },
    ] satisfies Batch);
  },
  reply(w, _sent, raw) {
    const answer = ANSWERS[w.state.asked];
    const [text, json] = raw as ReadonlyArray<Outcome>;
    if (text === undefined || json === undefined) return;
    for (const run of [text, json]) {
      expect(
        run.requests.map(({ method, path }) => `${method} ${path}`),
        "one-request",
      ).toEqual([ROUTE]);
      const all = answer !== null && answer.stuck.length === 0;
      expect(run.exit, "exit-says-all-stopped").toEqual(all ? 0 : 1);
      assert(
        run.stderr.includes("The game goes on"),
        "the-game-goes-on-is-said",
        `stderr says: ${run.stderr}`,
      );
      assert(
        all || run.stderr.includes("spend caps to 0"),
        "exit-says-all-stopped",
        `not all stopped, and stderr does not say what helps: ${run.stderr}`,
      );
      assert(
        run.stderr.includes("AI_NOT_STOPPED") === (answer !== null && !all),
        "exit-says-all-stopped",
        `${answer?.stuck.length} did not stop, and stderr says: ${run.stderr}`,
      );
    }
    if (answer === null) {
      expect([text.stdout, json.stdout], "each-session-is-told").toEqual(["", ""]);
      return;
    }
    const lines = text.stdout.split("\n");
    const line = ({ id, side }: Session) => lines.find((each) => each.includes(`${id} · ${side}`));
    for (const each of answer.stopped) {
      assert(
        line(each)?.includes(`${each.used} of 500 requests`) === true && !line(each)?.includes(WHY),
        "each-session-is-told",
        `${each.id} · ${each.side} stopped with ${each.used} used, and stdout says: ${text.stdout}`,
      );
      expect(
        {
          rules: line(each)?.includes("The rule commander goes on"),
          refused: line(each)?.includes("The game was refused"),
        },
        "who-commands-is-told",
      ).toEqual({ rules: each.refused !== true, refused: each.refused === true });
    }
    for (const each of answer.stuck) {
      assert(
        line(each)?.includes(WHY) === true &&
          text.stdout.includes("1 session did not stop") &&
          (!answer.known || line(each)?.includes(`${each.used} of 500 requests`) === true),
        "each-session-is-told",
        `${each.id} · ${each.side} did not stop, and stdout says: ${text.stdout}`,
      );
    }
    if (answer.stopped.length + answer.stuck.length === 0) {
      assert(
        text.stdout.includes("No AI was running"),
        "each-session-is-told",
        `nothing was stopped, and stdout says: ${text.stdout}`,
      );
    }
    const said = JSON.parse(json.stdout) as {
      stopped: { summary: { session_id: string; faction: string } }[];
      not_stopped: { session_id: string; faction: string; message: string }[];
    };
    expect(
      {
        stopped: said.stopped.map(({ summary }) => `${summary.session_id} ${summary.faction}`),
        not: said.not_stopped.map((each) => `${each.session_id} ${each.faction} ${each.message}`),
      },
      "json-is-the-answer",
    ).toEqual({
      stopped: answer.stopped.map(({ id, side }) => `${id} ${side}`),
      not: answer.stuck.map(({ id, side }) => `${id} ${side} ${WHY}`),
    });
  },
});
