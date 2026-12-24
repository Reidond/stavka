// Pass 1. What the production task uploads (`AGENTS.md`, "Production
// deployment"), when the commit, the tree or the credentials are not what they
// should be. The task runs in a repository of its own, with a stand-in for `cf`.
//
// - private-services-have-no-address: inference and the Commander are reached
//   through service bindings only, so neither goes live with a `workers.dev`
//   or a preview address, whatever its `wrangler.jsonc` came to say.
// - commander-runs-one-version: the Commander goes live with its Durable
//   Objects told to restart on the uploaded code at once, so its Worker never
//   calls an object of the version before for minutes
//   (`docs/release/rollback.md`). The two others keep Cloudflare's default.
// - uploads-what-the-checkout-holds: every service goes live under its own
//   name, with its Durable Object classes, the code of this tree and the
//   truth about whether that is a commit; or none does. None does either when
//   the commit or a source changed while the task built them.
// - half-a-login-is-refused: a token without its account id, or the reverse,
//   uploads nothing.
// - no-credential-is-printed: neither the token nor the account's id.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import {
  ACCOUNT_ID,
  API_TOKEN,
  type Call,
  deployment,
  type Odd,
  type Outcome,
  type Worker,
  WORKERS,
} from "./support/deployment.ts";

const PRIVATE = ["stavka-inference-v2", "stavka-commander-v2"] as const;

const task = deployment();

const odd = (name: string, draw: unknown, weight = 1): Choice<Call> =>
  generated<Call>(
    name,
    g.object({
      as: "deploy" as const,
      dryRun: g.constant(false),
      fault: g.constant(null),
      elsewhere: g.constant(null),
      odd: draw as never,
    }) as never,
    weight,
  );

/** Whether a run in this state may upload: the settings are right, and the operator allowed what is not. */
const uploadsAll = (odd: Odd): boolean =>
  odd.is === "credentials" ? odd.has === "both" : odd.is === "dirty" && odd.allowed;

export default test<Call, undefined, { task: typeof task }>({
  id: "tasks-deploy-settings",
  // A deployment takes a few seconds, a refusal one.
  maxSteps: 4,
  hosts: { task },
  choices: (): Choice<Call>[] => [
    odd(
      "address",
      g.object({
        is: "address" as const,
        worker: g.element<Worker>(PRIVATE),
        key: g.element(["workers_dev", "preview_urls"] as const),
        value: g.element([true, null] as const),
      }),
    ),
    odd(
      "name",
      g.object({
        is: "name" as const,
        worker: g.element<Worker>(PRIVATE),
        name: g.constant<Worker>("stavka-app"),
      }),
    ),
    odd(
      "credentials",
      g.object({ is: "credentials" as const, has: g.element(["token", "account", "both"]) }),
      2,
    ),
    odd(
      "dirty",
      g.object({
        is: "dirty" as const,
        in: g.element(["service", "package"] as const),
        allowed: g.element([true, false]),
      }),
      2,
    ),
    odd(
      "meanwhile",
      g.object({ is: "meanwhile" as const, does: g.element(["commit", "edit"] as const) }),
      2,
    ),
  ],
  act(w, call) {
    w.hosts.task.send(call);
  },
  reply(_w, sent, reply) {
    const { odd } = sent.action as { odd: Odd };
    const { exit, printed, uploads, head, sources } = reply as Outcome;
    const said = `it exited ${String(exit)} and said: ${printed.trim().slice(-600)}`;
    for (const { worker, addresses } of uploads) {
      assert(
        worker === "stavka-app" || addresses.length === 0,
        "private-services-have-no-address",
        `${worker} went live with ${addresses.join(" and ")}`,
      );
    }
    for (const { worker, objectUpdates } of uploads) {
      assert(
        (objectUpdates === "immediate") === (worker === "stavka-commander-v2"),
        "commander-runs-one-version",
        `${worker} went live with ${objectUpdates} code updates`,
      );
    }
    if (odd.is === "credentials" && odd.has !== "both") {
      expect([exit === 0, uploads.length], "half-a-login-is-refused").toEqual([false, 0]);
    }
    assert(
      ![API_TOKEN, ACCOUNT_ID].some((secret) => printed.includes(secret)),
      "no-credential-is-printed",
      said,
    );
    const all = uploadsAll(odd);
    expect(
      uploads.map(({ worker, commit, dirty, objects, code }) => ({
        worker,
        commit,
        dirty,
        objects,
        code: [...code].sort(),
      })),
      "uploads-what-the-checkout-holds",
    ).toEqual(
      !all
        ? []
        : WORKERS.map((worker) => ({
            worker,
            commit: head,
            dirty: String(odd.is === "dirty"),
            objects: worker === "stavka-app" ? [] : ["Store"],
            code: worker === "stavka-commander-v2" ? [...sources].sort() : [],
          })),
    );
    assert((exit === 0) === all, "uploads-what-the-checkout-holds", said);
  },
});
