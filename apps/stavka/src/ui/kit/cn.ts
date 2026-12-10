/** Join class names, dropping the ones a condition turned off. */
export const cn = (...parts: ReadonlyArray<string | false | null | undefined>): string =>
  parts.filter((part) => typeof part === "string" && part !== "").join(" ");

/**
 * The colour a status is shown in. The names are what the view models use;
 * `accent` is reserved for "AI holds control".
 */
export type Tone = "green" | "red" | "orange" | "blue" | "neutral" | "accent";

export const toneText: Record<Tone, string> = {
  green: "text-ok",
  red: "text-bad",
  orange: "text-warn",
  blue: "text-info",
  neutral: "text-fg-muted",
  accent: "text-accent",
};

export const toneFill: Record<Tone, string> = {
  green: "bg-ok",
  red: "bg-bad",
  orange: "bg-warn",
  blue: "bg-info",
  neutral: "bg-fg-subtle",
  accent: "bg-accent",
};

/** The small mono uppercase label over a value, a field or a section. */
export const label = "font-mono text-2xs font-medium tracking-label text-fg-subtle uppercase";
