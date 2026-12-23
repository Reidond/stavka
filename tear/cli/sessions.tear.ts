// Pass 1. An ended mission can still have a connection. A disconnected mission
// can resume. The CLI must keep both out of the live group, even after a search,
// calls their mode the last one, and shows how the game itself ended a mission
// that reported it.
import { assert, choice, expect, test } from "@anomaly/tear/mbt";

import { SESSION } from "../support/operator-origin.ts";
import { type Batch, type Outcome, stavkaCli } from "../support/stavka-cli.ts";

const results = {
  "": [SESSION, "offline", "finished"],
  "  ArLAND ": ["offline"],
  train: ["offline"],
  "TEAR-": [SESSION],
  blufor: ["finished"],
  everon: [SESSION, "finished"],
  nowhere: [],
};
type Query = keyof typeof results;
const cli = stavkaCli();

export default test<Query, undefined, { cli: typeof cli }>({
  id: "cli-session-search",
  maxSteps: 4,
  hosts: { cli },
  choices: () => (Object.keys(results) as Query[]).map((query) => choice(query)),
  act(w, query) {
    const args = ["sessions", "list", ...(query === "" ? [] : ["--search", query])];
    w.hosts.cli.send([
      { args, signedIn: true },
      { args: [...args, "--json"], signedIn: true },
    ]);
  },
  reply(_w, sent, raw) {
    const [text, json] = raw as ReadonlyArray<Outcome>;
    const query = ((sent.action as Batch)[0]?.args[3] ?? "") as Query;
    if (text?.exit !== 0 || json?.exit !== 0) {
      assert(false, "search-succeeds", `Search failed for ${JSON.stringify(query)}`);
      return;
    }
    const rows = JSON.parse(json.stdout) as { sessions: { session_id: string }[] };
    expect(rows.sessions.map((row) => row.session_id).sort(), "matching-sessions").toEqual(
      [...results[query]].sort(),
    );
    if (query === "nowhere") {
      expect(text.stdout.trim(), "empty-search").toEqual("No matching sessions");
      return;
    }
    expect(text.stdout.includes("No live sessions"), "no-spurious-empty-state").toEqual(false);
    // The game's own result, as the Commander reported it, only on the session that has one.
    expect(
      text.stdout.includes("Won · winner BLUFOR · FACTION_VICTORY_SCORE"),
      "game-result-shown",
    ).toEqual(results[query].includes("finished"));
    // Nobody commands a session that is not live: its mode is the last one it had.
    const lines = text.stdout.split("\n");
    for (const id of results[query]) {
      const row = lines.find((line) => line.includes(`  ${id}  `)) ?? "";
      expect(row.includes("last mode LLM"), "last-mode-when-not-live").toEqual(id !== SESSION);
    }
    const groups = text.stdout.trim().split("\n\n");
    const ids = [SESSION, "offline", "finished"];
    const headings = ["Live sessions", "Disconnected", "Mission ended"];
    const displayed = groups.flatMap((group) =>
      ids.flatMap((id) => (group.includes("  " + id + "  ") ? [[group.split(" (")[0], id]] : [])),
    );
    expect(displayed, "session-group").toEqual(
      results[query].map((id) => [headings[ids.indexOf(id)], id]),
    );
  },
});
