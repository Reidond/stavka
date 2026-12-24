import { serverNow } from "@stavka/app/view/format";
import {
  filterSessions,
  noLiveSessions,
  noMatchingSessions,
  SERVER_FAILED,
  sessionGroups,
} from "@stavka/app/view/session";
import { STOP_ALL_AI, STOP_FAILED, STOPPED_NEXT, stoppedView } from "@stavka/app/view/stop";
import { Effect } from "effect";
import { Flag } from "effect/cli";

import { Operator } from "../client";
import { define } from "../command";
import { failure } from "../failure";
import { confirm, emit } from "../output";
import { blocks, section } from "../text";
import { sessionsTable } from "./session-text";

export const sessionsList = define({
  path: ["sessions", "list"],
  page: "Sessions",
  control: "the live sessions and session history on the dashboard",
  summary: "Sessions with their mode, link, tick age, groups and AI grant",
  details: [
    "Live sessions come first, followed by disconnected sessions and ended missions.",
    "With no live session it says so when the game server has failed, as the page does.",
    "The session id and faction of a row are the arguments of every `stavka session` command.",
  ],
  config: {
    search: Flag.String("search").pipe(
      Flag.withDescription("Filter by session, mission, map or faction, including live sessions"),
      Flag.withDefault(""),
    ),
  },
  run: ({ search }) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const list = yield* operator.call((api) => api.sessions.list());
      const shown = filterSessions(list.sessions, search);
      // As on the Sessions page: with no live session, a game server that failed is said first.
      const host =
        search.trim() === "" && sessionGroups(shown).live.length === 0
          ? yield* operator.call((api) => api.host.status()).pipe(Effect.orElseSucceed(() => null))
          : null;
      const serverFailed = host?.reachable === true && host.server.state === "failed";
      yield* emit({ ...list, sessions: shown }, ({ sessions }) => {
        if (search.trim() !== "" && sessions.length === 0) return noMatchingSessions;
        const now = serverNow();
        const { live, disconnected, ended } = sessionGroups(sessions);
        return blocks(
          live.length === 0
            ? search.trim() === ""
              ? serverFailed
                ? `${SERVER_FAILED.title}. ${SERVER_FAILED.description}`
                : `No live sessions. ${noLiveSessions}`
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

export const sessionsStopAi = define({
  path: ["sessions", "stop-ai"],
  page: "Sessions",
  control: "the Stop all AI button (also in the top bar of every other page)",
  summary: "Stop all AI: revoke the grants of every session at once",
  details: [
    "Asks for confirmation unless --yes. The game goes on: to end a match, use `stavka session end` or `stavka host stop`.",
    "Every session is asked at once and has 5 seconds to answer. One that does not is named with what its grant had used, the others have stopped, and the exit code is 1.",
    "A grant made while this runs is ended if its session took it before the stop, and stands if it came after.",
  ],
  confirms: true,
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      yield* confirm(STOP_ALL_AI);
      const result = yield* operator
        .call((api) => api.sessions.stopAll())
        .pipe(
          Effect.mapError((error) =>
            error.kind === "failure"
              ? failure(
                  error.kind,
                  error.code,
                  error.message,
                  error.hint === undefined ? STOP_FAILED : `${error.hint} ${STOP_FAILED}`,
                )
              : error,
          ),
        );
      const { failed, done } = stoppedView(result);
      yield* emit(result, () =>
        blocks(
          failed === null ? null : section(failed.title, failed.lines.join("\n")),
          done === null ? null : section(done.title, done.lines.join("\n")),
          STOPPED_NEXT,
        ),
      );
      if (failed !== null) {
        return yield* failure("failure", "AI_NOT_STOPPED", `${failed.title}.`, STOP_FAILED);
      }
    }),
});
