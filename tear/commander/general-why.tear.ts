// Pass 1. The general is told why it is asked before its time (`PRODUCT.md`
// section 5.3) in words it can use: the squad and what happened to it, never
// the number of a report. Something happens to one of two squads once the general has
// decided: it is destroyed, it loses a man out of sight of any enemy, or it
// loses a man in a fight and its sergeants find that the general should know.
// 20 s later, well before the 45 s of its own interval, the general is asked.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, sequence } from "../support/wire.ts";
import { ASKED_MS, contact, type GameEvent } from "./field.ts";
import { acknowledged, type Game, newGame, SQUADS } from "./game.ts";
import { documentOf, type OpenCall } from "./llm.ts";
import { decision, grant, tierOf } from "./provider.ts";
import { sergeants } from "./scripted.ts";
import { report } from "./standing.ts";

const [ALPHA, BRAVO] = SQUADS as [(typeof SQUADS)[number], (typeof SQUADS)[number]];

/** What happens to bravo, and what the general is to be told of it. */
const NEWS = {
  "it is destroyed": { type: "group_destroyed", why: `destroyed:${BRAVO.id}` },
  "it loses a man": { type: "casualty", why: `casualty:${BRAVO.id}` },
  "it loses a man in a fight": { type: "casualty", why: `casualty:${BRAVO.id}` },
} as const satisfies Record<string, { readonly type: GameEvent["type"]; readonly why: string }>;
type News = keyof typeof NEWS;

type Act =
  | { readonly op: "start" | "report" | "grant" }
  /** The general decides, and then this happens. */
  | { readonly op: "decide"; readonly call: string; readonly news: News }
  /** A second for the sergeants, then 20 s, and the game reports once more. */
  | { readonly op: "later" };

interface State {
  game: Game;
  started: boolean;
  news: News | null;
  told: boolean;
  /** The newest call when the general had decided. */
  decided: number;
  later: boolean;
}

const stack = stavkaHost({ GENERAL_UNDER_FIRE_SECONDS: "0" }, undefined, true);

const asked = (calls: ReadonlyArray<OpenCall>, since: number): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general" && sequence(call.id) > since);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-why",
  maxSteps: 8,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    started: false,
    news: null,
    told: false,
    decided: 0,
    later: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.started) return [choice<Act>({ op: "start" })];
    if (state.game.acked === null) return [choice<Act>({ op: "report" })];
    if ((w.snapshots.stavka.detail as Detail).summary.grant === null) {
      return [choice<Act>({ op: "grant" })];
    }
    if (state.news === null) {
      const [call] = asked(w.calls, 0);
      return call === undefined
        ? [choice<Act>({ op: "report" })]
        : (Object.keys(NEWS) as News[]).map((news) =>
            choice<Act>({ op: "decide", call: call.id, news }),
          );
    }
    if (!state.told) return [choice<Act>({ op: "report" })];
    return state.later ? [] : [choice<Act>({ op: "later" })];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "start") {
      state.started = true;
      const provider = [sergeants("call_support", 0.3, 0, 0.9)];
      w.hosts.stavka.send({ as: "wait", ms: 0, provider });
      return;
    }
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 100));
      return;
    }
    if (action.op === "decide") {
      state.news = action.news;
      state.decided = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      w.services["llm"]?.reply(action.call, decision([]));
      return;
    }
    if (action.op === "later") {
      state.later = true;
      w.hosts.stavka.send({ as: "wait", ms: ASKED_MS });
      w.hosts.stavka.send({ as: "clock", seconds: 20 });
    }
    const { news } = state;
    const first = news !== null && !state.told;
    if (first) state.told = true;
    const { id, position } = BRAVO;
    const event = { id: "e-1", timestamp: 1_796_926_020, significance: "urgent" } as const;
    const fight = news === "it loses a man in a fight";
    w.hosts.stavka.send(
      report(state.game, {
        groups: news === "it is destroyed" ? [ALPHA] : SQUADS,
        contacts: fight ? [contact("x-1", id, [position[0] + 100, position[1], position[2]])] : [],
        events: first ? [{ ...event, type: NEWS[news].type, group_id: id, position }] : [],
      }),
    );
  },
  reply(w, sent, reply) {
    acknowledged(w.state.game, sent.action as Call, reply as { status: number; body: unknown });
  },
  check(w) {
    const { state } = w;
    if (state.news === null) return;
    const calls = asked(w.calls, state.decided);
    const why = calls.map((call) => (documentOf(call) as { trigger?: unknown } | null)?.trigger);
    if (!state.later) return;
    assert(
      why.length > 0 && why.every((one) => one === NEWS[state.news as News].why),
      "the-general-is-told-what-happened-to-which-squad",
      `${state.news}: the general was asked because of ${JSON.stringify(why)}`,
    );
  },
});
