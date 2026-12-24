// Pass 1. The production task (`AGENTS.md`, "Production deployment") in a
// repository of its own, with a stand-in for `cf`. Whatever the operator did
// to the checkout: only a clean commit of `main` is uploaded, to the three
// services in order, and only with credentials of the Cloudflare account that
// serves production, wherever `cf` takes them from; a Build Output `cf` refuses stops the run before any
// upload; and a run that stops part way says what each service runs then, and how to go back, last
// service first (`deploy-settings.tear.ts` has what is uploaded).
import { assert, choice, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import {
  ACCOUNT_ID,
  type Call,
  deployment,
  DIRECTORIES,
  DOMAIN,
  type Elsewhere,
  type Fault,
  OTHER_PROFILE,
  type Outcome,
  WORKERS,
} from "./support/deployment.ts";

const FAULTS: ReadonlyArray<Fault> = WORKERS.flatMap((worker) => [
  { at: "output" as const, worker },
  { at: "upload" as const, worker },
]);

const elsewhere = g.object({
  in: g.element(WORKERS.map((worker) => DIRECTORIES[worker])),
  is: g.element<Elsewhere["is"]>(["without-it", "namesake", "refused", "signed-out"]),
});

/** The checkout, as this trial's own steps left it. */
interface State {
  merged: boolean;
  clean: boolean;
}

const task = deployment();

export default test<Call, State, { task: typeof task }>({
  id: "tasks-deploy",
  // A deployment takes a few seconds: short trials, most steps a deployment.
  maxSteps: 4,
  hosts: { task },
  state: () => ({ merged: true, clean: true }),
  choices: ({ state }): Choice<Call>[] => [
    // Often a checkout that may not be deployed, and then a deployment of it.
    ...(state.merged
      ? [choice<Call>({ as: "commit" }, 8)]
      : [choice<Call>({ as: "commit" }), choice<Call>({ as: "merge" })]),
    choice<Call>({ as: "edit" }, state.clean && state.merged ? 8 : 1),
    choice<Call>({ as: "deploy", dryRun: true, fault: null, elsewhere: null }),
    choice<Call>(
      { as: "deploy", dryRun: false, fault: null, elsewhere: null },
      state.merged && state.clean ? 2 : 14,
    ),
    ...FAULTS.map((fault) => choice<Call>({ as: "deploy", dryRun: false, fault, elsewhere: null })),
    generated<Call>(
      "deploy elsewhere",
      g.object({
        as: "deploy" as const,
        dryRun: g.element([true, false] as const),
        fault: g.constant(null),
        elsewhere,
      }) as never,
      4,
    ),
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
    const right = call.elsewhere === null;
    assert(
      right || uploads.length === 0,
      "nothing-goes-to-another-account",
      `uploaded ${uploads.map((upload) => upload.worker).join(", ")} although cf had ${JSON.stringify(call.elsewhere)}`,
    );
    assert(!printed.includes(ACCOUNT_ID), "no-account-id-is-printed", said);
    assert(
      uploads.length === 0 || (merged && clean),
      "only-a-clean-commit-of-main",
      `uploaded ${uploads.map((upload) => upload.worker).join(", ")} from a checkout that is ${merged ? "merged" : "not merged"} and ${clean ? "clean" : "dirty"}`,
    );
    // A dry run is allowed on any branch; it shows what a deployment of it would be.
    const committed = clean && (merged || call.dryRun);
    const ready = committed && right;
    const failsAt = call.fault === null ? WORKERS.length : WORKERS.indexOf(call.fault.worker);
    const reached = !ready || call.dryRun || call.fault?.at === "output" ? 0 : failsAt;
    expect(
      uploads.map(({ worker, commit, dirty }) => ({ worker, commit, dirty })),
      "uploads-in-order-up-to-the-failure",
    ).toEqual(
      WORKERS.slice(0, reached).map((worker) => ({ worker, commit: head, dirty: "false" })),
    );
    assert(
      (exit === 0) === (ready && call.fault === null),
      "exit-code-says-whether-it-deployed",
      said,
    );
    if (committed && !right) {
      assert(
        printed.includes(DOMAIN) && printed.includes(OTHER_PROFILE),
        "says-which-account-and-which-login",
        said,
      );
    }
    if (!ready || call.fault?.at !== "upload") return;
    WORKERS.forEach((worker, index) => {
      const runs =
        index < failsAt
          ? head.slice(0, 7)
          : index === failsAt
            ? "unknown"
            : "the version from before";
      assert(printed.includes(`${worker}: ${runs}`), "says-what-production-runs", said);
    });
    // The other way round than the uploads: nothing may bind to what is not there any more.
    expect(
      [...printed.matchAll(/deployments create --worker (\S+)/g)].map(([, worker]) => worker),
      "the-way-back-is-in-reverse",
    ).toEqual(WORKERS.slice(0, failsAt + 1).reverse());
    // Going back, the Commander's objects take the older code at once, as they took the newer.
    const back = printed
      .split("\n")
      .filter((line) => line.includes("deployments create --worker stavka-commander-v2"));
    assert(
      back.every((line) => line.includes("--durable-objects-code-update-mode immediate")),
      "the-way-back-is-one-version-too",
      said,
    );
  },
});
