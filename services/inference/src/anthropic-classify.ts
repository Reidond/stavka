import type { Answer, ClassifyRequest, Question } from "@stavka/inference-api";
import { Option, Schema } from "effect";

import { unfence } from "./output-schema";

type Questions = ClassifyRequest["questions"];

/**
 * The fixed part of every classify prompt. It comes first and never varies,
 * so the same bytes open every request; the state and questions follow in the
 * user message.
 */
export const CLASSIFY_SYSTEM = [
  "You answer typed questions about a state document. Use only the facts in the state.",
  "Reply with exactly one JSON object and nothing else: no prose, no explanation, no code fence. " +
    "It has one key per question name and no other keys. Each value depends on the question's type:",
  '- "noul" (a yes/no question): {"probability": P}, the probability that the answer is yes.',
  '- "choice": {"label": L, "confidence": P, "probabilities": {"<label>": P, ...}}. ' +
    "L is one of the labels in the question's criteria, confidence is the probability of L, " +
    "and probabilities has every offered label.",
  '- "score": {"level": N, "confidence": P, "probabilities": [P, ...]}. ' +
    "The criteria are ordered levels, lowest first; N is the zero-based index of the level that fits, " +
    "confidence is the probability of that level, and probabilities has one entry per level, in order.",
  "Every P is a number from 0 to 1 and is your own estimate of how likely that is given the state.",
].join("\n");

/** The questions as the model sees them: the contract's own shape. */
const askedQuestions = (questions: Questions): Record<string, Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(questions).map(([name, question]: [string, Question]) => [
      name,
      question.type === "noul"
        ? { type: "noul", text: question.text }
        : { type: question.type, text: question.text, criteria: question.criteria },
    ]),
  );

const NUMBER = { type: "number" } as const;
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

/**
 * The reply as a JSON Schema for Anthropic's `output_config.format`. That
 * feature takes no numeric or array-length bounds, so those are checked here
 * after the reply arrives, as everything is when the schema is not sent.
 */
export const classifyOutputSchema = (questions: Questions): Record<string, unknown> =>
  object(
    Object.fromEntries(
      Object.entries(questions).map(([name, question]: [string, Question]) => {
        if (question.type === "noul") return [name, object({ probability: NUMBER })];
        if (question.type === "choice") {
          const labels = Object.keys(question.criteria);
          return [
            name,
            object({
              label: { type: "string", enum: labels },
              confidence: NUMBER,
              probabilities: object(Object.fromEntries(labels.map((label) => [label, NUMBER]))),
            }),
          ];
        }
        return [
          name,
          object({
            level: { type: "integer", enum: question.criteria.map((_, level) => level) },
            confidence: NUMBER,
            probabilities: { type: "array", items: NUMBER },
          }),
        ];
      }),
    ),
  );

/** Room for the reply's own tokens around the answers: braces, a fence, spacing. */
const REPLY_OVERHEAD_TOKENS = 96;
/** Added when the model is left to think before it answers; thinking is output. */
export const CLASSIFY_THINKING_ALLOWANCE_TOKENS = 1024;

/**
 * The longest well-formed reply for these questions, written compactly with
 * three decimals. One token per two characters is generous for JSON, so a
 * well-formed reply is not cut off and a runaway one is.
 */
export const classifyMaxTokens = (questions: Questions): number => {
  const widest: Record<string, unknown> = {};
  for (const [name, question] of Object.entries(questions)) {
    if (question.type === "noul") {
      widest[name] = { probability: 0.123 };
    } else if (question.type === "choice") {
      const labels = Object.keys(question.criteria);
      widest[name] = {
        label: labels.reduce((longest, label) => (label.length > longest.length ? label : longest)),
        confidence: 0.123,
        probabilities: Object.fromEntries(labels.map((label) => [label, 0.123])),
      };
    } else {
      widest[name] = {
        level: question.criteria.length - 1,
        confidence: 0.123,
        probabilities: question.criteria.map(() => 0.123),
      };
    }
  }
  return REPLY_OVERHEAD_TOKENS + Math.ceil(JSON.stringify(widest).length / 2);
};

/** A Messages body, as far as this service reads it back. */
export type AnthropicBody = Record<string, unknown> & { readonly max_tokens: number };

/**
 * The Anthropic Messages body for one classification: the fixed system
 * prompt, one user message with the state and the questions, no tools.
 */
export const classifyInputs = (
  request: ClassifyRequest,
  options: {
    readonly structuredOutput: "prompt" | "output_config";
    readonly thinking: "disabled" | "model";
  },
): AnthropicBody => ({
  max_tokens:
    classifyMaxTokens(request.questions) +
    (options.thinking === "model" ? CLASSIFY_THINKING_ALLOWANCE_TOKENS : 0),
  system: CLASSIFY_SYSTEM,
  messages: [
    {
      role: "user",
      content: JSON.stringify({
        state: request.state,
        questions: askedQuestions(request.questions),
      }),
    },
  ],
  ...(options.thinking === "disabled" ? { thinking: { type: "disabled" } } : {}),
  ...(options.thinking === "model" || options.structuredOutput === "output_config"
    ? {
        output_config: {
          ...(options.thinking === "model" ? { effort: "low" } : {}),
          ...(options.structuredOutput === "output_config"
            ? { format: { type: "json_schema", schema: classifyOutputSchema(request.questions) } }
            : {}),
        },
      }
    : {}),
});

const Level = Schema.Number.check(Schema.isFinite());
const Reply = Schema.Record(Schema.String, Schema.Unknown);
const NoulReply = Schema.Struct({ probability: Level });
const ChoiceReply = Schema.Struct({
  label: Schema.String,
  confidence: Level,
  probabilities: Schema.Record(Schema.String, Level),
});
const ScoreReply = Schema.Struct({
  level: Schema.Number.check(Schema.isInt()),
  confidence: Level,
  probabilities: Schema.Array(Level),
});

const unit = (value: number): number => Math.min(1, Math.max(0, value));

export type ClassifyReply =
  | { readonly valid: true; readonly answers: Record<string, Answer> }
  | { readonly valid: false; readonly problem: string };

const invalid = (problem: string): ClassifyReply => ({ valid: false, problem });

/**
 * Reads the model's reply as one answer per question. Probabilities are
 * clamped to 0..1 as Jev's are; anything else that is off (a missing answer,
 * a label that was not offered, a level outside the criteria, a missing or
 * extra probability) rejects the whole reply, because nothing repairs it.
 * Keys that name no question are ignored.
 */
export const classifyAnswers = (text: string, questions: Questions): ClassifyReply => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(unfence(text));
  } catch {
    return invalid("the reply is not one JSON value");
  }
  const reply = Array.isArray(parsed) ? Option.none() : Schema.decodeUnknownOption(Reply)(parsed);
  if (reply._tag === "None") {
    return invalid("the reply is not a JSON object");
  }
  const answers: Record<string, Answer> = {};
  for (const [name, question] of Object.entries(questions)) {
    if (!Object.hasOwn(reply.value, name)) return invalid(`no answer for question ${name}`);
    const given = reply.value[name];
    const shape = invalid(`the answer to question ${name} is not a ${question.type} answer`);
    if (question.type === "noul") {
      const answer = Schema.decodeUnknownOption(NoulReply)(given);
      if (answer._tag === "None") return shape;
      answers[name] = { type: "noul", probability: unit(answer.value.probability) };
    } else if (question.type === "choice") {
      const answer = Schema.decodeUnknownOption(ChoiceReply)(given);
      if (answer._tag === "None") return shape;
      const { label, confidence, probabilities } = answer.value;
      const labels = Object.keys(question.criteria);
      if (!Object.hasOwn(question.criteria, label)) {
        return invalid(`question ${name} was answered with an unknown label`);
      }
      const givenLabels = Object.keys(probabilities);
      if (
        givenLabels.length !== labels.length ||
        !labels.every((offered) => Object.hasOwn(probabilities, offered))
      ) {
        return invalid(`question ${name} does not have one probability per offered label`);
      }
      answers[name] = {
        type: "choice",
        label,
        confidence: unit(confidence),
        probabilities: Object.fromEntries(
          labels.map((offered) => [offered, unit(probabilities[offered] ?? 0)]),
        ),
      };
    } else {
      const answer = Schema.decodeUnknownOption(ScoreReply)(given);
      if (answer._tag === "None") return shape;
      const { level, confidence, probabilities } = answer.value;
      const levels = question.criteria.length;
      if (level < 0 || level >= levels) {
        return invalid(`question ${name} was answered outside its levels`);
      }
      if (probabilities.length !== levels) {
        return invalid(`question ${name} does not have one probability per level`);
      }
      answers[name] = {
        type: "score",
        score: level,
        confidence: unit(confidence),
        probabilities: probabilities.map(unit),
      };
    }
  }
  return { valid: true, answers };
};
