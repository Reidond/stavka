import type { ReactNode } from "react";

import { cn, label } from "./cn";

/**
 * The strip under the top bar: where the operator is, and how fresh the page
 * is. The page's `h1` lives here.
 */
export function PageHeader(props: {
  readonly title: string;
  /** What comes before the title, such as a link back. */
  readonly lead?: ReactNode;
  /** Badges and facts beside the title. */
  readonly children?: ReactNode;
  readonly aside?: ReactNode;
}) {
  return (
    <header className="flex min-h-10 shrink-0 flex-wrap items-center gap-2.5 border-b border-line px-3.5 py-1.5">
      <div className="flex min-w-0 items-center gap-2 text-fg-muted">
        {props.lead}
        <h1 className="m-0 truncate text-base font-semibold text-fg">{props.title}</h1>
      </div>
      {props.children}
      {props.aside === undefined ? null : (
        <div className="ml-auto flex items-center gap-2.5 text-xs text-fg-subtle">
          {props.aside}
        </div>
      )}
    </header>
  );
}

/** A scrolling content pane: the only place a page is allowed to scroll. */
export function Pane(props: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <div
      className={cn(
        "relative min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-2.5",
        props.className,
      )}
    >
      {props.children}
    </div>
  );
}

/** A bordered surface with a labelled header; its body decides how it scrolls. */
export function Panel(props: {
  readonly title: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <section
      aria-label={props.title}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-line bg-panel",
        props.className,
      )}
    >
      <header className="flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line py-1 pr-2 pl-3">
        <h2 className="m-0 font-mono text-xs/none font-semibold tracking-label text-fg-muted uppercase">
          {props.title}
        </h2>
        {props.aside === undefined ? null : (
          <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2.5 text-xs text-fg-subtle">
            {props.aside}
          </div>
        )}
      </header>
      {props.children}
    </section>
  );
}

/** A labelled value in a facts grid. */
export function Fact(props: {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", props.className)}>
      <dt className={label}>{props.label}</dt>
      <dd className="m-0 text-sm wrap-anywhere text-fg">{props.children}</dd>
    </div>
  );
}

/** The heading of a part inside a panel. */
export function SectionLabel(props: { readonly children: ReactNode }) {
  return <h3 className={cn("m-0", label)}>{props.children}</h3>;
}

/** A dense table. Wrap it in a scrolling element where it may be wide. */
export function Table(props: { readonly children: ReactNode }) {
  return <table className="data-table">{props.children}</table>;
}
