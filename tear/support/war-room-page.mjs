// The war room as a browser tab shows it, for `war-room.ts`: the app's built
// client (`apps/stavka/dist/client`) in happy-dom. It runs under Node, as
// happy-dom cannot run a page's scripts under Bun. It reads its pages and the
// operator API from the origin it is given, like a browser, and reads the
// control strip the way a person does: by the labels of its cells.
//
//   node war-room-page.mjs <page URL> <index.html> [speed] [ahead]
//
// With a `speed` above 1 the page's clock and timers run that many times
// faster than the wall, so that its own time limits come within a test. But it
// runs no faster than the wall while the edge works on an answer, and stands
// still while the page does not get to run: a slow machine would otherwise use
// up the limits of the page's reads that many times sooner.
// `ahead`: the milliseconds the page's clock starts ahead of the wall.
//
// It prints `{"ready":true}` once the page is loading, then answers each JSON
// line on stdin with one JSON line on stdout:
//
//   {"op":"read"}                      -> {"view":"LIVE","text":"…","tick":3,"held":["g-bravo"]}
//   {"op":"visibility","hidden":true}  -> {} (the tab goes to the background)
//   {"op":"look"}                      -> what `Look` of `war-room.ts` says
//   {"op":"markers"}                   -> {"markers":[{"name":"Objective Ridge, contested","x":480,"y":320}]}
//   {"op":"press","name":"End mission"} -> {"pressed":true}
//   {"op":"press","name":"^\\d+ rule rounds","like":true} -> the first control whose name the pattern finds
//   {"op":"fill","name":"Request budget","nth":0,"value":"5"} -> {"filled":true}
//   {"op":"key","key":"Tab"}         -> {"focus":"End mission"} (goes to the control the keyboard is on)
//   {"op":"rest"}                      -> {} once the page had some turns of its own
//   {"op":"later","ms":86400000}       -> {} (the page's clock goes on by that much)
//   {"op":"answering","on":true}       -> {} (the edge works on an answer, or no longer)
//   {"op":"clock"}                     -> {"now":1766505600000}, by the page's clock
//   {"op":"close"}                     -> {} and the process ends
import { readFileSync } from "node:fs";
import { Console } from "node:console";
import { createInterface } from "node:readline";

import { Window } from "happy-dom";

const [url, indexHtml, speedText, aheadText] = process.argv.slice(2);
const speed = Number(speedText ?? "1");
let ahead = Number(aheadText ?? "0");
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
// Of an answer it cannot read, the page's HTTP client looks through all that the
// answer has, up to the page's own `Object.prototype`. What happy-dom made is of
// Node's realm and never comes to that end: the search went on through
// `__proto__` to prototypes, whose accessors throw. A browser has one realm.
delete Object.prototype.__proto__;

let answering = false;
const wall = Date.now.bind(Date);
let clock = wall;
if (speed !== 1) {
  // The most one beat adds: a longer pause is the machine's, not the page's.
  const beatMs = 20;
  // Shorter timers only give the page its next turn; its answers need those.
  const turnMs = 50;
  let own = wall();
  let last = performance.now();
  const timers = new Map();
  clock = () => Math.floor(own);
  setInterval(() => {
    const at = performance.now();
    own += Math.min(at - last, beatMs) * (answering ? 1 : speed);
    last = at;
    const due = [...timers].filter(([, timer]) => timer.at <= own);
    for (const [id, timer] of due.sort(([, a], [, b]) => a.at - b.at)) {
      if (!timers.has(id)) continue;
      if (timer.every === null) timers.delete(id);
      else timer.at = own + timer.every;
      timer.run();
    }
  }, 4);
  for (const [set, clear] of [
    ["setTimeout", "clearTimeout"],
    ["setInterval", "clearInterval"],
  ]) {
    const realSet = window[set].bind(window);
    const realClear = window[clear].bind(window);
    window[set] = (run, ms = 0, ...rest) => {
      if (ms < turnMs) return realSet(run, ms / speed, ...rest);
      const id = {};
      const every = set === "setInterval" ? ms : null;
      timers.set(id, { at: own + ms, every, run: () => run(...rest) });
      return id;
    };
    window[clear] = (id) => {
      if (!timers.delete(id)) realClear(id);
    };
  }
}
window.Date.now = () => clock() + ahead;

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
    const first = row.querySelector('th[scope="row"], td');
    if (first !== null && row.textContent.includes("player-held")) {
      held.push(first.textContent.trim());
    }
  }
  return held;
};

/** What hovering over that cell's value says, or `null`: of the mission, which epoch it is. */
const cellHint = (label) => {
  for (const term of window.document.querySelectorAll("dt")) {
    if (term.textContent.trim() !== label) continue;
    return term.nextElementSibling?.querySelector("[title]")?.getAttribute("title") ?? null;
  }
  return null;
};

const read = () => {
  // The strip has a View cell only while the view is stale or disconnected: a
  // strip without one is the page's claim to be current, which reads LIVE here.
  const view = cell("View") ?? (cell("In control") === null ? null : "LIVE");
  const tick = /\(tick (\d+)\)/.exec(cell("Mission") ?? "");
  return {
    view: /^(CONNECTING|LIVE|STALE|DISCONNECTED)/.exec(view ?? "")?.[1] ?? null,
    text: view,
    tick: tick === null ? null : Number(tick[1]),
    held: playerHeld(),
  };
};

const visibleText = (element) => (element?.textContent ?? "").replace(/\s+/g, " ").trim();

/** An element's accessible name, by the parts of the computation the page uses. */
const nameOf = (element) => {
  const by = element.getAttribute("aria-labelledby");
  if (by !== null) {
    const named = by.split(/\s+/).map((id) => visibleText(window.document.getElementById(id)));
    if (named.join("") !== "") return named.join(" ");
  }
  const label = element.getAttribute("aria-label");
  if (label !== null && label.trim() !== "") return label.trim();
  const id = element.getAttribute("id");
  const labels = id === null ? null : window.document.querySelector(`label[for="${id}"]`);
  if (labels !== null) return visibleText(labels);
  return visibleText(element) || (element.getAttribute("title") ?? "").trim();
};

const CONTROLS =
  'button, a[href], input:not([type="hidden"]):not([aria-hidden="true"]), select, textarea:not([aria-hidden="true"]), [role="button"], [role="option"], [role="tab"], [role="combobox"]';

const usable = (element) =>
  !element.hasAttribute("disabled") && element.getAttribute("aria-disabled") !== "true";

/** The dialog that is open; one that is closing is over for the person using it. */
const openDialog = () =>
  [...window.document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(
    (element) =>
      element.querySelector("h1, h2, h3") !== null &&
      !element.hasAttribute("hidden") &&
      !element.hasAttribute("data-closed") &&
      !element.hasAttribute("data-ending-style"),
  ) ?? null;

/** Whether nothing the element is in keeps it from being shown. */
const shown = (element) =>
  element.closest("[hidden], [inert]") === null &&
  (element.localName === "summary" || element.closest("details:not([open])") === null);

/** What Tab goes through, in its order: the page gives no element a `tabindex` above 0. */
const stops = () =>
  [
    ...(openDialog() ?? window.document).querySelectorAll(
      "a[href], button, input, select, textarea, summary, [tabindex]",
    ),
  ].filter(
    (element) =>
      !element.hasAttribute("disabled") &&
      !element.getAttribute("tabindex")?.startsWith("-") &&
      shown(element),
  );

/** The controls of the open dialog, or of the page. */
const controls = () => [...(openDialog() ?? window.document).querySelectorAll(CONTROLS)];

/** What each alert has said, as a screen reader reads it out: again at every change. */
const said = [];
const listen = () => {
  for (const alert of window.document.querySelectorAll('[role="alert"]')) {
    const text = visibleText(alert);
    if (text !== "" && !said.includes(text)) said.push(text);
  }
};

/**
 * The status regions of the page, each with its text and whether that came once
 * the region was there: a screen reader says nothing of a region that came with it.
 */
const regions = new WeakMap();
const statuses = () => [...window.document.querySelectorAll('[role="status"]')];
const hear = () => {
  for (const region of statuses()) {
    const text = visibleText(region);
    const known = regions.get(region);
    if (known?.text !== text) regions.set(region, { text, came: known !== undefined });
  }
};
new window.MutationObserver(() => {
  listen();
  hear();
}).observe(window.document, { subtree: true, childList: true, characterData: true });

/** The name of what the keyboard is on; `null` when it is nowhere. */
const focusName = () => {
  const active = window.document.activeElement;
  if (active === null || active === window.document.body) return null;
  return active.tagName === "MAIN" ? "main" : nameOf(active);
};

const look = () => {
  const dialog = openDialog();
  return {
    title: window.document.title,
    path: window.location.pathname,
    text: visibleText(window.document.body),
    control: cell("In control"),
    view: cell("View"),
    mission: cellHint("Mission"),
    dialog:
      dialog === null
        ? null
        : { title: visibleText(dialog.querySelector("h1, h2, h3")), text: visibleText(dialog) },
    controls: controls().filter(usable).map(nameOf),
    nameless: [...window.document.querySelectorAll(CONTROLS)]
      .filter((element) => nameOf(element) === "" || element.closest('[role="img"]') !== null)
      .map((element) => element.outerHTML.slice(0, 200)),
    focus: focusName(),
    stops: stops().map(nameOf),
    alerts: said.splice(0),
    heard: statuses()
      .map((region) => regions.get(region))
      .filter((region) => region?.came === true && region.text !== "")
      .map((region) => region.text),
    panel: [
      ...new Set(
        [
          ...window.document.querySelectorAll('[role="tabpanel"]:not([hidden]) :not(svg, svg *)'),
        ].map((element) => element.localName),
      ),
    ],
  };
};

/**
 * One press of a key where the keyboard is, with what a browser itself does
 * for it: Tab goes to the next stop, from the last one round to the first, and
 * Enter and Space press a button or a link.
 */
const key = (name) => {
  const { document } = window;
  const at = document.activeElement ?? document.body;
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  if (!at.dispatchEvent(event)) return;
  if (name === "Tab") {
    const all = stops();
    const follows = (element) =>
      (at.compareDocumentPosition(element) & window.Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    ((at === document.body ? undefined : all.find(follows)) ?? all[0])?.focus();
  } else if ((name === "Enter" || name === " ") && at.matches("button, a[href], summary")) {
    at.click();
  }
};

/** Where the map draws each thing: a marker is an option moved to its place. */
const markers = () =>
  [...window.document.querySelectorAll('svg [role="option"][transform]')].map((element) => {
    const [, x, y] = /translate\(([-\d.e]+)[ ,]+([-\d.e]+)\)/.exec(
      element.getAttribute("transform"),
    );
    return { name: nameOf(element), x: Number(x), y: Number(y) };
  });

const press = (name, like) => {
  const named = like === true ? new RegExp(name) : null;
  const control = controls().find(
    (element) =>
      usable(element) && (named === null ? nameOf(element) === name : named.test(nameOf(element))),
  );
  if (control === undefined) return false;
  control.focus();
  // A marker of the map is SVG, which has no `click()` of its own.
  if (control.click !== undefined) control.click();
  else control.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  return true;
};

/**
 * Types over the `nth` field of this name, as React hears it: through the
 * input's own setter. A browser sets `window.event` meanwhile, which happy-dom
 * does not: React reads it to show the outcome before the next event.
 */
const fill = ({ name, nth, value }) => {
  const field = controls().filter((element) => usable(element) && nameOf(element) === name)[nth];
  if (field === undefined) return false;
  const event = new window.Event("input", { bubbles: true });
  Object.defineProperty(window, "event", { configurable: true, value: event });
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(
    field,
    value,
  );
  field.dispatchEvent(event);
  delete window.event;
  return true;
};

/**
 * Turns of this process's own event loop, which is the page's: a machine that
 * stands still holds them up as it does the page, so they are no wall clock.
 */
const rest = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((done) => setTimeout(done, 2));
};

const answer = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

answer({ ready: true });

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === "") continue;
  const command = JSON.parse(line);
  if (command.op === "read") {
    answer(read());
  } else if (command.op === "look") {
    answer(look());
  } else if (command.op === "markers") {
    answer({ markers: markers() });
  } else if (command.op === "press") {
    answer({ pressed: press(command.name, command.like) });
  } else if (command.op === "fill") {
    answer({ filled: fill(command) });
  } else if (command.op === "key") {
    key(command.key);
    await rest();
    answer({ focus: focusName() });
  } else if (command.op === "rest") {
    await rest();
    answer({});
  } else if (command.op === "later") {
    ahead += command.ms;
    answer({});
  } else if (command.op === "answering") {
    answering = command.on;
    answer({});
  } else if (command.op === "clock") {
    answer({ now: window.Date.now() });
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
