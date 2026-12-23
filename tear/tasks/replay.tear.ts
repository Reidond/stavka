// Pass 1. `pnpm eval -- --replay` (`AGENTS.md`, "Development and verification")
// in a repository of its own: a corpus named with `--fixtures`, and a service
// that replays its own cases, are there or not. The check guards a commit, so
// it may not pass when there was nothing to replay.
//
// - passes-only-after-a-replay: it passes when a service replayed its cases
//   and the named corpus, if any, has a case whose every request is recorded.
// - says-what-is-missing: a corpus that fails is named.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { CORPORA, type Evaluation, evaluation, type Outcome } from "./support/evaluation.ts";

const task = evaluation();

export default test<Evaluation, { asked: Evaluation | null }, { task: typeof task }>({
  id: "tasks-replay",
  // A run takes a second or two.
  maxSteps: 4,
  hosts: { task },
  state: () => ({ asked: null }),
  choices: (): Choice<Evaluation>[] => [
    generated<Evaluation>(
      "eval",
      g.object({ corpus: g.element(CORPORA), service: g.bool() }) as never,
    ),
  ],
  act(w, asked) {
    w.state.asked = asked;
    w.hosts.task.send(asked);
  },
  reply(w, _sent, raw) {
    const { corpus, service } = w.state.asked as Evaluation;
    const { exit, printed, replayed } = raw as Outcome;
    const sound = corpus === "none named" || corpus === "a case";
    expect({ passed: exit === 0, replayed }, "passes-only-after-a-replay").toEqual({
      passed: sound && service,
      replayed: sound && service,
    });
    if (!sound) expect(printed.includes("/corpus"), "says-what-is-missing").toEqual(true);
  },
});
