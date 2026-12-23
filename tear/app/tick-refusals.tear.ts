// Pass 1. A tick with one mistake in it is refused (`packages/protocol/README.md`:
// bodies are decoded closed), and the refusal is what an operator reads to
// find that mistake. A tick is one of two kinds, `full` or `delta`.
//
// - names-the-one-mistake: the message points at the place of the mistake and
//   at no other; it does not hold the tick against the kind it is not.
import { type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { type HttpReply, type Stack, stavka } from "../support/stack.ts";
import { deltaTick, errorCode, fullTick, group } from "../support/wire.ts";

/** Where a key is removed, or gets a neighbour the protocol does not have; `state` is `snapshot` or `changes`. */
const KEYS = {
  timestamp: ["timestamp"],
  "game time": ["state", "mission", "time_elapsed_seconds"],
  players: ["state", "mission", "player_count", "enemy"],
  manpower: ["state", "resources", "manpower"],
} as const;

interface Act {
  readonly op: "send";
  readonly kind: "full" | "delta";
  readonly key: keyof typeof KEYS;
  readonly mistake: "removed" | "unknown neighbour";
}

interface Trial {
  readonly stack: Stack;
  readonly session: string;
}

const pathOf = ({ kind, key, mistake }: Act): ReadonlyArray<string> => {
  const path = KEYS[key].map((part) =>
    part === "state" ? (kind === "full" ? "snapshot" : "changes") : part,
  );
  return mistake === "removed" ? path : [...path.slice(0, -1), "surprise"];
};

const bodyOf = (session: string, action: Act): unknown => {
  const tick =
    action.kind === "full"
      ? fullTick({ epoch: 1, tickId: 1, groups: [group("g1")] })
      : deltaTick({ epoch: 1, tickId: 2, sinceTick: 1, upserted: [group("g1")] });
  const body = structuredClone({ ...tick, session_id: session }) as Record<string, unknown>;
  const path = pathOf(action);
  const holder = path.slice(0, -1).reduce((at, part) => at[part] as Record<string, unknown>, body);
  const last = path.at(-1) as string;
  if (action.mistake === "removed") delete holder[last];
  else holder[last] = 1;
  return body;
};

const game = host<Trial, Act, HttpReply, null>({
  async open() {
    const stack = await stavka();
    return { stack, session: stack.nextSession() };
  },
  act: (trial, action) => trial.stack.game("tick", bodyOf(trial.session, action)),
  settle: async () => {},
  observe: async () => null,
});

/** The places a refusal names: `at ["snapshot"]["mission"]["map"]`. */
const placesIn = (reply: HttpReply): ReadonlyArray<string> => {
  const { error } = reply.body as { error?: { message?: unknown } };
  return [...String(error?.message).matchAll(/ at ((?:\[[^\]]+\])+)/g)].map(([, at]) => at ?? "");
};

export default test<Act, undefined, { game: typeof game }>({
  id: "app-tick-refusals",
  maxSteps: 10,
  hosts: { game },
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "send",
      g.object({
        op: "send" as const,
        kind: g.element<Act["kind"]>(["full", "delta"]),
        key: g.element(Object.keys(KEYS) as ReadonlyArray<Act["key"]>),
        mistake: g.element<Act["mistake"]>(["removed", "unknown neighbour"]),
      }) as never,
    ),
  ],
  act(w, action) {
    w.hosts.game.send(action);
  },
  reply(_w, sent, raw) {
    const reply = raw as HttpReply;
    const place = pathOf(sent.action as Act)
      .map((part) => `["${part}"]`)
      .join("");
    expect(
      { status: reply.status, code: errorCode(reply), places: placesIn(reply) },
      "names-the-one-mistake",
    ).toEqual({ status: 400, code: "INVALID_MESSAGE", places: [place] });
  },
});
