// Pass 1. The debrief in the war room (`apps/stavka/README.md`): a model wrote
// it, from what the game and its players wrote, so nobody vouches for it. The
// tab is the built client over the built Workers (`../support/owner-tab.ts`);
// the provider's answer is a text of a few pieces.
//
// - told-in-full: the words of every piece are on the page.
// - reads-as-text: a heading, a list, a table or emphasis is shown as one, not
//   as the signs Markdown writes it with.
// - nothing-foreign: a link, an image or raw HTML in it makes no element: there
//   is nothing to follow, to load or to run.
import { type Choice, choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { ownerTabHost } from "../support/owner-tab.ts";

interface Piece {
  readonly markdown: string;
  /** What the page says for it. */
  readonly text: string;
  /** An element that shows it as what it is. */
  readonly as?: string;
}

const PIECES: Readonly<Record<string, Piece>> = {
  heading: { markdown: "## Losses at the depot", text: "Losses at the depot", as: "h4" },
  strong: {
    markdown: "The ridge was **held to the end** by two.",
    text: "held to the end by two",
    as: "strong",
  },
  emphasis: { markdown: "It was *never* taken.", text: "It was never taken.", as: "em" },
  bullets: { markdown: "- one squad lost\n- one squad saved", text: "one squad saved", as: "ul" },
  numbers: { markdown: "1. scout first\n2. then attack", text: "then attack", as: "ol" },
  quote: { markdown: "> hold the airport", text: "hold the airport", as: "blockquote" },
  code: { markdown: "Squad `g-alpha` led.", text: "Squad g-alpha led.", as: "code" },
  table: {
    markdown: "| Squad | Losses |\n| --- | --- |\n| Bravo | 4 |",
    text: "Bravo4",
    as: "table",
  },
  link: { markdown: "[the map](https://foreign.test/map)", text: "the map" },
  "script link": { markdown: "[open me](javascript:alert(1))", text: "open me" },
  "bare link": { markdown: "See <https://foreign.test/all>.", text: "https://foreign.test/all" },
  image: { markdown: "![the front](https://foreign.test/front.png)", text: "the front" },
  "raw image": {
    markdown: '<img src="https://foreign.test/x.png" onerror="document.title=1">',
    text: "https://foreign.test/x.png",
  },
  "raw script": { markdown: "<script>document.title = 'taken'</script>", text: "document.title" },
  "raw frame": { markdown: "<iframe src='https://foreign.test'></iframe>", text: "iframe" },
  "raw link": { markdown: 'a <a href="https://foreign.test">raw</a> one', text: "raw" },
};

/** Everything the page's own look of a debrief is made of. */
const FOREIGN = [
  "img",
  "script",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "style",
  "link",
  "video",
  "audio",
];
const SIGNS = ["## ", "**", "| ---", "- one squad", "> hold", "`g-alpha`", "*never*"];

type Act = { readonly op: "debrief"; readonly pieces: ReadonlyArray<string> };

const page = ownerTabHost("{session}", 3);

export default test<Act, { pieces: ReadonlyArray<string> }, { page: typeof page }>({
  id: "app-debrief-shown",
  maxSteps: 2,
  hosts: { page },
  state: () => ({ pieces: [] }),
  choices: (): Choice<Act>[] => [
    choice<Act>({ op: "debrief", pieces: Object.keys(PIECES) }),
    generated<Act>(
      "debrief",
      g.object({
        op: "debrief" as const,
        pieces: g.array(g.element(Object.keys(PIECES)), { minLen: 1, maxLen: 6 }),
      }) as never,
      4,
    ),
  ],
  act(w, { pieces }) {
    const { page: tab } = w.hosts;
    const again = w.state.pieces.length > 0;
    w.state.pieces = pieces;
    const markdown = pieces.map((name) => PIECES[name]?.markdown).join("\n\n");
    tab.send({ as: "mission", seat: "squads" });
    tab.send({ as: "debrief", markdown: `${markdown}\n\nEnd of report.` });
    tab.send({ as: "grant" });
    tab.send({ as: "mission-ends" });
    if (!again) tab.send({ as: "press", name: "Debrief" });
    tab.send({ as: "shows", text: "End of report." });
  },
  check(w) {
    const pieces = w.state.pieces.flatMap((name) => PIECES[name] ?? []);
    if (pieces.length === 0) return;
    const { text, panel, controls } = w.snapshots.page.look;
    expect(
      pieces.filter((piece) => !text.includes(piece.text)),
      "told-in-full",
    ).toEqual([]);
    expect(
      {
        signs: SIGNS.filter((sign) => text.includes(sign)),
        plain: pieces.filter(({ as }) => as !== undefined && !panel.includes(as)),
      },
      "reads-as-text",
    ).toEqual({ signs: [], plain: [] });
    expect(
      {
        made: FOREIGN.filter((name) => panel.includes(name)),
        pressable: pieces.filter((piece) => controls.some((name) => name.includes(piece.text))),
      },
      "nothing-foreign",
    ).toEqual({ made: [], pressable: [] });
  },
});
