// The game's side of a long Conflict match on Arland with direct squads, played
// on by itself: squads march, fight a base's garrison, lose soldiers and never
// get one back, bases change hands and manpower comes in. It obeys the commands
// it is given as the addon does (`PRODUCT.md` section 8). The places are those
// of the live server; how fast soldiers fall is this file's own and is told to
// it, so a model can play a mild match and a bloody one.
import type { Command, Receipt, Vector3 } from "../support/wire.ts";
import { type Contact, contact, type GameEvent, type Report, type Row } from "./field.ts";

const place = (id: string, name: string, x: number, z: number) => ({
  id: `base-${id}`,
  name,
  position: [x, 1, z] as Vector3,
});

const HOME = place("HQWest", "Main Operating Base USSR", 1158, 3282);
/** The enemy's headquarters: it cannot be taken. */
const THEIRS = place("HQEast", "Main Operating Base US", 1622, 903);
const PLACES = [
  HOME,
  THEIRS,
  place("AirportNorth", "Airport Base", 947, 2896),
  place("Farm", "Farm", 2209, 2909),
  place("MilitarySouth", "Military Training Area", 1413, 1858),
  place("MossHill", "Moss Hill", 2293, 1224),
  place("BeauregardBase", "Beauregard", 3297, 2860),
  place("ArlevilleBase", "Arleville", 2727, 1681),
];

const MANPOWER = 48;
const SQUAD = 6;
const METERS_PER_SECOND = 2;
/** A base's radio reaches the next one: the headquarters' own, and one with an antenna. */
const RADIO_METERS = { home: 1000, base: 2000 };
const FIRE_METERS = 150;
const SIGHT_METERS = 300;
/** Of a garrison the squads in front of it see this share at once. */
const SEEN = 1 / 3;
const CAPTURE_METERS = 50;
const CAPTURE_SECONDS = 60;
/** The addon gives up on an attack after this long. */
const DEADLINE_SECONDS = 900;
/** The engine fills a base's garrison up again once nobody has fought there for this long. */
const RELIEF_SECONDS = 600;
const STEP_SECONDS = 13;
/** Manpower a held base returns in a minute. */
const INCOME = 1;

export interface Conditions {
  /** The server's cap on squads. */
  readonly squads: number;
  /** Enemy soldiers in each base that is not held. */
  readonly garrison: number;
  /** How many soldiers one rifle brings down in ten minutes of a fight. */
  readonly toll: number;
  /** Every so many minutes as many soldiers as a garrison come for a base that is held; 0: never. */
  readonly raids: number;
}

interface Squad {
  readonly id: string;
  position: Vector3;
  strength: number;
  status: Row["status"];
  order: { readonly id: string; readonly to: Vector3; readonly attack: boolean; at: number } | null;
}

interface Base {
  readonly id: string;
  readonly name: string;
  readonly position: Vector3;
  held: boolean;
  /** Enemy soldiers alive in it: its garrison, or those who came to take it. When one last fought. */
  enemies: number;
  foughtAt: number;
  /** For how long the other side has been taking it. */
  capture: number;
}

export const apart = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);

/** The same numbers for the same seed (mulberry32): a replay plays the same match. */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
};

export class Campaign {
  conditions: Conditions;
  squads: Squad[] = [];
  bases: Base[];
  manpower = MANPOWER;
  seconds = 0;
  /** The latest receipt of each command since the last report. */
  #receipts = new Map<string, Receipt>();
  #events: GameEvent[] = [];
  #happened = 0;
  readonly #roll: () => number;

  constructor(conditions: Conditions, seed: number) {
    this.conditions = conditions;
    this.#roll = dice(seed);
    this.bases = PLACES.map((base) => ({
      ...base,
      held: base === HOME,
      enemies: base === HOME ? 0 : conditions.garrison,
      foughtAt: 0,
      capture: 0,
    }));
  }

  /** In radio range of a base that is held, and no headquarters. */
  capturable(base: Base): boolean {
    if (base.held || base.id === THEIRS.id) return false;
    return this.bases.some(
      (other) =>
        other.held &&
        apart(other.position, base.position) <=
          (other.id === HOME.id ? RADIO_METERS.home : RADIO_METERS.base),
    );
  }

  /** Manpower is at its cap and a base can be taken. */
  get idle(): boolean {
    return this.manpower >= MANPOWER && this.bases.some((base) => this.capturable(base));
  }

  /** What the addon does with a reply's commands. */
  obey(commands: ReadonlyArray<Command>): void {
    for (const { command_id: id, type, params } of commands) {
      if (type === "spawn_group") {
        if (this.squads.length >= this.conditions.squads || this.manpower < SQUAD) {
          this.#answer(id, "failed", "reinforcement_limit");
          continue;
        }
        this.manpower -= SQUAD;
        this.squads.push({
          id: `g-${id}`,
          position: params["position"] as Vector3,
          strength: SQUAD,
          status: "initializing",
          order: null,
        });
        this.#answer(id, "completed", `g-${id}`);
        continue;
      }
      const squad = this.squads.find((candidate) => candidate.id === params["group_id"]);
      if (squad === undefined) {
        this.#answer(id, "failed", "group_not_controllable");
        continue;
      }
      if (squad.status === "initializing") {
        this.#answer(id, "failed", "group_initializing");
        continue;
      }
      if (type === "despawn_group") {
        this.#end(squad, "failed", "despawned");
        this.squads = this.squads.filter((other) => other !== squad);
        this.#answer(id, "completed");
        continue;
      }
      this.#end(squad, "failed", "superseded");
      const to = (params["destination"] ?? params["position"]) as Vector3;
      const attack = type === "attack_group" || type === "sweep_group";
      squad.order = { id, to, attack, at: this.seconds };
      squad.status = attack ? "engaged" : type === "defend_group" ? "defending" : "moving";
      this.#answer(id, "accepted");
    }
  }

  /** The match goes on for this long. */
  pass(seconds: number): void {
    for (let left = seconds; left > 0; left -= STEP_SECONDS) {
      this.#step(Math.min(left, STEP_SECONDS));
    }
  }

  #raid(): void {
    const goals = this.bases.filter((base) => base.held && base.id !== HOME.id);
    const goal = goals[Math.floor(this.#roll() * goals.length)];
    if (goal !== undefined) goal.enemies = this.conditions.garrison;
  }

  /** What the next tick says; receipts and events are said once. */
  report(): Report & { readonly objectives: ReadonlyArray<Record<string, unknown>> } {
    const contacts: Contact[] = [];
    for (const base of this.bases) {
      const eye = this.squads.find((squad) => apart(squad.position, base.position) <= SIGHT_METERS);
      for (let index = 0; eye !== undefined && index < base.enemies * SEEN; index += 1) {
        const [x, y, z] = base.position;
        contacts.push(contact(`${base.id}-enemy-${index}`, eye.id, [x + index * 5, y, z]));
      }
    }
    const said = { receipts: [...this.#receipts.values()], events: this.#events };
    this.#receipts = new Map();
    this.#events = [];
    return {
      ...said,
      contacts,
      groups: this.squads.map(({ id, position, strength, status }) => ({
        id,
        faction: "OPFOR",
        template: "infantry_squad",
        position,
        strength: { current: strength, max: SQUAD },
        behavior: "native",
        status,
      })),
      resources: { manpower: Math.floor(this.manpower), max_active_units: this.conditions.squads },
      objectives: this.bases.map((base) => {
        const { id, name, position } = base;
        const progress = base.capture / CAPTURE_SECONDS;
        if (base.held) {
          // The addon says `contested` over the owner's status while an enemy is there.
          const status = base.enemies > 0 ? "contested" : "friendly";
          return { id, name, position, status, capture_progress: Math.max(0.01, 1 - progress) };
        }
        const capturable = this.capturable(base);
        return {
          id,
          name,
          position,
          // Out of radio range the faction's map does not say whose it is.
          status: capturable || id === THEIRS.id ? "enemy" : "neutral",
          capture_progress: Math.min(0.99, progress),
          capturable,
        };
      }),
    };
  }

  #step(seconds: number): void {
    const { raids } = this.conditions;
    const due = (at: number) => Math.floor(at / (raids * 60));
    if (raids > 0 && due(this.seconds + seconds) > due(this.seconds)) this.#raid();
    this.seconds += seconds;
    const held = this.bases.filter((base) => base.held).length;
    this.manpower = Math.min(MANPOWER, this.manpower + (held * INCOME * seconds) / 60);
    for (const squad of this.squads) this.#march(squad, seconds);
    for (const base of this.bases) this.#fight(base, seconds);
    this.squads = this.squads.filter((squad) => squad.strength > 0);
  }

  #march(squad: Squad, seconds: number): void {
    if (squad.status === "initializing") squad.status = "idle";
    const { order } = squad;
    if (order === null) return;
    if (order.attack && this.seconds - order.at >= DEADLINE_SECONDS) {
      return this.#end(squad, "failed", "order_timeout");
    }
    const target = this.bases.find((base) => apart(base.position, order.to) <= CAPTURE_METERS);
    if (order.attack && target?.held === true) return this.#end(squad, "completed");
    // An attacker stops to fight what is in front of it, and goes in when it is gone.
    const stop = order.attack && target !== undefined && target.enemies > 0 ? FIRE_METERS - 30 : 20;
    const left = apart(squad.position, order.to) - stop;
    if (left <= 0) return;
    const share = Math.min(1, (METERS_PER_SECOND * seconds) / (left + stop));
    const [x, y, z] = squad.position;
    squad.position = [x + (order.to[0] - x) * share, y, z + (order.to[2] - z) * share];
  }

  #fight(base: Base, seconds: number): void {
    const near = this.squads.filter((squad) => apart(squad.position, base.position) <= FIRE_METERS);
    const hit = (this.conditions.toll * seconds) / 600;
    if (near.length === 0) {
      if (base.held && base.enemies > 0) return this.#take(base, seconds);
      base.capture = 0;
      if (!base.held && this.seconds - base.foughtAt >= RELIEF_SECONDS) {
        base.enemies = this.conditions.garrison;
      }
      return;
    }
    if (base.enemies > 0) {
      base.foughtAt = this.seconds;
      const rifles = near.reduce((sum, squad) => sum + squad.strength, 0);
      const lost = this.#hits(base.enemies, hit);
      base.enemies = Math.max(0, base.enemies - this.#hits(rifles, hit));
      for (let shot = 0; shot < lost; shot += 1) {
        // One that pulls out of an enemy base has broken off the fight.
        const alive = near.filter(
          (squad) => squad.strength > 0 && (base.held || squad.order?.attack === true),
        );
        const squad = alive[Math.floor(this.#roll() * alive.length)];
        if (squad === undefined) break;
        squad.strength -= 1;
        this.#event("casualty", squad);
        if (squad.strength === 0) {
          this.#end(squad, "failed", "group_destroyed");
          this.#event("group_destroyed", squad);
        }
      }
      return;
    }
    const inside = near.some((squad) => apart(squad.position, base.position) <= CAPTURE_METERS);
    if (inside && this.capturable(base)) this.#take(base, seconds);
    else base.capture = 0;
  }

  #take(base: Base, seconds: number): void {
    base.capture += seconds;
    if (base.capture < CAPTURE_SECONDS) return;
    base.held = !base.held;
    base.capture = 0;
  }

  #hits(rifles: number, chance: number): number {
    let hits = 0;
    for (let rifle = 0; rifle < rifles; rifle += 1) if (this.#roll() < chance) hits += 1;
    return hits;
  }

  #end(squad: Squad, status: Receipt["status"], reason?: string): void {
    if (squad.order !== null) this.#answer(squad.order.id, status, reason);
    squad.order = null;
    squad.status = "idle";
  }

  #answer(id: string, status: Receipt["status"], reason?: string): void {
    this.#receipts.set(id, {
      command_id: id,
      status,
      ...(reason === undefined ? {} : { reason }),
    });
  }

  #event(type: "casualty" | "group_destroyed", squad: Squad): void {
    this.#happened += 1;
    this.#events.push({
      id: `ev-${this.#happened}`,
      type,
      timestamp: 5 + Math.round(this.seconds),
      significance: type === "casualty" ? "notable" : "urgent",
      group_id: squad.id,
      position: squad.position,
    });
  }
}
