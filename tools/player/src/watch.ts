import { Clock, Console, Effect } from "effect";

import type { Play } from "./play";
import type { World } from "./report";

/** Everything the report says that is worth a line when it changes, by what it is about. */
const facts = (world: World): ReadonlyMap<string, string> =>
  new Map([
    ...Object.entries(world.commander).map(
      ([side, holder]) => [`commander ${side}`, holder ? `player ${holder}` : "no player"] as const,
    ),
    ...world.bases.map(
      ({ name, faction, at }) =>
        [`base ${name} at ${Math.round(at[0])} ${Math.round(at[2])}`, faction] as const,
    ),
    ...world.tasks.map(
      ({ id, state, assignees }) => [`task ${id}`, `${state}, ${assignees} on it`] as const,
    ),
    ...world.squads.flatMap(({ id, phase, task, alive }) => [
      [`squad ${id}`, `${phase}, ${task || "no task"}`] as const,
      [`squad ${id} alive`, `${alive}`] as const,
    ]),
  ]);

/** Print what changes in the match while it lasts, a line each, with the time. */
export const watch = (play: Play, seconds: number) =>
  Effect.gen(function* () {
    const end = (yield* Clock.currentTimeMillis) + seconds * 1000;
    let before = facts(yield* play.world);
    let lines = 0;
    while ((yield* Clock.currentTimeMillis) < end) {
      yield* Effect.sleep(500);
      const world = yield* play.world;
      const now = facts(world);
      const at = new Date(world.utc * 1000).toISOString().slice(11, 19);
      for (const about of new Set([...before.keys(), ...now.keys()])) {
        const [was, is] = [before.get(about) ?? "none", now.get(about) ?? "none"];
        if (was === is) continue;
        lines++;
        yield* Console.log(`${at} ${about}: ${was} -> ${is}`);
      }
      before = now;
    }
    return `${lines} change(s) in ${seconds} s`;
  });
