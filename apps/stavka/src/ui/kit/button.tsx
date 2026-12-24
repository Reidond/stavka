import { Button as SdkButton } from "@ui-sdk/react/button";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "./cn";

type Variant = "default" | "primary" | "danger" | "danger-solid" | "ghost";

const variants: Record<Variant, string> = {
  default: "border-line-strong bg-raised text-fg hover:bg-hover",
  primary: "border-accent bg-accent font-semibold text-accent-ink hover:bg-accent/90",
  danger: "border-bad/45 bg-transparent text-bad hover:bg-bad/12",
  "danger-solid": "border-bad bg-bad font-semibold text-bad-ink hover:bg-bad/90",
  ghost: "border-transparent bg-transparent text-fg-muted hover:bg-hover hover:text-fg",
};

/** Under a finger every button is as tall as one needs. */
const sizes = {
  sm: "h-6 px-2 pointer-coarse:h-10",
  md: "h-7 px-2.5 pointer-coarse:h-10",
} as const;

export function Spinner() {
  return (
    <span
      aria-hidden
      className="size-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
    />
  );
}

/**
 * The one button. `loading` shows a spinner and refuses presses while a write
 * is running, and keeps the keyboard's focus on the button meanwhile, as
 * `focusableWhenDisabled` does for a button that is off for another reason;
 * `primary` is for the single main action of a surface.
 */
export function Button(
  props: Omit<ComponentProps<typeof SdkButton>, "className" | "children"> & {
    readonly variant?: Variant;
    readonly size?: keyof typeof sizes;
    readonly loading?: boolean;
    readonly className?: string;
    readonly children?: ReactNode;
  },
) {
  const { variant = "default", size = "md", loading = false, className, children, ...rest } = props;
  return (
    <SdkButton
      {...rest}
      disabled={rest.disabled === true || loading}
      focusableWhenDisabled={loading || rest.focusableWhenDisabled === true}
      aria-busy={loading ? true : undefined}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-sm border font-sans text-sm font-medium whitespace-nowrap no-underline data-disabled:cursor-not-allowed data-disabled:opacity-45",
        sizes[size],
        variants[variant],
        className,
      )}
    >
      {loading ? <Spinner /> : null}
      {children}
    </SdkButton>
  );
}
