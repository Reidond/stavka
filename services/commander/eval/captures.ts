import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type SessionDetail, UNMATCHED_RECEIPT_LIMIT } from "@stavka/commander-api";
import { canonicalJson } from "@stavka/inference-api";
import {
  Acknowledgement,
  type Command,
  type ConnectRequest,
  ConnectResponse,
  decodeConnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  encodeGameReply,
  type GroupState,
  type MapRequest,
  MAX_COMMANDS_PER_REPLY,
  type ObjectiveState,
  type Resources,
  TickResponse,
  type TickRequest,
  type Vector3,
} from "@stavka/protocol";
import { Context, Effect, Result, Schema } from "effect";

import { makeWebHandler } from "../src/api/handlers";
import { Sessions } from "../src/api/sessions";
import { type CommanderSettings, defaultSettings } from "../src/config";
import { layerReplay, newReplayJournal } from "../src/inference/inference";
import { makeLocalSessions } from "./support/local-sessions";

/**
 * The request bodies the shipped addon posted on a real game server, replayed
 * against the Commander's real HTTP handlers in `rule` mode. The bodies are
 * read in place from `host/captures`, decoded with the protocol's own codecs
 * as the app's game ingress does, and posted in the order and at the times the
 * capture index gives. Nothing is added to or removed from a body.
 *
 * The captures were answered by the scripted endpoint in
 * `host/reforger/capture.py`, never by this Commander. So the receipts in them
 * name commands this Commander did not send, and no command this Commander
 * sends is ever answered by a receipt.
 */
export const capturesRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../host/captures",
);

const IndexEntry = Schema.Struct({
  sequence: Schema.Number,
  file: Schema.String,
  method: Schema.Literal("POST"),
  path: Schema.Literals(["/api/connect", "/api/map", "/api/tick"]),
  body_bytes: Schema.Number,
  sha256: Schema.String,
  elapsed_ms: Schema.Number,
});
type IndexEntry = typeof IndexEntry.Type;

const decodeIndex = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(IndexEntry)));

export interface CapturedBody {
  readonly entry: IndexEntry;
  readonly bytes: Uint8Array;
}

/** Reads a capture directory and checks every body against the index digest. */
export const loadCapture = (directory: string): ReadonlyArray<CapturedBody> =>
  decodeIndex(readFileSync(resolve(directory, "index.json"), "utf8")).map((entry) => {
    const bytes = new Uint8Array(readFileSync(resolve(directory, entry.file)));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== entry.sha256 || bytes.byteLength !== entry.body_bytes) {
      throw new Error(`${entry.file} is not the body the capture index describes`);
    }
    return { entry, bytes };
  });

export interface CaptureRunOptions {
  readonly directory: string;
  /** Overrides of the Commander's defaults, as Worker variables would set them. */
  readonly settings?: Partial<CommanderSettings>;
  /** Post this body a second time, as the addon does when it saw no reply. */
  readonly repeat?: (entry: IndexEntry) => boolean;
  /** Start here: the Commander has never seen anything before this body. */
  readonly from?: number;
}

export interface Exchange {
  readonly file: string;
  readonly path: IndexEntry["path"];
  readonly status: number;
  readonly reply: unknown;
}

export interface SentCommand {
  readonly command: Command;
  /** Tick ids of the replies that carried it; more than one is a resend. */
  readonly ticks: ReadonlyArray<number>;
  readonly at_ms: ReadonlyArray<number>;
}

export interface CaptureRun {
  readonly exchanges: ReadonlyArray<Exchange>;
  /** Everything the addon or the capture itself would not accept. Empty when the run is good. */
  readonly violations: ReadonlyArray<string>;
  readonly sent: ReadonlyMap<string, SentCommand>;
  /** Receipts in the capture for commands this Commander never sent. */
  readonly foreignReceipts: ReadonlyArray<{
    readonly tick_id: number;
    readonly command_id: string;
    readonly status: string;
  }>;
  readonly detail: SessionDetail | null;
  readonly inferenceRequests: number;
  /** When the session's alarm fired, in milliseconds after the capture started. */
  readonly alarmsAt: ReadonlyArray<number>;
  /** What the Commander did, without wall-clock noise; compared with the fixture. */
  readonly observed: unknown;
}

const ROUTES = {
  "/api/connect": "/v1/game/connect",
  "/api/map": "/v1/game/map",
  "/api/tick": "/v1/game/tick",
} as const;

const encodeConnect = encodeGameReply(ConnectResponse);
const encodeAck = encodeGameReply(Acknowledgement);
const encodeTick = encodeGameReply(TickResponse);

const problemOf = <A, E extends { readonly _tag: string }>(
  effect: Effect.Effect<A, E>,
): { readonly value: A } | { readonly problem: string } =>
  Result.match(Effect.runSync(Effect.result(effect)), {
    onFailure: (error) => ({
      problem: `${error._tag}${"issue" in error ? `: ${String(error.issue)}` : ""}`,
    }),
    onSuccess: (value) => ({ value }),
  });

type Decoded =
  | { readonly path: "/api/connect"; readonly body: ConnectRequest }
  | { readonly path: "/api/map"; readonly body: MapRequest }
  | { readonly path: "/api/tick"; readonly body: TickRequest };

/** The app's game ingress: the raw bytes through the protocol's body codecs. */
const decodeBody = (
  path: IndexEntry["path"],
  bytes: Uint8Array,
): Decoded | { readonly problem: string } => {
  switch (path) {
    case "/api/connect": {
      const decoded = problemOf(decodeConnectRequest(bytes));
      return "problem" in decoded ? decoded : { path, body: decoded.value };
    }
    case "/api/map": {
      const decoded = problemOf(decodeMapRequest(bytes));
      return "problem" in decoded ? decoded : { path, body: decoded.value };
    }
    case "/api/tick": {
      const decoded = problemOf(decodeTickRequest(bytes));
      return "problem" in decoded ? decoded : { path, body: decoded.value };
    }
  }
};

/** The engine's own view, folded from the captured bodies independently of the Commander. */
interface Truth {
  groups: Map<string, GroupState>;
  objectives: Map<string, ObjectiveState>;
  resources: Resources | null;
}

const foldTick = (truth: Truth, tick: TickRequest): void => {
  if (tick.type === "full") {
    truth.groups = new Map(tick.snapshot.friendly_groups.map((group) => [group.id, group]));
    truth.objectives = new Map(tick.snapshot.objectives.map((item) => [item.id, item]));
    truth.resources = tick.snapshot.resources;
    return;
  }
  const { changes } = tick;
  for (const move of changes.groups_moved) {
    const group = truth.groups.get(move.id);
    if (group !== undefined) truth.groups.set(move.id, { ...group, position: move.position });
  }
  for (const group of changes.groups_upserted) truth.groups.set(group.id, group);
  for (const id of changes.groups_destroyed) truth.groups.delete(id);
  for (const objective of changes.objectives_upserted)
    truth.objectives.set(objective.id, objective);
  for (const id of changes.objectives_removed) truth.objectives.delete(id);
  truth.resources = changes.resources;
};

const byId = <A extends { readonly id: string }>(items: Iterable<A>): ReadonlyArray<A> =>
  [...items].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

/**
 * What of an objective only a command or a new world changes. Its status and
 * capture progress are the engine's own and move between two ticks while a
 * base is being taken, so a full snapshot may differ in them from the delta
 * before it.
 */
const lasting = ({ id, name, position }: ObjectiveState) => ({ id, name, position });

const sortedIds = (items: Iterable<{ readonly id: string }>): ReadonlyArray<string> =>
  byId(items).map((item) => item.id);

const targetOf = (command: Command): Vector3 | null => {
  switch (command.type) {
    case "spawn_group":
    case "defend_group":
    case "patrol_group":
      return command.params.position;
    case "move_group":
    case "attack_group":
    case "sweep_group":
      return command.params.destination;
    case "set_objective":
      return "position" in command.params ? (command.params.position ?? null) : null;
    case "despawn_group":
    case "select_hq_task":
      return null;
  }
};

const groupOf = (command: Command): string | null => {
  switch (command.type) {
    case "spawn_group":
    case "select_hq_task":
      return null;
    case "set_objective":
      return command.params.action === "assign" ? command.params.assignee_group_id : null;
    default:
      return command.params.group_id;
  }
};

/** Ground the engine serialized as traversable; a cell it left out is not ground. */
const groundOf = (map: MapRequest) => {
  const { briefing } = map;
  const open = new Set(
    briefing.terrain_grid
      .filter((cell) => cell.traversable)
      .map((cell) => `${cell.grid[0]}:${cell.grid[1]}`),
  );
  return (position: Vector3): boolean =>
    open.has(
      `${Math.floor(position[0] / briefing.grid_resolution_meters)}:${Math.floor(position[2] / briefing.grid_resolution_meters)}`,
    );
};

export const replayCapture = async (options: CaptureRunOptions): Promise<CaptureRun> => {
  const settings = { ...defaultSettings, ...options.settings };
  const bodies = loadCapture(options.directory).slice(options.from ?? 0);
  const firstTick = bodies.find((body) => body.entry.path === "/api/tick");
  if (firstTick === undefined) throw new Error("the capture holds no tick");
  // The Commander's clock is the game's: the first tick arrives at its own timestamp.
  const startMs =
    (JSON.parse(new TextDecoder().decode(firstTick.bytes)) as { readonly timestamp: number })
      .timestamp *
      1000 -
    firstTick.entry.elapsed_ms;

  const journal = newReplayJournal();
  const local = await makeLocalSessions(
    layerReplay({ version: 1, name: "engine-capture", requests: [], recordings: {} }, journal),
    { startMs, ...(options.settings === undefined ? {} : { settings: options.settings }) },
  );
  const web = makeWebHandler();
  const context = Context.make(Sessions, local.service);
  const post = (path: string, body: unknown) =>
    web.handler(
      new Request(`https://commander.internal${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      context,
    );

  const violations: Array<string> = [];
  const exchanges: Array<Exchange> = [];
  const sent = new Map<string, { command: Command; ticks: Array<number>; at_ms: Array<number> }>();
  const foreignReceipts: Array<CaptureRun["foreignReceipts"][number]> = [];
  const answered = new Map<string, string>();
  const ticks: Array<unknown> = [];
  const truth: Truth = { groups: new Map(), objectives: new Map(), resources: null };
  let address: { readonly session_id: string; readonly faction: string } | null = null;
  let onGround: ((position: Vector3) => boolean) | null = null;
  let connectReply: unknown = null;
  let acknowledged: number | null = null;
  let baseline = false;
  let alarmsSeen = 0;
  const alarmsAt: Array<number> = [];

  /** Fires the session's alarm at the time it was set for, as its Durable Object would. */
  const runAlarms = async (untilMs: number) => {
    if (address === null) return;
    const harness = await local.harness(address);
    for (let guard = 0; guard < 1000; guard += 1) {
      const due = harness.alarms.length > alarmsSeen ? harness.alarms.at(-1) : undefined;
      if (due === undefined || due > untilMs) return;
      alarmsSeen = harness.alarms.length;
      local.clock.now = Math.max(local.clock.now, due);
      alarmsAt.push(local.clock.now - startMs);
      await local.alarm(address);
    }
    violations.push("the alarm kept re-arming itself in the past");
  };

  const getDetail = async (): Promise<SessionDetail | null> => {
    if (address === null) return null;
    const response = await web.handler(
      new Request(
        `https://commander.internal/v1/sessions/${address.session_id}/factions/${address.faction}`,
      ),
      context,
    );
    return response.status === 200 ? ((await response.json()) as SessionDetail) : null;
  };

  const checkTick = async (file: string, tick: TickRequest, replyBody: unknown, atMs: number) => {
    const fail = (message: string) => violations.push(`${file}: ${message}`);
    const encoded = problemOf(encodeTick(replyBody as TickResponse));
    if ("problem" in encoded) {
      fail(`the reply is not a tick reply the addon decodes (${encoded.problem})`);
      return;
    }
    const reply = replyBody as TickResponse;

    // What the engine believed before this body, against what a full snapshot now states.
    if (tick.type === "full" && baseline) {
      const snapshot = tick.snapshot;
      if (
        canonicalJson(sortedIds(truth.groups.values())) !==
          canonicalJson(sortedIds(snapshot.friendly_groups)) ||
        canonicalJson(byId([...truth.objectives.values()].map(lasting))) !==
          canonicalJson(byId(snapshot.objectives.map(lasting))) ||
        canonicalJson(truth.resources) !== canonicalJson(snapshot.resources)
      ) {
        fail("the deltas before this full snapshot do not fold into it");
      }
    }
    foldTick(truth, tick);

    const expectFull = tick.type === "delta" && !(baseline && tick.since_tick === acknowledged);
    baseline = tick.type === "full" ? true : !expectFull && baseline;
    acknowledged = tick.tick_id;

    if (reply.tick_id !== tick.tick_id) fail(`the reply echoes tick ${reply.tick_id}`);
    if (reply.request_full_snapshot !== expectFull) {
      fail(`request_full_snapshot is ${reply.request_full_snapshot}, expected ${expectFull}`);
    }
    if (reply.tick_rate_hint < 100 || reply.tick_rate_hint > 60_000) {
      fail(`tick_rate_hint ${reply.tick_rate_hint} is outside what the addon keeps`);
    }
    if (reply.commander_status.mode !== "rule") fail(`mode is ${reply.commander_status.mode}`);
    if (reply.commander_status.decision_pending) fail("a decision is pending in rule mode");
    if (!reply.commander_status.connected) fail("the reply says the session is not connected");
    if (baseline && reply.commander_status.active_groups !== truth.groups.size) {
      fail(
        `active_groups is ${reply.commander_status.active_groups}; the engine has ${truth.groups.size}`,
      );
    }
    if (reply.commands.length > MAX_COMMANDS_PER_REPLY) fail("more than 64 commands");
    if (expectFull && reply.commands.length > 0) fail("commands sent without a baseline");

    for (const command of reply.commands) {
      const earlier = sent.get(command.command_id);
      if (earlier === undefined) {
        if (!/^c\d+-\d+$/.test(command.command_id)) fail(`odd command id ${command.command_id}`);
        if (answered.has(command.command_id)) fail(`${command.command_id} collides with a receipt`);
        sent.set(command.command_id, { command, ticks: [tick.tick_id], at_ms: [atMs] });
      } else {
        if (canonicalJson(earlier.command) !== canonicalJson(command)) {
          fail(`${command.command_id} was reused for a different command`);
        }
        const last = earlier.at_ms.at(-1) ?? atMs;
        if (atMs - last < settings.commandResendMs) fail(`${command.command_id} resent too soon`);
        if (earlier.ticks.length >= settings.commandMaxAttempts) {
          fail(`${command.command_id} sent more than ${settings.commandMaxAttempts} times`);
        }
        earlier.ticks.push(tick.tick_id);
        earlier.at_ms.push(atMs);
      }
      const groupId = groupOf(command);
      if (groupId !== null) {
        const group = truth.groups.get(groupId);
        if (group === undefined) fail(`${command.command_id} orders unknown group ${groupId}`);
        else if (group.status === "initializing") {
          fail(`${command.command_id} orders ${groupId} while it is initializing`);
        }
      }
      const target = targetOf(command);
      if (target !== null && onGround !== null && !onGround(target)) {
        fail(`${command.command_id} targets ground the engine did not report as traversable`);
      }
    }

    for (const receipt of tick.command_results) {
      if (sent.has(receipt.command_id)) answered.set(receipt.command_id, receipt.status);
      else {
        foreignReceipts.push({
          tick_id: tick.tick_id,
          command_id: receipt.command_id,
          status: receipt.status,
        });
      }
    }

    // The Commander's world is the engine's, tick by tick.
    const detail = await getDetail();
    if (detail === null) fail("the operator view of the session is missing");
    else if (baseline) {
      const same =
        canonicalJson(byId(detail.groups)) === canonicalJson(byId(truth.groups.values())) &&
        canonicalJson(byId(detail.objectives)) === canonicalJson(byId(truth.objectives.values())) &&
        canonicalJson(detail.resources) === canonicalJson(truth.resources);
      if (!same) fail("the Commander's world differs from the engine's");
    }

    ticks.push({
      tick_id: reply.tick_id,
      request_full_snapshot: reply.request_full_snapshot,
      tick_rate_hint: reply.tick_rate_hint,
      mode: reply.commander_status.mode,
      active_groups: reply.commander_status.active_groups,
      commands: reply.commands,
    });
  };

  try {
    for (const { entry, bytes } of bodies) {
      const atMs = startMs + entry.elapsed_ms;
      await runAlarms(atMs);
      local.clock.now = Math.max(local.clock.now, atMs);
      const fail = (message: string) => violations.push(`${entry.file}: ${message}`);

      const decoded = decodeBody(entry.path, bytes);
      if ("problem" in decoded) {
        fail(`the protocol codec rejects the body (${decoded.problem})`);
        continue;
      }
      const { body } = decoded;
      address ??= { session_id: body.session_id, faction: body.faction };

      const deliveries = options.repeat?.(entry) === true ? 2 : 1;
      let firstText: string | null = null;
      for (let delivery = 0; delivery < deliveries; delivery += 1) {
        const response = await post(ROUTES[entry.path], body);
        const text = await response.text();
        if (response.status !== 200) {
          fail(`HTTP ${response.status}: ${text.slice(0, 200)}`);
          firstText = text;
          continue;
        }
        if (delivery > 0) {
          if (text !== firstText) fail("the retried body got a different reply");
          continue;
        }
        firstText = text;
        const reply = JSON.parse(text) as unknown;
        exchanges.push({ file: entry.file, path: entry.path, status: response.status, reply });
        if (entry.path === "/api/connect") {
          const encoded = problemOf(encodeConnect(reply as ConnectResponse));
          if ("problem" in encoded) fail(`not a connect reply (${encoded.problem})`);
          else if (!(reply as ConnectResponse).request_full_snapshot) {
            fail("connect does not ask for a full snapshot");
          }
          connectReply = reply;
        } else if (entry.path === "/api/map") {
          const encoded = problemOf(encodeAck(reply as Acknowledgement));
          if ("problem" in encoded) fail(`not an acknowledgement (${encoded.problem})`);
          if (decoded.path === "/api/map") onGround = groundOf(decoded.body);
        } else if (decoded.path === "/api/tick") {
          await checkTick(entry.file, decoded.body, reply, atMs);
        }
      }
    }

    const detail = await getDetail();
    if (detail === null) violations.push("the session is missing from the operator view");
    else {
      for (const receipt of detail.receipts) {
        const command = sent.get(receipt.command_id);
        if (command === undefined) {
          if (receipt.status !== "pending" || receipt.sent_tick_id !== null) {
            violations.push(`receipt ${receipt.command_id} is for a command that was never sent`);
          }
          continue;
        }
        const reported = answered.get(receipt.command_id);
        // The Commander's own endings of an order the addon never answered.
        const unanswered =
          receipt.status === "pending" ||
          (receipt.status === "failed" &&
            ["receipt_timeout", "group_gone", "group_lost"].includes(receipt.reason ?? ""));
        // The Commander's own ending of an attack the addon accepted.
        const stalled =
          reported === "accepted" &&
          receipt.status === "failed" &&
          receipt.reason === "attack_stalled";
        if (reported === undefined ? !unanswered : receipt.status !== reported && !stalled) {
          violations.push(
            `${receipt.command_id} is ${receipt.status} (${receipt.reason ?? "no reason"}) but the addon reported ${reported ?? "nothing"}`,
          );
        }
      }
      for (const id of sent.keys()) {
        if (!detail.receipts.some((receipt) => receipt.command_id === id)) {
          violations.push(`${id} was sent but is missing from the operator's receipts`);
        }
      }
      // Every receipt for a command this Commander did not send is on record
      // for the operator, and nothing else is. The record is bounded, so this
      // holds for a capture with no more such receipts than the bound.
      const keyOf = (receipt: { readonly command_id: string; readonly status: string }) =>
        `${receipt.command_id} ${receipt.status}`;
      const foreign = new Set(foreignReceipts.map(keyOf));
      const kept = new Set((detail.unmatched_receipts ?? []).map(keyOf));
      if (foreign.size <= UNMATCHED_RECEIPT_LIMIT) {
        for (const key of foreign) {
          if (!kept.has(key)) violations.push(`receipt ${key} is not in the unmatched receipts`);
        }
      }
      for (const key of kept) {
        if (!foreign.has(key)) violations.push(`unmatched receipt ${key} was never sent`);
      }
      for (const receipt of detail.unmatched_receipts ?? []) {
        if (sent.has(receipt.command_id)) {
          violations.push(`${receipt.command_id} was sent, but its receipt is kept as unmatched`);
        }
      }
    }
    if (journal.requests.length > 0 || journal.misses.length > 0) {
      violations.push(`rule mode made ${journal.requests.length} inference request(s)`);
    }

    const observed = JSON.parse(
      canonicalJson({
        connect: connectReply,
        ticks,
        alarms_at_ms: alarmsAt,
        foreign_receipts: foreignReceipts,
        final:
          detail === null
            ? null
            : {
                mode: detail.summary.mode,
                connected: detail.summary.connected,
                last_tick_id: detail.summary.last_tick_id,
                groups: detail.groups,
                objectives: detail.objectives,
                resources: detail.resources,
                decisions: detail.decisions
                  .map((decision) => ({
                    id: decision.id,
                    actor: decision.actor,
                    trigger: decision.trigger,
                    status: decision.status,
                    intent: decision.intent,
                    orders: decision.orders,
                  }))
                  .reverse(),
                receipts: detail.receipts
                  .map((receipt) => ({
                    command_id: receipt.command_id,
                    type: receipt.type,
                    status: receipt.status,
                    reason: receipt.reason,
                    decision_id: receipt.decision_id,
                    sent_tick_id: receipt.sent_tick_id,
                  }))
                  .sort((left, right) =>
                    left.command_id.localeCompare(right.command_id, "en", { numeric: true }),
                  ),
                // Oldest first, without the Commander's clock.
                unmatched_receipts: (detail.unmatched_receipts ?? [])
                  .map((receipt) => ({
                    command_id: receipt.command_id,
                    status: receipt.status,
                    reason: receipt.reason,
                    mission_epoch: receipt.mission_epoch,
                    tick_id: receipt.tick_id,
                  }))
                  .reverse(),
              },
      }),
    ) as unknown;

    return {
      exchanges,
      violations,
      sent,
      foreignReceipts,
      detail,
      inferenceRequests: journal.requests.length,
      alarmsAt,
      observed,
    };
  } finally {
    await local.dispose();
    await web.dispose();
  }
};

// --- recorded expectations ---------------------------------------------------

/**
 * One replay of one capture directory under given settings, with what the
 * Commander did. The bodies stay in `host/captures`; only the Commander's side
 * is recorded here.
 */
export const CaptureCase = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  /** A directory under `host/captures`. */
  capture: Schema.String,
  /** Settings that differ from the defaults, in milliseconds. */
  settings: Schema.Record(Schema.String, Schema.Number),
  expect: Schema.Unknown,
});
export type CaptureCase = typeof CaptureCase.Type;

export const CaptureCases = Schema.Struct({
  version: Schema.Literal(1),
  source: Schema.Literal("engine-capture"),
  cases: Schema.Array(CaptureCase),
});
export type CaptureCases = typeof CaptureCases.Type;

export const captureFixtures = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "./fixtures/captures/cases.json",
);

/** The replays that are recorded. `eval:fixtures` writes what they did. */
export const captureScenarios: ReadonlyArray<Omit<CaptureCase, "expect">> = [
  {
    name: "arma-1.9.0.47-defaults",
    description:
      "The 43 bodies under the release defaults. The session lasts 46 s and the rule commander decides every 45 s, so it has nothing to order: no objective exists before tick 17 and the one group is despawned at tick 37.",
    capture: "arma-1.9.0.47",
    settings: {},
  },
  {
    name: "arma-1.9.0.47-rules-every-5s",
    description:
      "The same bodies with RULE_INTERVAL_SECONDS=5, so the rule commander acts inside the captured window: it sends the captured group against the captured objective. The capture cannot answer that order, so it is resent once; when tick 37 reports the group despawned the order is closed (`group_gone`).",
    capture: "arma-1.9.0.47",
    settings: { ruleIntervalMs: 5_000 },
  },
  {
    name: "arma-1.9.0.47-conflict-defaults",
    description:
      "The 43 bodies of the same script on the Conflict world, under the release defaults. The first tick already carries the campaign's eight bases, one of them held, so the first rule cycle has a base to reinforce at and bases to attack.",
    capture: "arma-1.9.0.47-conflict",
    settings: {},
  },
  {
    name: "arma-1.9.0.47-conflict-rules-every-5s",
    description:
      "The Conflict bodies with RULE_INTERVAL_SECONDS=5. The rule commander keeps the captured group, the only squad, at the headquarters until a second one can go with it, and leaves it on that order when a nearer objective appears; the capture cannot answer, and when tick 37 reports the group gone the order is closed (`group_gone`) and never sent again. One reinforcement is on order at a time.",
    capture: "arma-1.9.0.47-conflict",
    settings: { ruleIntervalMs: 5_000 },
  },
  {
    name: "arma-1.9.0.47-seize-defaults",
    description:
      "The 31 bodies of the seize script on the Conflict world, under the release defaults: two squads the scripted endpoint spawned take Moss Hill, which goes from `enemy` through `contested` with rising capture progress to `friendly` at tick 24. The session lasts about a minute, so the rule commander decides twice: a reinforcement at the headquarters, then one captured squad to hold Moss Hill and the other, which would attack alone, to gather at the headquarters.",
    capture: "arma-1.9.0.47-seize",
    settings: {},
  },
  {
    name: "arma-1.9.0.47-seize-rules-every-5s",
    description:
      "The seize bodies with RULE_INTERVAL_SECONDS=5, so the rule commander decides while the base is being taken and after it is held. While Moss Hill is contested it orders one captured squad to hold it and gathers the other, which would attack alone, at the headquarters; in the cycle after the base is reported `friendly` it reinforces again and gathers that squad at Moss Hill, for the next base. The capture cannot answer its orders, so each is resent and then closed (`receipt_timeout`).",
    capture: "arma-1.9.0.47-seize",
    settings: { ruleIntervalMs: 5_000 },
  },
  {
    name: "arma-1.9.0.47-capturable-defaults",
    description:
      "The 36 bodies of the seize script recorded once the endpoint asked for `capturable`: from tick 1 every base the faction does not hold says whether it can be taken now, and only Airport Base can. Under the release defaults the rule commander orders a reinforcement at the headquarters. At its next decision both captured squads are taking Airport Base, the only target it has, half of the capture is done, and it orders nobody away.",
    capture: "arma-1.9.0.47-capturable",
    settings: {},
  },
  {
    name: "arma-1.9.0.47-capturable-rules-every-5s",
    description:
      "The same bodies with RULE_INTERVAL_SECONDS=5. The rule commander keeps both captured squads at the headquarters, one to hold it and one to gather for an assault on Airport Base; once Airport Base is reported `friendly` the six bases left all say `capturable: false`, so it attacks none of them and holds the two bases it has. The capture cannot answer its orders, so each is resent and then closed (`receipt_timeout`).",
    capture: "arma-1.9.0.47-capturable",
    settings: { ruleIntervalMs: 5_000 },
  },
  {
    name: "arma-1.9.0.47-combat-defaults",
    description:
      "The 183 bodies of the combat script on the Conflict world with the opposition on: three squads the scripted endpoint spawned attack Airport Base, which the engine's FIA patrols defend, for six and a half minutes. The bodies carry up to 15 contacts at once, 18 casualties, one squad destroyed at tick 34 and its replacement; the base stays `contested`. Under the release defaults the rule commander decides every 45 s. Before any contact it sends two squads against Airport Base and keeps one at the headquarters; once the bodies carry the defenders it sends no squad against the base again: it withdraws squads at half strength or less to the headquarters, gathers the others there for an assault at twice the defenders' number, and reinforces at the headquarters. Its order for the squad that is destroyed is closed (`group_gone`); the capture cannot answer the others, so each is resent and then closed (`receipt_timeout`).",
    capture: "arma-1.9.0.47-combat",
    settings: {},
  },
  {
    name: "arma-1.9.0.47-combat-rules-every-5s",
    description:
      "The combat bodies with RULE_INTERVAL_SECONDS=5. The rule commander re-plans whenever an order has timed out, sixteen decisions in all. Two squads go against Airport Base before any contact, and while their attack runs the headquarters' squad joins it, because a weak one that came back holds its post; after that every order follows from the contacts and casualties the bodies carry: weak squads withdraw to the headquarters, but not while a capture runs at the base they stand in, the others gather there for a stronger assault, and a squad is raised there while manpower allows. No squad reported at one soldier of six is sent in.",
    capture: "arma-1.9.0.47-combat",
    settings: { ruleIntervalMs: 5_000 },
  },
];

export const runCaptureScenario = (scenario: Omit<CaptureCase, "expect">): Promise<CaptureRun> =>
  replayCapture({
    directory: resolve(capturesRoot, scenario.capture),
    settings: scenario.settings as Partial<CommanderSettings>,
  });
