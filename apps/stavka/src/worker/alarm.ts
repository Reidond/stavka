import type { SessionSummary } from "@stavka/commander-api";
import {
  bridgeStopMessage,
  bridgeStops,
  RESTARTS_COST,
  restartsTitle,
  SCRIPT_ERRORS,
  scriptErrorsSoFar,
  scriptErrorText,
  type ServerStatus,
} from "@stavka/host-api";
import { Clock, Duration, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { type Alarm, AppApi, type Trouble } from "../api";
import { pauseCause, withoutGrantText } from "../ui/pause-view";
import { HostAgent } from "./host-agent";
import { Commander, describeFailure } from "./upstream";

const SESSIONS_TIMEOUT = Duration.seconds(15);
/**
 * How long an error in the addon's scripts is news: half the time the owner's
 * monitor waits for a good run, so an error that does not come back mails nobody.
 */
const SCRIPT_ERROR_NEWS_MS = 5 * 60_000;
/**
 * How long a server that Podman started again is news, and a grant that ran out
 * in a match: longer than the owner's monitor waits, so one crash, which dropped
 * every player, or the end of the models' play mails once.
 */
const NEWS_SECONDS = 15 * 60;

const about = (name: string, message: string): Trouble => ({
  name,
  session: null,
  message,
  since_ms: null,
});

/**
 * What is wrong with a session whose grant should have a model at work, or
 * `null` for one nobody waits for: no grant, one past its expiry, one for a
 * mission that has ended, or a session the owner switched to the rules. An
 * expiry in the middle of a match is news first, for as long as that match runs.
 * Of a grant for one mission the Commander does not say whether the owner chose
 * the rules or the budget ran out, so a used-up one counts until it is revoked,
 * and the expiry of one is news under the rules too.
 */
const sessionTroubles = (summary: SessionSummary, now: number): ReadonlyArray<Trouble> | null => {
  const { grant, faction } = summary;
  if (
    grant === null ||
    grant.rules === true ||
    (summary.mission_ended && grant.later_missions !== true)
  ) {
    return null;
  }
  const session = { session_id: summary.session_id, faction };
  const name = `${summary.session_id}, ${faction}`;
  if (grant.expires_at_ms <= now) {
    const news =
      summary.connected &&
      !summary.mission_ended &&
      grant.mission_epoch === summary.mission_epoch &&
      now - grant.expires_at_ms < NEWS_SECONDS * 1000;
    if (!news) return null;
    const message = `${name}: the grant ran out in the middle of the match. ${withoutGrantText(summary)} Revoke it to go on without a model.`;
    return [{ name: "grant", session, message, since_ms: grant.expires_at_ms }];
  }
  if (grant.ended === "spent" || grant.requests_used >= grant.request_budget) {
    const message = `${name}: the grant's ${grant.request_budget} requests are used up. No model commands until you renew it; revoke it to go on with the rules.`;
    return [{ name: "grant", session, message, since_ms: null }];
  }
  if (grant.ended !== undefined) {
    const message = `${name}: the grant does not cover this mission. No model commands until you renew it.`;
    return [{ name: "grant", session, message, since_ms: null }];
  }
  // Between two matches there is nothing to hear from the session.
  if (summary.mission_ended) return [];
  // Under a grant with budget the rules play only where the owner chose them.
  if (summary.mode === "rule") return null;
  const troubles: Array<Trouble> = [];
  // A refused session counts as connected until its last tick is a minute old.
  if (!summary.connected || summary.refusal !== undefined) {
    troubles.push({
      name: "session",
      session,
      message: `${name}: ${
        summary.refusal === undefined
          ? "the game has stopped sending"
          : `the game was refused: ${summary.refusal.message}`
      }.`,
      since_ms: summary.last_tick_at_ms,
    });
  }
  if (summary.degraded != null) {
    troubles.push({
      name: "model",
      session,
      message: `${name}: no model commands: ${pauseCause(summary.degraded, "commander")}`,
      since_ms: summary.degraded.since_ms,
    });
  }
  if (summary.sergeants_suspended != null) {
    troubles.push({
      name: "sergeants",
      session,
      message: `${name}: the squads' fast model is off: ${pauseCause(summary.sergeants_suspended, "sergeant")}`,
      since_ms: summary.sergeants_suspended.since_ms,
    });
  }
  return troubles;
};

/** By the host's clock, which also wrote the time of the error. */
const scriptTroubles = (server: ServerStatus): ReadonlyArray<Trouble> => {
  const errors = server.script_errors;
  const last = errors?.last;
  if (errors == null || last?.at_ms == null) return [];
  return server.checked_at_ms - last.at_ms > SCRIPT_ERROR_NEWS_MS
    ? []
    : [
        {
          ...about("scripts", `${SCRIPT_ERRORS}. The last one: ${scriptErrorText(last)}`),
          so_far: scriptErrorsSoFar(errors),
        },
      ];
};

/** A server that crashed and runs again; its uptime is since the last time. */
const restartTroubles = ({ restarts, uptime_seconds: up }: ServerStatus): ReadonlyArray<Trouble> =>
  restarts == null || restarts === 0 || up === null || up >= NEWS_SECONDS
    ? []
    : [about("crash", `${restartsTitle(restarts)}. ${RESTARTS_COST}`)];

const notRunning = ({ state }: ServerStatus): Trouble =>
  about("server", `The game server is not running: ${state}.`);

const hostTroubles = Effect.gen(function* () {
  const host = yield* HostAgent;
  const server = yield* host.call((agent) => agent.server.status());
  const troubles =
    server.state === "running"
      ? [
          ...bridgeStops(server).map((stop) => about("bridge", bridgeStopMessage(stop))),
          ...scriptTroubles(server),
          ...restartTroubles(server),
        ]
      : [notRunning(server)];
  // `doctor` looks at the whole host and may take too long: only the disk is unknown then.
  const disk = yield* host
    .call((agent) => agent.observe.doctor())
    .pipe(
      Effect.map(({ findings }) => findings.find(({ name }) => name === "disk")),
      Effect.orElseSucceed(() => undefined),
    );
  return disk === undefined || disk.status === "ok"
    ? troubles
    : [...troubles, about("disk", `The game host's disk: ${disk.message}.`)];
}).pipe(
  Effect.catch((failure) =>
    Effect.succeed([about("host", `The game host does not answer: ${failure.message}`)]),
  ),
);

/**
 * A new game process has a new mission epoch, which ends a grant for one
 * mission: once it has connected, no session is watched. Of the host only the
 * crash is then news, also one after which the server stays down, and not that
 * the host does not answer or that the owner stopped the server.
 */
const crashTroubles = Effect.gen(function* () {
  const host = yield* HostAgent;
  const server = yield* host.call((agent) => agent.server.status());
  return server.state === "failed" ? [notRunning(server)] : restartTroubles(server);
}).pipe(Effect.catch(() => Effect.succeed([])));

/** Whether a game is connected or was in the last 15 minutes: one that crashed counts as gone a minute after its last tick. */
const playedLately = (
  { connected, mission_ended, last_tick_at_ms }: SessionSummary,
  now: number,
): boolean =>
  connected ||
  (!mission_ended && last_tick_at_ms !== null && now - last_tick_at_ms < NEWS_SECONDS * 1000);

/** The host is asked only while a session is watched or a game played lately: without one, a stopped server is no trouble. */
export const checkAlarm = Effect.gen(function* () {
  const commander = yield* Commander;
  const checked_at_ms = yield* Clock.currentTimeMillis;
  const { sessions } = yield* commander.operator
    .listSessions()
    .pipe(Effect.timeout(SESSIONS_TIMEOUT));
  const watched = [];
  const troubles: Array<Trouble> = [];
  for (const summary of sessions) {
    const found = sessionTroubles(summary, checked_at_ms);
    if (found === null) continue;
    watched.push({ session_id: summary.session_id, faction: summary.faction });
    troubles.push(...found);
  }
  if (watched.length > 0) troubles.unshift(...(yield* hostTroubles));
  else if (sessions.some((summary) => playedLately(summary, checked_at_ms))) {
    troubles.push(...(yield* crashTroubles));
  }
  return { checked_at_ms, watched, troubles } satisfies Alarm;
}).pipe(
  Effect.catch((error) =>
    Effect.gen(function* () {
      yield* Effect.logError(`commander call failed: ${describeFailure(error)}`);
      const checked_at_ms = yield* Clock.currentTimeMillis;
      const troubles = [about("commander", "The Commander does not answer: no session can go on.")];
      return { checked_at_ms, watched: [], troubles } satisfies Alarm;
    }),
  ),
);

export const AlarmHandlersLive = HttpApiBuilder.group(AppApi, "alarm", (handlers) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<Commander | HostAgent>();
    return handlers.handle("get", () => Effect.provideContext(checkAlarm, services));
  }),
);
