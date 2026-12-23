import { count, dateTime } from "../format";
import { Button } from "../kit/button";

/** What a page of the log holds: "100 decisions, from … back to …". */
export const pageText = (
  one: string,
  times: ReadonlyArray<number>,
  next: string | null,
): string => {
  const end = next === null ? " Nothing older is kept." : "";
  return times.length === 0
    ? `No ${one} here.${end}`
    : `${count(times.length)} ${one}${times.length === 1 ? "" : "s"}, from ${dateTime(times[0])} back to ${dateTime(times.at(-1))}.${end}`;
};

/**
 * The foot of a list that is read a page at a time: what is shown, and the
 * way to newer and older entries. The buttons stay when there is nowhere to
 * go, so that the keyboard is not moved from one at the last page.
 */
export function Pager(props: {
  /** What is paged, for a screen reader: "decisions". */
  readonly of: string;
  readonly text: string;
  /** `null` on the newest page. */
  readonly onNewer: (() => void) | null;
  readonly onNewest: (() => void) | null;
  /** `null` when nothing older is kept, or while that is not known. */
  readonly onOlder: (() => void) | null;
}) {
  const buttons = [
    ["Newest", props.onNewest],
    ["Newer", props.onNewer],
    ["Older", props.onOlder],
  ] as const;
  return (
    <nav
      aria-label={`Pages of ${props.of}`}
      className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-line px-3 py-1.5"
    >
      <p role="status" className="m-0 min-w-0 flex-1 basis-56 text-xs text-fg-muted">
        {props.text}
      </p>
      <span className="flex items-center gap-1.5">
        {buttons.map(([name, onPress]) => (
          <Button
            key={name}
            size="sm"
            aria-label={`${name} ${props.of}`}
            disabled={onPress === null}
            focusableWhenDisabled
            onClick={() => onPress?.()}
          >
            {name}
          </Button>
        ))}
      </span>
    </nav>
  );
}
