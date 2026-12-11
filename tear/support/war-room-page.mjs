// The war room as a browser tab shows it, for `war-room.ts`: the app's built
// client (`apps/stavka/dist/client`) in happy-dom. It runs under Node, as
// happy-dom cannot run a page's scripts under Bun. It reads its pages and the
// operator API from the origin it is given, like a browser, and reads the
// control strip the way a person does: by the labels of its cells.
//
//   node war-room-page.mjs <page URL> <index.html>
//
// It prints `{"ready":true}` once the page is loading, then answers each JSON
// line on stdin with one JSON line on stdout:
//
//   {"op":"read"}                      -> {"view":"LIVE","text":"…","tick":3,"held":["g-bravo"]}
//   {"op":"visibility","hidden":true}  -> {} (the tab goes to the background)
//   {"op":"close"}                     -> {} and the process ends
import { readFileSync } from "node:fs";
import { Console } from "node:console";
import { createInterface } from "node:readline";

import { Window } from "happy-dom";

const [url, indexHtml] = process.argv.slice(2);
if (url === undefined || indexHtml === undefined) {
  process.stderr.write("usage: war-room-page.mjs <page URL> <index.html>\n");
  process.exit(2);
}

const window = new Window({
  url,
  settings: {
    disableCSSFileLoading: true,
    enableJavaScriptEvaluation: true,
    handleDisabledFileLoadingAsSuccess: true,
    suppressInsecureJavaScriptEnvironmentWarning: true,
    navigator: { userAgent: "tear" },
  },
  // The page's own console goes to stderr; stdout carries the answers.
  console: new Console(process.stderr, process.stderr),
});
// happy-dom's fetch hands the page Node's buffers, and the page's HTTP client
// checks a body against its own `ArrayBuffer`: one realm for both, as in a
// browser.
window.ArrayBuffer = ArrayBuffer;

let hidden = false;
Object.defineProperty(window.document, "visibilityState", {
  configurable: true,
  get: () => (hidden ? "hidden" : "visible"),
});
Object.defineProperty(window.document, "hidden", { configurable: true, get: () => hidden });

window.document.write(readFileSync(indexHtml, "utf8"));

/** The text of the control strip's cell with this label, or `null` while it is not shown. */
const cell = (label) => {
  for (const term of window.document.querySelectorAll("dt")) {
    if (term.textContent.trim() === label) return term.nextElementSibling?.textContent ?? null;
  }
  return null;
};

/** The first cell of every table row that says the squad is player-held. */
const playerHeld = () => {
  const held = [];
  for (const row of window.document.querySelectorAll("tr")) {
    const first = row.querySelector("td");
    if (first !== null && row.textContent.includes("player-held")) {
      held.push(first.textContent.trim());
    }
  }
  return held;
};

const read = () => {
  const view = cell("View");
  const tick = /\(tick (\d+)\)/.exec(cell("Last tick") ?? "");
  return {
    view: /^(CONNECTING|LIVE|STALE|DISCONNECTED)/.exec(view ?? "")?.[1] ?? null,
    text: view,
    tick: tick === null ? null : Number(tick[1]),
    held: playerHeld(),
  };
};

const answer = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

answer({ ready: true });

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === "") continue;
  const command = JSON.parse(line);
  if (command.op === "read") {
    answer(read());
  } else if (command.op === "visibility") {
    hidden = command.hidden === true;
    window.document.dispatchEvent(new window.Event("visibilitychange"));
    answer({});
  } else if (command.op === "close") {
    await window.happyDOM.close();
    answer({});
    process.exit(0);
  } else {
    answer({ error: `unknown op ${String(command.op)}` });
  }
}
