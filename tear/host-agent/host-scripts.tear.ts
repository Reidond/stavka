// Pass 1. The scripts an operator runs against the host (`host/README.md`
// "mod-check", "Setup"): `mod-check` prints the result of a check that
// finished on the host, also when the link dropped before it was printed;
// it removes no container of anybody else; it gives the host agent the new
// sources and leaves the ones a check of the agent has mounted as they are; it
// keeps the newest 20 runs and any that has no result yet; and `host-setup
// --install-game` never changes the game volume while a container uses it or
// another caller's check has the host; and neither of them starts, stops or
// restarts a unit, which would end the match that is played. All of it from a
// developer machine and on the host itself, which they find out by themselves
// ("Where the commands run"); where nothing says which machine the host is they
// say so and do nothing.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import {
  ABANDONED,
  hostScripts,
  type Link,
  type Other,
  type Ran,
  type Script,
  WAITING,
} from "./support/scripts.ts";

const scripts = hostScripts();

export default test<Script, undefined, { scripts: typeof scripts }>({
  id: "host-scripts",
  maxSteps: 2,
  hosts: { scripts },
  choices: (): Choice<Script>[] => [
    generated<Script>(
      "mod-check",
      g.object({
        script: "mod-check" as const,
        link: g.element<Link>(["holds", "drops", "none", "nowhere"]),
        verdict: g.element(["passed", "failed"] as const),
        other: g.element<Other>(["none", "server", "agent-check"]),
      }) as never,
      2,
    ),
    // Another caller's check holds the host while this one's link is gone.
    generated<Script>(
      "mod-check-unheard",
      g.object({
        script: "mod-check" as const,
        link: "is-gone" as const,
        verdict: "passed" as const,
        other: g.element<Other>(["none", "mod-check"]),
      }) as never,
    ),
    generated<Script>(
      "install-game",
      g.object({
        script: "install-game" as const,
        link: g.element(["holds", "none", "nowhere"] as const),
        other: g.element<Other>(["none", "none", "server", "agent-check", "mod-check-begins"]),
      }) as never,
      3,
    ),
  ],
  act(w, action) {
    w.hosts.scripts.send(action);
  },
  reply(_w, sent, raw) {
    const script = sent.action as Script;
    const ran = raw as Ran;
    assert(
      ran.removed.length === 0,
      "others-containers-stay",
      `${script.script} removed ${ran.removed.join(", ")}`,
    );
    assert(ran.runs.includes(WAITING), "a-waiting-run-stays", ran.runs.join(", "));
    expect(ran.units, "no-unit-is-touched").toEqual([]);
    if (script.script === "install-game") {
      expect(ran.installedUnder, "game-volume-is-free").toEqual(
        script.other === "none" && script.link !== "nowhere" ? [] : null,
      );
      return;
    }
    if (script.link === "nowhere") {
      expect({ ...ran.document, exit: ran.exit }, "an-unknown-host-is-said").toEqual({
        status: "blocked",
        reason: "host_unknown",
        exit: 2,
      });
      return;
    }
    expect(
      { status: ran.document?.status, exit: ran.exit },
      "a-finished-check-is-reported",
    ).toEqual(
      script.link === "is-gone"
        ? { status: "blocked", exit: 2 }
        : { status: script.verdict, exit: script.verdict === "passed" ? 0 : 1 },
    );
    assert(ran.synced, "the-agent-gets-the-sources", "sources/ or tools/ is not this checkout's");
    assert(
      ran.mountedStay,
      "mounted-sources-stay",
      "the sources a check of the agent has mounted changed under it",
    );
    // Over a dropped link the result is there before the host has cleaned up.
    if (script.link === "holds" || script.link === "none") {
      const kept = ran.runs.filter((run) => run !== WAITING);
      assert(kept.length <= 20 && !kept.includes(ABANDONED), "old-runs-go", kept.join(", "));
    }
  },
});
