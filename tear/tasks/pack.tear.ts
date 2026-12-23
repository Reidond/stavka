// Pass 1. `pnpm mod:pack` (`host/README.md`, "Packing for the Workshop") in a
// repository of its own, with a stand-in for Workbench. Whatever is in the
// checkout and whatever Workbench does: a pack is there only when it is the
// addon of a commit, whole and unchanged, with nothing of the development
// addon in it, and the manifest says what it is. A run that does not end so
// leaves nothing behind and starts nothing that could publish.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import {
  type Call,
  type Described,
  FAULTS,
  HINDRANCES,
  type Leak,
  LEAKS,
  type Outcome,
  packing,
  PLACES,
} from "./support/packing.ts";

/** The addon in the checkout, as this trial's own steps left it. */
interface State {
  leak: Leak | null;
  clean: boolean;
}

/** What a refusal has to name, so that the operator can find it. */
const NAMED: Readonly<Record<Leak, string>> = {
  file: "scripts/Game/Trials.c",
  parameter: "stavkaTrialDelay",
  "new-parameter": "stavkaSmoke",
  dependency: "FC679038AE413B23",
};

const task = packing();

const byPath = (files: ReadonlyArray<Described>): ReadonlyArray<Described> =>
  [...files].sort((one, other) => (one.path < other.path ? -1 : 1));

export default test<Call, State, { task: typeof task }>({
  id: "tasks-pack",
  // A pack takes a few seconds: short trials, most steps a pack, and most packs
  // of an addon that may be packed.
  maxSteps: 6,
  hosts: { task },
  state: () => ({ leak: null, clean: true }),
  choices(w): Choice<Call>[] {
    // An addon that may not be packed is refused the same way each time: one try, then a commit.
    const may = w.state.clean && w.state.leak === null;
    return [
      choice<Call>({ as: "commit", leak: null }, may ? 1 : 12),
      ...LEAKS.map((leak) => choice<Call>({ as: "commit", leak })),
      choice<Call>({ as: "edit", file: "known" }),
      choice<Call>({ as: "edit", file: "new" }),
      choice<Call>({ as: "open in Workbench" }),
      choice<Call>({ as: "pack", fault: null, place: "default" }, 3),
      ...FAULTS.map((fault) => choice<Call>({ as: "pack", fault, place: "default" }, may ? 3 : 1)),
      ...PLACES.map((place) => choice<Call>({ as: "pack", fault: null, place })),
    ];
  },
  act(w, call) {
    if (call.as === "commit") Object.assign(w.state, { leak: call.leak, clean: true });
    if (call.as === "edit") w.state.clean = false;
    w.hosts.task.send(call);
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as !== "pack") return;
    const { exit, printed, manifest, starts, before, after, litter, head, committed } =
      reply as Outcome;
    const said = `it exited ${String(exit)} and said: ${printed.trim().slice(-900)}`;
    const { leak, clean } = w.state;
    const allowed = clean && leak === null && before === null && call.place !== "in-git";
    const good = allowed && call.fault === null;

    assert((exit === 0) === good, "packs-only-a-clean-commit-without-test-code", said);
    expect(litter, "leaves-nothing-behind").toEqual([]);
    const hindered = HINDRANCES.some((hindrance) => hindrance === call.fault);
    expect(starts.length, "starts-workbench-only-for-what-may-be-packed").toEqual(
      allowed && !hindered ? 1 : 0,
    );
    for (const args of starts) {
      const line = args.join(" ");
      assert(!/publish/i.test(line), "never-publishes", line);
      // Workbench writes into the addon it opens.
      assert(!line.includes("mods\\Stavka"), "workbench-gets-a-copy", line);
    }
    if (!good) {
      expect(after, "a-failed-run-changes-no-output").toEqual(before);
      if (clean && leak !== null && before === null && call.place !== "in-git") {
        assert(printed.includes(NAMED[leak]), "names-the-test-code", said);
      }
      return;
    }
    const addon = committed.filter(({ path }) => !/^addon\.gproj$|^README\.md$|\.meta$/.test(path));
    expect(manifest?.commit, "the-manifest-names-the-commit").toEqual(head);
    expect(byPath(manifest?.contents ?? []), "the-pack-is-the-addon-of-the-commit").toEqual(
      byPath(addon),
    );
    expect(
      byPath((after ?? []).filter(({ path }) => path.startsWith("Stavka/"))),
      "the-manifest-lists-the-files-that-are-there",
    ).toEqual(
      byPath((manifest?.files ?? []).map((file) => ({ ...file, path: `Stavka/${file.path}` }))),
    );
    expect(
      (after ?? []).map(({ path }) => path),
      "the-output-is-a-pack-its-manifest-and-the-log",
    ).toEqual([
      "Stavka/addon.gproj",
      "Stavka/data.pak",
      "Stavka/resourceDatabase.rdb",
      "manifest.json",
      "workbench.log",
    ]);
  },
});
