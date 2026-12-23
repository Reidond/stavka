// Pass 1. What the agent makes of a server with both HQ seats on
// (`docs/release/server.md`, `hq_dual`; `host/agent/README.md`, "The bridge's
// state"). The addon then runs one bridge for each side, and each names its
// side in its lines, `[Stavka] US: …`; the bridge of a server with one seat
// names none. The server writes such lines, and the owner reads the status.
//
// - one-seat-as-told: `bridge` is the state the lines of the only bridge give:
//   connecting, connected or stopped, its epoch, and the HTTP status it stopped
//   after, also once the addon has said that the commander seat went back to
//   the game; there are no sides.
// - each-side-told: `bridges` has one entry for each side, each with what its
//   own lines say, whatever the other side does.
// - whole-as-its-worst-side: `bridge` is then the side that is worst off, and
//   `bridge_connected` holds only when both are connected.
// - Text a player put into the log is never taken for a line of the addon: it
//   changes none of these.
import { type Choice, choice, expect, g, generated, host, knownBug, test } from "@anomaly/tear/mbt";

import { Agent, type Reply } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";

const SIDES_ISSUE = "https://github.com/Reidond/stavka/issues/255";
const STATUS_ISSUE = "https://github.com/Reidond/stavka/issues/260";

const SIDES = ["US", "USSR"] as const;
type Side = (typeof SIDES)[number];

/** What a bridge says after its start (`mods/Stavka`, `StavkaRuntime.c`). */
const SAID = {
  connects: "Commander connected.",
  ticks: "Snapshot acknowledged: tick=60",
  retries: "Request failed; retry in 2 seconds.",
  // Of the terrain neither side says whose it was.
  terrain: "Native terrain accepted.",
  refused: "Bridge stopped after HTTP 403; inspect server configuration.",
  "grant ends": "HQ: last receipts delivered; bridge stopped.",
} as const;
type Said = keyof typeof SAID;
const ALL = Object.keys(SAID) as ReadonlyArray<Said>;

/** What the addon says once a bridge that stopped had the commander seat; the end of a grant gives it back before. */
const seatBack = (side: Side): string =>
  `[Stavka] HQ: ${side} seat returned to the game's AI commander (bridge stopped); its own seize tasks resume. Existing tasks are kept.`;

type Act =
  /** A mission starts in the running process, with one seat or with both. */
  | { readonly op: "mission"; readonly both: boolean }
  /** The bridge says something; of a server with both seats on, the one of this side. */
  | { readonly op: "says"; readonly side: Side; readonly said: Said }
  /** A player's name or chat gets into a line of the game's own. */
  | { readonly op: "player"; readonly side: Side; readonly said: Said };

interface Bridge {
  readonly state: "connecting" | "connected" | "stopped";
  readonly mission_epoch: number;
  readonly stopped_http_status: number | null;
}
interface Told {
  readonly bridge: unknown;
  readonly bridge_connected: unknown;
  readonly bridges: ReadonlyArray<unknown>;
}

const factsOf = (bridge: unknown): unknown => {
  if (bridge === null || bridge === undefined) return null;
  const { state, mission_epoch, stopped_http_status } = bridge as Bridge;
  return { state, mission_epoch, stopped_http_status };
};

const agent = host<Agent, ReadonlyArray<string>, null, Told>({
  async open(ctx) {
    const opened = await Agent.start(ctx.seed);
    opened.podman.game = "no-addon";
    await opened.request("POST", "/v1/server/start");
    return opened;
  },
  async act(trial, lines) {
    const log = trial.podman.container(SERVER)?.log;
    for (const text of lines) log?.push({ atMs: Date.now(), text });
    return null;
  },
  async observe(trial) {
    const reply: Reply = await trial.request("GET", "/v1/server");
    const { bridge, bridge_connected, bridges } = reply.body as Partial<Told>;
    return {
      bridge: factsOf(bridge),
      bridge_connected,
      bridges: (bridges ?? []).map((side) => ({
        side: (side as { readonly side: unknown }).side,
        ...(factsOf(side) as object),
      })),
    };
  },
  close: (trial) => trial.close(),
});

interface Mission {
  epoch: number;
  both: boolean;
  /** By side; of a mission with one seat, the first is the only one. */
  bridges: Record<Side, Bridge>;
}

const after = (bridge: Bridge, said: Said, both: boolean): Bridge =>
  said === "retries" || (said === "terrain" && both)
    ? bridge
    : said === "refused"
      ? { ...bridge, state: "stopped", stopped_http_status: 403 }
      : { ...bridge, state: said === "grant ends" ? "stopped" : "connected" };

const WORST = ["stopped", "connecting", "connected"] as const;

export default test<Act, { mission: Mission | null }, { agent: typeof agent }>({
  id: "host-agent-bridge-sides",
  maxSteps: 10,
  hosts: { agent },
  state: () => ({ mission: null }),
  choices: (w): Choice<Act>[] => {
    const { mission } = w.state;
    const missions = [
      choice<Act>({ op: "mission", both: true }),
      choice<Act>({ op: "mission", both: false }, mission === null ? 3 : 1),
    ];
    if (mission === null) return missions;
    // A bridge that stopped says nothing until the next mission.
    const up = (mission.both ? SIDES : SIDES.slice(0, 1)).filter(
      (side) => mission.bridges[side].state !== "stopped",
    );
    return [
      ...missions,
      ...(up.length === 0
        ? []
        : [
            generated<Act>(
              "says",
              g.object({ op: "says" as const, side: g.element(up), said: g.element(ALL) }) as never,
              6,
            ),
          ]),
      generated<Act>(
        "player",
        g.object({ op: "player" as const, side: g.element(SIDES), said: g.element(ALL) }) as never,
      ),
    ];
  },
  act(w, action) {
    const { mission } = w.state;
    const line = (side: Side, text: string, both = mission?.both === true) =>
      `[Stavka] ${both ? `${side}: ` : ""}${text}`;
    const script = (text: string) => `SCRIPT       : ${text}`;
    if (action.op === "mission") {
      const { both } = action;
      const epoch = (mission?.epoch ?? 0) + 1;
      const begun: Bridge = {
        state: "connecting",
        mission_epoch: epoch,
        stopped_http_status: null,
      };
      w.state.mission = { epoch, both, bridges: { US: begun, USSR: begun } };
      const both_seats =
        "[Stavka] HQ dual: both commander seats, US as BLUFOR and OPFOR as USSR, session s-1.";
      w.hosts.agent.send([
        ...(both ? [script(both_seats)] : []),
        ...(both ? SIDES : SIDES.slice(0, 1)).flatMap((side) => [
          script(line(side, "Authority bridge enabled; protocol 1.", both)),
          script(line(side, `Mission epoch ${epoch}.`, both)),
        ]),
      ]);
      return;
    }
    if (mission === null) return;
    const text = line(action.side, SAID[action.said], mission.both && action.said !== "terrain");
    if (action.op === "player") {
      w.hosts.agent.send([script(`Player '${text}' joined`)]);
      return;
    }
    mission.bridges[action.side] = after(mission.bridges[action.side], action.said, mission.both);
    w.hosts.agent.send([
      script(text),
      ...(action.said === "refused" ? [script(seatBack(action.side))] : []),
    ]);
  },
  check(w) {
    const { mission } = w.state;
    if (mission === null) return;
    const { bridge, bridge_connected, bridges } = w.snapshots.agent;
    if (!mission.both) {
      if (
        mission.bridges.US.stopped_http_status !== null &&
        (bridge as Bridge | null)?.stopped_http_status === null
      ) {
        knownBug("one-seat-as-told", { issue: STATUS_ISSUE });
      }
      expect({ bridge, bridges }, "one-seat-as-told").toEqual({
        bridge: mission.bridges.US,
        bridges: [],
      });
      return;
    }
    if (bridges.length === 0) knownBug("each-side-told", { issue: SIDES_ISSUE });
    expect(bridges, "each-side-told").toEqual(
      SIDES.map((side) => ({ side, ...mission.bridges[side] })),
    );
    const worst = WORST.find((state) =>
      SIDES.some((side) => mission.bridges[side].state === state),
    );
    expect(
      { state: (bridge as Bridge | null)?.state, connected: bridge_connected },
      "whole-as-its-worst-side",
    ).toEqual({ state: worst, connected: worst === "connected" });
  },
});
