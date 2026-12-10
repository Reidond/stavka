import { WarningIcon } from "@phosphor-icons/react";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";

import { usePolled } from "../hooks";
import { cn, label } from "../kit/cn";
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
      <PopoverTrigger
        title={revisionTitle(view)}
        aria-label={`Deployed revision ${view.label}: ${view.summary}`}
        className={cn(
          "flex h-6.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-sm border bg-transparent px-2 font-mono text-xs hover:bg-hover",
          view.attention ? "border-warn/45 text-warn" : "border-transparent text-fg-subtle",
        )}
      >
        {view.attention ? <WarningIcon size={12} aria-hidden /> : null}
        <span className="truncate">{view.label}</span>
        {view.state === "mismatch" ? <span className="font-sans">mismatch</span> : null}
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={6}
        aria-label="Deployed revision"
        className="rounded-md border border-line-strong bg-raised p-3 text-fg shadow-overlay"
      >
        <div className="flex w-72 flex-col gap-2 text-xs">
          <div className={view.attention ? "text-warn" : "text-fg-muted"}>{view.summary}</div>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
            {view.rows.map((row) => (
              <div key={row.service} className="contents">
                <dt className={label}>{row.service}</dt>
                <dd className="m-0 min-w-0">
                  <span
                    title={row.full ?? undefined}
                    className={cn("font-mono", row.differs && "text-warn")}
                  >
                    {row.commit}
                    {row.dirty ? " (dirty)" : ""}
                  </span>
                  {row.deployedAt === null ? null : (
                    <span className="block truncate text-fg-subtle">{row.deployedAt}</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </PopoverContent>
    </Popover>
  );
}
