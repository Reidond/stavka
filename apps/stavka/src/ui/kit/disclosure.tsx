import { CaretDownIcon } from "@phosphor-icons/react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import type { ReactNode } from "react";

/**
 * A line that opens what stands under it, closed at first. `label` names it
 * and `hint` says what is inside; closed, its content is not on the page.
 */
export function Disclosure(props: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible className="flex flex-col gap-2 border-t border-line pt-2">
      <CollapsibleTrigger className="group flex cursor-pointer items-center justify-between gap-3 rounded-sm border-0 bg-transparent p-0 text-left font-sans text-sm text-fg hover:text-accent">
        <span>{props.label}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg-subtle">
          <span className="truncate">{props.hint}</span>
          <CaretDownIcon aria-hidden className="shrink-0 group-aria-expanded:rotate-180" />
        </span>
      </CollapsibleTrigger>
      <CollapsiblePanel className="flex flex-col gap-3 text-sm text-fg-muted">
        {props.children}
      </CollapsiblePanel>
    </Collapsible>
  );
}
