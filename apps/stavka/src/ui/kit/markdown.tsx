import { memo, type ReactNode } from "react";

import { type Block, type Inline, parseMarkdown } from "../markdown";
import { cn } from "./cn";
import { Table } from "./layout";

const inline = (content: ReadonlyArray<Inline>): ReactNode =>
  content.map((part, index) => {
    switch (part.kind) {
      case "text":
        return part.text;
      case "code":
        return (
          <code key={index} className="rounded-xs bg-sunken px-1 font-mono text-xs">
            {part.text}
          </code>
        );
      case "strong":
        return (
          <strong key={index} className="font-semibold">
            {inline(part.content)}
          </strong>
        );
      case "em":
        return <em key={index}>{inline(part.content)}</em>;
    }
  });

/** The text sits under a page's `h1` and a panel's `h2`: its own headings start at `h3`. */
const headings = [
  { tag: "h3", className: "text-lg" },
  { tag: "h4", className: "text-base" },
  { tag: "h5", className: "text-sm" },
  { tag: "h6", className: "text-sm text-fg-muted" },
] as const;

const block = (item: Block, index: number): ReactNode => {
  switch (item.kind) {
    case "heading": {
      const { tag: Heading, className } = headings[Math.min(item.level, headings.length) - 1]!;
      return (
        <Heading key={index} className={cn("mx-0 mt-2 mb-0 font-semibold first:mt-0", className)}>
          {inline(item.content)}
        </Heading>
      );
    }
    case "paragraph":
      return (
        <p key={index} className="m-0 whitespace-pre-line">
          {inline(item.content)}
        </p>
      );
    case "list": {
      const items = item.items.map((blocks, at) => (
        <li key={at}>
          <div className="flex flex-col gap-1">{blocks.map(block)}</div>
        </li>
      ));
      const shape = "m-0 flex flex-col gap-1 pl-5 marker:text-fg-subtle";
      return item.start === null ? (
        <ul key={index} className={cn(shape, "list-disc")}>
          {items}
        </ul>
      ) : (
        <ol key={index} start={item.start} className={cn(shape, "list-decimal")}>
          {items}
        </ol>
      );
    }
    case "quote":
      return (
        <blockquote
          key={index}
          className="m-0 flex flex-col gap-2 border-0 border-l-2 border-line-strong pl-3 text-fg-muted"
        >
          {item.blocks.map(block)}
        </blockquote>
      );
    case "code":
      return (
        <pre
          key={index}
          className="m-0 overflow-x-auto rounded-sm border border-line bg-sunken p-2 font-mono text-xs"
        >
          {item.text}
        </pre>
      );
    case "rule":
      return <hr key={index} className="m-0 w-full border-0 border-t border-line" />;
    case "table":
      return (
        <div key={index} className="relative overflow-x-auto rounded-sm border border-line">
          <Table>
            <thead>
              <tr>
                {item.head.map((cell, at) => (
                  <th key={at}>{inline(cell)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {item.rows.map((row, at) => (
                <tr key={at}>
                  {row.map((cell, column) => (
                    <td key={column}>{inline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      );
  }
};

/** A Markdown text nobody vouches for, as elements of our own: see `parseMarkdown` for what is left as written. */
export const Markdown = memo(function Markdown(props: { readonly text: string }) {
  return (
    <div className="flex max-w-prose flex-col gap-2 text-sm/5 wrap-anywhere text-fg">
      {parseMarkdown(props.text).map(block)}
    </div>
  );
});
