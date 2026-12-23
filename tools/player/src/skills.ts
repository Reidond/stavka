import { Clock, Effect } from "effect";

import { type Failure, SkillFailed } from "./failure";
import { mapHeader, taskPanel, wheelTop } from "./glance";
import type { Body, Play } from "./play";
import { distance, type Near, type Place, type Player, type World } from "./report";
import { aim, walk } from "./steer";

/**
 * What a player does, as steps that end with a look at the result. Each one
 * asks the test server's report whether it worked and, when not, says what the
 * report shows and leaves a picture. Places on the display are the game's own
 * menus at 1920x1080.
 */

const click = (x: number, y: number) => [`move ${x} ${y} 150`, "wait 200", "click left 150"];

/** Read until it is so, or give up after some seconds with the last reading. */
export const until = <A, E, R>(
  read: Effect.Effect<A, E, R>,
  so: (value: A) => boolean,
  seconds: number,
) =>
  Effect.gen(function* () {
    const end = (yield* Clock.currentTimeMillis) + seconds * 1000;
    while (true) {
      const value = yield* read;
      if (so(value)) return { ok: true, value };
      if ((yield* Clock.currentTimeMillis) > end) return { ok: false, value };
      yield* Effect.sleep(150);
    }
  });

/** The skill's result as the report shows it; a failure keeps a picture of the display. */
export const expect = <A, E extends Failure>(
  play: Play,
  skill: string,
  read: Effect.Effect<A, E>,
  so: (value: A) => boolean,
  saw: (value: A) => string,
  seconds = 5,
) =>
  Effect.gen(function* () {
    const { ok, value } = yield* until(read, so, seconds);
    yield* play.note({ what: "check", skill, ok, saw: saw(value) });
    if (ok) return value;
    const picture = yield* play.see(`failed-${skill.replaceAll(" ", "-")}`);
    return yield* new SkillFailed({ skill, message: `${saw(value)}; picture ${picture}` });
  });

// --- joining -----------------------------------------------------------------

/** The rows of the faction list, before a side is open. */
const SIDES = { US: 300, FIA: 350, USSR: 404 } as const;
export type Side = "US" | "USSR";

/**
 * The groups under an open side, as the game lists them on Everon. The
 * commander's own group is locked and Reserves has no role.
 */
export const GROUPS = {
  assault: 454,
  recon: 506,
  "anti-tank": 558,
  engineer: 610,
  transport: 662,
} as const;
export type GroupName = keyof typeof GROUPS;

const CONTINUE = click(1532, 914);

/** From the deployment screen's introduction to a group of a side, as its leader. */
export const join = (play: Play, side: Side, group: GroupName) =>
  Effect.gen(function* () {
    const before = yield* play.player;
    if (before.deployed) {
      return yield* new SkillFailed({ skill: "join", message: "the player is already deployed" });
    }
    if (before.faction === "") {
      yield* play.act(...CONTINUE, "wait 900");
      yield* play.act(...click(720, SIDES[side]), "wait 900", "key enter 200", "wait 1200");
    }
    yield* expect(
      play,
      "choose side",
      play.player,
      (player) => player.faction === side,
      (player) => `the server has the player in ${player.faction || "no side"}, wanted ${side}`,
    );
    // The other sides close, and the groups open under the player's own.
    const row = GROUPS[group] + (side === "USSR" ? SIDES.USSR - SIDES.US : 0);
    yield* play.act(...click(723, row), "wait 900");
    yield* expect(
      play,
      "join group",
      play.player,
      (player) => player.group?.leader === true,
      groupOf,
    );
    yield* play.act(...CONTINUE, "wait 1200");
  });

const groupOf = ({ group }: Player) =>
  group === null
    ? "the player has no group"
    : `the player is in group ${group.id}, ${group.leader ? "its leader" : "not its leader"}`;

/** After a death the game holds the button back for a quarter of a minute. */
const HELD_BACK = 25;

/** Deploy at the base the map offers first: the main operating base at the start of a match, and after a death. */
export const deploy = (play: Play) =>
  Effect.gen(function* () {
    // A click on the button does nothing while it counts down.
    const pressed = play.player.pipe(
      Effect.tap(({ alive }) =>
        alive ? Effect.void : play.act(...click(1680, 1015), "wait 1500"),
      ),
    );
    yield* until(pressed, ({ alive }) => alive, HELD_BACK);
    yield* expect(
      play,
      "deploy",
      play.player,
      (player) => player.alive,
      (player) => (player.alive ? "alive in the world" : "the player is not in the world"),
      20,
    );
    // The view fades in; before that the game takes no input.
    yield* Effect.sleep(1500);
  });

/** Give this life up in the game's own menu, and come back at the main base. */
export const respawn = (play: Play) =>
  Effect.gen(function* () {
    yield* play.body;
    yield* play.act("key esc", "wait 900", ...click(118, 279), "wait 900", "key enter 200");
    yield* expect(
      play,
      "give up",
      play.player,
      (player) => !player.alive,
      (player) => (player.alive ? "the player is still alive" : "the player is dead"),
    );
    // The view stays with the dead for a moment before the map comes up.
    yield* play.act("wait 2500");
    yield* deploy(play);
  });

// --- the map -----------------------------------------------------------------

/** Open the map, or close it; its header under the flags tells which it is. */
export const map = (play: Play, open: boolean) =>
  Effect.gen(function* () {
    const shown = play.ask(mapHeader);
    if (((yield* shown) !== "not shown") !== open) yield* play.act("key m", "wait 900");
    return yield* expect(
      play,
      open ? "open the map" : "close the map",
      shown,
      (header) => (header !== "not shown") === open,
      (header) => `the map's commander line is ${header === "not shown" ? header : `"${header}"`}`,
    );
  });

/** Open the map and its objectives list, on the tab with every task of the side; how many it shows. */
export const tasks = (play: Play) =>
  Effect.gen(function* () {
    yield* map(play, true);
    const panel = play.ask(taskPanel);
    let tries = 0;
    if ((yield* panel) === "closed") yield* play.act("hold j 900");
    const opened = yield* expect(
      play,
      "open the task list",
      panel,
      (now) => now !== "closed",
      (now) => (now === "closed" ? "the list is closed" : `the list is open on "${now.tab}"`),
      3,
    );
    // The panel takes no click while it slides in.
    for (let now = opened; now !== "closed" && now.tab !== "All"; now = yield* panel) {
      if (tries++ > 3) break;
      yield* play.act("wait 300", ...click(now.all.x, now.all.y), "wait 200");
      // The pointer would cover what is asked next. If it left with the button, the click is lost.
      yield* play.act("move 960 900 150", "wait 200");
    }
    const all = yield* expect(
      play,
      "list every task",
      panel,
      (now) => now !== "closed" && now.tab === "All",
      (now) => (now === "closed" ? "the list is closed" : `"${now.tab}" shows ${now.rows} task(s)`),
      2,
    );
    return all === "closed" ? 0 : all.rows;
  });

// --- the commander role ------------------------------------------------------

const seatOf = (play: Play) =>
  Effect.gen(function* () {
    const player = yield* play.player;
    const world = yield* play.world;
    return { me: player.id, holder: world.commander[player.faction] ?? 0 };
  });

const nearest = (body: Body, world: World, wanted: (thing: Near) => boolean): Near | undefined =>
  world.near
    .filter(wanted)
    .toSorted((one, other) => distance(body.at, one.at) - distance(body.at, other.at))[0];

/** Stand before the command post sign, where its board can be read. A tent wall is behind it. */
export const toSign = (play: Play) =>
  Effect.gen(function* () {
    const { at } = yield* play.body;
    const sign = nearest(yield* play.body, yield* play.world, ({ what }) => what === "sign");
    if (sign === undefined) {
      return yield* new SkillFailed({ skill: "sign", message: "no command post sign within 60 m" });
    }
    const front = ((sign.heading ?? 90) * Math.PI) / 180;
    const before = (metres: number): Place => [
      sign.at[0] + metres * Math.sin(front),
      sign.at[1],
      sign.at[2] + metres * Math.cos(front),
    ];
    if (distance(at, before(1.1)) > 1.2) {
      yield* walk(play, Effect.succeed(before(5)), { within: 1.2 });
      yield* walk(play, Effect.succeed(before(1.1)), { within: 0.6 });
    }
    return sign.at;
  });

/** Take or give back the commander role, at the command post sign of the main base. */
export const command = (play: Play, take: boolean) =>
  Effect.gen(function* () {
    const skill = take ? "take the commander role" : "leave the commander role";
    const [x, y, z] = yield* toSign(play);
    // The board is above the foot of the sign, where its place is.
    yield* aim(play, [x, y + 1.1, z]);
    yield* play.act("wait 400", "hold f 1500");
    yield* expect(
      play,
      skill,
      seatOf(play),
      ({ me, holder }) => (holder === me) === take,
      ({ me, holder }) =>
        holder === 0
          ? "no player is commander"
          : `player ${holder} is commander${holder === me ? " (you)" : ""}`,
    );
  });

// --- soldiers ----------------------------------------------------------------

const CHEST = 1.2;
const TRIES = 10;

const soldierOf = (play: Play, wanted: (thing: Near) => boolean) =>
  Effect.gen(function* () {
    const body = yield* play.body;
    const found = nearest(
      body,
      yield* play.world,
      (thing) => thing.what === "soldier" && !thing.riding && !thing.player && wanted(thing),
    );
    return found;
  });

/**
 * The top item of the commanding menu on the soldier under the crosshair:
 * Recruit, or Remove from group for one the player has. The menu decides what
 * it offers when it opens, so a try is: walk up, look at the soldier, open the
 * menu, take the top item, and ask the server whether the group changed.
 */
const onSoldier = (
  play: Play,
  skill: string,
  item: "recruit" | "remove",
  wanted: (thing: Near) => boolean,
  so: (recruits: number) => boolean,
) =>
  Effect.gen(function* () {
    let top: string | undefined;
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      const soldier = yield* soldierOf(play, wanted);
      if (soldier === undefined) {
        return yield* new SkillFailed({ skill, message: "no such soldier on foot within 60 m" });
      }
      const where = soldierOf(play, wanted).pipe(
        Effect.map((found): Place => found?.at ?? soldier.at),
      );
      // They may be on the move, or behind something: another try takes the next one.
      const beside = yield* walk(play, where, { within: 2.5, sprint: true, seconds: 20 }).pipe(
        Effect.as(true),
        Effect.catchTag("SkillFailed", () => Effect.succeed(false)),
      );
      if (!beside) continue;
      // The report has a soldier once a second: on one who walks, the menu opens beside them.
      const before = yield* where;
      yield* Effect.sleep(1100);
      const at = yield* where;
      if (distance(before, at) > 0.5) continue;
      yield* aim(play, [at[0], at[1] + CHEST, at[2]]);
      yield* play.act("key grave", "wait 450", "turn 0 -160 200", "wait 250");
      // Aimed past the soldier, the wheel's top item is another order: that one is not given.
      top = yield* play.look(`${skill}-${attempt}`, wheelTop);
      if (top !== undefined && top !== item) {
        if (top !== "no_menu") yield* play.act("key grave", "wait 300");
        continue;
      }
      yield* play.act("click left 150");
      const { ok, value } = yield* until(play.player, ({ group }) => so(group?.recruits ?? 0), 2.5);
      yield* play.note({ what: "check", skill, ok, attempt, recruits: value.group?.recruits ?? 0 });
      if (ok) return attempt;
    }
    const picture = yield* play.see(`failed-${skill.replaceAll(" ", "-")}`);
    return yield* new SkillFailed({
      skill,
      message: `the group did not change in ${TRIES} tries${top === undefined ? "" : `, the wheel's top item read '${top}'`}; picture ${picture}`,
    });
  });

/** Take the nearest soldier of the commander's squads into the player's own group. */
export const recruit = (play: Play) =>
  Effect.gen(function* () {
    const before = (yield* play.player).group?.recruits ?? 0;
    return yield* onSoldier(
      play,
      "recruit",
      "recruit",
      (thing) => (thing.squad ?? "") !== "" && thing.recruited !== true,
      (recruits) => recruits > before,
    );
  });

/** Let the nearest soldier the player has recruited go again. */
export const dismiss = (play: Play) =>
  Effect.gen(function* () {
    const before = (yield* play.player).group?.recruits ?? 0;
    if (before === 0) {
      return yield* new SkillFailed({ skill: "dismiss", message: "the player has no recruit" });
    }
    return yield* onSoldier(
      play,
      "dismiss",
      "remove",
      (thing) => thing.recruited === true,
      (recruits) => recruits < before,
    );
  });

// --- vehicles ----------------------------------------------------------------

const vehicleOf = (play: Play) => play.player.pipe(Effect.map((player) => player.vehicle ?? null));

/** Get into the driver's seat of the nearest vehicle whose name holds the words. */
export const board = (play: Play, name: string) =>
  Effect.gen(function* () {
    const vehicle = nearest(
      yield* play.body,
      yield* play.world,
      (thing) =>
        thing.what === "vehicle" && (thing.name ?? "").toLowerCase().includes(name.toLowerCase()),
    );
    if (vehicle === undefined) {
      return yield* new SkillFailed({ skill: "board", message: `no '${name}' within 60 m` });
    }
    const [x, y, z] = vehicle.at;
    const ahead = ((vehicle.heading ?? 0) * Math.PI) / 180;
    // The driver's door is on the left: beside the middle of a jeep, further on at a truck.
    for (const on of [0, 1.1, 0.7]) {
      const seat: Place = [x + on * Math.sin(ahead), y + 0.9 + on, z + on * Math.cos(ahead)];
      const door: Place = [seat[0] - 1.9 * Math.cos(ahead), y, seat[2] + 1.9 * Math.sin(ahead)];
      yield* walk(play, Effect.succeed(door), { within: 0.8 });
      yield* aim(play, seat);
      yield* play.act("wait 300", "key f 150");
      if ((yield* until(vehicleOf(play), (now) => now !== null, 4)).ok) break;
    }
    yield* expect(
      play,
      "board",
      vehicleOf(play),
      (now) => now !== null,
      (now) => (now === null ? "the player is on foot" : `in ${now.name}`),
      1,
    );
    // Sitting down and starting the engine take the game this long.
    yield* Effect.sleep(3000);
  });

/** Get out on the driver's side: the way out is offered while one looks down beside the door. */
export const alight = (play: Play) =>
  Effect.gen(function* () {
    yield* play.act("up w", "hold space 800");
    for (const look of ["turn -700 250 400", "turn 500 0 300", "turn -900 150 400"]) {
      yield* play.act(look, "wait 400", "key f 150");
      if ((yield* until(vehicleOf(play), (now) => now === null, 2.5)).ok) break;
    }
    yield* expect(
      play,
      "alight",
      vehicleOf(play),
      (now) => now === null,
      (now) => (now === null ? "on foot" : `still in ${now.name} at ${now.speed} m/s`),
      1,
    );
    yield* Effect.sleep(1500);
  });

/** The squad as the report has it now; it fails when the squad is gone. */
export const squadOf = (play: Play, id: string) =>
  play.world.pipe(
    Effect.flatMap(({ squads }) => {
      const squad = squads.find((one) => one.id === id);
      return squad?.at
        ? Effect.succeed({ ...squad, at: squad.at })
        : Effect.fail(new SkillFailed({ skill: "follow", message: `no squad ${id} in the world` }));
    }),
  );

/** Beside a squad, in metres, on foot and in a vehicle. */
const BESIDE = 12;

/**
 * Go after a squad, along its own track, until it is at a place and the player
 * beside it, on foot. The squad found the way; the player only has to keep to it.
 * With a task, it also ends when the squad loses that task on the way (`lost`).
 */
export const follow = (
  play: Play,
  id: string,
  place: Place,
  near: number,
  seconds: number,
  task?: string,
) =>
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis;
    const track = yield* play.track(id);
    const squad = squadOf(play, id).pipe(
      Effect.tap(({ at }) =>
        Effect.sync(() => {
          const last = track.at(-1);
          if (last === undefined || distance(last, at) > 4) track.push(at);
        }),
      ),
    );
    const began = yield* play.body;
    const gaps = track.map((point) => distance(began.at, point));
    let next = Math.max(0, gaps.indexOf(Math.min(...gaps)));
    const ahead = Effect.gen(function* () {
      const { at: leader } = yield* squad;
      const { at } = yield* play.body;
      while (next < track.length - 1 && distance(at, track[next] ?? at) < 5) next++;
      return track[next] ?? leader;
    });
    while (true) {
      const { at: leader, task: has } = yield* squad;
      const left = Math.round(distance((yield* play.body).at, leader));
      const took = Math.round(((yield* Clock.currentTimeMillis) - start) / 1000);
      const there = distance(leader, place) < near;
      if (left <= BESIDE && there) return { seconds: took, left, lost: false };
      if (task !== undefined && has !== task && !there) return { seconds: took, left, lost: true };
      if (took > seconds) {
        return yield* new SkillFailed({
          skill: "follow",
          message: `after ${took} s ${id} is ${Math.round(distance(leader, place))} m from the place and ${left} m from the player`,
        });
      }
      if (left <= BESIDE) yield* Effect.sleep(500);
      // A squad on the march is as fast as a player who only runs.
      else
        yield* walk(play, ahead, { within: 5, sprint: true, seconds: Math.max(5, seconds - took) });
    }
  });

// --- leaving -----------------------------------------------------------------

/** Exit to the main menu the way a player does. The session is over then: `pnpm player down`. */
export const leave = (play: Play) =>
  Effect.gen(function* () {
    yield* play.act("key esc", "wait 900", ...click(152, 692), "wait 900");
    yield* play.see("leave", { width: 640 });
    yield* play.act("key enter 200");
    const gone = play.player.pipe(
      Effect.as(false),
      Effect.catchTag("NotReady", () => Effect.succeed(true)),
    );
    yield* expect(
      play,
      "leave",
      gone,
      (left) => left,
      (left) => (left ? "the player is off the server" : "the player is still on the server"),
      15,
    );
  });
