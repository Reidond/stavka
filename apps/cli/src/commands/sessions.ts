import { Effect } from "effect";

import { Operator } from "../client";
import { define } from "../command";
import { emit } from "../output";
import { blocks, section } from "../text";
import { sessionsTable } from "./session-text";

export const sessionsList = define({
  path: ["sessions", "list"],
  page: "Sessions",
  control: "the Sessions and Mission ended tables",
  summary: "Sessions with their mode, link, tick age, groups and AI grant",
  details: [
    "Running missions come first, ended ones below, as on the page.",
    "The session id and faction of a row are the arguments of every `stavka session` command.",
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const list = yield* operator.call((api) => api.sessions.list());
      yield* emit(list, ({ sessions }) => {
        const now = Date.now();
        const running = sessions.filter((summary) => !summary.mission_ended);
        const ended = sessions.filter((summary) => summary.mission_ended);
        return blocks(
          running.length === 0
            ? `${sessions.length === 0 ? "No sessions" : "No running sessions"}. A session appears here when a game server with the Stavka addon connects. AI stays off until you grant it.`
            : section(`Sessions (${running.length} running)`, sessionsTable(running, now)),
          ended.length === 0
            ? null
            : section(`Mission ended (${ended.length} ended)`, sessionsTable(ended, now)),
        );
      });
    }),
});
