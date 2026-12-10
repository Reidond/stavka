import { resolve } from "node:path";

import type { SessionDetail } from "@stavka/commander-api";
import { capturesRoot, type CommanderSettings, loadCapture } from "@stavka/commander/in-process";
import type { Script } from "@stavka/inference/service";
import {
  Acknowledgement,
  type Command,
  ConnectResponse,
  TickResponse,
  type TickResponse as TickReply,
} from "@stavka/protocol";
import { Effect, Schema } from "effect";

import { type Addon, makeAddon, type SpawnAnswer } from "./addon";
import { makeStack, type Stack } from "./stack";

/** The bodies the shipped addon posted on game 1.9.0.47: connect, map, 41 ticks. */
export const CAPTURE = resolve(capturesRoot, "arma-1.9.0.47");

const strict = { onExcessProperty: "error" } as const;
const decodeConnectReply = Schema.decodeUnknownSync(ConnectResponse, strict);
const decodeAcknowledgement = Schema.decodeUnknownSync(Acknowledgement, strict);
const decodeTickReply = Schema.decodeUnknownSync(TickResponse, strict);

interface CapturedTick {
  readonly tick_id: number;
  readonly timestamp: number;
  readonly changes?: { readonly groups_destroyed: ReadonlyArray<string> };
}

export interface TickExchange {
  readonly tick_id: number;
  /** Milliseconds after the capture started. */
  readonly at_ms: number;
  readonly reply: TickReply;
}

/** What a scripted model may use besides the request. */
export interface ModelContext {
  /** The session's clock, epoch milliseconds. */
  readonly now: () => number;
  /**
   * A model that takes its time: the effect ends only after the next tick has
   * been answered, so that tick is answered while the call is in flight.
   */
  readonly untilNextTick: Effect.Effect<void>;
}

export interface SessionScenario {
  readonly models: (context: ModelContext) => Script;
  /** Commander tuning, as its Worker variables would set it. */
  readonly commander: Partial<CommanderSettings>;
  readonly spawnAnswer: SpawnAnswer;
  /** Runs before the first body, at the capture's start time. */
  readonly before: (stack: Stack) => Promise<void>;
  /** Runs 100 ms after the reply to a tick, before the next alarm or body. */
  readonly afterTick: (tickId: number, stack: Stack) => Promise<void>;
  /** Tick ids after whose reply the operator's session detail is kept. */
  readonly inspectAfter: ReadonlyArray<number>;
}

export interface SessionRun {
  readonly stack: Stack;
  readonly addon: Addon;
  /** Epoch milliseconds of the capture's start, on the session's clock. */
  readonly startMs: number;
  readonly connect: typeof ConnectResponse.Type;
  readonly map: typeof Acknowledgement.Type;
  readonly ticks: ReadonlyArray<TickExchange>;
  /** When the session's alarm fired, in milliseconds after the capture started. */
  readonly alarms: ReadonlyArray<number>;
  /** The operator's session detail right after the reply to a tick. */
  readonly details: ReadonlyMap<number, SessionDetail>;
  /** Every command a tick reply carried, in order, with the tick that carried it. */
  readonly commands: ReadonlyArray<{ readonly tick_id: number; readonly command: Command }>;
  /** Moves the session's clock forward, firing the alarm whenever it comes due. */
  readonly advance: (milliseconds: number) => Promise<void>;
}

export const readJson = async <A>(response: Response, what: string): Promise<A> => {
  if (response.status !== 200) {
    throw new Error(`${what}: HTTP ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as A;
};

/**
 * Plays the captured bodies through the three services, in the order and at
 * the times the capture index gives. The session's clock is the game's: the
 * first tick arrives at its own `timestamp`. Between two bodies the session's
 * alarm fires whenever the Commander set it for.
 */
export const playCapture = async (scenario: SessionScenario): Promise<SessionRun> => {
  const bodies = loadCapture(CAPTURE);
  const parse = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  const firstTick = bodies.find((body) => body.entry.path === "/api/tick");
  if (firstTick === undefined) throw new Error("the capture holds no tick");
  const startMs =
    (parse(firstTick.bytes) as CapturedTick).timestamp * 1000 - firstTick.entry.elapsed_ms;
  const address = parse(bodies[0]!.bytes) as {
    readonly session_id: string;
    readonly faction: string;
  };

  // A model call held open until the next tick has been answered.
  let release: (() => void) | null = null;
  let onHeld: () => void = () => {};
  const clockRef: { current: { readonly now: number } } = { current: { now: startMs } };
  const stack = await makeStack({
    startMs,
    models: scenario.models({
      now: () => clockRef.current.now,
      untilNextTick: Effect.promise(
        () =>
          new Promise<void>((done) => {
            release = done;
            onHeld();
          }),
      ),
    }),
    commander: scenario.commander,
  });
  clockRef.current = stack.clock;
  const addon = makeAddon(scenario.spawnAnswer);

  /** Waits until background work has finished or is held open by a model. */
  let settling: Promise<void> | null = null;
  const quiesce = async () => {
    if (release !== null) return;
    const held = new Promise<"held">((resolve) => {
      onHeld = () => resolve("held");
    });
    // A wait that a held call outlasts is kept and joined after the release.
    settling ??= stack.commander.settled(address);
    const outcome = await Promise.race([settling.then(() => "settled" as const), held]);
    if (outcome === "settled") settling = null;
    onHeld = () => {};
  };

  const alarms: Array<number> = [];
  const advanceTo = async (atMs: number) => {
    for (let guard = 0; guard < 1000; guard += 1) {
      const due = await stack.commander.dueAlarm(address);
      if (due === undefined || due > atMs) break;
      stack.clock.now = Math.max(stack.clock.now, due);
      alarms.push(stack.clock.now - startMs);
      await stack.commander.fireAlarm(address);
      await quiesce();
    }
    stack.clock.now = Math.max(stack.clock.now, atMs);
  };

  await scenario.before(stack);

  let connect: typeof ConnectResponse.Type | undefined;
  let map: typeof Acknowledgement.Type | undefined;
  const ticks: Array<TickExchange> = [];
  const details = new Map<number, SessionDetail>();
  const commands: Array<SessionRun["commands"][number]> = [];
  for (const body of bodies) {
    const { path, file, elapsed_ms } = body.entry;
    await advanceTo(startMs + elapsed_ms);
    if (path === "/api/connect") {
      connect = decodeConnectReply(await readJson(await stack.game(path, body.bytes), file));
      await quiesce();
    } else if (path === "/api/map") {
      map = decodeAcknowledgement(await readJson(await stack.game(path, body.bytes), file));
    } else {
      const captured = parse(body.bytes) as CapturedTick;
      const tickId = captured.tick_id;
      const bytes = addon.report(tickId, body.bytes, captured.changes?.groups_destroyed ?? []);
      // The reply must be one the addon decodes: the closed protocol schema.
      const reply = decodeTickReply(await readJson(await stack.game(path, bytes), file));
      await quiesce();
      addon.receive(tickId, reply.commands);
      for (const command of reply.commands) commands.push({ tick_id: tickId, command });
      ticks.push({ tick_id: tickId, at_ms: elapsed_ms, reply });
      if (scenario.inspectAfter.includes(tickId)) {
        details.set(
          tickId,
          await readJson<SessionDetail>(
            await stack.operator(
              "GET",
              `/sessions/${address.session_id}/factions/${address.faction}`,
            ),
            `session detail after tick ${tickId}`,
          ),
        );
      }
      stack.clock.now += 100;
      // The tick was answered without the model; now the model answers.
      const held = release as (() => void) | null;
      if (held !== null) {
        release = null;
        held();
        await quiesce();
      }
      await scenario.afterTick(tickId, stack);
      await quiesce();
    }
  }
  if (connect === undefined || map === undefined) throw new Error("the capture has no connect");
  return {
    stack,
    addon,
    startMs,
    connect,
    map,
    ticks,
    alarms,
    details,
    commands,
    advance: async (milliseconds) => {
      await advanceTo(stack.clock.now + milliseconds);
      await quiesce();
    },
  };
};
