// Check requests and container endings as the host agent models draw them.
import { type Choice, g, generated } from "@anomaly/tear/mbt";

import { BUILDS, SCENARIOS, SCENARIO_NAMES, type Scenario } from "./agent.ts";
import type { Outcome } from "./fake-podman.ts";
import type { Call, Snap } from "./host.ts";

export const LIVE: ReadonlySet<string> = new Set(["queued", "running"]);

export const live = (snap: Snap) => snap.runs.filter((run) => LIVE.has(String(run.status)));

export const OUTCOMES: ReadonlyArray<Outcome> = [
  "passed",
  "failed",
  "blocked",
  "timeout",
  "no-result",
  "unreadable",
];

/** What the run must say for each way its container ended (README: no file or an unreadable one is `blocked`). */
export const RECORDED: Record<Outcome, string> = {
  passed: "passed",
  failed: "failed",
  blocked: "blocked",
  timeout: "timeout",
  "no-result": "blocked",
  unreadable: "blocked",
};

export const MISSING_BUILD = "b-20261130T100000-gone";

export interface CheckAct {
  readonly op: "check";
  readonly scenario: Scenario;
  /** `scenario`: the request names it; `kind`: only `kind`, which runs the scenario of that name. */
  readonly form: "scenario" | "kind";
  readonly build: "sources" | "uploaded" | "missing";
}

export interface ExitAct {
  readonly op: "exit";
  readonly run: string;
  readonly outcome: Outcome;
}

/** `POST /v1/checks` for a drawn check. */
export const checkCall = (action: CheckAct): Call => {
  const spec = SCENARIOS[action.scenario];
  const body: Record<string, unknown> =
    action.form === "kind" && (action.scenario === "smoke" || action.scenario === "compile")
      ? { kind: action.scenario }
      : { kind: spec.kind, scenario: action.scenario };
  if (action.build === "uploaded") body["build"] = BUILDS[0];
  if (action.build === "missing") body["build"] = MISSING_BUILD;
  return { as: "api", method: "POST", path: "/v1/checks", body };
};

/** A check of any scenario, by name or by kind, on the sources or an upload. */
export const checkChoice = (
  builds: ReadonlyArray<CheckAct["build"]> = ["sources", "uploaded"],
  weight = 1,
): Choice<CheckAct> =>
  generated<CheckAct>(
    "check",
    g.object({
      op: "check" as const,
      scenario: g.element<Scenario>(SCENARIO_NAMES),
      form: g.element<CheckAct["form"]>(["scenario", "kind"]),
      build: g.element(builds),
    }) as never,
    weight,
  );

/** The container of a live run ends, in any of the ways a check container can. */
export const exitChoice = (snap: Snap, outcomes = OUTCOMES, weight = 2): Choice<ExitAct>[] => {
  const runs = live(snap).map((run) => run.run);
  if (runs.length === 0) return [];
  return [
    generated<ExitAct>(
      "exit",
      g.object({
        op: "exit" as const,
        run: g.element(runs),
        outcome: g.element(outcomes),
      }) as never,
      weight,
    ),
  ];
};
