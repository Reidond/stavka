import { describe, expect, it } from "vitest";

import { DetachedCalls } from "../src/detached-calls";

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

describe("DetachedCalls", () => {
  it("does not start a call until the alarm, then settles the caller with its result", async () => {
    const alarm = armed();
    const calls = new DetachedCalls(alarm.arm);
    let started = 0;
    const result = calls.run(() => {
      started += 1;
      return Promise.resolve("answer");
    }, new AbortController().signal);

    await Promise.resolve();
    expect(alarm.count()).toBe(1);
    expect(started).toBe(0);
    expect(calls.waiting).toBe(1);

    calls.startWaiting();
    expect(started).toBe(1);
    expect(calls.waiting).toBe(0);
    await expect(result).resolves.toBe("answer");
  });

  it("starts every waiting call on one alarm without waiting for any of them", async () => {
    const calls = new DetachedCalls(armed().arm);
    const signal = new AbortController().signal;
    let release: (value: string) => void = () => {};
    const slow = calls.run(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
      signal,
    );
    const fast = calls.run(() => Promise.resolve("fast"), signal);

    calls.startWaiting();
    await expect(fast).resolves.toBe("fast");
    release("slow");
    await expect(slow).resolves.toBe("slow");
  });

  it("passes a failed call to its caller", async () => {
    const calls = new DetachedCalls(armed().arm);
    const result = calls.run(
      () => Promise.reject(new Error("AiGatewayError: 2054: Permission denied error")),
      new AbortController().signal,
    );
    calls.startWaiting();
    await expect(result).rejects.toThrow("2054");
  });

  it("drops a call that is aborted before the alarm and never starts it", async () => {
    const calls = new DetachedCalls(armed().arm);
    const controller = new AbortController();
    let started = 0;
    const result = calls.run(() => {
      started += 1;
      return Promise.resolve("late");
    }, controller.signal);

    controller.abort(new Error("deadline"));
    await expect(result).rejects.toThrow("deadline");
    expect(calls.waiting).toBe(0);
    calls.startWaiting();
    expect(started).toBe(0);
  });

  it("rejects at once for a signal that is already aborted", async () => {
    const alarm = armed();
    const calls = new DetachedCalls(alarm.arm);
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    await expect(calls.run(() => Promise.resolve(1), controller.signal)).rejects.toThrow("gone");
    expect(alarm.count()).toBe(0);
  });

  it("fails the call when the alarm cannot be set", async () => {
    const calls = new DetachedCalls(() => Promise.reject(new Error("storage unavailable")));
    const result = calls.run(() => Promise.resolve(1), new AbortController().signal);
    await expect(result).rejects.toThrow("storage unavailable");
    expect(calls.waiting).toBe(0);
  });
});
