// Pass 1. What the agent makes of a server with both HQ seats on
// (`docs/release/server.md`, `hq_dual`; `host/agent/README.md`, "The bridge's
// state"). The addon then runs one bridge for each side, and each names its
// side in its lines, `[Stavka] US: …`; the bridge of a server with one seat
// names none. The server writes such lines, and the owner reads the status.
//
// - one-seat-as-told: `bridge` is the state the lines of the only bridge give:
//   connecting, connected or stopped, its epoch, and the HTTP status it stopped
//   after, also once the addon has said that the commander seat went back to
//   the game; there are no sides. A line that says the bridge waits, for an
//   answer or for keys the service refuses, changes nothing.
// - each-side-told: `bridges` has one entry for each side, each with what its
//   own lines say, whatever the other side does. A stop that names no side, as
//   an older addon printed some, is an entry of its own, without one.
// - whole-as-its-worst-side: `bridge` is then the side that is worst off, and
//   `bridge_connected` holds only when both are connected.
// - doctor-tells-each: `doctor` has one finding for each bridge, a warning for
//   one that stopped, and never calls that one connected.
// - Text a player put into the log is never taken for a line of the addon: it
//   changes none of these. Neither does an update of the agent from 0.5.0,
//   which knew no sides and left a wrong state in its record of the log.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Choice, choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent, type Reply } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";

const SIDES = ["US", "USSR"] as const;
type Side = (typeof SIDES)[number];

/** What a bridge says after its start (`mods/Stavka`, `StavkaRuntime.c`). */
const SAID = {
  connects: "Commander connected.",
  ticks: "Snapshot acknowledged: tick=60",
  retries: "Request failed; retry in 2 seconds.",
  "no answer":
    "Waiting: the service at https://stavka.sands.red does not answer (HTTP 503). The game goes on without new orders and the bridge keeps asking. $profile:stavka.json needs no change; check that this server reaches the internet and was not started with -noBackend.",
  "keys wait":
    "Waiting: the service refused api_key (HTTP 401), which it had accepted before. The game goes on without new orders and the bridge keeps asking for 10 minutes before it stops. This passes by itself while the service is being changed; if a key was replaced, put the new one in $profile:stavka.json and restart the server.",
  terrain: "Native terrain accepted.",
  "too large": "Protocol envelope exceeds native REST limit; bridge stopped.",
  "no headers": "REST headers rejected.",
  refused:
    "Bridge stopped after HTTP 403: the service refused access_client_id and access_client_secret. The game goes on without the AI commander. Check access_client_id and access_client_secret in $profile:stavka.json and restart the server. The service gives keys to its author's server only.",
  "keys end":
    "Bridge stopped after HTTP 401: the service refused api_key for 10 minutes. The game goes on without the AI commander. Check api_key in $profile:stavka.json and restart the server.",
  "grant ends": "HQ: last receipts delivered; bridge stopped.",
} as const;
type Said = keyof typeof SAID;
const ALL = Object.keys(SAID) as ReadonlyArray<Said>;
/** What names no side with both seats on, and what of the rest did not in an addon from before 2026-12-24. */
const UNNAMED: ReadonlyArray<Said> = ["terrain"];
const ONCE_UNNAMED: ReadonlyArray<Said> = ["too large", "no headers"];

/** What the addon says once a bridge that stopped had the commander seat; the end of a grant gives it back before. */
const seatBack = (side: Side): string =>
  `[Stavka] HQ: ${side} seat returned to the game's AI commander (bridge stopped); its own seize tasks resume. Existing tasks are kept.`;

type Act =
  /** A mission starts in the running process, with one seat or with both, of which one may not start. */
  | {
      readonly op: "mission";
      readonly both: boolean;
      readonly lacks: Side | null;
      /** The addon is from before each stop named its side. */
      readonly older: boolean;
    }
  /** The bridge says something; of a server with both seats on, the one of this side. */
  | { readonly op: "says"; readonly side: Side; readonly said: Said }
  /** A player's name or chat gets into a line of the game's own. */
  | { readonly op: "player"; readonly side: Side; readonly said: Said }
  /** The agent is updated from 0.5.0: it finds the data directory as that one left it. */
  | { readonly op: "update" };

interface Bridge {
  readonly state: "connecting" | "connected" | "stopped";
  readonly mission_epoch: number | null;
  readonly stopped_http_status: number | null;
}
interface Told {
  readonly bridge: unknown;
  readonly bridge_connected: unknown;
  readonly bridges: ReadonlyArray<unknown>;
  /** The findings of `doctor` about bridges. */
  readonly doctor: ReadonlyArray<{
    readonly name: string;
    readonly status: string;
    readonly said: string | null;
  }>;
}

const factsOf = (bridge: unknown): unknown => {
  if (bridge === null || bridge === undefined) return null;
  const { state, mission_epoch, stopped_http_status } = bridge as Bridge;
  return { state, mission_epoch, stopped_http_status };
};

/** `bridge` in the record of agent 0.5.0, but for the time of the last line. */
type Left050 = Bridge & { readonly stopped_reason: string | null };

const agent = host<Agent, ReadonlyArray<string> | Left050, null, Told>({
  async open(ctx) {
    const opened = await Agent.start(ctx.seed);
    opened.podman.game = "no-addon";
    await opened.request("POST", "/v1/server/start");
    return opened;
  },
  async act(trial, lines) {
    const server = trial.podman.container(SERVER);
    if ("state" in lines) {
      await trial.kill();
      const last = server?.log.at(-1)?.atMs ?? null;
      // The whole record as agent 0.5.0 wrote it: `BridgeScan` of
      // `host/agent/src/bridge.ts` at 426a286c, saved after each read of the log.
      const record = {
        started_at_ms: server?.startedAtMs,
        scanned_to_ms: last,
        bridge: {
          state: lines.state,
          mission_epoch: lines.mission_epoch,
          stopped_http_status: lines.stopped_http_status,
          stopped_reason: lines.stopped_reason,
          last_line_at_ms: last,
        },
      };
      writeFileSync(join(trial.data, "agent", "bridge.json"), JSON.stringify(record));
      await trial.restart();
      return null;
    }
    for (const text of lines) server?.log.push({ atMs: Date.now(), text });
    return null;
  },
  async observe(trial) {
    const reply: Reply = await trial.request("GET", "/v1/server");
    const { bridge, bridge_connected, bridges } = reply.body as Partial<Told>;
    const { findings } = (await trial.request("GET", "/v1/doctor")).body as {
      findings: ReadonlyArray<{ name: string; status: string; message: string }>;
    };
    return {
      doctor: findings
        .filter(({ name }) => name.startsWith("bridge"))
        .map(({ name, status, message }) => ({
          name,
          status,
          said: /connected|connecting|stopped/.exec(message)?.[0] ?? null,
        })),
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
  older: boolean;
  /** By side; of a mission with one seat, the first is the only one. */
  bridges: Record<Side, Bridge>;
  /** Those that stopped, which say nothing until the next mission. */
  silent: ReadonlyArray<Side>;
  /** With both seats on, one of them stopped without a name. */
  unnamed: boolean;
}

const stops = (said: Said): boolean =>
  ["refused", "keys end", "grant ends", "too large", "no headers"].includes(said);
/** What the addon says while it goes on asking: no state of a bridge. */
const WAITS: ReadonlyArray<Said> = ["retries", "no answer", "keys wait"];
const STATUS: Partial<Record<Said, number>> = { refused: 403, "keys end": 401 };

const after = (bridge: Bridge, said: Said): Bridge =>
  WAITS.includes(said)
    ? bridge
    : {
        ...bridge,
        state: stops(said) ? "stopped" : "connected",
        stopped_http_status: STATUS[said] ?? null,
      };

/**
 * The wrong states 0.5.0 left: of two bridges it understood only the line that
 * names no side, and of one that stopped it lost the HTTP status to the line
 * about the seat. `null`: it read this mission right.
 */
const left050 = ({ both, epoch, bridges }: Mission): Left050 | null => {
  const none = { mission_epoch: null, stopped_http_status: null, stopped_reason: null };
  if (both) return { ...none, state: "connected" };
  if (bridges.US.stopped_http_status === null) return null;
  const stopped_reason = seatBack("US").slice("[Stavka] ".length);
  return { ...none, state: "stopped", mission_epoch: epoch, stopped_reason };
};

const WORST = ["stopped", "connecting", "connected"] as const;

export default test<Act, { mission: Mission | null }, { agent: typeof agent }>({
  id: "host-agent-bridge-sides",
  maxSteps: 10,
  hosts: { agent },
  state: () => ({ mission: null }),
  choices: (w): Choice<Act>[] => {
    const { mission } = w.state;
    const older = g.element([false, true]);
    const both = g.constant(true);
    const lacks = g.frequency<Side | null>(
      [2, g.constant<Side | null>(null)],
      [1, g.element(SIDES)],
    );
    const op = g.constant("mission" as const);
    const missions = [
      generated<Act>("mission", g.object({ op, both, lacks, older }) as never, 3),
      choice<Act>({ op: "mission", both: false, lacks: null, older: false }),
    ];
    if (mission === null) return missions;
    const up = (mission.both ? SIDES : SIDES.slice(0, 1)).filter(
      (side) => !mission.silent.includes(side),
    );
    return [
      ...missions,
      ...(left050(mission) === null ? [] : [choice<Act>({ op: "update" }, 2)]),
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
    if (action.op === "update") {
      const left = mission === null ? null : left050(mission);
      if (left !== null) w.hosts.agent.send(left);
      return;
    }
    const line = (side: Side, text: string, both = mission?.both === true) =>
      `[Stavka] ${both ? `${side}: ` : ""}${text}`;
    const script = (text: string) => `SCRIPT       : ${text}`;
    if (action.op === "mission") {
      const { both, lacks, older } = action;
      const epoch = (mission?.epoch ?? 0) + 1;
      const begun: Bridge = {
        state: "connecting",
        mission_epoch: epoch,
        stopped_http_status: null,
      };
      const none: Bridge = { state: "stopped", mission_epoch: null, stopped_http_status: null };
      const bridges = { US: begun, USSR: begun, ...(lacks === null ? {} : { [lacks]: none }) };
      const silent = lacks === null ? [] : [lacks];
      w.state.mission = { epoch, both, older, bridges, silent, unnamed: false };
      const both_seats =
        "[Stavka] HQ dual: both commander seats, US as BLUFOR and OPFOR as USSR, session s-1.";
      w.hosts.agent.send([
        ...(both ? [script(both_seats)] : []),
        ...(both ? SIDES : SIDES.slice(0, 1)).flatMap((side) =>
          side === lacks
            ? [
                script(
                  line(
                    side,
                    "HQ mode could not start; bridge disabled, the game is vanilla.",
                    !older,
                  ),
                ),
                script(
                  `[Stavka] HQ dual: the ${side} bridge did not start; that seat stays the game's.`,
                ),
              ]
            : [
                script(line(side, "Authority bridge enabled; protocol 1.", both)),
                script(line(side, `Mission epoch ${epoch}.`, both)),
              ],
        ),
      ]);
      return;
    }
    if (mission === null) return;
    const { side, said } = action;
    const unnamed =
      mission.both && (UNNAMED.includes(said) || (mission.older && ONCE_UNNAMED.includes(said)));
    const text = line(side, SAID[said], mission.both && !unnamed);
    if (action.op === "player") {
      w.hosts.agent.send([script(`Player '${text}' joined`)]);
      return;
    }
    if (!unnamed) mission.bridges[side] = after(mission.bridges[side], said);
    if (stops(said)) {
      mission.silent = [...mission.silent, side];
      mission.unnamed ||= unnamed;
    }
    w.hosts.agent.send([
      script(text),
      ...(stops(said) && said !== "grant ends" ? [script(seatBack(side))] : []),
    ]);
  },
  check(w) {
    const { mission } = w.state;
    if (mission === null) return;
    const { bridge, bridge_connected, bridges, doctor } = w.snapshots.agent;
    const finding = (name: string, said: Bridge["state"]) => ({
      name,
      status: said === "stopped" ? "warning" : "ok",
      said,
    });
    expect(doctor, "doctor-tells-each").toEqual(
      mission.both
        ? [
            ...SIDES.map((side) => finding(`bridge-${side}`, mission.bridges[side].state)),
            ...(mission.unnamed ? [finding("bridge-unnamed", "stopped")] : []),
          ]
        : [finding("bridge", mission.bridges.US.state)],
    );
    if (!mission.both) {
      expect({ bridge, bridges }, "one-seat-as-told").toEqual({
        bridge: mission.bridges.US,
        bridges: [],
      });
      return;
    }
    const stopped = { state: "stopped", mission_epoch: null, stopped_http_status: null };
    expect(bridges, "each-side-told").toEqual([
      ...SIDES.map((side) => ({ side, ...mission.bridges[side] })),
      ...(mission.unnamed ? [{ side: null, ...stopped }] : []),
    ]);
    const worst = mission.unnamed
      ? "stopped"
      : WORST.find((state) => SIDES.some((side) => mission.bridges[side].state === state));
    expect(
      { state: (bridge as Bridge | null)?.state, connected: bridge_connected },
      "whole-as-its-worst-side",
    ).toEqual({ state: worst, connected: worst === "connected" });
  },
});
