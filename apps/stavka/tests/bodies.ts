import { readFileSync } from "node:fs";

// Bodies as the Enforce Script concatenates them (compact, the addon's key
// order), the same strings `@stavka/protocol` tests against.
const identity = `"protocol_version":1,"session_id":"live-01","faction":"OPFOR","mission_epoch":3`;

export const connect = `{${identity},"mission_id":"conflict-arland","map_name":"Arland","doctrine":"balanced"}`;

export const disconnect = `{${identity},"reason":"mission_ended"}`;

const mission = `{"id":"conflict-arland","epoch":3,"name":"conflict-arland","map":"Arland","time_elapsed_seconds":65.250,"player_count":{"friendly":0,"enemy":2}}`;
const group = `{"id":"g-cmd-1","faction":"OPFOR","template":"infantry_squad","position":[2075.461,42.078,2046.266],"strength":{"current":6,"max":6},"behavior":"native","status":"moving"}`;
const objective = `{"id":"base-1","name":"Lighthouse","position":[1200.000,15.500,980.000],"status":"contested","capture_progress":0.000}`;
const contact = `{"id":"c-7","reported_by":"g-cmd-1","type":"unknown","estimated_count":1,"last_known_position":[2107.461,43.469,2043.266],"confidence":"confirmed","age_seconds":2.500}`;
const resources = `{"manpower":42,"vehicle_pool":0,"reinforcement_cooldown_seconds":0,"max_active_units":12}`;

const tickHead = (tick: number) =>
  `{${identity},"tick_id":${tick},"timestamp":1788645160,"full_snapshot_interval":12,"sergeant_reports":[],"events":[],"command_results":[]`;

export const fullTick = (tick = 4) =>
  `${tickHead(tick)},"type":"full","snapshot":{"mission":${mission},"objectives":[${objective}],"friendly_groups":[${group}],"known_enemies":[${contact}],"resources":${resources}}}`;

export const deltaTick = (tick = 5, since = 4) =>
  `${tickHead(tick)},"type":"delta","since_tick":${since},"changes":{"mission":${mission},"groups_upserted":[],"groups_moved":[{"id":"g-cmd-1","position":[2080.000,42.000,2046.000]}],"groups_destroyed":["g-cmd-2"],"objectives_upserted":[${objective}],"objectives_removed":["plan-1"],"known_enemies_upserted":[${contact}],"known_enemies_expired":["c-3"],"resources":${resources}}}`;

/** The engine's own map upload, captured from 1.8.0.13 and kept by `@stavka/protocol`. */
export const map = (): string =>
  readFileSync(
    new URL(
      "../../../packages/protocol/tests/fixtures/arma-1.8.0.13/stavka-smoke-map.json",
      import.meta.url,
    ),
    "utf8",
  );
