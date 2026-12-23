// Pass 1. What a fight tells the general (`PRODUCT.md` section 5.3). A squad
// in contact loses a man every twenty seconds. Each loss asks its sergeant and
// whether the news is worth the general's time: a sergeant that calls for
// support, or news that is, has the general asked again at once; anything else
// waits for its interval, an hour here. A sergeant that chooses the same thing
// again within its heartbeat gives no second order. The model moves the clock.
import { assert, choice, type Choice, reply as provider, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, sequence } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import type { OpenCall } from "./llm.ts";
import { askedOf, decision, grant, type Tier, tierOf } from "./provider.ts";

const SQUAD = "g-alpha";

type Says = "press" | "hold" | "call_support";

type Act =
  | { readonly op: "report" }
  | { readonly op: "grant" }
  | { readonly op: "general"; readonly call: string }
  /** `news`: the losses are worth the general's time. */
  | {
      readonly op: "sergeant";
      readonly call: string;
      readonly says: Says;
      readonly news: boolean;
    };

interface State {
  game: Game;
  /** Seconds the clock was moved. */
  clock: number;
  /** The general's last call before this step, and when it came. */
  asked: { readonly call: number; readonly at: number } | null;
  /** Somebody wants the general to look. */
  woken: boolean;
  /** What the sergeant last had the squad do. */
  doing: Says | null;
  /** How often the sergeant chose something new. */
  orders: number;
}

const HOUR = "3600";
const stack = stavkaHost(
  {
    GENERAL_INTERVAL_SECONDS: HOUR,
    GENERAL_UNDER_FIRE_SECONDS: "0",
    SERGEANT_HEARTBEAT_SECONDS: HOUR,
    SERGEANT_ROUND_SECONDS: "0",
  },
  undefined,
  true,
);

const open = (calls: ReadonlyArray<OpenCall>, tier: Tier): OpenCall | undefined =>
  calls.find((call) => tierOf(call) === tier);

/** A call of the general nobody has seen yet. */
const fresh = (calls: ReadonlyArray<OpenCall>, { asked }: Pick<State, "asked">) => {
  const general = open(calls, "general");
  return general !== undefined && sequence(general.id) !== asked?.call ? general : undefined;
};

/** The answer of the sergeant's model: the action, and whether the events matter. */
const verdict = (call: OpenCall, says: Says, news: boolean) =>
  provider.json(200, {
    model: "jev-1.13.0",
    answers: Object.fromEntries(
      Object.entries(askedOf(call).questions ?? {}).map(([name, { type }]) => [
        name,
        type === "choice"
          ? { type, choice: says, confidence: 0.9, probabilities: { [says]: 0.9 } }
          : type === "noul"
            ? { type, noul: name.startsWith("triage") && news ? 0.95 : 0.1 }
            : { type, score: 0, confidence: 0.9, probabilities: {} },
      ]),
    ),
    usage: { input_tokens: 1, output_tokens: 0 },
  });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-front-line",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    clock: 0,
    asked: null,
    woken: false,
    doing: null,
    orders: 0,
  }),
  choices(w): Choice<Act>[] {
    if (w.state.game.acked === null) return [choice<Act>({ op: "report" })];
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    // A sergeant's call is given up after 2 s: an open one is answered next.
    const sergeant = open(w.calls, "sergeant");
    if (sergeant !== undefined) {
      return (["press", "hold", "call_support"] as const).flatMap((says) =>
        [false, true].map((news) =>
          choice<Act>({ op: "sergeant", call: sergeant.id, says, news }, news ? 1 : 2),
        ),
      );
    }
    const general = open(w.calls, "general");
    return [
      general === undefined
        ? choice<Act>({ op: "report" })
        : choice<Act>({ op: "general", call: general.id }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const general = fresh(w.calls, state);
    if (general !== undefined) {
      state.asked = { call: sequence(general.id), at: state.clock };
      state.woken = false;
    }
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "general") {
      w.services["llm"]?.reply(action.call, decision([]));
      return;
    }
    if (action.op === "sergeant") {
      const call = open(w.calls, "sergeant");
      if (call === undefined) return;
      if (action.says === "call_support") state.woken = true;
      else if (action.says !== state.doing) state.orders += 1;
      state.doing = action.says;
      const { triage } = (askedOf(call).state ?? {}) as { readonly triage?: unknown };
      if (action.news && triage !== undefined) state.woken = true;
      w.services["llm"]?.reply(call.id, verdict(call, action.says, action.news));
      return;
    }
    const { game } = state;
    const first = game.next === 0;
    if (!first) {
      state.clock += 20;
      w.hosts.stavka.send({ as: "clock", seconds: 20 });
    }
    // The squad and the enemy move on a little, so that no order is the one before.
    const x = 1507 + game.next * 40;
    const { position } = group(SQUAD);
    const squad = { ...group(SQUAD), position: [x, position[1], position[2]] as const };
    const enemy = contact("e-1", SQUAD, [x + 100, position[1], position[2]]);
    const loss = {
      id: `e-${game.next}`,
      type: "casualty",
      timestamp: 5,
      significance: "urgent",
      group_id: SQUAD,
      position: squad.position,
    } as const;
    w.hosts.stavka.send(
      full(game, { groups: [squad], contacts: [enemy], events: first ? [] : [loss] }),
    );
    // The sergeants are asked a second after the news.
    if (!first) w.hosts.stavka.send({ as: "wait", ms: 1_050 });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || detail.summary.grant === null) return;
    const line = detail.decisions.filter((entry) => entry.actor === "sergeant");
    // On a slow machine an answer can miss the 2 s: nobody heard it.
    if (line.some((entry) => entry.status === "failed")) return;
    const { asked, clock, woken } = state;
    const waits = woken && asked !== null && clock > asked.at;
    if (asked !== null && open(w.calls, "general")?.id !== `llm#${asked.call}`) {
      assert(
        waits === (fresh(w.calls, state) !== undefined),
        "the-general-is-asked-when-the-line-calls",
        `${clock} s in, the general, last asked at ${asked.at} s, was ${waits ? "called for and is not asked" : "asked, and nobody had called for it"}`,
      );
    }
    const given = line.flatMap((entry) => entry.orders).length;
    assert(
      given <= state.orders,
      "a-sergeant-does-not-repeat-itself",
      `the sergeant gave ${given} orders; ${state.orders} of its answers said something new`,
    );
  },
});
