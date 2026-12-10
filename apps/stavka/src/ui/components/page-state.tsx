import { Banner } from "@cloudflare/kumo/components/banner";
import { Loader } from "@cloudflare/kumo/components/loader";
import { cn } from "@cloudflare/kumo/utils";
import type { ReactNode } from "react";

import type { Failure } from "../client";

export function FailureBanner(props: { readonly title: string; readonly error: Failure }) {
  return (
    <Banner
      variant="error"
      title={props.title}
      description={`${props.error.message} (${props.error.code})`}
    />
  );
}

export function LoadingPane() {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center" role="status">
      <Loader size="lg" />
      <span className="sr-only">Loading</span>
    </div>
  );
}

/** A scrolling content pane: the only place a page is allowed to scroll. */
export function Pane(props: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <div
      className={cn("min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-6", props.className)}
    >
      {props.children}
    </div>
  );
}

export function Panel(props: {
  readonly title: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <section
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-kumo-hairline bg-kumo-base",
        props.className,
      )}
    >
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-kumo-hairline px-4 py-3">
        <h2 className="m-0 text-sm font-semibold text-kumo-default">{props.title}</h2>
        {props.aside === undefined ? null : (
          <div className="flex items-center gap-2 text-xs text-kumo-subtle">{props.aside}</div>
        )}
      </header>
      {props.children}
    </section>
  );
}
