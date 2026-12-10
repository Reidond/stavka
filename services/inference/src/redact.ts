const REDACTED = "[redacted]";

const CREDENTIALS: ReadonlyArray<readonly [RegExp, string]> = [
  // `Authorization: Bearer <token>`, `cf-aig-authorization: Bearer <token>`.
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // Provider API keys: `sk-ant-…`, `sk-…`.
  [/\bsk-[A-Za-z0-9_-]{8,}/g, REDACTED],
  // A JSON Web Token, whoever issued it.
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // A credential header or field quoted with its value.
  [
    /\b(x-api-key|cf-aig-authorization|authorization|api[-_ ]?key)\b(["']?\s*[:=]\s*["']?)(?!Bearer\b|Basic\b)[^\s"',;]{8,}/gi,
    `$1$2${REDACTED}`,
  ],
];

/**
 * Text that a provider or the gateway produced, with anything shaped like a
 * credential removed. A result's `message` is promised to carry none
 * (`FailedResult` in `@stavka/inference-api`), and it travels on: to the
 * Commander's decision journal, to the Models page, and to whatever logs them.
 */
export const redactCredentials = (text: string): string =>
  CREDENTIALS.reduce((clean, [pattern, replacement]) => clean.replace(pattern, replacement), text);
