// Pass 1. A debrief written afterwards (`PRODUCT.md` section 5.4). No match of
// this evening had a grant, so one that ended has its log laid out as its
// debrief, and one that nothing ended has none. The owner has the model write
// the debrief of either, also while a later match is played: once for each
// match, one call for each time, given the log of the match it names, and its
// text lands on that match and no other.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail, group } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { documentOf, type OpenCall } from "./llm.ts";
import { end } from "./mission.ts";
import { debrief, refusal } from "./provider.ts";

type Act =
  | { readonly op: "load" | "tick" | "end" }
  | { readonly op: "rewrite"; readonly epoch: number }
  | { readonly op: "write"; readonly call: string; readonly well: boolean };

interface State {
  game: Game;
  over: boolean;
  /** The matches that ended. */
  ended: number[];
  /** The matches the owner had rewritten, and the text the model wrote. */
  rewritten: Record<number, string | null>;
  /** The answer the rewrite in flight must get. */
  expected: 200 | 400;
}

interface Opened {
  readonly debrief: {
    readonly status: string;
    readonly markdown: string | null;
    readonly rewritable?: boolean;
  };
}

const missionOf = (epoch: number): string => `tear-mission-${epoch}`;
const squadOf = (epoch: number): string => `g-only-in-${epoch}`;

/** The log a debrief call was given. */
const logOf = (call: OpenCall) =>
  documentOf(call) as {
    readonly mission: { readonly id: string };
    readonly timeline?: ReadonlyArray<{ readonly text: string }>;
  };

const stack = stavkaHost({}, undefined, false, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-match-rewrite",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: { ...newGame(), epoch: 0 },
    over: false,
    ended: [],
    rewritten: {},
    expected: 200,
  }),
  choices(w): Choice<Act>[] {
    const { game, over } = w.state;
    const writing = w.calls.flatMap((call) => [
      choice<Act>({ op: "write", call: call.id, well: true }, 2),
      choice<Act>({ op: "write", call: call.id, well: false }),
    ]);
    if (game.epoch === 0) return [choice<Act>({ op: "load" })];
    // The first tick brings the world, the next one a squad that is told apart.
    if (game.next < 2) return [...writing, choice<Act>({ op: "tick" }, 3)];
    return [
      ...writing,
      choice<Act>({ op: "load" }, 2),
      ...(over ? [] : [choice<Act>({ op: "end" })]),
      ...Array.from({ length: over ? game.epoch : game.epoch - 1 }, (_, at) =>
        choice<Act>({ op: "rewrite", epoch: at + 1 }, 2),
      ),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "load":
        state.game = { ...newGame(), epoch: game.epoch + 1 };
        state.over = false;
        return send({
          as: "game",
          call: "connect",
          body: { ...connect(state.game.epoch), mission_id: missionOf(state.game.epoch) },
        });
      case "tick":
        return send(
          tick(game, {
            groups: game.next === 0 ? SQUADS : [...SQUADS, group(squadOf(game.epoch), 2)],
          }),
        );
      case "end":
        state.over = true;
        state.ended.push(game.epoch);
        return send(end(game.epoch));
      case "rewrite":
        state.expected = action.epoch in state.rewritten ? 400 : 200;
        state.rewritten[action.epoch] ??= null;
        return send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: action.epoch },
        });
      case "write": {
        const call = w.calls.find((open) => open.id === action.call);
        if (call === undefined) return;
        const { id } = logOf(call).mission;
        const text = `# The model on ${id}`;
        if (action.well) {
          for (const epoch of Object.keys(state.rewritten).map(Number)) {
            if (missionOf(epoch) === id) state.rewritten[epoch] = text;
          }
        }
        w.services["llm"]?.reply(call.id, action.well ? debrief(text) : refusal());
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (call.as === "operator" && call.path.endsWith("/rewrite")) {
      assert(
        answer.status === state.expected,
        "once-for-each-match",
        `expected ${state.expected}, answered ${JSON.stringify(answer)}`,
      );
      return;
    }
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(state.game, call, answer);
  },
  check(w) {
    const { game, over, ended, rewritten } = w.state;
    const { matches, detail } = w.snapshots.stavka;
    const asked = w.calls.map(logOf);
    for (const { mission, timeline = [] } of asked) {
      const named = Object.keys(rewritten).find((epoch) => missionOf(Number(epoch)) === mission.id);
      expect(
        timeline.flatMap(({ text }) => /squad (g-only-in-\d+) joined/.exec(text)?.[1] ?? []),
        "the-model-gets-the-log-of-that-match",
      ).toEqual([squadOf(Number(named))]);
    }
    const last = over ? game.epoch : game.epoch - 1;
    const epochs = Array.from({ length: Math.max(0, last) }, (_, at) => at + 1);
    expect(
      epochs.map((epoch) => {
        const opened = matches[epoch]?.body as Opened | undefined;
        const { status, markdown, rewritable } = opened?.debrief ?? {};
        return {
          status: status === "failed" ? "ready" : status,
          text: markdown?.startsWith("# The model on")
            ? markdown
            : (markdown?.includes(missionOf(epoch)) ?? null),
          rewritable,
        };
      }),
      "every-match-has-its-own-debrief",
    ).toEqual(
      epochs.map((epoch) => ({
        status: asked.some(({ mission }) => mission.id === missionOf(epoch))
          ? "writing"
          : epoch in rewritten || ended.includes(epoch)
            ? "ready"
            : "unavailable",
        // The log laid out stays when the model does not write it.
        text: rewritten[epoch] ?? (epoch in rewritten || ended.includes(epoch) ? true : null),
        rewritable: !(epoch in rewritten),
      })),
    );
    if (detail !== null) {
      expect((detail as Detail).summary.grant, "no-grant-comes-of-it").toEqual(null);
    }
  },
});
