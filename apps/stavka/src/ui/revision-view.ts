import { type Revision, UNKNOWN_COMMIT } from "@stavka/inference-api";

import type { Deployment, DeploymentState } from "../api";

export interface RevisionRow {
  readonly service: "App" | "Commander" | "Inference";
  /** The short commit, `unknown` for a deployment without a stamp, or `no answer`. */
  readonly commit: string;
  /** The full commit when there is one, for a tooltip or a copy. */
  readonly full: string | null;
  /** When it was deployed, as the deploy task wrote it; `null` when unknown. */
  readonly deployedAt: string | null;
  readonly dirty: boolean;
  /** This service runs a different commit than the app that served the page. */
  readonly differs: boolean;
}

export interface RevisionView {
  /** What the shell shows in its quiet corner: the app's short commit. */
  readonly label: string;
  readonly state: DeploymentState;
  /** The corner draws attention only for a mismatch or a dirty build. */
  readonly attention: boolean;
  readonly summary: string;
  readonly rows: ReadonlyArray<RevisionRow>;
}

const known = (revision: Revision | null): revision is Revision =>
  revision !== null && revision.commit !== UNKNOWN_COMMIT;

const row = (
  service: RevisionRow["service"],
  revision: Revision | null,
  app: Revision,
  state: DeploymentState,
): RevisionRow => ({
  service,
  commit: revision === null ? "no answer" : revision.commit_short,
  full: known(revision) ? revision.commit : null,
  deployedAt: revision?.deployed_at ?? null,
  dirty: revision?.dirty === true,
  differs: state === "mismatch" && known(revision) && revision.commit !== app.commit,
});

const summaries: Record<DeploymentState, string> = {
  match: "All three services run the same commit.",
  mismatch:
    "The services run different commits. A deployment may be under way; if not, deploy again.",
  unknown: "Not every service reports its commit.",
};

/** What the shell shows about the deployed revision, as plain data. */
export const revisionView = (deployment: Deployment): RevisionView => {
  const { app, commander, inference, state } = deployment;
  const rows = [
    row("App", app, app, state),
    row("Commander", commander, app, state),
    row("Inference", inference, app, state),
  ];
  const dirty = rows.some((entry) => entry.dirty);
  return {
    label: `${app.commit_short}${app.dirty === true ? "-dirty" : ""}`,
    state,
    attention: state === "mismatch" || dirty,
    summary: dirty ? `${summaries[state]} A dirty tree was deployed.` : summaries[state],
    rows,
  };
};

/** The same, on one line per service, for a native hover tooltip. */
export const revisionTitle = (view: RevisionView): string =>
  [
    view.summary,
    ...view.rows.map(
      (entry) =>
        `${entry.service}: ${entry.commit}${entry.dirty ? " (dirty)" : ""}${
          entry.deployedAt === null ? "" : `, deployed ${entry.deployedAt}`
        }`,
    ),
  ].join("\n");
