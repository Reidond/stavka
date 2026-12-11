/** A table as aligned text: a header row in capitals, two spaces between columns. */
export const table = (
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string => {
  const cells = [headers.map((header) => header.toUpperCase()), ...rows];
  const widths = headers.map((_, column) =>
    Math.max(...cells.map((row) => (row[column] ?? "").length)),
  );
  return cells
    .map((row) =>
      row
        .map((cell, column) =>
          column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
};

/** Labelled values, one per line, aligned; a `null` value is left out. */
export const facts = (pairs: ReadonlyArray<readonly [string, string | null]>): string => {
  const shown = pairs.filter((pair): pair is readonly [string, string] => pair[1] !== null);
  const width = Math.max(0, ...shown.map(([label]) => label.length)) + 1;
  return shown.map(([label, value]) => `${`${label}:`.padEnd(width)}  ${value}`).join("\n");
};

export const indent = (text: string, by = "  "): string =>
  text
    .split("\n")
    .map((line) => (line === "" ? line : `${by}${line}`))
    .join("\n");

/** A titled block; blocks are separated by one empty line. */
export const section = (title: string, body: string): string => `${title}\n${indent(body)}`;

export const blocks = (...parts: ReadonlyArray<string | null>): string =>
  parts.filter((part): part is string => part !== null && part !== "").join("\n\n");

export const yesNo = (value: boolean | null | undefined): string =>
  value === null || value === undefined ? "unknown" : value ? "yes" : "no";

export const orUnknown = (value: string | number | null | undefined): string =>
  value === null || value === undefined ? "unknown" : String(value);
