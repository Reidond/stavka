import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  ConfigUpdates,
  decodeTickRequest,
  EventType,
  GroupState,
  KNOWN_FAILURE_REASONS,
} from "../src";
import * as addon from "./addon-bodies";

const ok = <A, E>(effect: Effect.Effect<A, E>): A => Effect.runSync(effect);
const failureTag = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>): string =>
  Effect.runSync(
    Effect.match(effect, { onFailure: (error) => error._tag, onSuccess: () => "success" }),
  );
const strict = { onExcessProperty: "error" } as const;
const accepts = (schema: Schema.Top, value: unknown): boolean =>
  Schema.decodeUnknownOption(schema as Schema.Codec<unknown, unknown, never, never>)(value, strict)
    ._tag === "Some";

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
