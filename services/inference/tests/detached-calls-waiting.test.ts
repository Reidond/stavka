import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_START_WITHIN_MS,
  DetachedCalls,
  DetachedStartTimeout,
} from "../src/detached-calls";

const armed = () => {
  let count = 0;
  return {
    arm: () => {
      count += 1;
      return Promise.resolve();
    },
    count: () => count,
  };
};

const signal = () => new AbortController().signal;

// What can leave a call waiting for the alarm, one cause at a time.
describe("DetachedCalls: a call is never left waiting", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts a call queued while an alarm is running on the next alarm, which it sets", async () => {
    const alarm = armed();
    const calls = new DetachedCalls(alarm.arm);
    let late: Promise<string> | undefined;
    const first = calls.run(() => {
      // Queued from inside the alarm's own drain.
      late = calls.run(() => Promise.resolve("late"), signal());
      return Promise.resolve("first");
    }, signal());

    calls.startWaiting();
    await expect(first).resolves.toBe("first");
    expect(calls.waiting).toBe(1);
    expect(alarm.count()).toBe(2);

    calls.startWaiting();
    await expect(late).resolves.toBe("late");
    expect(calls.waiting).toBe(0);
  });

  it("starts a call queued right after an alarm drained the queue", async () => {
    const alarm = armed();
    const calls = new DetachedCalls(alarm.arm);
    calls.startWaiting();
    const result = calls.run(() => Promise.resolve("next"), signal());
    expect(alarm.count()).toBe(1);
    calls.startWaiting();
    await expect(result).resolves.toBe("next");
  });

  it("fails only the call whose start throws and still starts the rest of the batch", async () => {
    const calls = new DetachedCalls(armed().arm);
    const before = calls.run(() => Promise.resolve("before"), signal());
    const broken = calls.run((): Promise<string> => {
      throw new Error("the binding threw before returning a promise");
    }, signal());
    const after = calls.run(() => Promise.resolve("after"), signal());

    expect(() => calls.startWaiting()).not.toThrow();
    await expect(before).resolves.toBe("before");
    await expect(broken).rejects.toThrow("the binding threw");
    await expect(after).resolves.toBe("after");
    expect(calls.stats).toMatchObject({ queued: 3, started: 3, startThrew: 1 });
  });

  it("sets the alarm again while calls wait, with a pause that doubles", async () => {
    vi.useFakeTimers();
    const alarm = armed();
    const calls = new DetachedCalls(alarm.arm);
    const result = calls.run(() => Promise.resolve("answer"), signal(), 60_000);
    expect(alarm.count()).toBe(1);

    await vi.advanceTimersByTimeAsync(249);
    expect(alarm.count()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(alarm.count()).toBe(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(alarm.count()).toBe(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(alarm.count()).toBe(4);
    await vi.advanceTimersByTimeAsync(2000);
    expect(alarm.count()).toBe(5);
    // The pause stops growing at two seconds.
    await vi.advanceTimersByTimeAsync(2000);
    expect(alarm.count()).toBe(6);

    calls.startWaiting();
    await expect(result).resolves.toBe("answer");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(alarm.count()).toBe(6);
    expect(calls.stats).toMatchObject({ rearmed: 5, started: 1, notStarted: 0 });
  });

  it("fails a call no alarm started within its bound with a distinct error and never starts it", async () => {
    vi.useFakeTimers();
    const alarm = armed();
    const calls = new DetachedCalls(alarm.arm);
    let started = 0;
    const failure = calls
      .run(
        () => {
          started += 1;
          return Promise.resolve("late");
        },
        signal(),
        1000,
      )
      .catch((cause: unknown) => cause);

    await vi.advanceTimersByTimeAsync(999);
    expect(calls.waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    const error = await failure;
    expect(error).toBeInstanceOf(DetachedStartTimeout);
    expect(error).toMatchObject({ name: "DetachedStartTimeout", waitedMs: 1000, armed: 3 });
    expect((error as Error).message).toBe(
      "the call was not started within 1000 ms: the service's timer was set 3 times and " +
        "did not run, so nothing was sent to the provider",
    );
    expect(calls.waiting).toBe(0);
    expect(calls.stats.notStarted).toBe(1);

    // A late alarm finds nothing, and nothing sets the alarm any more.
    calls.startWaiting();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started).toBe(0);
    expect(alarm.count()).toBe(3);
  });

  it("uses a five second bound when the caller names none", async () => {
    vi.useFakeTimers();
    const calls = new DetachedCalls(armed().arm);
    const failure = calls.run(() => Promise.resolve(1), signal()).catch((cause: unknown) => cause);
    await vi.advanceTimersByTimeAsync(DEFAULT_START_WITHIN_MS - 1);
    expect(calls.waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await failure).toMatchObject({ waitedMs: DEFAULT_START_WITHIN_MS });
  });

  it("starts every call still inside its bound from a late alarm", async () => {
    vi.useFakeTimers();
    const calls = new DetachedCalls(armed().arm);
    const impatient = calls
      .run(() => Promise.resolve("impatient"), signal(), 500)
      .catch((cause: unknown) => cause);
    const patient = calls.run(() => Promise.resolve("patient"), signal(), 5000);

    await vi.advanceTimersByTimeAsync(600);
    expect(await impatient).toBeInstanceOf(DetachedStartTimeout);
    calls.startWaiting();
    await expect(patient).resolves.toBe("patient");
  });

  it("keeps a call waiting inside its bound when setting the alarm again fails", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const calls = new DetachedCalls(() => {
      attempts += 1;
      return attempts === 1 ? Promise.resolve() : Promise.reject(new Error("storage unavailable"));
    });
    const result = calls.run(() => Promise.resolve("answer"), signal(), 5000);
    await vi.advanceTimersByTimeAsync(800);
    expect(attempts).toBe(3);
    expect(calls.waiting).toBe(1);
    expect(calls.stats.armFailed).toBe(2);
    calls.startWaiting();
    await expect(result).resolves.toBe("answer");
  });

  it("fails the call when setting the alarm throws instead of rejecting", async () => {
    const calls = new DetachedCalls(() => {
      throw new Error("no alarm on this storage");
    });
    await expect(calls.run(() => Promise.resolve(1), signal())).rejects.toThrow(
      "no alarm on this storage",
    );
    expect(calls.waiting).toBe(0);
  });

  it("stops setting the alarm once the only waiting call is aborted", async () => {
    vi.useFakeTimers();
    const alarm = armed();
    const calls = new DetachedCalls(alarm.arm);
    const controller = new AbortController();
    const failure = calls
      .run(() => Promise.resolve(1), controller.signal, 5000)
      .catch((cause: unknown) => cause);
    controller.abort(new Error("deadline"));
    expect(await failure).toMatchObject({ message: "deadline" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(alarm.count()).toBe(1);
    expect(calls.stats.notStarted).toBe(0);
  });
});
