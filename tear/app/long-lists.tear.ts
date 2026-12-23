// Pass 1. A mission with more commands than a session's list holds
// (`apps/stavka/README.md`, the war room), in the built client over the built
// Workers (`../support/owner-tab.ts`): the game collects an order for each of
// 64 new squads at a time.
//
// - lists-what-was-sent: the Commands tab shows the newest commands the game
//   received, and no other.
// - cut-is-said: when commands of the mission are missing from it, it says so.
import { choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "companies"; readonly count: number }
  | { readonly op: "tab"; readonly name: string };

const page = ownerTabHost("{session}", 3, { RULE_INTERVAL_SECONDS: "0.1" });

const number = (id: string): number => Number(id.slice(id.indexOf("-") + 1));

export default test<Act, { tab: string }, { page: typeof page }>({
  id: "app-long-lists",
  maxSteps: 6,
  hosts: { page },
  state: () => ({ tab: "Decisions" }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    const tabs = (snap?.look.controls ?? []).filter((name) => /^(Commands|Decisions) /.test(name));
    return [
      choice<Act>({ op: "companies", count: 1 }),
      choice<Act>({ op: "companies", count: 4 }, 2),
      ...tabs
        .filter((name) => !name.startsWith(w.state.tab))
        .map((name) => choice<Act>({ op: "tab", name }, 3)),
    ];
  },
  act(w, action) {
    if (action.op === "tab") {
      w.state.tab = action.name.slice(0, action.name.indexOf(" "));
      return void w.hosts.page.send({ as: "press", name: action.name });
    }
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      w.hosts.page.send({ as: "mission", seat: "squads" });
    }
    for (let at = 0; at < action.count; at += 1) w.hosts.page.send({ as: "company" });
  },
  check(w) {
    const { look, commands } = w.snapshots.page;
    if (w.state.tab !== "Commands") return;
    const shown = new Set([...look.text.matchAll(/c\d+-\d+(?= · )/g)].map(([id]) => id));
    const newestFirst = [...commands].sort((a, b) => number(b) - number(a));
    expect(
      [...shown].sort((a, b) => number(b) - number(a)),
      "lists-what-was-sent",
    ).toEqual(newestFirst.slice(0, shown.size));
    const said = look.text.includes("Older commands are not listed");
    if (shown.size < commands.length && !said) {
      knownBug("a-cut-list-says-so", { issue: "https://github.com/Reidond/stavka/issues/188" });
    }
    expect(said, "cut-is-said").toEqual(shown.size < commands.length);
  },
});
