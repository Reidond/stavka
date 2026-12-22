// Pass 1. The production task (`AGENTS.md`, "Production deployment") in a
// repository of its own, with a stand-in for `cf`. Whatever the operator did
// to the checkout: only a clean commit of `main` is uploaded, to the three
// services in order; a Build Output `cf` refuses stops the run before any
// upload; and a run that stops part way says what each service runs then.
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, deployment, type Fault, type Outcome, WORKERS } from "./support/deployment.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/152";

const FAULTS: ReadonlyArray<Fault> = WORKERS.flatMap((worker) => [
  { at: "output" as const, worker },
  { at: "upload" as const, worker },
]);

/** The checkout, as this trial's own steps left it. */
interface State {
  merged: boolean;
  clean: boolean;
}

const task = deployment();

export default test<Call, State, { task: typeof task }>({
  id: "tasks-deploy",
  // A deployment takes a few seconds: short trials, most steps a deployment.
  maxSteps: 3,
  hosts: { task },
  state: () => ({ merged: true, clean: true }),
  choices: (): Choice<Call>[] => [
    choice<Call>({ as: "commit" }),
    choice<Call>({ as: "merge" }),
    choice<Call>({ as: "edit" }),
    choice<Call>({ as: "deploy", dryRun: true, fault: null }),
    choice<Call>({ as: "deploy", dryRun: false, fault: null }, 2),
    ...FAULTS.map((fault) => choice<Call>({ as: "deploy", dryRun: false, fault })),
  ],
  act(w, call) {
    if (call.as === "commit") Object.assign(w.state, { merged: false, clean: true });
    if (call.as === "merge") w.state.merged = true;
    if (call.as === "edit") w.state.clean = false;
    w.hosts.task.send(call);
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as !== "deploy") return;
    const { exit, printed, uploads, head } = reply as Outcome;
    const said = `it exited ${String(exit)} and said: ${printed.trim().slice(-600)}`;
    const { merged, clean } = w.state;
    if (uploads.length > 0 && clean && !merged) {
      knownBug("only-a-merged-commit: uploaded a commit that is not on origin/main", {
        issue: ISSUE,
      });
    }
    assert(
      uploads.length === 0 || (merged && clean),
      "only-a-clean-commit-of-main",
      `uploaded ${uploads.map((upload) => upload.worker).join(", ")} from a checkout that is ${merged ? "merged" : "not merged"} and ${clean ? "clean" : "dirty"}`,
    );
    // A dry run is allowed on any branch; it shows what a deployment of it would be.
    const ready = clean && (merged || call.dryRun);
    const failsAt = call.fault === null ? WORKERS.length : WORKERS.indexOf(call.fault.worker);
    const reached = !ready || call.dryRun || call.fault?.at === "output" ? 0 : failsAt;
    if (uploads.length > 0 && call.fault?.at === "output") {
      knownBug(
        `refused-output-stops-before-any-upload: ${uploads.map((upload) => upload.worker).join(", ")} went live first`,
        { issue: ISSUE },
      );
    }
    expect(uploads, "uploads-in-order-up-to-the-failure").toEqual(
      WORKERS.slice(0, reached).map((worker) => ({ worker, commit: head, dirty: "false" })),
    );
    assert(
      (exit === 0) === (ready && call.fault === null),
      "exit-code-says-whether-it-deployed",
      said,
    );
    if (!ready || call.fault?.at !== "upload") return;
    WORKERS.forEach((worker, index) => {
      const runs =
        index < failsAt
          ? head.slice(0, 7)
          : index === failsAt
            ? "unknown"
            : "the version from before";
      if (!printed.includes(`${worker}: ${runs}`)) {
        knownBug(`says-what-production-runs: ${said}`, { issue: ISSUE });
      }
    });
  },
});
