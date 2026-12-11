import { Effect, Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  Command,
  ConfigUpdates,
  ConnectResponse,
  decodeConnectRequest,
  decodeDisconnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  encodeTickResponse,
  ErrorEnvelope,
  EventType,
  GroupState,
  KNOWN_FAILURE_REASONS,
  MAX_BODY_BYTES,
  MAX_COMMANDS_PER_REPLY,
  MAX_RECEIPTS_PER_TICK,
  ObjectiveState,
  TickResponse,
  type TickResponse as TickReply,
} from "../src";
import * as addon from "./addon-bodies";
import nativeConnect from "./fixtures/arma-1.8.0.13/stavka-smoke-connect.json";
import nativeContacts from "./fixtures/arma-1.8.0.13/stavka-smoke-contacts.json";
import nativeDelta from "./fixtures/arma-1.8.0.13/stavka-smoke-delta.json";
import nativeFull from "./fixtures/arma-1.8.0.13/stavka-smoke-full.json";
import nativeInitial from "./fixtures/arma-1.8.0.13/stavka-smoke-initial.json";
import nativeMap from "./fixtures/arma-1.8.0.13/stavka-smoke-map.json";
import nativeRemoved from "./fixtures/arma-1.8.0.13/stavka-smoke-removed.json";

const ok = <A, E>(effect: Effect.Effect<A, E>): A => Effect.runSync(effect);
const failureTag = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>): string =>
  Effect.runSync(
    Effect.match(effect, { onFailure: (error) => error._tag, onSuccess: () => "success" }),
  );
const strict = { onExcessProperty: "error" } as const;
const accepts = (schema: Schema.Top, value: unknown): boolean =>
  Exit.isSuccess(Schema.decodeUnknownExit(schema as never, strict)(value));

const reply = (overrides: Partial<TickReply> = {}): TickReply => ({
  protocol_version: 1,
  tick_id: 4,
  tick_rate_hint: 5000,
  request_full_snapshot: false,
  config_updates: {},
  commander_status: {
    mode: "rule",
    connected: true,
    decision_pending: false,
    active_groups: 1,
    doctrine: "balanced",
  },
  commands: [],
  ...overrides,
});

describe("requests as the addon emits them", () => {
  it("decodes connect", () => {
    expect(ok(decodeConnectRequest(addon.connect))).toEqual({
      protocol_version: 1,
      session_id: "live-01",
      faction: "OPFOR",
      mission_epoch: 3,
      mission_id: "conflict-arland",
      map_name: "Arland",
      doctrine: "balanced",
    });
  });

  it("decodes the bytes the engine labels as form data", () => {
    const bytes = new TextEncoder().encode(addon.connect);
    expect(ok(decodeConnectRequest(bytes)).session_id).toBe("live-01");
  });

  it("decodes disconnect", () => {
    expect(ok(decodeDisconnectRequest(addon.disconnect)).reason).toBe("mission_ended");
  });

  it("decodes a full tick with all six events and all three receipt statuses", () => {
    const tick = ok(decodeTickRequest(addon.fullTick()));
    if (tick.type !== "full") throw new Error("expected a full tick");
    expect(tick.events.map((event) => event.type)).toEqual([
      "group_spawned",
      "enemy_detected",
      "casualty",
      "group_control_lost",
      "group_destroyed",
      "group_despawned",
    ]);
    expect(tick.command_results).toEqual([
      { command_id: "cmd-1", status: "accepted", reason: "g-cmd-1" },
      { command_id: "cmd-2", status: "completed" },
      { command_id: "cmd-3", status: "failed", reason: "invalid_position" },
    ]);
    expect(tick.snapshot.friendly_groups[0]?.position).toEqual([2075.461, 42.078, 2046.266]);
    expect(tick.snapshot.known_enemies[0]?.confidence).toBe("confirmed");
    expect(tick.snapshot.resources.max_active_units).toBe(12);
  });

  it("decodes a delta tick", () => {
    const tick = ok(decodeTickRequest(addon.deltaTick()));
    if (tick.type !== "delta") throw new Error("expected a delta tick");
    expect(tick.since_tick).toBe(4);
    expect(tick.changes.groups_moved).toEqual([{ id: "g-cmd-1", position: [2080, 42, 2046] }]);
    expect(tick.changes.groups_destroyed).toEqual(["g-cmd-2"]);
    expect(tick.changes.objectives_removed).toEqual(["plan-1"]);
    expect(tick.changes.known_enemies_expired).toEqual(["c-3"]);
  });

  it("accepts the receipt cap of 256 and rejects 257", () => {
    const many = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `{"command_id":"c-${index}","status":"completed"}`,
      );
    expect(MAX_RECEIPTS_PER_TICK).toBe(256);
    expect(ok(decodeTickRequest(addon.fullTick(0, [], many(256)))).command_results).toHaveLength(
      256,
    );
    expect(failureTag(decodeTickRequest(addon.fullTick(0, [], many(257))))).toBe("InvalidMessage");
  });
});

describe("rejections", () => {
  it("reports an empty body separately so ingress can answer EMPTY_REQUEST_BODY", () => {
    expect(failureTag(decodeTickRequest(""))).toBe("EmptyBody");
    expect(failureTag(decodeTickRequest(new Uint8Array()))).toBe("EmptyBody");
  });

  it("rejects bodies above 900,000 bytes before parsing", () => {
    expect(MAX_BODY_BYTES).toBe(900_000);
    const padded = addon.connect.replace("live-01", "x".repeat(MAX_BODY_BYTES));
    expect(failureTag(decodeConnectRequest(padded))).toBe("BodyTooLarge");
  });

  it("rejects a real form encoding, invalid JSON and invalid UTF-8", () => {
    expect(failureTag(decodeConnectRequest("protocol_version=1&session_id=live-01"))).toBe(
      "MalformedBody",
    );
    expect(failureTag(decodeConnectRequest(addon.connect.slice(0, -1)))).toBe("MalformedBody");
    expect(failureTag(decodeConnectRequest(new Uint8Array([0x7b, 0xff, 0x7d])))).toBe(
      "MalformedBody",
    );
  });

  it.each([
    [
      "another protocol version",
      addon.connect.replace(`"protocol_version":1`, `"protocol_version":2`),
    ],
    ["a missing mission_epoch", addon.connect.replace(`,"mission_epoch":3`, "")],
    ["a negative mission_epoch", addon.connect.replace(`"mission_epoch":3`, `"mission_epoch":-1`)],
    ["an unknown doctrine", addon.connect.replace("balanced", "reckless")],
    ["an unknown key", addon.connect.replace("{", `{"extra":true,`)],
    ["untrimmed text", addon.connect.replace("live-01", " live-01")],
    ["text over 128 characters", addon.connect.replace("live-01", "s".repeat(129))],
    ["a control character", addon.connect.replace("live-01", "live\\u000901")],
  ])("rejects connect with %s", (_, body) => {
    expect(failureTag(decodeConnectRequest(body))).toBe("InvalidMessage");
  });

  it.each([
    ["an unknown event type", addon.fullTick().replace("group_spawned", "group_promoted")],
    ["a routine significance", addon.fullTick().replace("notable", "routine")],
    [
      "an ignored receipt status",
      addon.fullTick().replace(`"status":"completed"`, `"status":"ignored"`),
    ],
    ["a coordinate beyond one million", addon.fullTick().replace("2075.461", "1000000.001")],
    [
      "a two-element position",
      addon.fullTick().replace("[2075.461,42.078,2046.266]", "[2075.461,42.078]"),
    ],
    [
      "an unknown group status",
      addon.fullTick().replace(`"status":"moving"`, `"status":"mounted"`),
    ],
    [
      "a non-empty sergeant_reports",
      addon.fullTick().replace(`"sergeant_reports":[]`, `"sergeant_reports":[{}]`),
    ],
    ["a duplicated receipt", addon.fullTick(0, [], [addon.receipts[1]!, addon.receipts[1]!])],
    ["a full tick without a snapshot", addon.fullTick().replace(`"snapshot"`, `"changes"`)],
    ["a delta whose since_tick is not earlier", addon.deltaTick(5, 5)],
    [
      "a delta without objectives_removed",
      addon.deltaTick().replace(`"objectives_removed":["plan-1"],`, ""),
    ],
  ])("rejects a tick with %s", (_, body) => {
    expect(failureTag(decodeTickRequest(body))).toBe("InvalidMessage");
  });
});

describe("engine captures from Arma Reforger 1.8.0.13", () => {
  // Captured from the engine by the previous implementation. The tick captures
  // predate `mission_epoch` moving into the body, which the shipped addon now
  // always sends, so the test adds only that field.
  const text = (capture: object) => JSON.stringify({ ...capture, mission_epoch: 1 });

  it("decodes the native connect", () => {
    expect(ok(decodeConnectRequest(JSON.stringify(nativeConnect))).mission_epoch).toBe(1);
  });

  it.each([nativeInitial, nativeFull, nativeDelta, nativeContacts, nativeRemoved])(
    "decodes native tick $tick_id",
    (capture) => {
      expect(ok(decodeTickRequest(text(capture))).tick_id).toBe(capture.tick_id);
    },
  );

  it("verifies the engine's terrain content hash", () => {
    const upload = ok(decodeMapRequest(JSON.stringify(nativeMap)));
    expect(upload.briefing.content_hash).toBe("stavka-map-v1-433c6e11655e0939");
    expect(upload.briefing.terrain_grid.length).toBeGreaterThan(0);
  });

  it("rejects a terrain upload whose cells no longer match the hash", () => {
    const tampered = structuredClone(nativeMap);
    tampered.briefing.terrain_grid[0]!.elevation += 1;
    expect(failureTag(decodeMapRequest(JSON.stringify(tampered)))).toBe("InvalidMessage");
  });
});

describe("replies as the addon parses them", () => {
  it("accepts a connect reply and refuses accepted: false", () => {
    const connect = {
      protocol_version: 1,
      accepted: true,
      request_full_snapshot: true,
      tick_rate_hint: 5000,
    };
    expect(accepts(ConnectResponse, connect)).toBe(true);
    expect(accepts(ConnectResponse, { ...connect, accepted: false })).toBe(false);
    expect(accepts(ConnectResponse, { ...connect, tick_rate_hint: 0 })).toBe(false);
  });

  it.each(["rule", "llm", "degraded"] as const)("accepts mode %s", (mode) => {
    expect(
      accepts(TickResponse, reply({ commander_status: { ...reply().commander_status, mode } })),
    ).toBe(true);
  });

  it("rejects an unknown mode and a missing config_updates", () => {
    expect(
      accepts(TickResponse, {
        ...reply(),
        commander_status: { ...reply().commander_status, mode: "auto" },
      }),
    ).toBe(false);
    const { config_updates: _omitted, ...withoutConfig } = reply();
    expect(accepts(TickResponse, withoutConfig)).toBe(false);
  });

  it("bounds config updates the way DecodeTick does", () => {
    const withConfig = (config_updates: object) =>
      accepts(TickResponse, { ...reply(), config_updates });
    expect(
      withConfig({
        full_snapshot_interval: 12,
        delta_movement_threshold_meters: 0,
        contact_expiry_seconds: 120,
        detection_range_meters: 2000,
      }),
    ).toBe(true);
    expect(withConfig({ full_snapshot_interval: 0 })).toBe(false);
    expect(withConfig({ delta_movement_threshold_meters: -1 })).toBe(false);
    expect(withConfig({ contact_expiry_seconds: 0 })).toBe(false);
    expect(withConfig({ detection_range_meters: 0 })).toBe(false);
  });

  const position = [100, 0, 200];
  const valid: ReadonlyArray<object> = [
    { command_id: "a", type: "spawn_group", params: { template: "infantry_squad", position } },
    {
      command_id: "b",
      type: "spawn_group",
      params: {
        template: "infantry_squad",
        position,
        faction: "OPFOR",
        behavior: "defend",
        target_objective: "base-1",
      },
    },
    { command_id: "c", type: "despawn_group", params: { group_id: "g-1" } },
    { command_id: "d", type: "move_group", params: { group_id: "g-1", destination: position } },
    {
      command_id: "e",
      type: "attack_group",
      params: { group_id: "g-1", destination: position, behavior: "native" },
    },
    { command_id: "f", type: "sweep_group", params: { group_id: "g-1", destination: position } },
    { command_id: "g", type: "defend_group", params: { group_id: "g-1", position } },
    { command_id: "h", type: "defend_group", params: { group_id: "g-1", position, radius: 2000 } },
    { command_id: "i", type: "patrol_group", params: { group_id: "g-1", position, radius: 150 } },
    {
      command_id: "j",
      type: "set_objective",
      params: { objective_id: "o", action: "create", position },
    },
    {
      command_id: "k",
      type: "set_objective",
      params: { objective_id: "o", action: "update", status: "enemy" },
    },
    { command_id: "l", type: "set_objective", params: { objective_id: "o", action: "remove" } },
    {
      command_id: "m",
      type: "set_objective",
      params: { objective_id: "o", action: "assign", assignee_group_id: "g-1" },
    },
  ];

  it.each(valid)("accepts command $type ($command_id)", (command) => {
    expect(accepts(Command, command)).toBe(true);
  });

  it.each([
    ["a ninth command type", { command_id: "x", type: "mount_group", params: { group_id: "g-1" } }],
    [
      "a patrol without a radius",
      { command_id: "x", type: "patrol_group", params: { group_id: "g-1", position } },
    ],
    [
      "a radius above 2000",
      {
        command_id: "x",
        type: "defend_group",
        params: { group_id: "g-1", position, radius: 2001 },
      },
    ],
    [
      "a move without a destination",
      { command_id: "x", type: "move_group", params: { group_id: "g-1", position } },
    ],
    [
      "an unsupported behavior",
      {
        command_id: "x",
        type: "move_group",
        params: { group_id: "g-1", destination: position, behavior: "stealth" },
      },
    ],
    [
      "a non-finite coordinate",
      {
        command_id: "x",
        type: "move_group",
        params: { group_id: "g-1", destination: [0, Number.NaN, 0] },
      },
    ],
    [
      "an objective create without a position",
      { command_id: "x", type: "set_objective", params: { objective_id: "o", action: "create" } },
    ],
    [
      "an objective update with nothing to change",
      { command_id: "x", type: "set_objective", params: { objective_id: "o", action: "update" } },
    ],
    [
      "an objective assign without a group",
      { command_id: "x", type: "set_objective", params: { objective_id: "o", action: "assign" } },
    ],
    [
      "an unknown objective status",
      {
        command_id: "x",
        type: "set_objective",
        params: { objective_id: "o", action: "update", status: "lost" },
      },
    ],
    ["an empty command_id", { command_id: "", type: "despawn_group", params: { group_id: "g-1" } }],
  ])("rejects %s", (_, command) => {
    expect(accepts(Command, command)).toBe(false);
  });

  it("serializes a reply with all eight command types", () => {
    const text = ok(encodeTickResponse(reply({ commands: valid as never })));
    const types = new Set((JSON.parse(text) as TickReply).commands.map((command) => command.type));
    expect(types.size).toBe(8);
  });

  it("allows 64 commands per reply and refuses 65 or a repeated command_id", () => {
    const commands = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        command_id: `c-${index}`,
        type: "despawn_group" as const,
        params: { group_id: "g-1" },
      }));
    expect(MAX_COMMANDS_PER_REPLY).toBe(64);
    expect(failureTag(encodeTickResponse(reply({ commands: commands(64) })))).toBe("success");
    expect(failureTag(encodeTickResponse(reply({ commands: commands(65) })))).toBe(
      "InvalidMessage",
    );
    const repeated = [...commands(1), ...commands(1)];
    expect(failureTag(encodeTickResponse(reply({ commands: repeated })))).toBe("InvalidMessage");
  });

  it("describes the empty-body rejection the addon retries", () => {
    const body = { error: { code: "EMPTY_REQUEST_BODY", message: "The request body was empty." } };
    expect(accepts(ErrorEnvelope, body)).toBe(true);
    expect(JSON.stringify(body).length).toBeLessThanOrEqual(4096);
  });

  it("lists failure reasons as protocol text", () => {
    for (const reason of KNOWN_FAILURE_REASONS) {
      expect(reason).toMatch(/^[a-z_]{1,128}$/);
    }
  });
});

describe("whether an objective can be taken now", () => {
  const withKey = (value: string) =>
    JSON.parse(addon.objective.replace("}", `,"capturable":${value}}`)) as unknown;

  it("is optional on an objective, and a boolean when present", () => {
    expect(accepts(ObjectiveState, JSON.parse(addon.objective))).toBe(true);
    expect(accepts(ObjectiveState, withKey("true"))).toBe(true);
    expect(accepts(ObjectiveState, withKey("false"))).toBe(true);
    expect(accepts(ObjectiveState, withKey("1"))).toBe(false);
    expect(accepts(ObjectiveState, withKey("null"))).toBe(false);
  });

  it("is asked for in config_updates, which an older addon ignores", () => {
    const asked = reply({ config_updates: { report_capturable: true } });
    expect(accepts(TickResponse, asked)).toBe(true);
    expect(ok(encodeTickResponse(asked))).toContain(`"config_updates":{"report_capturable":true}`);
    expect(accepts(TickResponse, reply({ config_updates: {} }))).toBe(true);
    expect(accepts(ConfigUpdates, { report_capturable: "yes" })).toBe(false);
  });

  it("lists destination_not_reached among the addon's failure reasons", () => {
    expect(KNOWN_FAILURE_REASONS).toContain("destination_not_reached");
  });
});

// The suite below was written as its own file before the rule against new
// test files; it lives here, in a block of its own names.
{
  const ok = <A, E>(effect: Effect.Effect<A, E>): A => Effect.runSync(effect);
  const failureTag = <A, E extends { readonly _tag: string }>(
    effect: Effect.Effect<A, E>,
  ): string =>
    Effect.runSync(
      Effect.match(effect, { onFailure: (error) => error._tag, onSuccess: () => "success" }),
    );
  const strict = { onExcessProperty: "error" } as const;
  const accepts = (schema: Schema.Top, value: unknown): boolean =>
    Schema.decodeUnknownOption(schema as Schema.Codec<unknown, unknown, never, never>)(
      value,
      strict,
    )._tag === "Some";

  /** The group row as `StavkaGroupState.ToJson` writes it while a player has the squad. */
  const heldTick = (key: string) =>
    addon.fullTick().replace(`${addon.group}]`, `${addon.group.slice(0, -1)},${key}}]`);

  const returned = `{"id":"live-01:3:7","type":"group_control_returned","timestamp":1788645160,"significance":"notable","group_id":"g-cmd-1","position":[2075.461,42.078,2046.266]}`;

  describe("a squad a player has, on the wire", () => {
    it("decodes `controllable: false` on a group and leaves it absent otherwise", () => {
      const body = heldTick(`"controllable":false`);
      expect(body).toContain(`"controllable":false}],"known_enemies"`);
      const held = ok(decodeTickRequest(body));
      if (held.type !== "full") throw new Error("expected a full tick");
      expect(held.snapshot.friendly_groups[0]?.controllable).toBe(false);

      const plain = ok(decodeTickRequest(addon.fullTick()));
      if (plain.type !== "full") throw new Error("expected a full tick");
      expect(plain.snapshot.friendly_groups[0]).not.toHaveProperty("controllable");
    });

    it("still refuses a key the schema does not name, and a value that is not a boolean", () => {
      expect(failureTag(decodeTickRequest(heldTick(`"player_id":4`)))).toBe("InvalidMessage");
      expect(failureTag(decodeTickRequest(heldTick(`"controllable":"no"`)))).toBe("InvalidMessage");
      const row: unknown = JSON.parse(addon.group);
      expect(accepts(GroupState, row)).toBe(true);
      expect(accepts(GroupState, { ...(row as object), controllable: true })).toBe(true);
      expect(accepts(GroupState, { ...(row as object), controllable: null })).toBe(false);
    });

    it("decodes the `group_control_returned` event beside the six older ones", () => {
      const tick = ok(decodeTickRequest(addon.fullTick(0, [...addon.events, returned], [])));
      expect(tick.events.map((event) => event.type)).toContain("group_control_returned");
      expect(EventType.literals).toContain("group_control_lost");
      expect(EventType.literals).toHaveLength(7);
    });

    it("is asked for in config_updates", () => {
      expect(accepts(ConfigUpdates, { report_player_control: true })).toBe(true);
      expect(accepts(ConfigUpdates, { report_capturable: true, report_player_control: true })).toBe(
        true,
      );
      expect(accepts(ConfigUpdates, { report_player_control: "yes" })).toBe(false);
      expect(accepts(ConfigUpdates, {})).toBe(true);
    });

    it("adds no failure reason: the two the addon uses were already listed", () => {
      expect(KNOWN_FAILURE_REASONS).toContain("group_not_controllable");
      expect(KNOWN_FAILURE_REASONS).toContain("control_lost");
    });
  });
}
