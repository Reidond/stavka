import { createHash } from "node:crypto";

import { Data, Effect, FileSystem, Path, Schema } from "effect";

// `@stavka/tasks` does not list `@stavka/protocol` as a dependency, and adding
// one changes the lockfile; the protocol package is source-only and needs
// nothing but `effect`, so it is read in place.
import {
  decodeConnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  type GroupState,
  type KnownEnemy,
  type ObjectiveState,
  type TickRequest,
} from "../../../packages/protocol/src/index";

/**
 * A capture directory under `host/captures`: the request bodies the shipped
 * addon posted on a real game server, with `index.json` describing how the
 * engine sent each one.
 */

export class CaptureInvalid extends Data.TaggedError("CaptureInvalid")<{
  readonly message: string;
}> {}

const IndexEntry = Schema.Struct({
  sequence: Schema.Number,
  file: Schema.String,
  method: Schema.Literal("POST"),
  path: Schema.Literals(["/api/connect", "/api/map", "/api/tick"]),
  content_type: Schema.String,
  transfer_encoding: Schema.NullOr(Schema.String),
  expect: Schema.optionalKey(Schema.NullOr(Schema.String)),
  accept: Schema.optionalKey(Schema.NullOr(Schema.String)),
  user_agent: Schema.optionalKey(Schema.NullOr(Schema.String)),
  body_bytes: Schema.Number,
  sha256: Schema.String,
  elapsed_ms: Schema.Number,
});
export type IndexEntry = typeof IndexEntry.Type;

const decodeIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(IndexEntry)));

/** One captured body, as text, with what the index says about its request. */
export interface CapturedBody {
  readonly entry: IndexEntry;
  readonly text: string;
}

export interface CapturedTick extends CapturedBody {
  readonly tick: TickRequest;
}

/** One faction's session in a capture: what one addon instance posted, in order. */
export interface CapturedSession {
  readonly directory: string;
  readonly sessionId: string;
  readonly faction: string;
  readonly missionEpoch: number;
  readonly connect: CapturedBody;
  /** Absent when the server ran with `upload_terrain: false`. */
  readonly map: CapturedBody | undefined;
  readonly ticks: ReadonlyArray<CapturedTick>;
}

const invalid = (message: string) => new CaptureInvalid({ message });

const issueOf = (error: { readonly _tag: string; readonly issue?: unknown }): string =>
  error.issue === undefined ? error._tag : `${error._tag}: ${String(error.issue)}`;

interface Identity {
  readonly session_id: string;
  readonly faction: string;
  readonly mission_epoch: number;
}

/**
 * Read a capture directory, check every body against the index digest and the
 * protocol's own request codecs, and return the session of one faction. With
 * no filter the capture must hold exactly one faction.
 */
export const loadCapture = (directory: string, faction: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const read = (file: string) =>
      fs
        .readFile(path.join(directory, file))
        .pipe(Effect.mapError(() => invalid(`${file} cannot be read in ${directory}`)));

    const index = yield* read("index.json").pipe(
      Effect.flatMap((bytes) =>
        decodeIndex(new TextDecoder().decode(bytes)).pipe(
          Effect.mapError(() => invalid("index.json is not a capture index")),
        ),
      ),
    );

    const bodies: Array<{
      readonly body: CapturedBody;
      readonly identity: Identity;
      readonly tick: TickRequest | undefined;
    }> = [];
    for (const entry of [...index].sort((left, right) => left.sequence - right.sequence)) {
      const bytes = yield* read(entry.file);
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (digest !== entry.sha256 || bytes.byteLength !== entry.body_bytes) {
        return yield* invalid(`${entry.file} is not the body the capture index describes`);
      }
      const reject = (error: { readonly _tag: string; readonly issue?: unknown }) =>
        invalid(`${entry.file} is not a protocol v1 body (${issueOf(error)})`);
      const text = new TextDecoder().decode(bytes);
      const body = { entry, text };
      if (entry.path === "/api/tick") {
        const tick = yield* decodeTickRequest(bytes).pipe(Effect.mapError(reject));
        bodies.push({ body, identity: tick, tick });
      } else if (entry.path === "/api/connect") {
        const identity = yield* decodeConnectRequest(bytes).pipe(Effect.mapError(reject));
        bodies.push({ body, identity, tick: undefined });
      } else {
        const identity = yield* decodeMapRequest(bytes).pipe(Effect.mapError(reject));
        bodies.push({ body, identity, tick: undefined });
      }
    }

    const factions = [...new Set(bodies.map((item) => item.identity.faction))];
    const chosen = faction ?? (factions.length === 1 ? factions[0] : undefined);
    if (chosen === undefined) {
      return yield* invalid(
        `the capture holds ${factions.length} factions (${factions.join(", ")}); choose one with --faction`,
      );
    }
    const own = bodies.filter((item) => item.identity.faction === chosen);
    const first = own[0];
    if (first === undefined) {
      return yield* invalid(
        `the capture holds no body of faction ${chosen}; it has ${factions.join(", ") || "none"}`,
      );
    }
    if (first.body.entry.path !== "/api/connect") {
      return yield* invalid(`${first.body.entry.file}: a session starts with /api/connect`);
    }
    const { session_id: sessionId, mission_epoch: missionEpoch } = first.identity;
    let map: CapturedBody | undefined;
    const ticks: Array<CapturedTick> = [];
    for (const item of own.slice(1)) {
      const { entry } = item.body;
      if (item.identity.session_id !== sessionId || item.identity.mission_epoch !== missionEpoch) {
        return yield* invalid(`${entry.file} belongs to another session or epoch`);
      }
      if (entry.path === "/api/connect") {
        return yield* invalid(`${entry.file}: a second connect; one capture is one session`);
      }
      if (item.tick === undefined) {
        if (map !== undefined || ticks.length > 0) {
          return yield* invalid(`${entry.file}: the map is posted once, before the first tick`);
        }
        map = item.body;
        continue;
      }
      // The addon numbers ticks from 0 and advances only on an acknowledged
      // reply, and a delta always names the tick acknowledged before it.
      if (item.tick.tick_id !== ticks.length) {
        return yield* invalid(`${entry.file}: expected tick ${ticks.length}`);
      }
      if (item.tick.type === "delta" && item.tick.since_tick !== item.tick.tick_id - 1) {
        return yield* invalid(`${entry.file}: the delta does not follow the tick before it`);
      }
      ticks.push({ ...item.body, tick: item.tick });
    }
    if (ticks.length === 0) return yield* invalid("the capture holds no tick");
    if (ticks[0]?.tick.type !== "full") {
      return yield* invalid("the first tick of a session is a full snapshot");
    }
    return {
      directory,
      sessionId,
      faction: chosen,
      missionEpoch,
      connect: first.body,
      map,
      ticks,
    } satisfies CapturedSession;
  });

/** `"session_id":"…"` exactly as `StavkaConfig.IdentityJson` writes it. */
const sessionField = (sessionId: string) => `"session_id":${JSON.stringify(sessionId)}`;

/** The start of an event id: `StavkaGroups.Event` writes `<session>:<epoch>:<n>`. */
const eventIdStart = (sessionId: string, epoch: number) =>
  `"id":${JSON.stringify(`${sessionId}:${epoch}:`).slice(0, -1)}`;

/**
 * The captured body under another session id. Only the envelope's
 * `session_id` and the session prefix of event ids change; every other byte,
 * the engine's number formatting included, stays as captured.
 */
export const withSession = (
  text: string,
  from: { readonly sessionId: string; readonly missionEpoch: number },
  sessionId: string,
): string =>
  text
    .replace(sessionField(from.sessionId), sessionField(sessionId))
    .replaceAll(
      eventIdStart(from.sessionId, from.missionEpoch),
      eventIdStart(sessionId, from.missionEpoch),
    );

/** `"full_snapshot_interval":N`, which the addon reports from its configuration. */
export const withFullInterval = (text: string, from: number, to: number): string =>
  from === to
    ? text
    : text.replace(`"full_snapshot_interval":${from}`, `"full_snapshot_interval":${to}`);

/** The engine's state as the bodies sent so far describe it. */
export interface World {
  readonly groups: ReadonlyMap<string, GroupState>;
  readonly objectives: ReadonlyMap<string, ObjectiveState>;
  readonly contacts: ReadonlyMap<string, KnownEnemy>;
}

export const emptyWorld: World = { groups: new Map(), objectives: new Map(), contacts: new Map() };

const keyed = <A extends { readonly id: string }>(items: ReadonlyArray<A>) =>
  new Map(items.map((item) => [item.id, item]));

/** Apply one tick body to the state before it. */
export const foldTick = (world: World, tick: TickRequest): World => {
  if (tick.type === "full") {
    return {
      groups: keyed(tick.snapshot.friendly_groups),
      objectives: keyed(tick.snapshot.objectives),
      contacts: keyed(tick.snapshot.known_enemies),
    };
  }
  const { changes } = tick;
  const groups = new Map(world.groups);
  for (const move of changes.groups_moved) {
    const group = groups.get(move.id);
    if (group !== undefined) groups.set(move.id, { ...group, position: move.position });
  }
  for (const group of changes.groups_upserted) groups.set(group.id, group);
  for (const id of changes.groups_destroyed) groups.delete(id);
  const objectives = new Map(world.objectives);
  for (const objective of changes.objectives_upserted) objectives.set(objective.id, objective);
  for (const id of changes.objectives_removed) objectives.delete(id);
  const contacts = new Map(world.contacts);
  for (const contact of changes.known_enemies_upserted) contacts.set(contact.id, contact);
  for (const id of changes.known_enemies_expired) contacts.delete(id);
  return { groups, objectives, contacts };
};

/**
 * The full snapshot the addon would send in place of a captured delta when
 * the reply before it asked for one: the same tick, events and receipts, with
 * the state folded from every body up to and including this delta. Keys are in
 * the order `StavkaSnapshot.Build` writes them. Numbers go through
 * `JSON.stringify`, so `2059.000` is sent as `2059`: the same JSON value, not
 * the engine's bytes. A group that moved less than the movement threshold
 * keeps its last reported position, where the engine would report the exact one.
 */
export const fullFromDelta = (
  tick: Extract<TickRequest, { readonly type: "delta" }>,
  world: World,
  fullSnapshotInterval: number,
): string =>
  JSON.stringify({
    protocol_version: tick.protocol_version,
    session_id: tick.session_id,
    faction: tick.faction,
    mission_epoch: tick.mission_epoch,
    tick_id: tick.tick_id,
    timestamp: tick.timestamp,
    full_snapshot_interval: fullSnapshotInterval,
    sergeant_reports: [],
    events: tick.events,
    command_results: tick.command_results,
    type: "full",
    snapshot: {
      mission: tick.changes.mission,
      objectives: [...world.objectives.values()],
      friendly_groups: [...world.groups.values()],
      known_enemies: [...world.contacts.values()],
      resources: tick.changes.resources,
    },
  });
