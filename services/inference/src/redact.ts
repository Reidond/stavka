const REDACTED = "[redacted]";

/** Between a name and its value: `=`, `: `, or JSON's `":"`, however often it is escaped. */
const IS = String.raw`(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?`;
/** A value, up to the next space, quote or separator. */
const VALUE = String.raw`[^\s"'\\,;&]{8,}`;
/** Before a value: it has a digit in it. */
const DIGIT = String.raw`(?=[^\s"'\\,;&]*\d)`;

const CREDENTIALS: ReadonlyArray<readonly [RegExp, string]> = [
  // `Authorization: Bearer <token>`, `cf-aig-authorization: Bearer <token>`.
  [/\b(Bearer|Basic)(?:\s+|%20)["']?[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // Provider API keys: `sk-ant-…`, `sk-…`, `sk_live_…`.
  [/\bsk[-_][A-Za-z0-9_-]{8,}/g, REDACTED],
  // A JSON Web Token, whoever issued it.
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // The header with any other scheme, or none: `Authorization: Token <token>`,
  // `Authorization: <token> was refused`. A longer first word may be either, so
  // it goes, and so does the next one if it has a digit in it.
  [
    new RegExp(
      String.raw`(authorization${IS})(?:([\w-]{1,7}\s+)${VALUE}|${VALUE}(?:\s+${DIGIT}${VALUE})?)`,
      "gi",
    ),
    `$1$2${REDACTED}`,
  ],
  // A header, field, variable or parameter that names a credential: `x-api-key: …`,
  // `"access_token":"…"`, `CF-Access-Client-Secret: …`, `?key=…`. Other things are
  // called key and token too, so the value of those must have a digit in it.
  [new RegExp(String.raw`((?:key|token)${IS})${DIGIT}${VALUE}`, "gi"), `$1${REDACTED}`],
  [
    new RegExp(String.raw`((?:api[-_ ]?key|secret|password|passwd)${IS})${VALUE}`, "gi"),
    `$1${REDACTED}`,
  ],
  // In a sentence, `the token <token> is invalid`: a word that long with a digit in it.
  [
    /((?:key|token|secret|password)\s+["'`(]?)(?=[\w+/=~-]*\d)[\w+/=~-]{16,}(?:\.[\w+/=~-]+)*/gi,
    `$1${REDACTED}`,
  ],
  // The password in an address: `https://user:<password>@host`.
  [/(:\/\/[^\s/:@]*:)[^\s/@]+@/g, `$1${REDACTED}@`],
];

/**
 * Text that a provider or the gateway produced, with anything shaped like a
 * credential removed. A result's `message` is promised to carry none
 * (`FailedResult` in `@stavka/inference-api`), and it travels on: to the
 * Commander's decision journal, to the Models page, and to whatever logs them.
 * A credential of no known shape that the text does not name cannot be told
 * from any other word.
 */
export const redactCredentials = (text: string): string =>
  CREDENTIALS.reduce((clean, [pattern, replacement]) => clean.replace(pattern, replacement), text);
