import { Popover } from "@cloudflare/kumo/components/popover";
import { cn } from "@cloudflare/kumo/utils";
import { WarningIcon } from "@phosphor-icons/react";

import { usePolled } from "../hooks";
import { revisionTitle, revisionView } from "../revision-view";

/** A deploy takes minutes; the open page notices a new revision within this. */
const REFRESH_MS = 5 * 60_000;

/**
 * The deployed revision, quietly: the app's short commit. Hovering names the
 * commit of each service; clicking opens the same as a small panel. A mismatch
 * between services, or a build from a dirty tree, is the only thing that makes
 * it stand out.
 */
export function RevisionBadge() {
  const deployment = usePolled("revision", (api) => api.deployment.get(), REFRESH_MS);
  if (deployment.data === undefined) return null;
  const view = revisionView(deployment.data);

  return (
    <Popover>
      <Popover.Trigger
        render={
          <button
            type="button"
            title={revisionTitle(view)}
            aria-label={`Deployed revision ${view.label}: ${view.summary}`}
            className={cn(
              "flex w-full cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-2 py-1 text-left font-mono text-xs text-kumo-subtle hover:bg-kumo-tint",
              view.attention && "text-kumo-warning",
            )}
          />
        }
      >
        {view.attention ? <WarningIcon size={12} aria-hidden /> : null}
        <span className="truncate">{view.label}</span>
        {view.state === "mismatch" ? <span className="font-sans">mismatch</span> : null}
      </Popover.Trigger>
      <Popover.Content side="top" className="p-3">
        <div className="flex w-72 flex-col gap-2 text-xs">
          <div className={cn("text-kumo-subtle", view.attention && "text-kumo-warning")}>
            {view.summary}
          </div>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {view.rows.map((row) => (
              <div key={row.service} className="contents">
                <dt className="text-kumo-subtle">{row.service}</dt>
                <dd className="m-0 min-w-0">
                  <span
                    title={row.full ?? undefined}
                    className={cn("font-mono", row.differs && "text-kumo-warning")}
                  >
                    {row.commit}
                    {row.dirty ? " (dirty)" : ""}
                  </span>
                  {row.deployedAt === null ? null : (
                    <span className="block truncate text-kumo-subtle">{row.deployedAt}</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </Popover.Content>
    </Popover>
  );
}
