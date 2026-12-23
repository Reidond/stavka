import { serverNow } from "@stavka/app/view/format";
import {
  filterSessions,
  noLiveSessions,
  noMatchingSessions,
  sessionGroups,
} from "@stavka/app/view/session";
import { Effect } from "effect";
import { Flag } from "effect/unstable/cli";

import { Operator } from "../client";
import { define } from "../command";
import { emit } from "../output";
import { blocks, section } from "../text";
import { sessionsTable } from "./session-text";

export const sessionsList = define({
  path: ["sessions", "list"],
  page: "Sessions",
  control: "the live sessions and session history on the dashboard",
  summary: "Sessions with their mode, link, tick age, groups and AI grant",
  details: [
    "Live sessions come first, followed by disconnected sessions and ended missions.",
    "The session id and faction of a row are the arguments of every `stavka session` command.",
  ],
  config: {
    search: Flag.string("search").pipe(
      Flag.withDescription("Filter by session, mission, map or faction, including live sessions"),
      Flag.withDefault(""),
    ),
  },
  run: ({ search }) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const list = yield* operator.call((api) => api.sessions.list());
      yield* emit({ ...list, sessions: filterSessions(list.sessions, search) }, ({ sessions }) => {
        if (search.trim() !== "" && sessions.length === 0) return noMatchingSessions;
        const now = serverNow();
        const { live, disconnected, ended } = sessionGroups(sessions);
        return blocks(
          live.length === 0
            ? search.trim() === ""
              ? `No live sessions. ${noLiveSessions}`
              : null
            : section(`Live sessions (${live.length})`, sessionsTable(live, now)),
          disconnected.length === 0
            ? null
            : section(`Disconnected (${disconnected.length})`, sessionsTable(disconnected, now)),
          ended.length === 0
            ? null
            : section(`Mission ended (${ended.length} ended)`, sessionsTable(ended, now)),
        );
      });
    }),
});
