// Pass 1. A game body that is JSON but not a protocol message is refused with
// HTTP 400 and the error envelope (`PRODUCT.md` section 7,
// `packages/protocol/README.md`), however deeply a value in it is nested, and
// the ingress goes on answering: a well-formed connect is accepted after it.
import {
  assert,
  choice,
  type Choice,
  expect,
  g,
  generated,
  host,
  knownBug,
  test,
} from "@anomaly/tear/mbt";

import { type HttpReply, type Stack, stavka } from "../support/stack.ts";
import { errorCode } from "../support/wire.ts";

type GameCall = "connect" | "map" | "tick" | "disconnect";
/** The value sits under a key the protocol does not have, or where a text is expected. */
type Place = "unknown-key" | "session_id";
/** Nested arrays (`[[…]]`) or nested objects (`{"a":{"a":…}}`). */
type Shape = "arrays" | "objects";

type Act =
  | {
      readonly op: "nested";
      readonly call: GameCall;
      readonly place: Place;
      readonly shape: Shape;
      readonly depth: number;
    }
  | { readonly op: "connect" };

interface Trial {
  readonly stack: Stack;
  readonly session: string;
}

const FORM = "application/x-www-form-urlencoded";
const ISSUE = "https://github.com/Reidond/stavka/issues/124";

/** A value nested `depth` levels deep, as JSON text: no parser on this side reads it. */
const nested = (shape: Shape, depth: number): string =>
  shape === "arrays"
    ? `${"[".repeat(depth)}${"]".repeat(depth)}`
    : `${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`;

const connectBody = (sessionJson: string, extra = ""): string =>
  `{"protocol_version":1,"session_id":${sessionJson},"faction":"OPFOR","mission_epoch":1,` +
  `"mission_id":"tear-arland","map_name":"Arland","doctrine":"balanced"${extra}}`;

const bodyOf = (trial: Trial, action: Act): string => {
  if (action.op === "connect") return connectBody(JSON.stringify(trial.session));
  const value = nested(action.shape, action.depth);
  return action.place === "session_id"
    ? connectBody(value)
    : connectBody(JSON.stringify(trial.session), `,"x":${value}`);
};

const game = host<Trial, Act, HttpReply, null>({
  async open() {
    const stack = await stavka();
    return { stack, session: stack.nextSession() };
  },
  act: (trial, action) =>
    trial.stack.request("POST", `/api/${action.op === "connect" ? "connect" : action.call}`, {
      identity: "service",
      bearer: "game",
      contentType: FORM,
      body: bodyOf(trial, action),
    }),
  settle: async () => {},
  observe: async () => null,
});

// The deepest of each still fits the 900,000 bytes a body may have.
const DEPTHS: Readonly<Record<Shape, ReadonlyArray<number>>> = {
  arrays: [1, 40, 3_000, 400_000],
  objects: [1, 40, 3_000, 100_000],
};

const nestedOf = (shape: Shape): Choice<Act> =>
  generated<Act>(
    `nested-${shape}`,
    g.object({
      op: "nested" as const,
      call: g.element<GameCall>(["connect", "map", "tick", "disconnect"]),
      place: g.element<Place>(["unknown-key", "session_id"]),
      shape: g.constant(shape),
      depth: g.element(DEPTHS[shape]),
    }) as never,
  );

export default test<Act, undefined, { game: typeof game }>({
  id: "app-game-body",
  maxSteps: 10,
  hosts: { game },
  choices: (): Choice<Act>[] => [
    nestedOf("arrays"),
    nestedOf("objects"),
    choice<Act>({ op: "connect" }, 1),
  ],
  act(w, action) {
    w.hosts.game.send(action);
  },
  reply(_w, sent, raw) {
    const answer = raw as HttpReply;
    const action = sent.action as Act;
    if (action.op === "connect") {
      expect(answer.status, "ingress-still-answers").toEqual(200);
      return;
    }
    // A few thousand levels are enough for an empty 500.
    if (answer.status === 500) knownBug("nested-body-answered-500", { issue: ISSUE });
    const what = `${action.call} with ${action.place} nested ${action.depth} ${action.shape} deep`;
    assert(
      answer.status === 400 && errorCode(answer) !== null,
      "nested-body-refused",
      `${what} was answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 160)}, not 400 with { error: { code, message } }`,
    );
  },
});
