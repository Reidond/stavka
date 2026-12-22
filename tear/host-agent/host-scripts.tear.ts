// Pass 1. The scripts an operator runs against the host (`host/README.md`
// "mod-check", "Setup"): `mod-check` prints the result of a check that
// finished on the host, also when the link dropped before it was printed;
// it removes no container of anybody else; and `host-setup --install-game`
// never changes the game volume while a container uses it.
import { type Choice, expect, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import { hostScripts, type Link, type Other, type Ran, type Script } from "./support/scripts.ts";

const scripts = hostScripts();

/** The scripts lose a check, remove another and install under a server: issue #130. */
const ISSUE = "https://github.com/Reidond/stavka/issues/130";

export default test<Script, undefined, { scripts: typeof scripts }>({
  id: "host-scripts",
  maxSteps: 2,
  hosts: { scripts },
  choices: (): Choice<Script>[] => [
    generated<Script>(
      "mod-check",
      g.object({
        script: "mod-check" as const,
        link: g.element<Link>(["holds", "drops"]),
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
        other: g.element<Other>(["none", "server", "agent-check"]),
      }) as never,
    ),
  ],
  act(w, action) {
    w.hosts.scripts.send(action);
  },
  reply(_w, sent, raw) {
    const script = sent.action as Script;
    const ran = raw as Ran;
    if (ran.removed.length > 0) knownBug("others-containers-stay", { issue: ISSUE });
    if (script.script === "install-game") {
      if (script.other !== "none" && ran.installedUnder !== null) {
        knownBug("game-volume-is-free", { issue: ISSUE });
      }
      expect(ran.installedUnder, "game-volume-is-free").toEqual(
        script.other === "none" ? [] : null,
      );
      return;
    }
    if (script.link === "drops" && ran.document?.reason === "remote_failed") {
      knownBug("a-finished-check-is-reported", { issue: ISSUE });
    }
    expect(
      { status: ran.document?.status, exit: ran.exit },
      "a-finished-check-is-reported",
    ).toEqual(
      script.link === "is-gone"
        ? { status: "blocked", exit: 2 }
        : { status: script.verdict, exit: script.verdict === "passed" ? 0 : 1 },
    );
  },
});
