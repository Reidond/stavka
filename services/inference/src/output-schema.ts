import { type Schema as JsonSchema, Validator } from "@cfworker/json-schema";

export type Checked =
  | { readonly valid: true; readonly output: unknown }
  | { readonly valid: false; readonly problems: ReadonlyArray<string> };

const MAX_PROBLEMS = 8;

/** Models wrap JSON in a code fence often enough to accept that one wrapper. */
export const unfence = (text: string): string => {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/.exec(trimmed);
  return fenced?.[1] ?? trimmed;
};

/**
 * Compiles the caller's `output_schema` (JSON Schema draft 2020-12) once per
 * request. Returns `undefined` when the schema itself cannot be used, which is
 * the caller's error, not the model's.
 */
export const outputChecker = (
  outputSchema: Readonly<Record<string, unknown>>,
): ((text: string) => Checked) | undefined => {
  let validator: Validator;
  try {
    validator = new Validator(outputSchema as JsonSchema, "2020-12", false);
    // Dereferencing happens on first use; a broken `$ref` throws here.
    validator.validate(null);
  } catch {
    return undefined;
  }
  return (text) => {
    let output: unknown;
    try {
      output = JSON.parse(unfence(text));
    } catch {
      return { valid: false, problems: ["the reply is not one JSON value"] };
    }
    try {
      const outcome = validator.validate(output);
      if (outcome.valid) return { valid: true, output };
      return {
        valid: false,
        problems: outcome.errors
          .slice(0, MAX_PROBLEMS)
          .map((error) => `${error.instanceLocation}: ${error.error}`),
      };
    } catch {
      // A keyword that only fails when it is reached, such as a bad `pattern`.
      return { valid: false, problems: ["output_schema could not be evaluated on the reply"] };
    }
  };
};
