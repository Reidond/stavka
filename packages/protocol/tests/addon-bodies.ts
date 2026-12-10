// Bodies written exactly as the Enforce Script concatenates them: compact, in
// the addon's key order, numbers with three decimals (`StavkaWire.Number`).
// Each constant names the function that emits it.

/** `StavkaConfig.IdentityJson`. */
export const identity = `"protocol_version":1,"session_id":"live-01","faction":"OPFOR","mission_epoch":3`;

/** `StavkaConfig.ConnectJson`. */
export const connect = `{${identity},"mission_id":"conflict-arland","map_name":"Arland","doctrine":"balanced"}`;

/** `StavkaRuntime.Stop`. */
export const disconnect = `{${identity},"reason":"mission_ended"}`;

/** `StavkaSnapshot.MissionJson`. */
export const mission = `{"id":"conflict-arland","epoch":3,"name":"conflict-arland","map":"Arland","time_elapsed_seconds":65.250,"player_count":{"friendly":0,"enemy":2}}`;

/** `StavkaGroupState.ToJson`. */
export const group = `{"id":"g-cmd-1","faction":"OPFOR","template":"infantry_squad","position":[2075.461,42.078,2046.266],"strength":{"current":6,"max":6},"behavior":"native","status":"moving"}`;

/** `StavkaObjectiveState.ToJson`. */
export const objective = `{"id":"base-1","name":"Lighthouse","position":[1200.000,15.500,980.000],"status":"contested","capture_progress":0.000}`;

/** `StavkaKnownEnemy.ToJson`. */
export const contact = `{"id":"c-7","reported_by":"g-cmd-1","type":"unknown","estimated_count":1,"last_known_position":[2107.461,43.469,2043.266],"confidence":"confirmed","age_seconds":2.500}`;

/** `StavkaGroups.Event`. */
export const events = [
  `{"id":"live-01:3:1","type":"group_spawned","timestamp":1788645130,"significance":"notable","group_id":"g-cmd-1","position":[2059.000,41.112,2047.000]}`,
  `{"id":"live-01:3:2","type":"enemy_detected","timestamp":1788645142,"significance":"urgent","group_id":"g-cmd-1","position":[2107.461,43.469,2043.266]}`,
  `{"id":"live-01:3:3","type":"casualty","timestamp":1788645150,"significance":"urgent","group_id":"g-cmd-1","position":[2075.461,42.078,2046.266]}`,
  `{"id":"live-01:3:4","type":"group_control_lost","timestamp":1788645151,"significance":"notable","group_id":"g-cmd-1","position":[2075.461,42.078,2046.266]}`,
  `{"id":"live-01:3:5","type":"group_destroyed","timestamp":1788645152,"significance":"urgent","group_id":"g-cmd-1","position":[2075.461,42.078,2046.266]}`,
  `{"id":"live-01:3:6","type":"group_despawned","timestamp":1788645153,"significance":"notable","group_id":"g-cmd-2","position":[2075.461,42.078,2046.266]}`,
];

/** `StavkaCommandReceipt.ToJson`; `reason` is omitted when empty. */
export const receipts = [
  `{"command_id":"cmd-1","status":"accepted","reason":"g-cmd-1"}`,
  `{"command_id":"cmd-2","status":"completed"}`,
  `{"command_id":"cmd-3","status":"failed","reason":"invalid_position"}`,
];

export const resources = `{"manpower":42,"vehicle_pool":0,"reinforcement_cooldown_seconds":0,"max_active_units":12}`;

const tickHead = (
  tick: number,
  eventList: ReadonlyArray<string>,
  receiptList: ReadonlyArray<string>,
) =>
  `{${identity},"tick_id":${tick},"timestamp":1788645160,"full_snapshot_interval":12,"sergeant_reports":[],"events":[${eventList.join(",")}],"command_results":[${receiptList.join(",")}]`;

/** `StavkaSnapshot.Build`, full branch. */
export const fullTick = (
  tick = 0,
  eventList: ReadonlyArray<string> = events,
  receiptList: ReadonlyArray<string> = receipts,
) =>
  `${tickHead(tick, eventList, receiptList)},"type":"full","snapshot":{"mission":${mission},"objectives":[${objective}],"friendly_groups":[${group}],"known_enemies":[${contact}],"resources":${resources}}}`;

/** `StavkaSnapshot.Build`, delta branch. */
export const deltaTick = (tick = 5, since = 4) =>
  `${tickHead(tick, [], [])},"type":"delta","since_tick":${since},"changes":{"mission":${mission},"groups_upserted":[],"groups_moved":[{"id":"g-cmd-1","position":[2080.000,42.000,2046.000]}],"groups_destroyed":["g-cmd-2"],"objectives_upserted":[${objective}],"objectives_removed":["plan-1"],"known_enemies_upserted":[${contact}],"known_enemies_expired":["c-3"],"resources":${resources}}}`;
