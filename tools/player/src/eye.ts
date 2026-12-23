import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { Clock, Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { EyeFailed, Usage } from "./failure";
import type { Question } from "./glance";
import { captureOutput } from "./run";

/**
 * A quick eye: a small vision model that answers one closed question about a
 * picture in well under a second. It says what is on the screen, never whether
 * a view or a walk is on target: that is the report's part (steer.ts).
 *
 * It is an exception of this developer tool (AGENTS.md, "Development and
 * verification"); nothing Stavka deploys calls a model this way.
 */
export const EYE_MODEL = "google/gemini-decision-2";
/** What a look costs, in US dollars, as measured on 2026-12-23. */
export const EYE_USD = 0.00015;
/** The looks one session may take. */
export const EYE_LOOKS = 1000;
const TIMEOUT_MS = 5000;

export interface Seen<Answer extends string> {
  readonly answer: Answer;
  readonly confidence: number;
  readonly ms: number;
}

export interface Eye {
  readonly look: <Answer extends string>(
    picture: string,
    question: Question<Answer>,
  ) => Effect.Effect<Seen<Answer>, EyeFailed>;
}

const Reply = Schema.Struct({
  result: Schema.Struct({
    result: Schema.Struct({
      answers: Schema.Struct({
        question: Schema.Struct({ choice: Schema.String, confidence: Schema.Number }),
      }),
    }),
  }),
});

const Accounts = Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String })));

const failed = (message: string) => new EyeFailed({ message });

/** The `cf` this repository pins, as the deployment uses it; none has to be installed on the machine. */
const CF = resolve(import.meta.dirname, "../../tasks/node_modules/.bin/cf");

const account = Effect.gen(function* () {
  const named = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
  if (named !== "") return named;
  const all = yield* captureOutput("bash", ["-c", '"$0" accounts list 2>/dev/null', CF]).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Accounts)),
    Effect.mapError(() => failed("`cf accounts list` names no account; CLOUDFLARE_ACCOUNT_ID may")),
  );
  const [only] = all;
  if (only === undefined || all.length > 1) {
    return yield* failed(`the login has ${all.length} accounts; CLOUDFLARE_ACCOUNT_ID says which`);
  }
  return only.id;
});

/** The key can only run models. It stays in this process's memory. */
const key = captureOutput("secret-tool", ["lookup", "app", "stavka", "what", "ai-run-token"]).pipe(
  Effect.mapError(() => failed("this machine's keyring has no key for it, or is locked")),
  Effect.map(Redacted.make),
);

/** Finds the account and the key; without them, or without a network, there is no eye. */
export const openEye = (model: string = EYE_MODEL) =>
  Effect.gen(function* () {
    const [to, bearer] = yield* Effect.all([account, key], { concurrency: 2 });
    const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const eye: Eye = {
      look: <Answer extends string>(picture: string, { asks, answers }: Question<Answer>) =>
        Effect.gen(function* () {
          const data = yield* Effect.try({
            try: () => readFileSync(picture).toString("base64"),
            catch: () => failed(`no picture ${picture}`),
          });
          const start = yield* Clock.currentTimeMillis;
          const reply = yield* HttpClientRequest.post(
            `https://api.cloudflare.com/client/v4/accounts/${to}/ai/run`,
          ).pipe(
            HttpClientRequest.bearerToken(bearer),
            HttpClientRequest.bodyJsonUnsafe({
              model,
              input: {
                input: [{ type: "image", data, mime_type: "image/jpeg" }],
                questions: { question: { type: "choice", instructions: asks, criteria: answers } },
              },
            }),
            http.execute,
            Effect.flatMap((response) => response.json),
            Effect.flatMap(Schema.decodeUnknownEffect(Reply)),
            Effect.timeout(TIMEOUT_MS),
            // An error may quote the request and with it the key: only its kind is said.
            Effect.mapError((error) => failed(`no answer (${error._tag})`)),
          );
          const { choice, confidence } = reply.result.result.answers.question;
          const answer = (Object.keys(answers) as Array<Answer>).find((name) => name === choice);
          if (answer === undefined) return yield* failed(`it answered '${choice}'`);
          return { answer, confidence, ms: (yield* Clock.currentTimeMillis) - start };
        }),
    };
    return eye;
  }).pipe(Effect.provide(FetchHttpClient.layer));

const Answers = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

/**
 * How well a model answers the question on pictures whose answers are known:
 * a directory of JPEGs, cut to the question's area, and their answers in
 * `answers.json`. The pictures stay outside Git.
 */
export const measure = <Answer extends string>(
  directory: string,
  question: Question<Answer>,
  model?: string,
) =>
  Effect.gen(function* () {
    const known = yield* Effect.try({
      try: () => readFileSync(join(directory, "answers.json"), "utf8"),
      catch: () => new Usage({ message: `no answers.json in '${directory}'` }),
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Answers)),
      Effect.catchTag("SchemaError", () =>
        Effect.fail(new Usage({ message: "answers.json is {PICTURE: ANSWER}" })),
      ),
    );
    const pictures = readdirSync(directory).filter((name) => known[name] !== undefined);
    if (pictures.length === 0)
      return yield* new Usage({ message: "answers.json names no picture" });
    if (pictures.length > EYE_LOOKS) {
      return yield* new Usage({ message: `at most ${EYE_LOOKS} pictures` });
    }
    const eye = yield* openEye(model);
    const seen = yield* Effect.forEach(pictures, (name) =>
      eye.look(join(directory, name), question).pipe(
        Effect.map((one) => ({ name, ...one, trouble: undefined })),
        Effect.catchTag("EyeFailed", ({ message }) =>
          Effect.succeed({ name, answer: undefined, ms: 0, trouble: message }),
        ),
      ),
    );
    const answered = seen.filter(({ trouble }) => trouble === undefined);
    const wrong = answered.filter(({ name, answer }) => answer !== known[name]);
    const silent = seen.filter(({ trouble }) => trouble !== undefined);
    if (answered.length === 0) return yield* failed(silent[0]?.trouble ?? "no answer");
    const times = answered.map(({ ms }) => ms).toSorted((one, other) => one - other);
    return [
      ...wrong.map(({ name, answer }) => `wrong: ${name}: '${answer}', it is '${known[name]}'`),
      ...silent.map(({ name, trouble }) => `nothing: ${name}: ${trouble}`),
      `${model ?? EYE_MODEL}: ${answered.length - wrong.length} of ${seen.length} right, ${wrong.length} wrong, ${silent.length} not answered`,
      `a look: ${times[Math.floor(times.length / 2)] ?? 0} ms in the middle, ${times.at(-1) ?? 0} ms at most`,
    ].join("\n");
  });
