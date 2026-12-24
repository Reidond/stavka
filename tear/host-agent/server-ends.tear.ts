// Pass 2. What the status says of a game server whose process is gone
// (`packages/host-api/src/schemas.ts`, `ServerState`: `failed` is one that
// exited non-zero): one that was stopped, or that ended with code 0, is
// `stopped`; one that crashed, or that the kernel ended because its memory ran
// out, is `failed`. Podman reports the last with the exit code of a stop that
// took too long (137) and `OOMKilled`. An operator starts, stops and restarts
// it, or installs a build, and Podman may refuse (`host/agent/README.md`).
//
// - refused-is-said: what Podman refused is answered as an error, the server
//   is what it was before, and an install that was refused is `failed`.
// - no-internals: that answer has nothing of Podman's own text, which names
//   the operator's directories.
// - the-game-may-stop: no operation kills the game before it has stopped by
//   itself, also one that is slow to (`STAVKA_STOP_TIMEOUT_SECONDS`, 30).
// - one-at-a-time: while Podman waits for such a slow one, nobody else's
//   operation on the server begins, however long it has been.
// - doctor-agrees: the doctor's `server` finding is `ok` for a server that
//   runs or was stopped, and not for one the status calls `failed`.
import { assert, choice, type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS } from "./support/agent.ts";
import { REFUSAL, SERVER } from "./support/fake-podman.ts";

const ENDS = {
  exits: { code: 0, oom: false, state: "stopped" },
  crashes: { code: 139, oom: false, state: "failed" },
  "runs out of memory": { code: 137, oom: true, state: "failed" },
} as const;
type End = keyof typeof ENDS;

/** When somebody else asks for the server while the game is slow to stop; it needs 1.2 s. */
const MEANWHILE_MS = 700;

type Act =
  | {
      readonly op: "ask";
      readonly action: "start" | "stop" | "restart" | "install";
      readonly podman: "does" | "is slow" | "refuses";
    }
  | { readonly op: "end"; readonly how: End };

interface Snap {
  readonly state: unknown;
  /** The status of the doctor's `server` finding. */
  readonly doctor: unknown;
  readonly runs: boolean;
  readonly killed: number;
  /** Podman's operations on the server that began while another one ran. */
  readonly overlapped: number;
}

/** The answer, and how an install that was asked for ended. */
interface Answer {
  readonly status: number;
  readonly text: string;
  readonly install: string | null;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const agent = host<Agent, Act, Answer | null, Snap>({
  open: (ctx) => Agent.start(ctx.seed),
  async act(trial, action) {
    if (action.op === "end") {
      trial.podman.endServer(ENDS[action.how].code, ENDS[action.how].oom);
      return null;
    }
    trial.podman.refuses = action.podman === "refuses";
    trial.podman.slowToStop = action.podman === "is slow";
    const installs = action.action === "install";
    // It wants what the first one leaves, so a machine that is late changes nothing.
    const wants = action.action === "stop" ? "stop" : "restart";
    const other =
      action.podman === "is slow" && action.action !== "start"
        ? sleep(MEANWHILE_MS).then(() => trial.request("POST", `/v1/server/${wants}`))
        : null;
    const { status, body } = await trial.request(
      "POST",
      installs ? "/v1/server/addon" : `/v1/server/${action.action}`,
      installs ? { body: { build: BUILDS[0], wait_seconds: 0 } } : {},
    );
    await other;
    trial.podman.refuses = false;
    trial.podman.slowToStop = false;
    const read = installs ? await trial.request("GET", "/v1/server/addon") : null;
    const { install } = (read?.body ?? { install: null }) as { install: { status: string } | null };
    return {
      status,
      text: JSON.stringify([body, install]).replaceAll(trial.dir, ""),
      install: install?.status ?? null,
    };
  },
  async observe(trial) {
    const status = await trial.request("GET", "/v1/server");
    const doctor = await trial.request("GET", "/v1/doctor");
    const { findings } = doctor.body as {
      findings?: ReadonlyArray<{ readonly name: string; readonly status: string }>;
    };
    return {
      state: (status.body as { state?: unknown }).state,
      doctor: findings?.find((finding) => finding.name === "server")?.status,
      runs: trial.podman.container(SERVER)?.state === "running",
      killed: trial.podman.killed,
      overlapped: trial.podman
        .view()
        .calls.filter((call) => call.container === SERVER && call.overlapped).length,
    };
  },
  close: (trial) => trial.close(),
});

export default test<Act, { expected: string }, { agent: typeof agent }>({
  id: "host-agent-server-ends",
  maxSteps: 8,
  hosts: { agent },
  state: () => ({ expected: "stopped" }),
  choices: (w): Choice<Act>[] => [
    generated<Act>(
      "ask",
      g.object({
        op: "ask" as const,
        action: g.element(["start", "stop", "restart", "install"] as const),
        podman: g.element(["does", "is slow", "refuses"] as const),
      }) as never,
      4,
    ),
    ...(w.snapshots.agent.runs
      ? (Object.keys(ENDS) as ReadonlyArray<End>).map((how) => choice<Act>({ op: "end", how }, 2))
      : []),
  ],
  act(w, action) {
    const { runs } = w.snapshots.agent;
    if (action.op === "end") w.state.expected = ENDS[action.how].state;
    else if (action.podman !== "refuses") {
      if (action.action !== "stop") w.state.expected = "running";
      // Stopping a server that has already ended changes nothing.
      else if (runs) w.state.expected = "stopped";
    }
    w.hosts.agent.send(action);
  },
  reply(w, sent, raw) {
    const action = sent.action as Act;
    if (action.op === "end") return;
    const { status, text, install } = raw as Answer;
    // The agent asks nothing of Podman to start a server that runs.
    const idle = action.action === "start" && w.state.expected === "running";
    const refused = action.podman === "refuses" && !idle;
    expect([status, install], "refused-is-said").toEqual([
      refused ? 500 : 200,
      action.action !== "install" ? null : refused ? "failed" : "connected",
    ]);
    assert(!text.includes(REFUSAL), "no-internals", text);
  },
  check(w) {
    const { state, doctor, killed, overlapped } = w.snapshots.agent;
    expect(overlapped, "one-at-a-time").toEqual(0);
    expect(state, "the-end-is-told").toEqual(w.state.expected);
    expect(doctor, "doctor-agrees").toEqual(state === "failed" ? "warning" : "ok");
    expect(killed, "the-game-may-stop").toEqual(0);
  },
});
