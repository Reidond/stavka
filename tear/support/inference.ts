// A Tear host over the private inference service, reached two ways, as
// production reaches it:
//
// - the owner's Models page actions (mapping, caps, probe, usage) through the
//   app's operator API, `/api/operator/models/*`, behind Access;
// - model calls (`POST /v1/classify`, `POST /v1/decide`) over the inference
//   Worker's own contract, as the Commander sends them over its `INFERENCE`
//   service binding (`packages/inference-api/README.md`).
//
// What the provider answers is part of each action: the action scripts the
// Workers AI stand-in for the calls its request causes, which it names with a
// marker the test puts into `state` or `input`. One trial shares the stack
// with the trials before it, so it starts from the stack's own mapping and
// reports usage relative to what it found.
import { host } from "@anomaly/tear/mbt";

import {
  type HttpReply,
  type ModelCall,
  type ScriptEntry,
  type Stack,
  stavka,
  withoutClock,
} from "./stack.ts";

export type Tier = "stavka/sergeant" | "stavka/commander" | "stavka/heavy";
export const TIER_NAMES: ReadonlyArray<Tier> = [
  "stavka/sergeant",
  "stavka/commander",
  "stavka/heavy",
];

/** Every string `{trial}` in an action is replaced by the trial's own prefix. */
export const TRIAL = "{trial}";

interface RequestCall {
  readonly method: "GET" | "POST" | "PUT";
  readonly path: string;
  readonly body?: unknown;
  /** Scripted before the request is sent, in order. */
  readonly upstream?: ReadonlyArray<ScriptEntry>;
  /** A text only this request's model calls contain; the reply lists those calls. */
  readonly marker?: string;
  /** Texts that have no place in a Worker's log; the reply says which of them are in one. */
  readonly secrets?: ReadonlyArray<string>;
  /**
   * The reply is `late` when it arrives after this many milliseconds, and the
   * time the machine kept the Worker from running (`Stack.lostTime`).
   */
  readonly withinMs?: number;
  /**
   * The reply is `early` when it is a `timeout` that arrives before this many
   * milliseconds. Not for a request sent after one with its marker was answered:
   * that one may share the end of a call that is out, or get the stored result.
   */
  readonly notBeforeMs?: number;
  /** Inference only: the caller drops the request after this long (status 0). */
  readonly giveUpAfterMs?: number;
  /**
   * Inference only: the alarm that sends its call comes this much late. The
   * reply is read when it has come.
   */
  readonly lateAlarmMs?: number;
  /** With `lateAlarmMs`: only the alarm that sends its repair is late. */
  readonly lateRepair?: true;
  /** Inference only: the first alarm that the service sets for this request never comes. */
  readonly alarmLost?: true;
  /** The service restarts once the provider has this request's call, if it makes one. */
  readonly restart?: boolean;
}

export type Call =
  /** The inference Worker's contract, as a service binding sends it. */
  | ({ readonly as: "inference" } & RequestCall)
  /** The owner on the app's operator API (`/api/operator` is prefixed). */
  | ({ readonly as: "operator" } & RequestCall)
  /**
   * The owner sets one tier's daily cap to today's spend on that tier plus
   * `aboveUsd`, or to 0 when `aboveUsd` is negative, keeping every model: a
   * save without a probe.
   */
  | { readonly as: "cap"; readonly tier: Tier; readonly aboveUsd: number }
  /**
   * The owner saves the mapping `first` and, `gapMs` later, `second`, as from a
   * second tab or the CLI while the first save may still be probing. The
   * reply's status is the second save's; its body is both, `[first, second]`.
   */
  | {
      readonly as: "saves";
      readonly first: unknown;
      readonly second: unknown;
      readonly gapMs: number;
      /** Scripted before the first save is sent: the answers to its probes. */
      readonly upstream?: ReadonlyArray<ScriptEntry>;
    }
  | { readonly as: "wait"; readonly ms: number };

export interface Reply {
  /** The HTTP status; 0 for a wait. */
  readonly status: number;
  /** The body without wall-clock fields and with the trial's prefix as `{trial}`. */
  readonly body: unknown;
  /** The model calls the stand-in received for this request's marker, or while it ran. */
  readonly upstream: ReadonlyArray<Pick<ModelCall, "model" | "length" | "limits" | "closed">>;
  readonly late: boolean;
  readonly early?: true;
  /** The `secrets` of the call that a Worker has logged. */
  readonly logged?: ReadonlyArray<string>;
  /** What a `reset_at_ms` in the body names; `null` when there is none. */
  readonly opens: "next midnight" | "another time" | null;
}

export interface UsageDelta {
  readonly calls: number;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly spend_nano_usd: number;
}

export type Spent = Pick<UsageDelta, "calls" | "spend_nano_usd">;

export interface SavedTier {
  readonly model: string;
  /** Left out unless the host was made with `caps: true`. */
  readonly daily_spend_cap_usd?: number;
  /** The status of the probe that allowed the model. */
  readonly probe: string | null;
}

export interface Snap {
  /** Usage since the trial opened, by `<day> <tier> <model>`. */
  readonly usage: Readonly<Record<string, UsageDelta>>;
  /** What probes used since then, on any model. */
  readonly probes: Spent;
  /** Of both, the calls whose cost was never learned: nobody read their answer. */
  readonly lost: Spent;
  /** Calls the service's timer did not start, since then (`detached_calls`). */
  readonly notStarted: number;
  /** The mapping as `GET /models/tiers` shows it. */
  readonly tiers: Readonly<Record<Tier, SavedTier | null>>;
  /**
   * Per tier, what today's spend may still grow by before calls are refused,
   * in nano-dollars, at most `HEADROOM_LIMIT`: 0 once the spend has reached
   * the cap (the service's own comparison); `null` while unmapped.
   */
  readonly headroom: Readonly<Record<Tier, number | null>>;
  /**
   * Per provider, the outcome of the last call or probe sent to it
   * (`credentials.providers`), for the providers this trial sent one to: what
   * an earlier trial left there is not shown, so a replay sees what the first
   * run saw.
   */
  readonly providers: Readonly<Record<string, string>>;
  /** The same providers for which the page has a time they last answered (`last_ok_at_ms`). */
  readonly answered: ReadonlyArray<string>;
}

/** Headroom is reported up to one dime, so a cap far above the spend reads the same in every trial. */
export const HEADROOM_LIMIT = 100_000_000;

export interface Trial {
  readonly stack: Stack;
  readonly prefix: string;
  readonly baseline: ReadonlyMap<string, UsageDelta>;
  readonly probesBefore: Spent;
  readonly lostBefore: Spent;
  readonly notStartedBefore: number;
  /** Per provider, its observation when the trial opened. */
  readonly observed: ReadonlyMap<string, string>;
  /** The markers of the requests that ended. */
  readonly ended: Set<string>;
}

const NANO = 1_000_000_000;
/** How long the end of a cancelled call may take to reach the provider. */
const CANCELLED_WITHIN_MS = 200;
/** Time a machine lost in which one of two requests sent together may have missed the other's call. */
const STOOD_STILL_MS = 300;
/** How long a call may take to be sent by its alarm, or to end, on a slow machine too. */
const CALL_WITHIN_MS = 2000;
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
/** Waits until the calls that the provider has received are as `done` wants them. */
const seenCalls = async (
  trial: Trial,
  marker: string | null,
  after: number,
  done: (calls: ReadonlyArray<ModelCall>) => boolean,
): Promise<void> => {
  const until = Date.now() + CALL_WITHIN_MS;
  while (!done((await trial.stack.modelCallsWith(marker, after)).calls) && Date.now() < until) {
    await sleep(5);
  }
};
const DAY_MS = 86_400_000;
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const today = (): string => utcDay(Date.now());

const opensAt = (body: unknown): Reply["opens"] => {
  const at = (body as { reset_at_ms?: number | null } | null)?.reset_at_ms ?? null;
  if (at === null) return null;
  const left = at - Date.now();
  return at % DAY_MS === 0 && left > 0 && left <= DAY_MS ? "next midnight" : "another time";
};

interface UsageRow extends UsageDelta {
  readonly day: string;
  readonly tier: Tier;
  readonly model: string;
}

/**
 * Usage as the Models page reads it, by a range of days that ends today (from
 * yesterday, for a trial that runs over midnight); spend in whole nano-dollars.
 */
const readUsage = async (
  stack: Stack,
): Promise<{
  readonly rows: ReadonlyArray<UsageRow>;
  readonly probes: Spent;
  readonly lost: Spent;
}> => {
  const range = `from=${utcDay(Date.now() - DAY_MS)}&to=${today()}`;
  const reply = await stack.operator("GET", `/models/usage?${range}`);
  if (reply.status !== 200) throw new Error(`usage answered ${reply.status}`);
  const { rows, probes, lost } = reply.body as Record<
    "rows" | "probes",
    ReadonlyArray<Record<string, unknown>>
  > & { readonly lost: Record<string, unknown> };
  const nano = (row: Record<string, unknown>) => Math.round((row["spend_usd"] as number) * NANO);
  return {
    rows: rows.map((row) => ({
      day: row["day"] as string,
      tier: row["tier"] as Tier,
      model: row["model"] as string,
      calls: row["calls"] as number,
      input_tokens: row["input_tokens"] as number,
      output_tokens: row["output_tokens"] as number,
      spend_nano_usd: nano(row),
    })),
    probes: {
      calls: probes.reduce((sum, row) => sum + (row["calls"] as number), 0),
      spend_nano_usd: probes.reduce((sum, row) => sum + nano(row), 0),
    },
    lost: { calls: lost["calls"] as number, spend_nano_usd: nano(lost) },
  };
};

const since = (now: Spent, before: Spent): Spent => ({
  calls: now.calls - before.calls,
  spend_nano_usd: now.spend_nano_usd - before.spend_nano_usd,
});

const usageKey = (row: UsageRow): string => `${row.day} ${row.tier} ${row.model}`;

type Mapping = Record<Tier, { model: string; daily_spend_cap_usd: number } | null>;

type SavedMapping = Record<
  Tier,
  { model: string; daily_spend_cap_usd: number; last_probe: unknown } | null
>;

/**
 * The Models page's tiers, how many calls were not started, and per provider
 * the outcome the service last saw and that observation whole, to tell a new
 * one from an earlier trial's.
 */
const readTiers = async (
  stack: Stack,
): Promise<{
  tiers: SavedMapping;
  notStarted: number;
  providers: Record<string, string>;
  answered: ReadonlyArray<string>;
  observations: ReadonlyMap<string, string>;
}> => {
  const reply = await stack.operator("GET", "/models/tiers");
  if (reply.status !== 200) throw new Error(`tiers answered ${reply.status}`);
  const body = reply.body as {
    tiers: SavedMapping;
    credentials?: {
      providers?: ReadonlyArray<{
        provider: string;
        outcome: string;
        last_ok_at_ms: number | null;
      }>;
    };
    detached_calls: { not_started: number };
  };
  const providers: Record<string, string> = {};
  const answered: string[] = [];
  const observations = new Map<string, string>();
  for (const seen of body.credentials?.providers ?? []) {
    providers[seen.provider] = seen.outcome;
    if (seen.last_ok_at_ms !== null) answered.push(seen.provider);
    observations.set(seen.provider, JSON.stringify(seen));
  }
  const notStarted = body.detached_calls.not_started;
  return { tiers: body.tiers, notStarted, providers, answered, observations };
};

const readMapping = async (stack: Stack): Promise<SavedMapping> => (await readTiers(stack)).tiers;

/** `{trial}` filled in, in every string of a JSON value. */
const fill = <T>(value: T, prefix: string): T =>
  value === undefined ? value : (JSON.parse(JSON.stringify(value).replaceAll(TRIAL, prefix)) as T);

/** The trial's prefix back to `{trial}`, so two runs of the same steps agree. */
const unfill = (value: unknown, prefix: string): unknown =>
  value === undefined ? null : JSON.parse(JSON.stringify(value).replaceAll(prefix, TRIAL));

const request = (trial: Trial, call: { readonly as: "inference" | "operator" } & RequestCall) => {
  const body = fill(call.body, trial.prefix);
  return call.as === "inference"
    ? trial.stack.inference(
        call.method,
        call.path,
        body,
        call.giveUpAfterMs,
        call.lateAlarmMs,
        call.lateRepair === true ? 1 : 0,
        call.alarmLost,
      )
    : trial.stack.operator(call.method, call.path, body);
};

/** Sets one tier's cap from today's spend, keeping the models: no probe. */
const setCap = async (trial: Trial, tier: Tier, aboveUsd: number): Promise<HttpReply> => {
  const [mapping, { rows: usage }] = await Promise.all([
    readMapping(trial.stack),
    readUsage(trial.stack),
  ]);
  const day = today();
  const spent = usage
    .filter((row) => row.day === day && row.tier === tier)
    .reduce((sum, row) => sum + row.spend_nano_usd, 0);
  const settings: Mapping = {
    "stavka/sergeant": null,
    "stavka/commander": null,
    "stavka/heavy": null,
  };
  for (const name of TIER_NAMES) {
    const saved = mapping[name];
    settings[name] =
      saved === null
        ? null
        : { model: saved.model, daily_spend_cap_usd: saved.daily_spend_cap_usd };
  }
  const saved = settings[tier];
  if (saved === null) return { status: 409, body: { error: `${tier} is unmapped` } };
  const cap = aboveUsd < 0 ? 0 : (spent + Math.round(aboveUsd * NANO)) / NANO;
  settings[tier] = { ...saved, daily_spend_cap_usd: cap };
  const reply = await trial.stack.operator("PUT", "/models/tiers", settings);
  return { status: reply.status, body: null };
};

/**
 * Scripts the stand-in for the calls of a request; the answers are the
 * action's. Returns the entries, to drop the ones the request did not use.
 */
const prepare = async (trial: Trial, call: Call): Promise<ReadonlyArray<number>> => {
  if (
    (call.as === "inference" || call.as === "operator" || call.as === "saves") &&
    call.upstream !== undefined
  ) {
    return trial.stack.scriptModelCalls(fill(call.upstream, trial.prefix));
  }
  return [];
};

/**
 * Sends a prepared request; its unused script entries go once it is answered.
 * `began`: before any request of its round was sent, as two can share one call and its end.
 */
const run = async (
  trial: Trial,
  call: Call,
  entries: ReadonlyArray<number>,
  began: number,
): Promise<Reply> => {
  const reply = await fire(trial, call, began);
  if (entries.length > 0) await trial.stack.clearScript(entries);
  return reply;
};

const fire = async (trial: Trial, call: Call, began: number): Promise<Reply> => {
  if (call.as === "wait") {
    await sleep(call.ms);
    return { status: 0, body: null, upstream: [], late: false, opens: null };
  }
  if (call.as === "cap") {
    const reply = await setCap(trial, call.tier, call.aboveUsd);
    return { status: reply.status, body: reply.body, upstream: [], late: false, opens: null };
  }
  if (call.as === "saves") {
    const first = trial.stack.operator("PUT", "/models/tiers", call.first);
    await sleep(call.gapMs);
    const second = await trial.stack.operator("PUT", "/models/tiers", call.second);
    return {
      status: second.status,
      body: [(await first).status, second.status],
      upstream: [],
      late: false,
      opens: null,
    };
  }
  const marker = call.marker === undefined ? null : fill(call.marker, trial.prefix);
  const before = marker === null ? (await trial.stack.modelCallsWith(null, 0)).received : 0;
  const machine = call.withinMs === undefined ? null : trial.stack.lostTime();
  const first = marker !== null && !trial.ended.has(marker);
  const started = Date.now();
  const asked = request(trial, call);
  if (call.restart === true) {
    let answered = false;
    void asked.finally(() => {
      answered = true;
    });
    // One that is refused is answered without a call: nothing is open then.
    while (!answered) {
      if ((await trial.stack.modelCallsWith(marker, before)).calls.length > 0) {
        await trial.stack.evict();
        break;
      }
      await sleep(5);
    }
  }
  const reply = await asked;
  const elapsed = Date.now() - started;
  const timedOut = (reply.body as { status?: string } | null)?.status === "timeout";
  const tooSoon = first && timedOut && Date.now() - began < (call.notBeforeMs ?? 0);
  if (marker !== null) trial.ended.add(marker);
  const lost = machine === null ? 0 : await machine.stop();
  if (call.lateAlarmMs !== undefined) {
    await sleep(call.lateAlarmMs - elapsed);
    // The alarm sends the call of a caller that has gone: its script is needed until then.
    if (call.giveUpAfterMs !== undefined) {
      await seenCalls(trial, marker, before, (calls) => calls.length > 0);
    }
  }
  let seen = await trial.stack.modelCallsWith(marker, before);
  // The end of a call that was cancelled takes a moment to reach the provider.
  if (timedOut && seen.calls.some((made) => made.closed === null)) {
    await sleep(CANCELLED_WITHIN_MS);
    seen = await trial.stack.modelCallsWith(marker, before);
  }
  return {
    status: reply.status,
    body: withoutClock(unfill(reply.body, trial.prefix)),
    // Whether a call that a restart cut off has closed by now is a race.
    upstream: seen.calls.map(({ model, length, limits, closed }) => ({
      model,
      length,
      limits,
      closed: call.restart === true ? null : closed,
    })),
    late: call.withinMs !== undefined && elapsed > call.withinMs + lost,
    ...(tooSoon && lost < STOOD_STILL_MS ? { early: true as const } : {}),
    opens: opensAt(reply.body),
    ...(call.secrets === undefined ? {} : { logged: await loggedOf(trial, call.secrets) }),
  };
};

const loggedOf = async (trial: Trial, secrets: ReadonlyArray<string>) => {
  const seen = await Promise.all(
    secrets.map((secret) => trial.stack.logged(fill(secret, trial.prefix))),
  );
  return secrets.filter((_, index) => (seen[index] ?? []).length > 0);
};

const observe = async (trial: Trial, caps: boolean): Promise<Snap> => {
  const [
    { rows: usage, probes, lost },
    { tiers: mapping, notStarted, providers: last, answered, observations },
  ] = await Promise.all([readUsage(trial.stack), readTiers(trial.stack)]);
  const deltas: Record<string, UsageDelta> = {};
  for (const row of usage) {
    const key = usageKey(row);
    const base = trial.baseline.get(key);
    const delta = {
      calls: row.calls - (base?.calls ?? 0),
      input_tokens: row.input_tokens - (base?.input_tokens ?? 0),
      output_tokens: row.output_tokens - (base?.output_tokens ?? 0),
      spend_nano_usd: row.spend_nano_usd - (base?.spend_nano_usd ?? 0),
    };
    if (Object.values(delta).some((value) => value !== 0)) deltas[key] = delta;
  }
  const day = today();
  const tiers = {} as Record<Tier, SavedTier | null>;
  const headroom = {} as Record<Tier, number | null>;
  for (const tier of TIER_NAMES) {
    const saved = mapping[tier];
    const probe = (saved?.last_probe ?? null) as { status?: string } | null;
    tiers[tier] =
      saved === null
        ? null
        : {
            model: saved.model,
            ...(caps ? { daily_spend_cap_usd: saved.daily_spend_cap_usd } : {}),
            probe: probe?.status ?? null,
          };
    const spent = usage
      .filter((row) => row.day === day && row.tier === tier)
      .reduce((sum, row) => sum + row.spend_nano_usd, 0);
    const cap = saved?.daily_spend_cap_usd ?? 0;
    headroom[tier] =
      saved === null
        ? null
        : spent >= cap * NANO
          ? 0
          : Math.min(HEADROOM_LIMIT, Math.max(1, Math.round(cap * NANO - spent)));
  }
  const providers: Record<string, string> = {};
  for (const [provider, outcome] of Object.entries(last)) {
    if (observations.get(provider) !== trial.observed.get(provider)) providers[provider] = outcome;
  }
  return {
    usage: deltas,
    probes: since(probes, trial.probesBefore),
    lost: since(lost, trial.lostBefore),
    notStarted: notStarted - trial.notStartedBefore,
    tiers,
    headroom,
    providers,
    answered: answered.filter((provider) => provider in providers),
  };
};

/**
 * The private inference service as one host; every trial starts from the
 * stack's mapping. `caps`: the snapshot carries each tier's absolute cap, for
 * a test that sets caps to fixed values rather than from the day's spend.
 * `vars`: the service's documented variables for this test's stack.
 */
export const inferenceHost = (
  options: { readonly caps?: boolean; readonly vars?: Readonly<Record<string, string>> } = {},
) =>
  host<Trial, Call, Reply, Snap>({
    async open() {
      const stack = await stavka({}, false, options.vars);
      await Promise.all([stack.clearScript(), stack.modelCallsTo(null)]);
      // The mapping the stack booted with; models a trial changed are probed
      // again here, answered by the stand-in's default.
      await stack.saveTiers();
      const { rows, probes: probesBefore, lost: lostBefore } = await readUsage(stack);
      const baseline = new Map(rows.map((row) => [usageKey(row), row]));
      const { observations: observed, notStarted: notStartedBefore } = await readTiers(stack);
      const prefix = stack.nextSession();
      const before = { probesBefore, lostBefore, notStartedBefore };
      return { stack, prefix, baseline, ...before, observed, ended: new Set() };
    },
    async act(trial, call) {
      return run(trial, call, await prepare(trial, call), Date.now());
    },
    // Scripts go in first, in the round's order, then the requests are on the wire together.
    async round(trial, calls) {
      const entries: Array<ReadonlyArray<number>> = [];
      for (const call of calls) entries.push(await prepare(trial, call));
      const began = Date.now();
      return Promise.all(calls.map((call, index) => run(trial, call, entries[index] ?? [], began)));
    },
    observe: (trial) => observe(trial, options.caps === true),
    async close(trial) {
      await trial.stack.clearScript();
      // A call whose caller has gone is counted when it ends: not in the next trial.
      // Of one that no script answered, such as a probe while the stack starts, no end is known.
      await seenCalls(trial, null, 0, (calls) =>
        calls.every(({ entry, closed }) => entry === null || closed !== null),
      );
    },
  });

/** The id the binding is called with for a tier's model (`README.md`, "Models"). */
export const calledAs = (model: string): string =>
  model === "typesafe/jev-1.13.0" ? "typesafe/jev" : model;
