// Pass 1. The bodies the shipped addon posted in real games (`host/captures`),
// byte for byte but for the session's name, in the order it posted them. A
// body answered with a 4xx stops the addon's bridge for the rest of the match,
// and a reply its reader does not take is asked for again and comes the same
// (`packages/protocol/README.md`, `mods/Stavka`, `StavkaRuntime.c`).
//
// - a-body-of-the-game-is-taken: every one is answered 200.
// - the-addon-reads-the-answer: its reader takes the reply and every order in it.
// - a-retry-gets-the-same-answer: the last body sent again, as after a lost answer.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { connectUnread, tickUnread } from "../support/addon.ts";
import { type HttpReply, type Stack, stavka } from "../support/stack.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../host/captures");
const GAMES = [...readdirSync(ROOT)].sort();
/** The bodies one step sends: a game has 31 to 183. */
const AT_ONCE = 30;

interface Posted {
  readonly path: string;
  readonly text: string;
}

const recorded = (game: string): ReadonlyArray<Posted> => {
  const index = JSON.parse(readFileSync(join(ROOT, game, "index.json"), "utf8")) as ReadonlyArray<{
    readonly path: string;
    readonly file: string;
  }>;
  return index.map(({ path, file }) => ({
    path,
    text: readFileSync(join(ROOT, game, file), "utf8"),
  }));
};

type Act =
  | { readonly op: "play"; readonly game: string; readonly from: number }
  | { readonly op: "again"; readonly game: string; readonly at: number };

interface Trial {
  readonly stack: Stack;
  readonly session: string;
}

interface Answered {
  readonly posted: Posted;
  readonly answer: HttpReply;
}

const engine = host<Trial, Act, ReadonlyArray<Answered>, null>({
  async open() {
    const stack = await stavka({ RULE_INTERVAL_SECONDS: "0.1" });
    return { stack, session: stack.nextSession() };
  },
  async act({ stack, session }, action) {
    const bodies = recorded(action.game);
    const sent =
      action.op === "play"
        ? bodies.slice(action.from, action.from + AT_ONCE)
        : bodies.slice(action.at, action.at + 1);
    const answers: Answered[] = [];
    for (const { path, text } of sent) {
      const posted = { path, text: text.replaceAll('"check-capture', `"${session}`) };
      const answer = await stack.request("POST", path, {
        identity: "service",
        bearer: "game",
        contentType: "application/x-www-form-urlencoded",
        body: posted.text,
      });
      answers.push({ posted, answer });
    }
    return answers;
  },
  settle: async () => {},
  observe: async () => null,
});

interface State {
  game: string | null;
  sent: number;
  total: number;
  last: Answered | null;
}

export default test<Act, State, { engine: typeof engine }>({
  id: "commander-addon-recorded",
  maxSteps: 8,
  hosts: { engine },
  state: () => ({ game: null, sent: 0, total: 0, last: null }),
  choices({ state }): Choice<Act>[] {
    const { game, sent, total } = state;
    if (game === null) return GAMES.map((name) => choice<Act>({ op: "play", game: name, from: 0 }));
    return [
      ...(sent < total ? [choice<Act>({ op: "play", game, from: sent }, 4)] : []),
      choice<Act>({ op: "again", game, at: sent - 1 }),
    ];
  },
  act({ state, hosts }, action) {
    if (action.op === "play") {
      state.game = action.game;
      state.total = recorded(action.game).length;
      state.sent = Math.min(state.total, action.from + AT_ONCE);
    }
    hosts.engine.send(action);
  },
  reply({ state }, sent, raw) {
    const { op } = sent.action as Act;
    for (const answered of raw as ReadonlyArray<Answered>) {
      const { posted, answer } = answered;
      const said = JSON.stringify(answer.body).slice(0, 300);
      assert(
        answer.status === 200,
        "a-body-of-the-game-is-taken",
        `${posted.path} ${posted.text.slice(0, 200)} was answered ${answer.status} ${said}`,
      );
      const unread =
        posted.path === "/api/connect"
          ? connectUnread(answer.body)
          : posted.path === "/api/tick"
            ? tickUnread(answer.body, (JSON.parse(posted.text) as { tick_id: number }).tick_id)
            : null;
      assert(
        unread === null,
        "the-addon-reads-the-answer",
        `the addon cannot read ${unread} of ${said}`,
      );
      if (op === "again") {
        expect(answer.body, "a-retry-gets-the-same-answer").toEqual(state.last?.answer.body);
      }
      state.last = answered;
    }
  },
});
