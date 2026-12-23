import { Console, Effect, type FileSystem, type Path, type Scope } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { measure } from "./eye";
import { type Failure, SkillFailed, Usage } from "./failure";
import { mapHeader, wheelTop } from "./glance";
import { type Body, openPlay, type Play } from "./play";
import { bearing, distance, type Near, type Place, turnTo, type World } from "./report";
import { perform, scenarios } from "./scenarios";
import { down, up } from "./session";
import {
  alight,
  board,
  command,
  deploy,
  dismiss,
  follow,
  GROUPS,
  type GroupName,
  join,
  leave,
  map,
  recruit,
  respawn,
  type Side,
  tasks,
} from "./skills";
import { aim, toPlace, turn, walk } from "./steer";
import { watch } from "./watch";

export interface PlayerCommand {
  readonly takes: string;
  readonly does: string;
  readonly run: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<
    void,
    Failure,
    Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >;
}

const number = (word: string | undefined, what: string) => {
  const value = Number(word);
  return word === undefined || word.trim() === "" || !Number.isFinite(value)
    ? Effect.fail(new Usage({ message: `${what} is a number, not '${word ?? ""}'` }))
    : Effect.succeed(value);
};

const metres = (value: number) => `${Math.round(value * 10) / 10} m`;

/** Where something is, seen from the player: how far, and how far to turn to face it. */
const from = (body: Body, place: Place) => {
  const to = bearing(body.at, place);
  const turn = Math.round(turnTo(body.looks, to));
  return `${metres(distance(body.at, place))} at ${Math.round(to)} (turn ${turn > 0 ? "+" : ""}${turn})`;
};

const nearby = (body: Body, thing: Near) => {
  const who =
    thing.what === "soldier"
      ? [
          thing.faction,
          "soldier",
          thing.player ? `player ${thing.player}` : "",
          thing.squad ? `of ${thing.squad}` : "",
          thing.recruited ? "(recruited)" : "",
          thing.riding ? "in a vehicle" : "",
        ]
      : thing.what === "vehicle"
        ? [thing.name]
        : ["commander's sign"];
  return `  ${who.filter(Boolean).join(" ")}: ${from(body, thing.at)}`;
};

export const describe = (body: Body, world: World) => {
  const { player } = body;
  const seat = world.commander[player.faction] ?? 0;
  const group = player.group;
  return [
    `player ${player.id}, ${player.faction}, ${group === null ? "no group" : `group ${group.id}${group.leader ? ", leads it" : ""}, ${group.recruits} recruited`}, ${seat === player.id ? "IS the commander" : seat === 0 ? "no player is commander" : `player ${seat} is commander`}`,
    `at ${body.at.map((value) => Math.round(value * 10) / 10).join(" ")}, looks at ${Math.round(body.looks)}, ${Math.round(body.up)} up, ${player.vehicle ? `in ${player.vehicle.name} heading ${Math.round(player.vehicle.heading)} at ${Math.round(player.vehicle.speed * 3.6)} km/h` : "on foot"}`,
    ...world.tasks
      .filter((task) => task.faction === player.faction)
      .map((task) => `task ${task.id}, ${task.state}: ${from(body, task.at)}`),
    ...world.squads
      .filter((squad) => squad.faction === player.faction)
      .map(
        (squad) =>
          `squad ${squad.id}, ${squad.phase}, ${squad.alive} alive, task ${squad.task || "none"}${squad.at ? `: ${from(body, squad.at)}` : ""}`,
      ),
    ...(world.near.length > 0 ? ["within 60 m:"] : []),
    ...world.near
      .toSorted((one, other) => distance(body.at, one.at) - distance(body.at, other.at))
      .slice(0, 12)
      .map((thing) => nearby(body, thing)),
  ].join("\n");
};

/** A skill as a command: it opens the session, plays, and says how it went. */
const plays =
  (skill: (play: Play, args: ReadonlyArray<string>) => Effect.Effect<string, Failure>) =>
  (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const play = yield* openPlay;
      yield* Console.log(yield* skill(play, args));
    });

const oneOf = <const Word extends string>(
  word: string | undefined,
  words: ReadonlyArray<Word>,
  what: string,
) => {
  const found = words.find((one) => one === word);
  return found === undefined
    ? Effect.fail(
        new Usage({ message: `${what} is one of ${words.join(", ")}, not '${word ?? ""}'` }),
      )
    : Effect.succeed(found);
};

const SIDES: ReadonlyArray<Side> = ["US", "USSR"];
const GROUP_NAMES = Object.keys(GROUPS) as ReadonlyArray<GroupName>;

export const commands: Readonly<Record<string, PlayerCommand>> = {
  up: {
    takes: "[RUN] [SERVER PARAMETER...]",
    does: "start a test server of your own and the game on it, and record; about two minutes",
    run: ([run, ...parameters]) => up(run, parameters),
  },
  down: {
    takes: "",
    does: "end the recording, write its timeline and stills, stop the game and the server",
    run: () => down,
  },
  see: {
    takes: "[NAME] [WIDTH] [X,Y,W,H]",
    does: "a picture of the display, 1280 wide unless you say; prints its path",
    run: ([name = "look", width, area]) =>
      Effect.gen(function* () {
        const play = yield* openPlay;
        const size = width === undefined ? undefined : yield* number(width, "WIDTH");
        const parts = area?.split(",").map(Number);
        if (
          parts !== undefined &&
          (parts.length !== 4 || parts.some((n) => !Number.isInteger(n)))
        ) {
          return yield* new Usage({ message: "an area is X,Y,W,H in points of 1920x1080" });
        }
        const [x = 0, y = 0, w = 0, h = 0] = parts ?? [];
        yield* Console.log(
          yield* play.see(name, {
            ...(size === undefined ? {} : { width: size }),
            ...(parts === undefined ? {} : { area: { x, y, width: w, height: h } }),
          }),
        );
      }),
  },
  act: {
    takes: "STEP...",
    does: "keyboard and mouse, each argument one step ('hold w 1500' 'turn 300 0 200' 'click')",
    run: (steps) =>
      Effect.gen(function* () {
        if (steps.length === 0) {
          return yield* new Usage({
            message: "act takes steps; `host/bin/game-client act` lists them",
          });
        }
        const play = yield* openPlay;
        const done = yield* play.act(...steps);
        yield* Console.log(done.map(({ step, took_ms }) => `${step}: ${took_ms} ms`).join("\n"));
      }),
  },
  know: {
    takes: "",
    does: "what the test server says about you, your side's tasks and squads, and what is near",
    run: () =>
      Effect.gen(function* () {
        const play = yield* openPlay;
        yield* Console.log(describe(yield* play.body, yield* play.world));
      }),
  },
  watch: {
    takes: "SECONDS",
    does: "only what changes meanwhile: tasks, squads, who holds a base, who commands; other commands work beside it",
    run: ([seconds]) =>
      Effect.gen(function* () {
        const lasts = yield* number(seconds, "SECONDS");
        yield* plays((play) => watch(play, lasts))([]);
      }),
  },
  turn: {
    takes: "BEARING [UP]",
    does: "look at a compass bearing, and that many degrees up",
    run: ([to, up]) =>
      Effect.gen(function* () {
        const play = yield* openPlay;
        yield* turn(
          play,
          yield* number(to, "BEARING"),
          up === undefined ? undefined : yield* number(up, "UP"),
        );
      }),
  },
  aim: {
    takes: "X Y Z",
    does: "look at a point of the world",
    run: ([x, y, z]) =>
      Effect.gen(function* () {
        const play = yield* openPlay;
        yield* aim(play, [yield* number(x, "X"), yield* number(y, "Y"), yield* number(z, "Z")]);
      }),
  },
  walk: {
    takes: "X Z [WITHIN]",
    does: "run to a point of the world, to within so many metres (1.5)",
    run: ([x, z, within]) =>
      Effect.gen(function* () {
        const play = yield* openPlay;
        const place = toPlace(yield* number(x, "X"), yield* number(z, "Z"));
        const near = within === undefined ? 1.5 : yield* number(within, "WITHIN");
        const went = yield* walk(play, place, { within: near });
        yield* Console.log(
          `there: ${went.left} m away after ${went.seconds} s, ${went.detours} detours`,
        );
      }),
  },
  join: {
    takes: "US|USSR GROUP",
    does: `choose a side and a group: ${GROUP_NAMES.join(", ")}`,
    run: ([side, group]) =>
      Effect.gen(function* () {
        const [of, as] = [
          yield* oneOf(side, SIDES, "a side"),
          yield* oneOf(group, GROUP_NAMES, "a group"),
        ];
        yield* plays((play) => join(play, of, as).pipe(Effect.as(`${of}, ${as}; next: deploy`)))(
          [],
        );
      }),
  },
  deploy: {
    takes: "",
    does: "go into the world at the main base",
    run: plays((play) => deploy(play).pipe(Effect.as("deployed"))),
  },
  respawn: {
    takes: "",
    does: "give this life up in the game's menu and deploy again; about 25 seconds",
    run: plays((play) => respawn(play).pipe(Effect.as("deployed again"))),
  },
  map: {
    takes: "open|close",
    does: "open or close the map, and say whom it names as commander",
    run: ([word]) =>
      Effect.gen(function* () {
        const open = (yield* oneOf(word, ["open", "close"], "map")) === "open";
        yield* plays((play) =>
          map(play, open).pipe(Effect.map((header) => (open ? `commander: ${header}` : "closed"))),
        )([]);
      }),
  },
  tasks: {
    takes: "",
    does: "open the map's objectives list and count its tasks",
    run: plays((play) =>
      Effect.gen(function* () {
        const rows = yield* tasks(play);
        return `${rows} task(s) in the list; commander: ${yield* play.ask(mapHeader)}`;
      }),
    ),
  },
  commander: {
    takes: "take|leave",
    does: "take the commander role at the sign of the main base, or give it back",
    run: ([word]) =>
      Effect.gen(function* () {
        const take = (yield* oneOf(word, ["take", "leave"], "commander")) === "take";
        yield* plays((play) =>
          command(play, take).pipe(Effect.as(take ? "you are the commander" : "given back")),
        )([]);
      }),
  },
  recruit: {
    takes: "",
    does: "take the nearest soldier of a Stavka squad into your group, one on foot",
    run: plays((play) => recruit(play).pipe(Effect.map((tries) => `recruited, try ${tries}`))),
  },
  dismiss: {
    takes: "",
    does: "let the nearest soldier you recruited go again",
    run: plays((play) => dismiss(play).pipe(Effect.map((tries) => `dismissed, try ${tries}`))),
  },
  board: {
    takes: "NAME",
    does: "get into the driver's seat of the nearest vehicle whose name holds NAME",
    run: ([name]) =>
      name === undefined
        ? Effect.fail(
            new Usage({ message: "board takes a part of the vehicle's name; `know` lists them" }),
          )
        : plays((play) => board(play, name).pipe(Effect.as("in the driver's seat")))([]),
  },
  alight: {
    takes: "",
    does: "stop and get out",
    run: plays((play) => alight(play).pipe(Effect.as("on foot"))),
  },
  follow: {
    takes: "SQUAD X Z",
    does: "run after a Stavka squad until it is within 100 m of a point and you are beside it",
    run: ([squad, x, z]) =>
      Effect.gen(function* () {
        const place: Place = [yield* number(x, "X"), 0, yield* number(z, "Z")];
        yield* plays((play) =>
          follow(play, squad ?? "", place, 100, 600).pipe(
            Effect.map((went) => `there: ${went.left} m from it after ${went.seconds} s`),
          ),
        )([]);
      }),
  },
  scenario: {
    takes: "NAME...",
    does: `play it through and say pass or fail: ${Object.keys(scenarios).join(", ")}`,
    run: (names) =>
      Effect.gen(function* () {
        const known = Object.keys(scenarios);
        if (names.length === 0) {
          return yield* new Usage({
            message: Object.entries(scenarios)
              .map(([name, { does }]) => `${name}: ${does}`)
              .join("\n"),
          });
        }
        for (const name of names) yield* oneOf(name, known, "a scenario");
        const play = yield* openPlay;
        for (const name of names) {
          const scenario = scenarios[name];
          if (scenario === undefined || (yield* perform(play, name, scenario))) continue;
          return yield* new SkillFailed({ skill: "scenario", message: `${name} did not pass` });
        }
      }),
  },
  eye: {
    takes: "DIRECTORY [MODEL]",
    does: "how well the quick eye reads the commanding wheel on pictures with known answers",
    run: ([directory, model]) =>
      directory === undefined
        ? Effect.fail(
            new Usage({ message: "eye takes a directory of pictures with an answers.json" }),
          )
        : measure(directory, wheelTop, model).pipe(Effect.flatMap(Console.log)),
  },
  leave: {
    takes: "",
    does: "exit to the game's main menu; then `down`",
    run: plays((play) => leave(play).pipe(Effect.as("off the server; next: down"))),
  },
};

const width = Math.max(
  ...Object.entries(commands).map(([name, { takes }]) => name.length + takes.length + 1),
);

export const usage = [
  'player: play the real game on a test server of your own (host/README.md, "Playing it")',
  "",
  ...Object.entries(commands).map(
    ([name, { takes, does }]) => `  ${`${name} ${takes}`.padEnd(width)}  ${does}`,
  ),
].join("\n");
