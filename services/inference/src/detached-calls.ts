/**
 * Starts work from the Durable Object's alarm instead of from the request
 * that asked for it.
 *
 * A call made while a request is being handled carries that request's
 * location to the provider: Cloudflare tags the outgoing call with the country
 * of whoever started the chain (the game server, a browser), not of the data
 * centre running this code. Measured 2026-12-10 with a valid stored key:
 * Anthropic's edge answered 403 `Request not allowed` to every call whose
 * chain started in Ukraine, from any data centre, and served the same call
 * when it was started from an alarm. An alarm has no caller, so a call
 * started there carries the data centre's own location, as a call from any
 * other server would.
 *
 * The caller still awaits the result: `run` returns a promise that settles
 * when the call started by the alarm settles.
 *
 * The alarm is the only thing that may start a call, so a call can only wait
 * for it. Cloudflare documents that an alarm usually runs within milliseconds
 * and can be delayed by up to a minute during maintenance or failover. The
 * wait is therefore bounded: while calls wait, the alarm is set again with a
 * growing pause, any alarm starts every waiting call, and a call that is still
 * waiting after `startWithinMs` fails with `DetachedStartTimeout`. It is never
 * started from the request instead, because that call would carry the
 * caller's location.
 */

/** The alarm did not start the call in time. Nothing was sent to the provider. */
export class DetachedStartTimeout extends Error {
  override readonly name = "DetachedStartTimeout";
  readonly waitedMs: number;
  /** How many times the alarm was set while this call waited. */
  readonly armed: number;

  constructor(waitedMs: number, armed: number) {
    super(
      `the call was not started within ${waitedMs} ms: the service's timer was set ` +
        `${armed} ${armed === 1 ? "time" : "times"} and did not run, so nothing was sent to the provider`,
    );
    this.waitedMs = waitedMs;
    this.armed = armed;
  }
}

/** Counts since this instance was created. They are lost when it is evicted. */
export interface DetachedStats {
  readonly queued: number;
  readonly started: number;
  /** Calls that failed with `DetachedStartTimeout`. */
  readonly notStarted: number;
  /** Times the alarm was set again because calls were still waiting. */
  readonly rearmed: number;
  /** Times setting the alarm failed. */
  readonly armFailed: number;
  /** Calls whose `start` threw instead of returning a promise. */
  readonly startThrew: number;
}

/** How long a call waits for the alarm when the caller does not say. */
export const DEFAULT_START_WITHIN_MS = 5000;
/** The pause before the alarm is first set again; it doubles up to the maximum. */
export const FIRST_REARM_MS = 250;
export const MAX_REARM_MS = 2000;

interface Job {
  /** Never throws. */
  readonly begin: () => void;
  armed: number;
}

export class DetachedCalls {
  readonly #waiting: Array<Job> = [];
  readonly #arm: () => Promise<void>;
  readonly #stats = {
    queued: 0,
    started: 0,
    notStarted: 0,
    rearmed: 0,
    armFailed: 0,
    startThrew: 0,
  };
  #rearmTimer: ReturnType<typeof setTimeout> | undefined;
  #rearmPauseMs = FIRST_REARM_MS;

  /** `arm` schedules the alarm for now; the object's `alarm()` calls `startWaiting`. */
  constructor(arm: () => Promise<void>) {
    this.#arm = arm;
  }

  /** How many calls are waiting for the alarm. */
  get waiting(): number {
    return this.#waiting.length;
  }

  get stats(): DetachedStats {
    return { ...this.#stats };
  }

  run<A>(
    start: () => Promise<A>,
    signal: AbortSignal,
    startWithinMs: number = DEFAULT_START_WITHIN_MS,
  ): Promise<A> {
    return new Promise<A>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      /** Takes the job out of the queue; `false` when the alarm already took it. */
      const forget = (): boolean => {
        const index = this.#waiting.indexOf(job);
        if (index < 0) return false;
        this.#waiting.splice(index, 1);
        release();
        if (this.#waiting.length === 0) this.#stopRearming();
        return true;
      };
      const abandon = () => {
        // Once started, the abort reaches the call through its own signal.
        if (forget()) reject(signal.reason);
      };
      const giveUp = () => {
        if (!forget()) return;
        this.#stats.notStarted += 1;
        reject(new DetachedStartTimeout(startWithinMs, job.armed));
      };
      const bound = setTimeout(giveUp, startWithinMs);
      const release = () => {
        clearTimeout(bound);
        signal.removeEventListener("abort", abandon);
      };
      const job: Job = {
        armed: 0,
        begin: () => {
          release();
          this.#stats.started += 1;
          let running: Promise<A>;
          try {
            running = start();
          } catch (cause) {
            // A throw here would otherwise leave this caller waiting for ever.
            this.#stats.startThrew += 1;
            reject(cause);
            return;
          }
          Promise.resolve(running).then(resolve, reject);
        },
      };
      signal.addEventListener("abort", abandon, { once: true });
      this.#waiting.push(job);
      this.#stats.queued += 1;
      this.#armNow().catch((cause: unknown) => {
        if (forget()) reject(cause);
      });
      this.#keepRearming();
    });
  }

  /**
   * Starts every waiting call and returns at once, so a long call does not
   * hold back the next alarm. It never throws: one call that cannot be started
   * fails alone, and the alarm handler has nothing to retry.
   */
  startWaiting(): void {
    const jobs = this.#waiting.splice(0);
    this.#stopRearming();
    for (const job of jobs) job.begin();
  }

  /** Sets the alarm and counts it for every call it would start. */
  #armNow(): Promise<void> {
    for (const job of this.#waiting) job.armed += 1;
    let armed: Promise<void>;
    try {
      armed = this.#arm();
    } catch (cause) {
      armed = Promise.reject(cause);
    }
    return armed.catch((cause: unknown) => {
      this.#stats.armFailed += 1;
      throw cause;
    });
  }

  /**
   * While calls wait, sets the alarm again after a pause that doubles each
   * time. Setting an alarm for now overrides the one already set, so the
   * growing pause leaves a slow alarm room to run between two attempts.
   */
  #keepRearming(): void {
    if (this.#rearmTimer !== undefined) return;
    this.#rearmTimer = setTimeout(() => {
      this.#rearmTimer = undefined;
      if (this.#waiting.length === 0) return;
      this.#stats.rearmed += 1;
      // A failure here is counted; the calls keep their own bound.
      this.#armNow().catch(() => {});
      this.#rearmPauseMs = Math.min(this.#rearmPauseMs * 2, MAX_REARM_MS);
      this.#keepRearming();
    }, this.#rearmPauseMs);
  }

  #stopRearming(): void {
    if (this.#rearmTimer !== undefined) clearTimeout(this.#rearmTimer);
    this.#rearmTimer = undefined;
    this.#rearmPauseMs = FIRST_REARM_MS;
  }
}
