import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Result } from "effect";
import { describe, expect, it } from "vitest";

import {
  decodeConnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  GAME_CONTENT_TYPE,
  type GameBodyError,
  type GroupState,
  type KnownEnemy,
  type ObjectiveState,
  type TickRequest,
} from "../src";

/**
 * The bodies the addon posted on game 1.9.0.47 while three squads it had
 * spawned, and a fourth that replaced the one destroyed, attacked a Conflict
 * base that the engine's own FIA ambient patrols defended, and did not take
 * it in six minutes: the `combat` scenario of `host/reforger/check.sh`, on
 * `Worlds/StavkaConflict_Arland.ent` with `"opposition": true` in the profile,
 * answered by the scripted endpoint in `host/reforger/capture.py`. Read in
 * place from `host/captures`.
 */
const directory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../host/captures/arma-1.9.0.47-combat",
);

interface IndexEntry {
  readonly sequence: number;
  readonly file: string;
  readonly method: string;
  readonly path: string;
  readonly content_type: string;
  readonly body_bytes: number;
  readonly sha256: string;
}

const index = JSON.parse(
  readFileSync(resolve(directory, "index.json"), "utf8"),
) as ReadonlyArray<IndexEntry>;
const bytesOf = (entry: IndexEntry): Uint8Array =>
  new Uint8Array(readFileSync(resolve(directory, entry.file)));

const outcome = <A>(effect: Effect.Effect<A, GameBodyError>): A | string =>
  Result.match(Effect.runSync(Effect.result(effect)), {
    onFailure: (error) =>
      `${error._tag}${"issue" in error ? `: ${error.issue}` : "reason" in error ? `: ${error.reason}` : ""}`,
    onSuccess: (value) => value,
  });

const decoders = {
  "/api/connect": decodeConnectRequest,
  "/api/map": decodeMapRequest,
  "/api/tick": decodeTickRequest,
} as const;

const ticks: ReadonlyArray<TickRequest> = index
  .filter((entry) => entry.path === "/api/tick")
  .map((entry) => Effect.runSync(decodeTickRequest(bytesOf(entry))));

const TARGET = "base-AirportNorth";
/** Three squads at the start and the one that replaced the squad destroyed. */
const SQUADS = ["g-combat-spawn-a", "g-combat-spawn-b", "g-combat-spawn-c", "g-combat-spawn-r1"];

/** What this recording holds; the check's report gave the same figures. */
const COMBAT = {
  /** Of 24 soldiers in four squads; the check's report says the same. */
  friendlyLosses: 18,
  destroyed: { tick: 34, group: "g-combat-spawn-a" },
  strengthAtEnd: { "g-combat-spawn-b": 1, "g-combat-spawn-c": 1, "g-combat-spawn-r1": 4 },
};

/** Every tick carries every objective and every current contact. */
const targetAt = (tick: TickRequest): ObjectiveState | undefined =>
  (tick.type === "full" ? tick.snapshot.objectives : tick.changes.objectives_upserted).find(
    (objective) => objective.id === TARGET,
  );
const contactsAt = (tick: TickRequest): ReadonlyArray<KnownEnemy> =>
  tick.type === "full" ? tick.snapshot.known_enemies : tick.changes.known_enemies_upserted;
/** A delta carries only the groups that changed; a full snapshot all of them. */
const groupsAt = (tick: TickRequest): ReadonlyArray<GroupState> =>
  tick.type === "full" ? tick.snapshot.friendly_groups : tick.changes.groups_upserted;

const distance = (
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number => Math.hypot(left[0] - right[0], left[2] - right[2]);

describe("engine capture of AI squads fighting for a defended Conflict base, Arma Reforger 1.9.0.47", () => {
  it("is the recorded sequence, byte for byte: connect, map, then ticks from 0", () => {
    expect(index.map((entry) => entry.sequence)).toEqual(index.map((_, position) => position));
    expect(index.slice(0, 2).map((entry) => entry.path)).toEqual(["/api/connect", "/api/map"]);
    expect(index.slice(2).every((entry) => entry.path === "/api/tick")).toBe(true);
    expect(ticks.map((tick) => tick.tick_id)).toEqual(ticks.map((_, position) => position));
    const files = readdirSync(directory)
      .filter((name) => name !== "index.json")
      .sort();
    expect(files).toEqual(index.map((entry) => entry.file));
    for (const entry of index) {
      const bytes = bytesOf(entry);
      expect(bytes.byteLength, entry.file).toBe(entry.body_bytes);
      expect(createHash("sha256").update(bytes).digest("hex"), entry.file).toBe(entry.sha256);
      expect(entry.method, entry.file).toBe("POST");
      expect(entry.content_type, entry.file).toBe(GAME_CONTENT_TYPE);
    }
  });

  it.each(index.map((entry) => [entry.file, entry] as const))("decodes %s", (_file, entry) => {
    const decode = decoders[entry.path as keyof typeof decoders];
    const decoded = outcome<{ readonly session_id: string }>(decode(bytesOf(entry)));
    expect(typeof decoded === "string" ? decoded : "decoded").toBe("decoded");
    expect(decoded).toMatchObject({ session_id: "check-capture", mission_epoch: 1 });
  });

  it("holds no credential: bodies carry none and the index lists header names only", () => {
    const text = readdirSync(directory)
      .map((name) => readFileSync(resolve(directory, name), "utf8"))
      .join("\n");
    expect(text).not.toMatch(/bearer\s|check-only-placeholder/i);
    for (const entry of index) expect(Object.keys(entry)).not.toContain("headers");
  });

  it("reports contacts from the tick the squads are in the world, each one enemy soldier a squad perceives", () => {
    const first = ticks.findIndex((tick) => contactsAt(tick).length > 0);
    const spawned = ticks.findIndex((tick) =>
      tick.events.some((event) => event.type === "group_spawned"),
    );
    expect(spawned).toBeGreaterThan(0);
    // The squads appear 150 m from the base and see its patrols at once.
    expect(first).toBe(spawned);
    const base = targetAt(ticks[0]!)!.position;
    const ids = new Set<string>();
    for (const tick of ticks) {
      for (const contact of contactsAt(tick)) {
        ids.add(contact.id);
        // An id is `contact-` and the entity's id in hexadecimal digits.
        expect(contact.id).toMatch(/^contact-[0-9a-f]+$/);
        expect(contact.type).toBe("infantry");
        expect(contact.estimated_count).toBe(1);
        expect(SQUADS).toContain(contact.reported_by);
        // The patrols of Airport Base and its approaches, not the whole map.
        expect(distance(contact.last_known_position, base)).toBeLessThan(200);
      }
    }
    expect(ids.size).toBe(20);
    // More than one at a time: the squads met groups, not single sentries.
    expect(Math.max(...ticks.map((tick) => contactsAt(tick).length))).toBe(15);
  });

  it("ages every contact: confirmed up to 15 s after it was last seen, stale after, gone by the expiry", () => {
    const confidences = new Set<string>();
    for (const tick of ticks) {
      for (const contact of contactsAt(tick)) {
        confidences.add(contact.confidence);
        expect(contact.confidence, `${tick.tick_id} ${contact.id}`).toBe(
          contact.age_seconds > 15 ? "stale" : "confirmed",
        );
        // The profile's expiry is 120 s; a contact is dropped at the first
        // refresh after it, within the second between two refreshes.
        expect(contact.age_seconds).toBeLessThan(122);
      }
    }
    expect(confidences).toEqual(new Set(["confirmed", "stale"]));
  });

  it("names a contact as expired in the first delta that no longer carries it", () => {
    let expired = 0;
    ticks.forEach((tick, position) => {
      if (tick.type !== "delta" || position === 0) return;
      const now = new Set(contactsAt(tick).map((contact) => contact.id));
      const before = contactsAt(ticks[position - 1]!).map((contact) => contact.id);
      const gone = before.filter((id) => !now.has(id)).sort();
      expect([...tick.changes.known_enemies_expired].sort(), `tick ${tick.tick_id}`).toEqual(gone);
      expired += gone.length;
    });
    // A contact leaves when its enemy is dead or unseen for the expiry time.
    expect(expired).toBe(17);
  });

  it("reports every loss: a casualty event in the tick a squad's strength falls or the squad is gone, and it never rises", () => {
    const strength = new Map<string, number>();
    let losses = 0;
    for (const tick of ticks) {
      const casualties = new Set(
        tick.events.filter((event) => event.type === "casualty").map((event) => event.group_id),
      );
      const fell = new Set<string>();
      // A destroyed squad is not upserted again: its last soldier is the loss.
      for (const gone of tick.type === "delta" ? tick.changes.groups_destroyed : []) {
        fell.add(gone);
        losses += strength.get(gone) ?? 0;
        strength.delete(gone);
      }
      for (const group of groupsAt(tick)) {
        const before = strength.get(group.id);
        if (group.status !== "initializing" && before !== undefined) {
          expect(group.strength.current, `${tick.tick_id} ${group.id}`).toBeLessThanOrEqual(before);
          if (group.strength.current < before) {
            fell.add(group.id);
            losses += before - group.strength.current;
          }
        }
        if (group.status !== "initializing") strength.set(group.id, group.strength.current);
        if (group.status !== "initializing") expect(group.strength.max).toBe(6);
      }
      expect(casualties, `tick ${tick.tick_id}`).toEqual(fell);
      for (const event of tick.events) {
        if (event.type === "casualty") expect(event.significance).toBe("urgent");
      }
    }
    expect(losses).toBe(COMBAT.friendlyLosses);
    expect(Object.fromEntries(strength)).toEqual(COMBAT.strengthAtEnd);
  });

  it("keeps the base the enemy's: contested while the squads fight in it, the seizing timer never finishing", () => {
    const states = ticks.map((tick) => targetAt(tick));
    expect(states.every((state) => state !== undefined)).toBe(true);
    const statuses = states.map((state) => state!.status);
    const progress = states.map((state) => state!.capture_progress);
    expect(statuses[0]).toBe("enemy");
    expect(new Set(statuses)).toEqual(new Set(["enemy", "contested"]));
    // The timer starts when attackers alone stand in the capture area and is
    // put back by the defenders: progress rises above 0 and falls to 0 again.
    const peak = Math.max(...progress);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(1);
    expect(progress.at(-1)).toBe(0);
    // Said from tick 1 on, once the endpoint's first reply has asked for it.
    for (const state of states.slice(1)) expect(state!.capturable).toBe(true);
  });

  it("reports the squad whose last soldier died as destroyed, in one tick, and fails its order with that reason", () => {
    const tick = ticks[COMBAT.destroyed.tick]!;
    expect(tick.type).toBe("delta");
    if (tick.type !== "delta") return;
    expect(tick.changes.groups_destroyed).toEqual([COMBAT.destroyed.group]);
    expect(
      tick.events
        .filter((event) => event.group_id === COMBAT.destroyed.group)
        .map((event) => `${event.type}:${event.significance}`),
    ).toEqual(["casualty:urgent", "group_destroyed:urgent"]);
    expect(tick.command_results).toMatchObject([
      { command_id: "combat-attack-a-1", status: "failed", reason: "group_destroyed" },
    ]);
    // No other tick destroys a squad, and none says a squad was taken over.
    ticks.forEach((other, position) => {
      if (other.type === "delta" && position !== COMBAT.destroyed.tick) {
        expect(other.changes.groups_destroyed).toEqual([]);
      }
      expect(other.events.filter((event) => event.type === "group_control_lost")).toEqual([]);
    });
    // The squad is in no later body.
    for (const later of ticks.slice(COMBAT.destroyed.tick + 1)) {
      expect(groupsAt(later).map((group) => group.id)).not.toContain(COMBAT.destroyed.group);
    }
  });

  it("leaves the other attack orders open: accepted, and neither completed nor failed while the fight lasts", () => {
    const receipts = ticks.flatMap((tick) =>
      tick.command_results.map((receipt) => ({ ...receipt, tick_id: tick.tick_id })),
    );
    for (const name of ["a", "b", "c", "r1"]) {
      expect(
        receipts
          .filter((receipt) => receipt.command_id === `combat-attack-${name}-1`)
          .map((receipt) => receipt.status),
      ).toEqual(name === "a" ? ["accepted", "failed"] : ["accepted"]);
      expect(
        receipts.filter((receipt) => receipt.command_id === `combat-spawn-${name}`),
      ).toMatchObject([
        { status: "accepted", reason: `g-combat-spawn-${name}` },
        { status: "completed", reason: `g-combat-spawn-${name}` },
      ]);
    }
    expect(receipts.filter((receipt) => receipt.status === "failed")).toHaveLength(1);
    // A squad under an attack order says `engaged` from the order on, with or
    // without an enemy in sight.
    const last = ticks.at(-1)!;
    expect(last.type).toBe("full");
    expect(groupsAt(last).map((group) => group.status)).toEqual(["engaged", "engaged", "engaged"]);
  });
});
