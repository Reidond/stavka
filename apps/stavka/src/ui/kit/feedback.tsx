import type { ReactNode } from "react";

import type { Failure } from "../client";
import { Spinner } from "./button";
import { cn, type Tone, toneFill } from "./cn";

const badgeTones: Record<Tone, string> = {
  neutral: "border-line bg-raised text-fg-muted",
  green: "border-transparent bg-ok/12 text-ok",
  red: "border-transparent bg-bad/12 text-bad",
  orange: "border-transparent bg-warn/13 text-warn",
  blue: "border-transparent bg-info/13 text-info",
  accent: "border-transparent bg-accent/12 text-accent",
};

/** A status word. Colour never carries the meaning alone: the word does. */
export function Badge(props: {
  readonly tone?: Tone;
  readonly dot?: boolean;
  readonly title?: string;
  readonly children: ReactNode;
}) {
  const tone = props.tone ?? "neutral";
  return (
    <span
      title={props.title}
      className={cn(
        "inline-flex h-4.5 shrink-0 items-center gap-1.5 rounded-xs border px-1.5 font-mono text-xs/none font-medium whitespace-nowrap",
        badgeTones[tone],
      )}
    >
      {props.dot === true ? <Dot tone={tone} /> : null}
      {props.children}
    </span>
  );
}

export function Dot(props: { readonly tone: Tone }) {
  return (
    <span aria-hidden className={cn("size-1.75 shrink-0 rounded-full", toneFill[props.tone])} />
  );
}

type BannerTone = "neutral" | "ok" | "warn" | "error";

const bannerTones: Record<BannerTone, string> = {
  neutral: "border-line-strong bg-raised",
  ok: "border-ok/40 bg-ok/12",
  warn: "border-warn/40 bg-warn/13",
  error: "border-bad/40 bg-bad/12",
};

/**
 * A message that stays in place: what happened first, then what it means. It
 * is read out when its title or description changes, so text that changes with
 * the clock or a count ("again in 5 s") goes in `ticking`. A warning or an
 * error is also read out when it appears; the others only when they come into a
 * region that is there already, which then does it instead (`inRegion`).
 */
export function Banner(props: {
  readonly tone?: BannerTone;
  readonly title: string;
  readonly description?: ReactNode;
  readonly ticking?: string;
  readonly action?: ReactNode;
  readonly inRegion?: boolean;
}) {
  const tone = props.tone ?? "neutral";
  const role = tone === "error" || tone === "warn" ? "alert" : "status";
  return (
    <div
      className={cn(
        "flex shrink-0 items-start gap-3 rounded-sm border px-3 py-2 text-sm",
        bannerTones[tone],
      )}
    >
      <div className="min-w-0 flex-1">
        <div role={props.inRegion === true ? undefined : role}>
          <strong className="block font-semibold text-fg">{props.title}</strong>
          {props.description === undefined ? null : (
            <span className="block wrap-anywhere text-fg-muted">{props.description}</span>
          )}
        </div>
        {props.ticking === undefined || props.ticking === "" ? null : (
          <span className="block text-fg-muted">{props.ticking}</span>
        )}
      </div>
      {props.action === undefined ? null : <div className="shrink-0">{props.action}</div>}
    </div>
  );
}

/** A call that failed, under `title` unless the failure says itself what is known. */
export function FailureBanner(props: { readonly title: string; readonly error: Failure }) {
  return (
    <Banner
      tone="error"
      title={props.error.title ?? props.title}
      description={`${props.error.message} (${props.error.code})`}
    />
  );
}

/** Nothing to show yet: says what would appear here and what brings it. */
export function Empty(props: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 px-5 py-6 text-center text-sm text-fg-muted">
      <strong className="text-base font-semibold text-fg">{props.title}</strong>
      <p className="m-0 max-w-[46ch]">{props.description}</p>
      {props.children === undefined ? null : <div className="pt-1.5">{props.children}</div>}
    </div>
  );
}

export function LoadingPane() {
  return (
    <div
      className="flex min-h-0 flex-1 items-center justify-center gap-2 text-fg-subtle"
      role="status"
    >
      <Spinner />
      <span className="text-sm">Loading</span>
    </div>
  );
}

/** A thin bar for a share of a whole; the numbers are always written beside it. */
export function Bar(props: { readonly share: number; readonly tone?: Tone }) {
  const tone = props.tone ?? "accent";
  return (
    <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-line">
      <span
        className={cn("block h-full", toneFill[tone])}
        style={{ width: `${Math.max(0, Math.min(1, props.share)) * 100}%` }}
      />
    </span>
  );
}
