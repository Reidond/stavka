import { revisionView } from "@stavka/app/view/revision";
import { Effect } from "effect";

import { Operator } from "../client";
import { define } from "../command";
import { emit } from "../output";
import { blocks, table } from "../text";

export const whoami = define({
  path: ["whoami"],
  page: "Shell",
  control: "the signed-in owner in the header",
  summary: "Who the deployment says you are",
  details: [
    "Answers only for the owner: any other Access identity, and a service token, is refused.",
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const me = yield* operator.call((api) => api.me.get());
      const origin = yield* operator.origin;
      yield* emit(me, (value) => `${value.email} (${value.role}) on ${origin}`);
    }),
});

export const revision = define({
  path: ["revision"],
  page: "Shell",
  control: "the revision badge at the foot of the navigation rail",
  summary: "Which commit each service of the deployment runs",
  details: [
    "Record this before verifying anything against the deployment: a source change is in it only after an explicit deploy.",
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const deployment = yield* operator.call((api) => api.deployment.get());
      yield* emit(deployment, (value) => {
        const view = revisionView(value);
        return blocks(
          `${view.label} (${view.state}). ${view.summary}`,
          table(
            ["Service", "Commit", "Deployed", "Full commit"],
            view.rows.map((row) => [
              row.service,
              `${row.commit}${row.dirty ? " (dirty)" : ""}${row.differs ? " (differs)" : ""}`,
              row.deployedAt ?? "unknown",
              row.full ?? "",
            ]),
          ),
        );
      });
    }),
});
