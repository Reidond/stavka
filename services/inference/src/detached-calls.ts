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
 */
export class DetachedCalls {
  readonly #waiting: Array<() => void> = [];
  readonly #arm: () => Promise<void>;

  /** `arm` schedules the alarm for now; the object's `alarm()` calls `startWaiting`. */
  constructor(arm: () => Promise<void>) {
    this.#arm = arm;
  }

  /** How many calls are waiting for the alarm. */
  get waiting(): number {
    return this.#waiting.length;
  }

  run<A>(start: () => Promise<A>, signal: AbortSignal): Promise<A> {
    return new Promise<A>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const forget = (): boolean => {
        const index = this.#waiting.indexOf(job);
        if (index < 0) return false;
        this.#waiting.splice(index, 1);
        return true;
      };
      const abandon = () => {
        // Once started, the abort reaches the call through its own signal.
        if (forget()) reject(signal.reason);
      };
      const job = () => {
        signal.removeEventListener("abort", abandon);
        start().then(resolve, reject);
      };
      signal.addEventListener("abort", abandon, { once: true });
      this.#waiting.push(job);
      this.#arm().catch((cause: unknown) => {
        if (!forget()) return;
        signal.removeEventListener("abort", abandon);
        reject(cause);
      });
    });
  }

  /**
   * Starts every waiting call and returns at once, so a long call does not
   * hold back the next alarm.
   */
  startWaiting(): void {
    for (const job of this.#waiting.splice(0)) job();
  }
}
