// Scripted answers of the Workers AI stand-in, for models that decide what
// the provider says as part of an action instead of answering a Tear fake
// service in a later step. A test registers entries; the next model call that
// matches one is answered by it. Calls that match nothing take the stand-in's
// other paths (the Tear fake service, or the default answer).
//
// An entry:
//   { id, contains?, lacks?, model?, times?,
//     answer: { status, json? | text? | wellFormed?, otherwise?, delayMs?, hold?, drop? } }
// - `contains`: a text the request body must contain (a marker the test put
//   into `state` or `input`); `lacks`: a text it must not contain.
// - `model`: the `cf-consn-model-id` the binding sent.
// - `times`: how many calls it answers (default 1; 0 for every call).
// - `wellFormed`: a 200 the provider would send for this request, built from
//   it: Jev's `{model, answers, usage}` with one answer per question, or an
//   Anthropic message whose text answers the classify questions in the user
//   message (`services/inference/README.md`, "Classify on Claude") or is
//   `{"ok": true}`. An Opus or Sonnet asked not to think is refused with a
//   400 instead, as Anthropic's API does since version 5.5.
// - `otherwise`: the label for each choice of `json` that the question does
//   not offer. Jev names only labels it was offered.
// - `hold`: never answer; the call stays open until the binding gives up on it.
// - `drop`: the connection is lost once the call has been read: `unanswered`,
//   before any answer, or `halfway`, in the middle of its body.
//
// Every model call is logged with the model it named and whether it was
// answered, so a test can count the calls a request caused and see which
// model each went to.

let nextId = 1;
/** @type {Array<{ id: number, contains?: string, model?: string, left: number, answer: any }>} */
let entries = [];
/** @type {Array<{ n: number, model: string, path: string, text: string, entry: number | null, closed: string | null }>} */
const calls = [];
let received = 0;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** What an Anthropic request allows the model to spend; each `null` where the request does not say. */
const limitsOf = (text) => {
  const inputs = parse(text)?.inputs;
  return {
    max_tokens: inputs?.max_tokens ?? null,
    effort: inputs?.output_config?.effort ?? null,
    thinking: inputs?.thinking?.type ?? null,
  };
};

/** A provider's well-formed answer to this request (see `wellFormed` above). */
const wellFormed = (model, text) => {
  const inputs = parse(text)?.inputs ?? {};
  if (model.startsWith("typesafe/jev")) {
    const answers = Object.fromEntries(
      Object.entries(inputs.questions ?? {}).map(([name, question]) => [
        name,
        question.type === "noul"
          ? { type: "noul", noul: 0.5 }
          : question.type === "choice"
            ? {
                type: "choice",
                choice: Object.keys(question.criteria)[0],
                confidence: 0.5,
                probabilities: {},
              }
            : { type: "score", score: 0, confidence: 0.5, probabilities: {} },
      ]),
    );
    return {
      model: model === "typesafe/jev" ? "jev-1.13.0" : model.replace("typesafe/", ""),
      answers,
      usage: { input_tokens: 1, output_tokens: 0 },
    };
  }
  const asked = parse(String(inputs.messages?.[0]?.content ?? ""))?.questions;
  const reply =
    asked === undefined
      ? { ok: true }
      : Object.fromEntries(
          Object.entries(asked).map(([name, question]) => {
            if (question.type === "noul") return [name, { probability: 0.5 }];
            if (question.type === "choice") {
              const labels = Object.keys(question.criteria);
              return [
                name,
                {
                  label: labels[0],
                  confidence: 0.5,
                  probabilities: Object.fromEntries(labels.map((label) => [label, 0.5])),
                },
              ];
            }
            return [
              name,
              {
                level: 0,
                confidence: 0.5,
                probabilities: question.criteria.map(() => 0.5),
              },
            ];
          }),
        );
  return {
    content: [{ type: "text", text: JSON.stringify(reply) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 },
  };
};

/** The scripted answers of Jev, with `otherwise` for a label its question does not offer. */
const offered = ({ json, otherwise }, text) => {
  const questions = parse(text)?.inputs?.questions ?? {};
  const answers = Object.entries(json.answers).map(([name, answer]) => {
    const criteria = questions[name]?.criteria;
    const known = answer.type !== "choice" || criteria === undefined || answer.choice in criteria;
    return [name, known ? answer : { ...answer, choice: otherwise }];
  });
  return { ...json, answers: Object.fromEntries(answers) };
};

const thinkingRefused = (model, text) =>
  /^anthropic\/claude-(opus|sonnet)-5\.[5-9]$/.test(model) &&
  parse(text)?.inputs?.thinking?.type === "disabled";
/** Cloudflare's answer, as measured on `anthropic/claude-opus-5.6` (2026-12-22). */
const THINKING_REFUSED = {
  errors: [
    {
      code: 7003,
      message:
        'Model execution failed (User Input Error): Invalid value at thinking.type: Invalid input: expected "adaptive"',
    },
  ],
};

/** The entry that answers this call, consumed by one use; `null` when none matches. */
const take = (model, text) => {
  const entry = entries.find(
    (candidate) =>
      (candidate.contains === undefined || text.includes(candidate.contains)) &&
      (candidate.lacks === undefined || !text.includes(candidate.lacks)) &&
      (candidate.model === undefined || candidate.model === model),
  );
  if (entry === undefined) return null;
  if (entry.left > 0) {
    entry.left -= 1;
    if (entry.left === 0) entries = entries.filter((candidate) => candidate !== entry);
  }
  return entry;
};

/** Records one model call; returns its log entry. */
export const logCall = (model, path, text) => {
  received += 1;
  const call = { n: received, model, path, text, entry: null, closed: null };
  calls.push(call);
  if (calls.length > 5000) calls.splice(0, calls.length - 5000);
  return call;
};

/**
 * Answers a call from the script, or returns `false` to leave it to the
 * stand-in's other paths.
 */
export const answerFromScript = async (call, response) => {
  const entry = take(call.model, call.text);
  if (entry === null) return false;
  call.entry = entry.id;
  const { answer } = entry;
  let gone = false;
  response.on("close", () => {
    gone = true;
    if (!response.writableFinished) call.closed ??= "aborted";
  });
  if (answer.hold === true) {
    // Held until the binding closes the connection.
    await new Promise((done) => response.on("close", done));
    return true;
  }
  if (typeof answer.delayMs === "number" && answer.delayMs > 0) await sleep(answer.delayMs);
  if (gone) return true;
  if (answer.drop === "unanswered") {
    call.closed = "aborted";
    response.destroy();
    return true;
  }
  const refused = answer.wellFormed === true && thinkingRefused(call.model, call.text);
  const json = refused
    ? THINKING_REFUSED
    : answer.wellFormed === true
      ? wellFormed(call.model, call.text)
      : answer.otherwise === undefined
        ? answer.json
        : offered(answer, call.text);
  const text = json !== undefined ? JSON.stringify(json) : String(answer.text ?? "");
  response.writeHead(refused ? 400 : (answer.status ?? 200), {
    "content-type": json !== undefined ? "application/json" : "text/plain",
    "content-length": Buffer.byteLength(text),
  });
  if (answer.drop === "halfway") {
    call.closed = "aborted";
    response.write(text.slice(0, text.length / 2), () => response.destroy());
    return true;
  }
  response.end(text);
  call.closed = "answered";
  return true;
};

/** `/__control/ai-script` and `/__control/ai-calls`; `false` for any other path. */
export const scriptControl = (url, request, response, readBody, json) => {
  if (url.pathname === "/__control/ai-script" && request.method === "POST") {
    void readBody(request).then((text) => {
      const added = [];
      for (const entry of JSON.parse(text).entries ?? []) {
        const id = nextId;
        nextId += 1;
        entries.push({
          id,
          ...(entry.contains === undefined ? {} : { contains: entry.contains }),
          ...(entry.lacks === undefined ? {} : { lacks: entry.lacks }),
          ...(entry.model === undefined ? {} : { model: entry.model }),
          left: entry.times ?? 1,
          answer: entry.answer,
        });
        added.push(id);
      }
      json(response, 200, { ids: added });
    });
    return true;
  }
  if (url.pathname === "/__control/ai-script" && request.method === "DELETE") {
    // `ids`: only these entries; none given: every entry.
    const ids = url.searchParams.get("ids");
    if (ids === null) entries = [];
    else {
      const drop = new Set(ids.split(",").map(Number));
      entries = entries.filter((entry) => !drop.has(entry.id));
    }
    json(response, 200, { ok: true });
    return true;
  }
  if (url.pathname === "/__control/ai-calls" && request.method === "GET") {
    // `after`: only calls received after the call with this number.
    const contains = url.searchParams.get("contains");
    const after = Number(url.searchParams.get("after") ?? "0");
    // `entries`: only calls these entries took, each with its body.
    const by = url.searchParams.get("entries")?.split(",").map(Number) ?? null;
    json(response, 200, {
      received,
      calls: calls
        .filter((call) => call.n > after && (contains === null || call.text.includes(contains)))
        .filter((call) => by === null || by.includes(call.entry))
        .map(({ n, model, path, text, entry, closed }) => ({
          n,
          model,
          path,
          length: text.length,
          limits: limitsOf(text),
          entry,
          closed,
          ...(by === null ? {} : { body: parse(text) }),
        })),
    });
    return true;
  }
  return false;
};
