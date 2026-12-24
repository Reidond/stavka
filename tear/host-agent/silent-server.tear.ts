// Pass 1. A game that hangs (`host/agent/README.md`, "Other fields"). The unit
// makes the game write a statistics line every ten seconds, which reach the log
// in blocks, about one in two minutes (`host/README.md`), players or not. A
// process that hangs goes on running and writes no more; Podman says that it
// runs, and its last lines say that the bridge is connected.
//
// - a-silent-server-is-told: once a running server has written nothing for five
//   minutes the status says since when, and the doctor warns; as long as it
//   writes, neither does.
// - only-of-one-that-writes: a server that was started without the statistics is
//   never called silent, for it has no reason to write.
import { choice, type Choice, expect, g, generated, host, knownBug, test } from "@anomaly/tear/mbt";

import { type Clock, movableClock } from "../support/clock.ts";
import { Agent } from "./support/agent.ts";
import { SERVER, STATISTICS } from "./support/fake-podman.ts";

/** No issue could be filed: GitHub's sign-in was away on 2026-12-24. The fix follows on this branch. */
const ISSUE = "not filed (branch host/install-falls-back)";

const MINUTE_MS = 60_000;
/** After how long without a line a server counts as silent. */
const SILENT_MINUTES = 5;

type Act =
  /** Time passes, and the game writes until its end or hangs. */
  | { readonly op: "minutes"; readonly minutes: number; readonly game: "writes" | "hangs" }
  | { readonly op: "server"; readonly action: "stop" | "restart" }
  /** The unit starts the game with its statistics or without them, from the next process on. */
  | { readonly op: "unit"; readonly statistics: boolean };

interface Snap {
  readonly runs: boolean;
  /** Whole minutes since the time the status names; `null` when it names none. */
  readonly silentMinutes: number | null;
  /** The status of the doctor's finding about the server. */
  readonly doctor: string | undefined;
  /** Whole minutes since the last line of the process that runs, and whether it wrote statistics. */
  readonly quietMinutes: number;
  readonly statistics: boolean;
}

interface Trial {
  readonly agent: Agent;
  readonly clock: Clock;
}

const minutes = (ms: number): number => Math.floor(ms / MINUTE_MS);

const machine = host<Trial, Act, null, Snap>({
  async open(ctx) {
    const clock = movableClock();
    const agent = await Agent.start(ctx.seed, { env: clock.env });
    agent.podman.now = clock.now;
    await agent.request("POST", "/v1/server/start");
    return { agent, clock };
  },
  async act({ agent, clock }, action) {
    if (action.op === "minutes") {
      clock.forward(action.minutes * 60);
      if (action.game === "writes") agent.podman.serverSays(STATISTICS(0));
    } else if (action.op === "unit") agent.podman.statistics = action.statistics;
    else await agent.request("POST", `/v1/server/${action.action}`);
    return null;
  },
  async observe({ agent, clock }) {
    const status = (await agent.request("GET", "/v1/server")).body as {
      silent_since_ms?: number | null;
    };
    const doctor = (await agent.request("GET", "/v1/doctor")).body as {
      findings: ReadonlyArray<{ name: string; status: string }>;
    };
    const container = agent.podman.container(SERVER);
    const lines = (container?.log ?? []).filter(
      ({ atMs }) => atMs >= (container?.startedAtMs ?? 0),
    );
    const since = status.silent_since_ms ?? null;
    return {
      runs: container?.state === "running",
      silentMinutes: since === null ? null : minutes(clock.now() - since),
      doctor: doctor.findings.find((finding) => finding.name === "server")?.status,
      quietMinutes: minutes(clock.now() - (lines.at(-1)?.atMs ?? clock.now())),
      statistics: lines.some(({ text }) => text.includes("FPS: ")),
    };
  },
  close: ({ agent }) => agent.close(),
});

export default test<Act, { statistics: boolean }, { machine: typeof machine }>({
  id: "host-agent-silent-server",
  maxSteps: 8,
  hosts: { machine },
  state: () => ({ statistics: true }),
  choices: (w): Choice<Act>[] => [
    generated<Act>(
      "minutes",
      g.object({
        op: "minutes" as const,
        minutes: g.int(1, 7),
        game: g.element(["writes", "hangs"] as const),
      }) as never,
      5,
    ),
    choice<Act>({ op: "server", action: "restart" }, 2),
    choice<Act>({ op: "server", action: "stop" }),
    choice<Act>({ op: "unit", statistics: !w.state.statistics }),
  ],
  act(w, action) {
    if (action.op === "unit") w.state.statistics = action.statistics;
    w.hosts.machine.send(action);
  },
  check(w) {
    const { runs, silentMinutes, doctor, quietMinutes, statistics } = w.snapshots.machine;
    if (!statistics && runs) {
      expect({ silentMinutes, doctor }, "only-of-one-that-writes").toEqual({
        silentMinutes: null,
        doctor: "ok",
      });
      return;
    }
    const silent = runs && quietMinutes >= SILENT_MINUTES;
    if (silent && silentMinutes === null) {
      knownBug("a-game-that-hangs-looks-healthy", { issue: ISSUE });
    }
    expect({ silentMinutes, doctor }, "a-silent-server-is-told").toEqual({
      silentMinutes: silent ? quietMinutes : null,
      doctor: silent ? "warning" : "ok",
    });
  },
});
