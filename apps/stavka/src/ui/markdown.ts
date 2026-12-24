/**
 * The part of Markdown a debrief is written in, read into plain values: the
 * text comes from a model that read what players and the game wrote, so none
 * of it is trusted. There is no value for raw HTML, a link or an image: they
 * stay the characters they are written with, and nothing in a debrief can be
 * followed or loaded.
 */
export type Inline =
  | { readonly kind: "text" | "code"; readonly text: string }
  | { readonly kind: "strong" | "em"; readonly content: ReadonlyArray<Inline> };

export type Block =
  | {
      readonly kind: "heading";
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly content: ReadonlyArray<Inline>;
    }
  | { readonly kind: "paragraph"; readonly content: ReadonlyArray<Inline> }
  | {
      readonly kind: "list";
      /** The number of the first item, or `null` for a bulleted list. */
      readonly start: number | null;
      readonly items: ReadonlyArray<ReadonlyArray<Block>>;
    }
  | { readonly kind: "quote"; readonly blocks: ReadonlyArray<Block> }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "rule" }
  | {
      readonly kind: "table";
      readonly head: ReadonlyArray<ReadonlyArray<Inline>>;
      readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<Inline>>>;
    };

/** Lists, quotes and emphasis inside each other are read this deep; what is deeper stays as written. */
const MAX_DEPTH = 6;

const WORD = /[\p{L}\p{N}]/u;
const ESCAPABLE = /[!-/:-@[-`{-~]/;

/**
 * Where emphasis opened with `mark` before `from` closes, or -1. A run of
 * more marks than needed closes at its end, so that `***a***` is both.
 */
const closing = (text: string, mark: string, from: number): number => {
  const sign = mark.charAt(0);
  for (let at = text.indexOf(sign, from); at !== -1; at = text.indexOf(sign, at)) {
    let end = at;
    while (text[end] === sign) end += 1;
    const run = end - at;
    const inWord = sign === "_" && WORD.test(text[end] ?? "");
    const fits = mark.length === 2 ? run >= 2 : run % 2 === 1;
    if (fits && at > from && text[at - 1]?.trim() !== "" && text[at - 1] !== "\\" && !inWord) {
      return end - mark.length;
    }
    at = end;
  }
  return -1;
};

export const parseInline = (text: string, depth = 0): ReadonlyArray<Inline> => {
  const out: Inline[] = [];
  let plain = "";
  /** Marks no later place can close either: one search for each is enough. */
  const open = new Set<string>();
  const push = (inline: Inline) => {
    if (plain !== "") out.push({ kind: "text", text: plain });
    plain = "";
    out.push(inline);
  };
  let at = 0;
  while (at < text.length) {
    const sign = text.charAt(at);
    if (sign === "\\" && ESCAPABLE.test(text[at + 1] ?? "")) {
      plain += text.charAt(at + 1);
      at += 2;
      continue;
    }
    if (sign === "`") {
      let end = at;
      while (text[end] === "`") end += 1;
      const mark = text.slice(at, end);
      const close = open.has(mark) ? -1 : text.indexOf(mark, end);
      if (close === -1) {
        open.add(mark);
        plain += mark;
        at = end;
      } else {
        push({ kind: "code", text: text.slice(end, close).trim() });
        at = close + mark.length;
      }
      continue;
    }
    if (sign === "*" || sign === "_") {
      const mark = text[at + 1] === sign ? sign + sign : sign;
      const from = at + mark.length;
      const opens =
        depth < MAX_DEPTH &&
        !open.has(mark) &&
        (text[from] ?? " ").trim() !== "" &&
        !(sign === "_" && WORD.test(text[at - 1] ?? ""));
      const close = opens ? closing(text, mark, from) : -1;
      if (close !== -1) {
        push({
          kind: mark.length === 2 ? "strong" : "em",
          content: parseInline(text.slice(from, close), depth + 1),
        });
        at = close + mark.length;
        continue;
      }
      if (opens) open.add(mark);
      plain += mark;
      at = from;
      continue;
    }
    plain += sign;
    at += 1;
  }
  if (plain !== "") out.push({ kind: "text", text: plain });
  return out;
};

const FENCE = /^ {0,3}(```+|~~~+)/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/;
/** No two runs of spaces may meet here: the time to refuse a long one would grow with its square. */
const DELIMITER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/;

const blank = (line: string): boolean => line.trim() === "";
const indentOf = (line: string): number => line.length - line.trimStart().length;

const isTable = (line: string, next: string | undefined): boolean =>
  line.includes("|") && next !== undefined && next.includes("|") && DELIMITER.test(next);

/** Whether a line starts something of its own, and so ends the paragraph before it. */
const starts = (line: string, next: string | undefined): boolean =>
  FENCE.test(line) ||
  HEADING.test(line) ||
  RULE.test(line) ||
  QUOTE.test(line) ||
  ITEM.test(line) ||
  isTable(line, next);

/** The cells of a table's row; `\\|` is a bar inside one. */
const cells = (line: string): ReadonlyArray<ReadonlyArray<Inline>> =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => parseInline(cell.trim()));

const parseLines = (lines: ReadonlyArray<string>, depth: number): ReadonlyArray<Block> => {
  const out: Block[] = [];
  let at = 0;
  const line = (index: number): string => lines[index] ?? "";
  while (at < lines.length) {
    const here = line(at);
    if (blank(here)) {
      at += 1;
      continue;
    }
    const fence = FENCE.exec(here)?.[1];
    if (fence !== undefined) {
      let end = at + 1;
      while (end < lines.length && !line(end).trimStart().startsWith(fence)) end += 1;
      out.push({ kind: "code", text: lines.slice(at + 1, end).join("\n") });
      at = end + 1;
      continue;
    }
    const heading = HEADING.exec(here);
    if (heading !== null) {
      out.push({
        kind: "heading",
        level: (heading[1] ?? "#").length as 1 | 2 | 3 | 4 | 5 | 6,
        content: parseInline(here.slice(heading[0].length).trim()),
      });
      at += 1;
      continue;
    }
    if (RULE.test(here)) {
      out.push({ kind: "rule" });
      at += 1;
      continue;
    }
    if (depth < MAX_DEPTH && QUOTE.test(here)) {
      let end = at;
      while (end < lines.length && QUOTE.test(line(end))) end += 1;
      const inner = lines.slice(at, end).map((each) => each.replace(QUOTE, ""));
      out.push({ kind: "quote", blocks: parseLines(inner, depth + 1) });
      at = end;
      continue;
    }
    const first = depth < MAX_DEPTH ? ITEM.exec(here) : null;
    if (first !== null) {
      const ordered = /\d/.test(first[2] ?? "");
      const items: Array<ReadonlyArray<Block>> = [];
      while (at < lines.length) {
        const item = ITEM.exec(line(at));
        if (item === null || /\d/.test(item[2] ?? "") !== ordered || RULE.test(line(at))) break;
        const inner = [line(at).slice(item[0].length)];
        at += 1;
        // What is indented under the item is inside it, and so is the rest of
        // its paragraph; a blank line ends it unless something indented follows.
        while (at < lines.length) {
          const each = line(at);
          const inside = indentOf(each) >= 2;
          if (blank(each)) {
            if (indentOf(line(at + 1)) < 2 || blank(line(at + 1))) break;
            inner.push("");
          } else if (inside) {
            inner.push(each.slice(Math.min(indentOf(each), Math.max(2, item[0].length))));
          } else if (blank(inner.at(-1) ?? "") || starts(each, lines[at + 1])) {
            break;
          } else {
            inner.push(each);
          }
          at += 1;
        }
        items.push(parseLines(inner, depth + 1));
        // Blank lines between two items do not end the list.
        let next = at;
        while (next < lines.length && blank(line(next))) next += 1;
        if (next < lines.length && ITEM.test(line(next))) at = next;
      }
      out.push({
        kind: "list",
        start: ordered ? Number.parseInt(first[2] ?? "1", 10) : null,
        items,
      });
      continue;
    }
    if (isTable(here, lines[at + 1])) {
      let end = at + 2;
      while (end < lines.length && line(end).includes("|")) end += 1;
      out.push({ kind: "table", head: cells(here), rows: lines.slice(at + 2, end).map(cells) });
      at = end;
      continue;
    }
    let end = at + 1;
    while (end < lines.length && !blank(line(end)) && !starts(line(end), lines[end + 1])) end += 1;
    out.push({
      kind: "paragraph",
      content: parseInline(
        lines
          .slice(at, end)
          .map((each) => each.trim())
          .join("\n"),
      ),
    });
    at = end;
  }
  return out;
};

export const parseMarkdown = (text: string): ReadonlyArray<Block> =>
  parseLines(text.replaceAll("\t", "    ").split(/\r\n|\r|\n/), 0);
