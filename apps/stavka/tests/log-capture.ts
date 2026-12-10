import { inspect } from "node:util";

import { vi } from "vitest";

const METHODS = ["log", "info", "warn", "error", "debug", "trace"] as const;

const render = (value: unknown): string =>
  typeof value === "string"
    ? value
    : inspect(value, { depth: null, breakLength: Infinity, maxStringLength: null });

export interface LogCapture {
  /** Everything written through `console` since the capture began, one entry per call. */
  readonly lines: ReadonlyArray<string>;
  readonly text: () => string;
  readonly restore: () => void;
}

/**
 * Take over `console`, which is where Effect's logger writes and the only log
 * sink a Worker has. Objects are rendered in full depth, so a secret nested in
 * a logged error or annotation is found too.
 */
export const captureLogs = (): LogCapture => {
  const lines: Array<string> = [];
  const spies = METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation((...values: ReadonlyArray<unknown>) => {
      lines.push(values.map(render).join(" "));
    }),
  );
  return {
    lines,
    text: () => lines.join("\n"),
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
};

/**
 * The names of the secrets whose value appears in the text. A JWT is also
 * looked for by its signature alone, and every value by its Base64 form, as a
 * header dump or an `Authorization: Basic` echo would carry it.
 */
export const leakedSecrets = (
  text: string,
  secrets: Readonly<Record<string, string>>,
): ReadonlyArray<string> => {
  const leaked: Array<string> = [];
  for (const [name, value] of Object.entries(secrets)) {
    const forms = [value, Buffer.from(value).toString("base64")];
    const signature = value.split(".")[2];
    if (value.startsWith("eyJ") && signature !== undefined) forms.push(signature);
    if (forms.some((form) => form.length >= 8 && text.includes(form))) leaked.push(name);
  }
  return leaked;
};
