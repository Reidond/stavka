import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "./cn";

/**
 * A long list with a button in each row. It is one stop for Tab, on the row
 * the keyboard was on last; the up and down arrows, Home and End go through
 * the rows. What comes after the list is one Tab away however long it is.
 */
export function Rows(props: {
  /** What the rows are, for a screen reader. */
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <Toolbar
      orientation="vertical"
      loop={false}
      aria-label={props.label}
      className={cn(props.className)}
    >
      {props.children}
    </Toolbar>
  );
}

/** The button of a row in `Rows`. */
export function RowButton(props: ComponentProps<typeof ToolbarButton>) {
  return <ToolbarButton {...props} />;
}
