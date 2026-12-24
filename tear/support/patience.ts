/**
 * How long a host waits for something whose speed is up to the machine, such as
 * a process or an install: 2 s less than Tear lets a step take
 * (`TEAR_CALL_TIMEOUT_MS`, else its own 10 s), so that the failure says what was
 * waited for. A passing run is over long before; only what hangs gets there.
 */
export const PATIENCE_MS = Number(process.env["TEAR_CALL_TIMEOUT_MS"] ?? 10_000) - 2_000;
