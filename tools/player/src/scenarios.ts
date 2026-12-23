import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { Clock, Console, Effect } from "effect";

import { type Failure, SkillFailed } from "./failure";
import { type GameLog, logFrom, says } from "./gamelog";
import { mapHeader } from "./glance";
import { type Play, playDirectory } from "./play";
import { distance, type World } from "./report";
import {
  command,
  deploy,
  dismiss,
  expect,
  follow,
  join as joinSide,
  map,
  recruit,
  squadOf,
  tasks,
  toSign,
  until,
} from "./skills";

/**
 * What a player meets of Stavka in a match, played through. Every check is
 * either the test server's own log or report, or the picture; a scenario
 * passes when all of them hold.
 */

const SIDE = "US";

/** A check that fails for a reason already filed: said, and not counted against the scenario. */
interface Known {
  readonly check: string;
  readonly saw: string;
  readonly issue: string;
}

export interface Scenario {
  readonly does: string;
  readonly play: (play: Play) => Effect.Effect<ReadonlyArray<Known>, Failure>;
}

const ownTasks = (play: Play) =>
  play.world.pipe(Effect.map((world) => world.tasks.filter(({ faction }) => faction === SIDE)));

/** Stavka's first task and the squad it recruited for it; the server's script waits for a player at the sign. */
const firstTask = (play: Play) =>
  Effect.gen(function* () {
    yield* toSign(play);
    const [task] = yield* expect(
      play,
      "a task of the commander's",
      ownTasks(play),
      (list) => list.length > 0,
      (list) => (list.length > 0 ? list.map(({ id }) => id).join(" ") : "the side has no task"),
      60,
    );
    const { value } = yield* until(play.world, ({ squads }) => squads.length > 0, 30);
    const squad = value.squads.find(({ faction }) => faction === SIDE);
    if (task === undefined || squad === undefined) {
      return yield* new SkillFailed({ skill: "first task", message: "Stavka sent no squad" });
    }
    return { task, squad };
  });

/** Keep the map open until the server says that the seat changes hands: its header must follow. */
const headerFollows = (play: Play, server: GameLog, line: RegExp, reads: "AI" | "AI (Stavka)") =>
  Effect.gen(function* () {
    yield* map(play, true);
    yield* says(play, server, `the seat changes, to ${reads}`, line, 420);
    yield* expect(
      play,
      `the open map changes to ${reads}`,
      play.ask(mapHeader),
      (header) => header === reads,
      (header) => `the map's commander line is "${header}"`,
      3,
    );
    yield* map(play, false);
  });

export const scenarios: Readonly<Record<string, Scenario>> = {
  arrive: {
    does: "choose a side and a group, deploy, find the commander's task and Stavka's name on the map",
    play: (play) =>
      Effect.gen(function* () {
        yield* joinSide(play, SIDE, "assault");
        yield* deploy(play);
        yield* firstTask(play);
        const shown = yield* tasks(play);
        yield* play.see("task-list");
        const wanted = (yield* ownTasks(play)).length;
        yield* expect(
          play,
          "the list shows the side's tasks",
          Effect.succeed(shown),
          (rows) => rows === wanted,
          (rows) => `${rows} in the list, ${wanted} on the server`,
        );
        const { ok, value } = yield* until(
          play.ask(mapHeader),
          (header) => header === "AI (Stavka)",
          3,
        );
        yield* play.see("map-header", { area: { x: 1520, y: 40, width: 400, height: 110 } });
        yield* play.act("key j", "wait 400");
        yield* map(play, false);
        yield* expect(
          play,
          "the map names Stavka",
          Effect.succeed(value),
          () => ok,
          (header) => `the header reads "${header}"`,
        );
        return [];
      }),
  },
  role: {
    does: "take the commander role at the sign and give it back",
    play: (play) =>
      Effect.gen(function* () {
        const { squad } = yield* firstTask(play);
        const log = yield* logFrom(play);
        yield* command(play, true);
        yield* says(play, log, "Stavka steps back", /HQ squads US: suspended \(/);
        yield* says(
          play,
          log,
          "no crew at work",
          /PASS the first tick with a player in the seat carries/,
        );
        yield* says(play, log, "held long enough", /HELD long enough/, 60);
        yield* command(play, false);
        yield* says(play, log, "Stavka has the seat again", /PASS the seat is Stavka's again/, 15);
        yield* says(play, log, "Stavka is in control", /HQ squads US: Stavka is in control again/);
        yield* expect(
          play,
          "no check of the server's failed",
          log.text.pipe(Effect.map((text) => text.match(/\] FAIL .*/)?.[0])),
          (failed) => failed === undefined,
          (failed) => failed ?? `none failed; ${squad.id} is in the world`,
        );
        return [];
      }),
  },
  recruit: {
    does: "take one of the commander's soldiers into the player's group and let them go",
    play: (play) =>
      Effect.gen(function* () {
        yield* expect(
          play,
          "a soldier of Stavka's on foot",
          play.world.pipe(
            Effect.map(({ near }) =>
              near.filter((one) => one.squad && !one.riding && !one.player && !one.recruited),
            ),
          ),
          (list) => list.length > 0,
          (list) => `${list.length} within 60 m`,
          150,
        );
        const log = yield* logFrom(play);
        yield* recruit(play);
        const line = yield* says(
          play,
          log,
          "Stavka lets the soldier go",
          /a player recruited 1 of sq-\S+'s soldiers; \d+ stay/,
        );
        const id = line?.match(/sq-[A-Z]+-\d+/)?.[0] ?? "";
        const goesOn = (when: string) =>
          expect(
            play,
            `the others are Stavka's ${when}`,
            squadOf(play, id),
            ({ phase, alive }) =>
              alive > 0 && ["moving", "holding", "idle", "leased"].includes(phase),
            ({ phase, alive, task }) => `${id}: ${alive} alive, ${phase}, task ${task || "none"}`,
          );
        yield* Effect.sleep(3000);
        yield* play.see("recruited");
        yield* goesOn("while a player has one");
        yield* dismiss(play);
        yield* Effect.sleep(3000);
        yield* goesOn("after the player let go");
        return [];
      }),
  },
  escort: {
    does: "go with the commander's squad, on foot, to the place of its task",
    play: (play) =>
      Effect.gen(function* () {
        yield* firstTask(play);
        /** The nearest squad on its way to a task: to this one, or to any. */
        const marching = (wanted?: string) =>
          Effect.gen(function* () {
            const { at } = yield* play.body;
            const near = (world: World) =>
              world.squads
                .flatMap((one) =>
                  one.faction === SIDE &&
                  one.phase === "moving" &&
                  one.at &&
                  (wanted === undefined || one.task === wanted)
                    ? [{ ...one, at: one.at }]
                    : [],
                )
                .toSorted((one, other) => distance(at, one.at) - distance(at, other.at));
            const { value } = yield* until(play.world, (world) => near(world).length > 0, 60);
            const [squad] = near(value);
            const task = value.tasks.find(({ id }) => id === squad?.task);
            if (squad === undefined || task === undefined) {
              return yield* new SkillFailed({
                skill: "escort",
                message: `no squad goes on foot to ${wanted ?? "a task"}`,
              });
            }
            return { squad, task };
          });
        let { squad, task } = yield* marching();
        let took = 0;
        while (true) {
          const went = yield* follow(play, squad.id, task.at, NEAR_TASK, 480 - took, task.id);
          took += went.seconds;
          if (!went.lost) break;
          // A squad that cannot go on leaves its task, and the commander sends another.
          ({ squad, task } = yield* marching(task.id));
        }
        yield* play.see("at-the-task");
        yield* expect(
          play,
          "the squad and the player are at the task",
          Effect.all({ squad: squadOf(play, squad.id), body: play.body }),
          (now) =>
            distance(now.squad.at, task.at) < NEAR_TASK &&
            distance(now.body.at, task.at) < NEAR_TASK + 15,
          (now) =>
            `${squad.id} ${Math.round(distance(now.squad.at, task.at))} m and the player ${Math.round(distance(now.body.at, task.at))} m from ${task.id} after ${took} s`,
        );
        return [];
      }),
  },
  notices: {
    does: "read each popup about who commands the side, and the commander and the intent on the map; only on `up RUN -stavkaSmokeHqNotice 1 -stavkaSmokeHqNoticeSpeed 1`, straight after it, and 25 minutes long",
    play: (play) =>
      Effect.gen(function* () {
        const server = yield* logFrom(play);
        const client = yield* logFrom(play, "client");
        yield* joinSide(play, SIDE, "assault");
        yield* deploy(play);
        yield* headerFollows(play, server, /the US map header reads AI \(Stavka\)/, "AI (Stavka)");
        for (const [index, { title, detail, intent, holder }] of NOTICES.entries()) {
          const due = new RegExp(`\\[StavkaHqNoticeSmoke\\] step .*: ${title}\\.`);
          yield* says(play, server, `notice ${index + 1} is due`, due, 600);
          // The first may be due while the player is still in the menus: it comes 30 s later then.
          const told = new RegExp(
            `HQ notice to this player \\(${SIDE}\\): ${title}\\. (.*?)\\r?$`,
            "m",
          );
          yield* says(play, client, `notice ${index + 1} is shown`, told, index === 0 ? 45 : 5);
          yield* expect(
            play,
            `the second line of notice ${index + 1}`,
            client.text.pipe(Effect.map((text) => told.exec(text)?.[1])),
            (line) => line === detail,
            (line) => `the client has "${line ?? "nothing"}", wanted "${detail}"`,
          );
          yield* Effect.sleep(1500);
          yield* play.see(`notice-${index + 1}`, { width: 1920 });
          yield* expect(
            play,
            `the intent after notice ${index + 1}`,
            client.text.pipe(Effect.map((text) => [...text.matchAll(INTENT)].at(-1)?.[1])),
            (line) => line === intent,
            (line) => `the client has "${line ?? "nothing"}", wanted "${intent}"`,
          );
          // The run's pretended player has no name for the header to show.
          if (holder === "a player") continue;
          yield* map(play, true);
          yield* play.see(`header-${index + 1}`, { area: HEADER_AREA });
          yield* map(play, false);
          if (index !== 2) continue;
          const later = yield* logFrom(play);
          yield* headerFollows(play, later, /the US map header is the game's own again/, "AI");
        }
        yield* says(play, server, "the server's own run", /NoticeSmoke\] DONE passed/, 300);
        yield* expect(
          play,
          "no intent once the model stays away",
          client.text.pipe(Effect.map((text) => [...text.matchAll(INTENT)].at(-1)?.[1])),
          (line) => line === "",
          (line) => `the client still has "${line ?? "nothing"}"`,
        );
        yield* expect(
          play,
          "the player heard nothing else",
          client.text.pipe(Effect.map((text) => text.match(/HQ notice to this player/g)?.length)),
          (count) => count === NOTICES.length,
          (count) => `${count ?? 0} notices, ${NOTICES.length} expected`,
        );
        return [];
      }),
  },
};

/** What the acceptance run `-stavkaSmokeHqNotice 1` makes the client say, in its order, and the intent the map shows then. */
const NOTICES = [
  {
    holder: "Stavka",
    title: "Stavka's AI commands your side",
    detail: "Take Laruns, then the relay on the hill.",
    intent: "Take Laruns, then the relay on the hill.",
  },
  {
    holder: "a player",
    title: "Stavka's AI has handed over command",
    detail: "It returns if the commander steps down or is relieved by vote (player list).",
    intent: "",
  },
  {
    holder: "Stavka",
    title: "Stavka's AI commands your side again",
    detail: "Hold what we have; build a base toward Levie (north).",
    intent: "Hold what we have; build a base toward Levie (north).",
  },
];
const INTENT = /HQ intent for this player \(US\): (.*?)\r?$/gm;
/** The map's header at the top right: the flags, the commander and the intent under it. */
const HEADER_AREA = { x: 1480, y: 20, width: 440, height: 260 };

/** At a base: the area a squad seizes it in reaches about this far from its middle. */
const NEAR_TASK = 60;

/** Play a scenario and leave its result beside the session's log. */
export const perform = (play: Play, name: string, scenario: Scenario) =>
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis;
    yield* play.note({ what: "scenario", name, begins: true });
    const result = yield* scenario.play(play).pipe(
      Effect.map((known) => ({ pass: true, known, failed: undefined })),
      Effect.catch((error) =>
        Effect.succeed({
          pass: false,
          known: [],
          failed: `${error._tag === "SkillFailed" ? `${error.skill}: ` : ""}${error.message}`,
        }),
      ),
    );
    const seconds = Math.round(((yield* Clock.currentTimeMillis) - start) / 1000);
    yield* play.note({ what: "scenario", name, ...result, seconds });
    writeFileSync(
      join(playDirectory(play.session.run), `result-${name}.json`),
      `${JSON.stringify({ scenario: name, run: play.session.run, started_utc_ms: start, seconds, ...result }, null, 2)}\n`,
    );
    yield* Console.log(
      [
        `${result.pass ? "PASS" : "FAIL"} ${name} (${seconds} s)${result.failed === undefined ? "" : `: ${result.failed}`}`,
        ...result.known.map(
          ({ check, saw, issue }) => `  known failure: ${check}: ${saw} (${issue})`,
        ),
      ].join("\n"),
    );
    return result.pass;
  });
