// A Tear host over the running deployment: one trial is one game session
// (`session_id` and faction) on the shared stack. Every action is one HTTP
// request to the app's public surface, as the game or as a person.
import { host } from "@anomaly/tear/mbt";

import {
  type Bearer,
  type Broken,
  FACTION,
  type Fault,
  type HttpReply,
  type Identity,
  ITS_ROW,
  type ScriptEntry,
  type Stack,
  stavka,
  type TakenCall,
  withoutClock,
} from "./stack.ts";
import type { Detail } from "./wire.ts";

/**
 * One request. The host fills in what only it knows: the trial's `session_id`
 * in a game body, `{session}` in an operator path, and `expires_at_ms` from an
 * `expires_in_ms` the test gives relative to now.
 */
export type Call =
  | {
      readonly as: "game";
      readonly call: "connect" | "map" | "tick" | "disconnect";
      readonly body: Readonly<Record<string, unknown>>;
      /** The side that sends it, in a host of several factions; the body's `faction` is replaced. */
      readonly faction?: string;
      readonly identity?: Identity;
      readonly bearer?: Bearer;
    }
  | {
      readonly as: "operator";
      readonly method: "GET" | "PUT" | "POST" | "DELETE";
      readonly path: string;
      readonly body?: Readonly<Record<string, unknown>>;
      /** The side whose `{session}` the path names, in a host of several factions. */
      readonly faction?: string;
      readonly identity?: Identity;
      readonly bearer?: Bearer;
      /** While this request is on its way, the Commander's session of this side does not work. */
      readonly broken?: { readonly faction: string; readonly how: Fault };
      /** While it is on its way, the session it is for cannot write its row in the list of sessions. */
      readonly unlisted?: true;
    }
  /** The Durable Objects of every side stop and start again from their storage (`Stack.evict`). */
  | { readonly as: "evict"; readonly faction?: never }
  /**
   * The clock of the stack moves forward, in a host made with `moves`. An alarm
   * set before still comes after the real time it was set for: the next tick,
   * or an interval of a fraction of a second, has the Commander look again. The
   * timers do not move with it: with a provider call open over the jump, the
   * next call may never reach the provider, which does not happen in real time.
   */
  | { readonly as: "clock"; readonly seconds: number; readonly faction?: never }
  /** One after the other, as over minutes of a game; the reply is the first refusal, or the last. */
  | { readonly as: "series"; readonly calls: ReadonlyArray<Call>; readonly faction?: never }
  /**
   * Lets wall-clock time pass (a grant's expiry) and the Commander's alarms run: nothing is sent.
   * `provider` first scripts what the provider answers the trial's next model calls
   * (`ai-script.mjs`), for a tier whose deadline is shorter than a step: a sergeant's call is
   * cancelled after 2 s. `lateAlarmsMs`: from now the platform runs the inference service's alarms
   * that much late, as Cloudflare says its own can be (`stack-process.mjs`, "Alarm"): a call the
   * Commander makes meanwhile waits for one and is not sent.
   */
  | {
      readonly as: "wait";
      readonly ms: number;
      readonly provider?: ReadonlyArray<ScriptEntry>;
      readonly lateAlarmsMs?: number;
    };

export interface Trial {
  readonly stack: Stack;
  readonly session: string;
  /** The factions of the session this trial plays: one, or both sides of one game. */
  readonly factions: ReadonlyArray<string>;
  /** What the last settle ended on; `null` once something was sent since. */
  settled: string | null;
  readonly openedAt: number;
  /** Whether a look opens every match of the session (`Snap.matches`). */
  readonly opensMatches: boolean;
  /** Whether a look reads what the general's tier has spent (`Snap.spentUsd`). */
  readonly readsSpend: boolean;
  /** The scripted provider answers of the trial, dropped when it closes. */
  readonly scripted: number[];
}

/** What the owner's war room shows of the trial's session, without wall-clock values. */
export interface Snap {
  readonly status: number;
  readonly detail: unknown;
  readonly debrief: unknown;
  /**
   * Whether the trial has lasted the 15 s after which the Commander sends a command without a
   * receipt again. No command of the trial can be due for that before.
   */
  readonly resendDue: boolean;
  /** How long the session means to stay `degraded` from when it went there; `null` when it is not. */
  readonly degradedForMs: number | null;
  /** The model calls the trial's script took (`provider` of a `wait`); no service of the test sees them. */
  readonly scripted: ReadonlyArray<TakenCall>;
  /** Every match so far by its epoch, as the owner opens it, in a host made with `matches`. */
  readonly matches: Readonly<Record<number, HttpReply>>;
  /** The epochs of the list of matches that are over, read two at a time to its end, in such a host. */
  readonly listed: ReadonlyArray<number>;
  /**
   * What the general's tier has spent, those of earlier trials included, in a host made with
   * `spend`. It is read after all of the above, and only grows: a cap above it was not reached.
   */
  readonly spentUsd: number;
  /** Every faction's view, by faction, in a host of several factions; the first is also above. */
  readonly sides: Readonly<Record<string, { readonly detail: unknown; readonly debrief: unknown }>>;
}

const sessionPath = (trial: Trial, faction = trial.factions[0] ?? FACTION): string =>
  `/sessions/${trial.session}/factions/${faction}`;

const degradedFor = (detail: unknown): number | null => {
  const pause = (
    detail as { summary?: { degraded?: { since_ms: number; until_ms: number } | null } } | null
  )?.summary?.degraded;
  return pause == null ? null : pause.until_ms - pause.since_ms;
};

/** `commandResendMs` of the Commander: a command with no receipt is sent again after this long. */
const RESEND_MS = 15_000;

/** `DELETE`: "Stop all AI" (`packages/operator-api/README.md`). */
export const STOP_ALL = "/sessions/grants";

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The list of sessions without those of the process's earlier trials. */
const ownSessions = (trial: Trial, body: unknown): unknown => {
  const { sessions } = body as { readonly sessions?: ReadonlyArray<{ session_id: string }> };
  return { sessions: sessions?.filter((row) => row.session_id === trial.session) };
};

/** The answer of "Stop all AI" without the sessions of the process's earlier trials. */
const ownStops = (trial: Trial, body: unknown): unknown => {
  const { stopped, not_stopped } = body as {
    readonly stopped: ReadonlyArray<{ readonly summary: { readonly session_id: string } }>;
    readonly not_stopped: ReadonlyArray<{ readonly session_id: string }>;
  };
  return {
    stopped: stopped.filter((each) => each.summary.session_id === trial.session),
    not_stopped: not_stopped.filter((each) => each.session_id === trial.session),
  };
};

const brokenBy = (trial: Trial, call: Call): Broken[] => {
  if (call.as !== "operator") return [];
  const { broken, unlisted } = call;
  const faction = call.faction ?? trial.factions[0] ?? FACTION;
  return [
    ...(broken === undefined
      ? []
      : [{ named: [trial.session, broken.faction], how: broken.how } as const]),
    ...(unlisted === undefined
      ? []
      : [{ named: [trial.session, faction, ITS_ROW], how: "fails" } as const]),
  ];
};

/** The requests go out together, and what they say is broken is so until all are answered. */
const sendAll = async (trial: Trial, calls: ReadonlyArray<Call>): Promise<HttpReply[]> => {
  const broken = calls.flatMap((call) => brokenBy(trial, call));
  if (broken.length > 0) await trial.stack.broken(broken);
  const replies = await Promise.all(calls.map((call) => send(trial, call)));
  if (broken.length > 0) await trial.stack.broken([]);
  return replies;
};

/** Replies lose their wall-clock fields, so a replay of the same steps reads the same. */
const send = async (trial: Trial, call: Call): Promise<HttpReply> => {
  const { status, body } = await request(trial, call);
  const own =
    call.as !== "operator" || status !== 200
      ? body
      : call.path === "/sessions"
        ? ownSessions(trial, body)
        : call.path === STOP_ALL
          ? ownStops(trial, body)
          : body;
  return { status, body: withoutClock(own) };
};

const request = async (trial: Trial, call: Call): Promise<HttpReply> => {
  trial.settled = null;
  if (call.as === "series") {
    let last: HttpReply = { status: 0, body: null };
    for (const each of call.calls) {
      last = await request(trial, each);
      if (last.status >= 400) break;
    }
    return last;
  }
  if (call.as === "evict") return trial.stack.evict().then(() => ({ status: 0, body: null }));
  if (call.as === "clock") {
    if (trial.stack.clock === null) throw new Error("the clock of this host does not move");
    trial.stack.clock.forward(call.seconds);
    return Promise.resolve({ status: 0, body: null });
  }
  if (call.as === "wait") {
    const scripted =
      call.provider === undefined
        ? Promise.resolve()
        : trial.stack.scriptModelCalls(call.provider).then((ids) => {
            trial.scripted.push(...ids);
          });
    const held =
      call.lateAlarmsMs === undefined
        ? Promise.resolve()
        : trial.stack
            .inference("GET", "/v1/tiers", undefined, undefined, call.lateAlarmsMs)
            .then(() => undefined);
    return Promise.all([scripted, held])
      .then(() => sleep(call.ms))
      .then(() => ({ status: 0, body: null }));
  }
  const auth = {
    ...(call.identity === undefined ? {} : { identity: call.identity }),
    ...(call.bearer === undefined ? {} : { bearer: call.bearer }),
  };
  if (call.as === "game") {
    return trial.stack.game(
      call.call,
      {
        ...call.body,
        session_id: trial.session,
        ...(call.faction === undefined ? {} : { faction: call.faction }),
      },
      auth,
    );
  }
  let body: Record<string, unknown> | undefined;
  if (call.body !== undefined) {
    const { expires_in_ms: expiresIn, ...rest } = call.body;
    body =
      typeof expiresIn === "number"
        ? { ...rest, expires_at_ms: trial.stack.now() + expiresIn }
        : rest;
  }
  return trial.stack.operator(
    call.method,
    call.path.replace("{session}", sessionPath(trial, call.faction)),
    body,
    auth,
  );
};

const observeSide = async (trial: Trial, faction: string) => {
  const [detail, debrief] = await Promise.all([
    trial.stack.operator("GET", sessionPath(trial, faction)),
    trial.stack.operator("GET", `${sessionPath(trial, faction)}/debrief`),
  ]);
  return {
    status: detail.status,
    degradedForMs: detail.status === 200 ? degradedFor(detail.body) : null,
    detail: detail.status === 200 ? withoutClock(detail.body) : null,
    debrief: debrief.status === 200 ? withoutClock(debrief.body) : null,
  };
};

/** Every match of the session, the running one's epoch included, each opened by its epoch. */
const openMatches = async (trial: Trial, detail: unknown): Promise<Snap["matches"]> => {
  const summary = (detail as { summary?: { mission_epoch: number } } | null)?.summary;
  if (!trial.opensMatches || summary === undefined) return {};
  const epochs = Array.from({ length: summary.mission_epoch }, (_, at) => at + 1);
  const answers = await Promise.all(
    epochs.map((epoch) => trial.stack.operator("GET", `${sessionPath(trial)}/matches/${epoch}`)),
  );
  return Object.fromEntries(
    answers.map(({ status, body }, at) => [epochs[at], { status, body: withoutClock(body) }]),
  );
};

const listMatches = async (trial: Trial, detail: unknown): Promise<ReadonlyArray<number>> => {
  if (!trial.opensMatches || detail === null) return [];
  const epochs: number[] = [];
  for (let before: number | null = null; ;) {
    const from: string = before === null ? "" : `&before=${before}`;
    const page = await trial.stack.operator("GET", `${sessionPath(trial)}/matches?limit=2${from}`);
    if (page.status !== 200) return epochs;
    const { matches, next } = page.body as {
      readonly matches: ReadonlyArray<{ readonly mission_epoch: number }>;
      readonly next: number | null;
    };
    epochs.push(...matches.map((match) => match.mission_epoch));
    if (next === null) return epochs;
    before = next;
  }
};

const spentUsd = async (trial: Trial): Promise<number> => {
  if (!trial.readsSpend) return 0;
  const { body } = await trial.stack.operator("GET", "/models/usage");
  const { rows } = body as { rows: ReadonlyArray<{ tier: string; spend_usd: number }> };
  return rows
    .filter((row) => row.tier === "stavka/commander")
    .reduce((sum, row) => sum + row.spend_usd, 0);
};

const observe = async (trial: Trial): Promise<Snap> => {
  const [views, scripted] = await Promise.all([
    Promise.all(trial.factions.map((faction) => observeSide(trial, faction))),
    trial.stack.callsTakenBy(trial.scripted),
  ]);
  const first = views[0]!;
  return {
    ...first,
    scripted,
    matches: await openMatches(trial, first.detail),
    listed: await listMatches(trial, first.detail),
    spentUsd: await spentUsd(trial),
    resendDue: trial.stack.now() - trial.openedAt >= RESEND_MS,
    sides: Object.fromEntries(
      trial.factions.map((faction, index) => [
        faction,
        { detail: views[index]!.detail, debrief: views[index]!.debrief },
      ]),
    ),
  };
};

const debriefOf = ({ body }: HttpReply): unknown => (body as { debrief?: unknown } | null)?.debrief;

/** The session's own log is rewritten by looks that change nothing; it is not progress. */
const progress = async (trial: Trial): Promise<string> => {
  const [snap, calls] = await Promise.all([observe(trial), trial.stack.modelCalls()]);
  const sides = Object.values(snap.sides).map((side) => {
    const detail = side.detail as { notes?: unknown } | null;
    return [{ ...detail, notes: undefined }, side.debrief];
  });
  return JSON.stringify([sides, calls, Object.values(snap.matches).map(debriefOf)]);
};

/** How long a trial that is over waits for its model calls. */
const CALLS_END_MS = 10_000;

/**
 * Waits until no model call of the trial's sessions is open. The stand-in
 * answers all of them once the trial's fake service is gone, but the general is
 * asked once more after an answer that fails its schema, and a disconnect
 * starts a debrief. Such a call would reach the next trial's service, which
 * does not know it, and end there at the most it can cost.
 */
const callsEnd = async (trial: Trial): Promise<void> => {
  const deadline = Date.now() + CALLS_END_MS;
  while (Date.now() < deadline) {
    const sides = await Promise.all(trial.factions.map((faction) => observeSide(trial, faction)));
    const open = sides.some(({ detail, debrief }) => {
      const { decisions } = (detail ?? { decisions: [] }) as Pick<Detail, "decisions">;
      const written = debrief as { readonly status: string } | null;
      return decisions.some(({ status }) => status === "pending") || written?.status === "writing";
    });
    if (!open) return;
    await sleep(20);
  }
};

/**
 * The deployment as one host. `commanderVars` are the Commander's tuning
 * variables for this test's stack. A test that declares the fake service
 * `llm` gets every model call of the trial as an open call on it. `moves`: a
 * test can move the clock of the stack forward. `matches`: every look opens
 * every match of the session and reads their list, too. `spend`: and reads what
 * the general's tier has spent.
 */
export const stavkaHost = (
  commanderVars: Readonly<Record<string, string>> = {},
  factions: ReadonlyArray<string> = [FACTION],
  moves = false,
  matches = false,
  spend = false,
) =>
  host<Trial, Call, HttpReply, Snap>({
    async open(ctx) {
      const stack = await stavka(commanderVars, moves);
      await stack.modelCallsTo(ctx.services["llm"] ?? null);
      return {
        stack,
        session: stack.nextSession(),
        factions,
        settled: null,
        openedAt: stack.now(),
        opensMatches: matches,
        readsSpend: spend,
        scripted: [],
      };
    },
    act: async (trial, call) => (await sendAll(trial, [call]))[0]!,
    // Requests of one round are on the wire together, as a tick and an owner's click can be.
    round: sendAll,
    async settle(trial) {
      trial.settled = await trial.stack.quiet(() => progress(trial), trial.settled);
    },
    observe,
    async close(trial) {
      await trial.stack.modelCallsTo(null);
      if (trial.scripted.length > 0) await trial.stack.clearScript(trial.scripted);
      // A disconnect stops the session's alarms; the next trial has its own session.
      for (const faction of trial.factions) {
        const detail = await trial.stack.operator("GET", sessionPath(trial, faction));
        const summary = (detail.body as { summary?: { mission_epoch?: unknown } } | null)?.summary;
        if (detail.status !== 200 || typeof summary?.mission_epoch !== "number") continue;
        await trial.stack.game("disconnect", {
          protocol_version: 1,
          session_id: trial.session,
          faction,
          mission_epoch: summary.mission_epoch,
          reason: "trial_over",
        });
      }
      await callsEnd(trial);
    },
  });
