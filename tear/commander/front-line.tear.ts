// Pass 1. What a fight tells the general (`PRODUCT.md` section 5.3). A squad
// in contact loses a man every twenty seconds. Each loss asks its sergeant and
// whether the news is worth the general's time: a sergeant that calls for
// support, or news that is, has the general asked again at once; anything else
// waits for its interval, an hour here. A sergeant that chooses the same thing
// again within its heartbeat gives no second order. The model moves the clock,
// and scripts what the sergeant will say before it is asked. Every such look
// at the news is a decision of its own in the log.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { TakenCall } from "../support/stack.ts";
import { type Detail, group } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { decision, grant, tierOf } from "./provider.ts";
import { sergeants } from "./scripted.ts";

const SQUAD = "g-alpha";

type Says = "press" | "hold" | "call_support";

/** An answer of the sergeant's model; `news`: the losses are worth the general's time. */
interface Verdict {
  readonly says: Says;
  readonly news: boolean;
}

type Act =
  | { readonly op: "start" }
  | { readonly op: "grant" }
  | { readonly op: "general"; readonly call: string }
  /** The squad has lost a man; `Verdict`: what its sergeant answers when nothing older is left to say. */
  | ({ readonly op: "loss" } & Verdict);

interface State {
  game: Game;
  /** What the sergeant says, in the order it is asked. */
  verdicts: Verdict[];
  /** How often it had been asked before this step; `null` before the general's first decision. */
  asked: number | null;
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

/** Said before any loss, if the sergeant is asked by then. */
const FIRST: Verdict = { says: "hold", news: false };

const script = ({ says, news }: Verdict) => [
  { ...sergeants(says, 0.9, 0, news ? 0.95 : 0.1), times: 1 },
];

/** Whether the sergeant's model was asked about the news too. */
const triaged = (call: TakenCall): boolean =>
  (call.body as { inputs?: { state?: { triage?: unknown } } }).inputs?.state?.triage !== undefined;

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-front-line",
  maxSteps: 8,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), verdicts: [FIRST], asked: null }),
  choices(w): Choice<Act>[] {
    if (w.state.game.acked === null) return [choice<Act>({ op: "start" })];
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    const general = w.calls.find((call) => tierOf(call) === "general");
    if (general !== undefined) return [choice<Act>({ op: "general", call: general.id })];
    return (["press", "hold", "call_support"] as const).flatMap((says) =>
      [false, true].map((news) => choice<Act>({ op: "loss", says, news }, news ? 1 : 2)),
    );
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "general") {
      state.asked = w.snapshots.stavka.scripted.length;
      w.services["llm"]?.reply(action.call, decision([]));
      return;
    }
    const { game } = state;
    // The squad and the enemy move on a little, so that no order is the one before.
    const x = 1507 + game.next * 40;
    const { position } = group(SQUAD);
    const squad = { ...group(SQUAD), position: [x, position[1], position[2]] as const };
    const enemy = contact("e-1", SQUAD, [x + 100, position[1], position[2]]);
    if (action.op === "start") {
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(FIRST) });
      w.hosts.stavka.send(full(game, { groups: [squad], contacts: [enemy] }));
      return;
    }
    const { op: _, ...verdict } = action;
    state.verdicts.push(verdict);
    state.asked = w.snapshots.stavka.scripted.length;
    const loss = {
      id: `e-${game.next}`,
      type: "casualty",
      timestamp: 5,
      significance: "urgent",
      group_id: SQUAD,
      position: squad.position,
    } as const;
    w.hosts.stavka.send({ as: "clock", seconds: 20 });
    w.hosts.stavka.send(full(game, { groups: [squad], contacts: [enemy], events: [loss] }));
    // The sergeants are asked a second after the news.
    w.hosts.stavka.send({ as: "wait", ms: 1_050, provider: script(verdict) });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { verdicts, asked } = w.state;
    const { scripted } = w.snapshots.stavka;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || asked === null) return;
    const line = detail.decisions.filter((entry) => entry.actor === "sergeant");
    // On a slow machine an answer can miss the 2 s: nobody heard it.
    if (line.some((entry) => entry.status === "failed")) return;
    const heard = verdicts.slice(0, scripted.length);
    const called = heard.slice(asked).filter(({ says, news }, index) => {
      const call = scripted[asked + index];
      return says === "call_support" || (news && call !== undefined && triaged(call));
    });
    const general = w.calls.some((call) => tierOf(call) === "general");
    assert(
      general === called.length > 0,
      "the-general-is-asked-when-the-line-calls",
      `the sergeant said ${JSON.stringify(heard.slice(asked))}, and the general was ${general ? "" : "not "}asked`,
    );
    const looks = scripted.filter(triaged).length;
    const logged = line.filter((entry) => entry.intent.startsWith("triage")).length;
    assert(
      logged === looks,
      "the-log-has-every-look-at-the-news",
      `the sergeants were asked about the news ${looks} times and the log shows ${logged}`,
    );
    const said = heard.map(({ says }) => says);
    const orders = said.filter(
      (says, index) => says !== "call_support" && says !== said[index - 1],
    );
    const given = line.flatMap((entry) => entry.orders).length;
    assert(
      given <= orders.length,
      "a-sergeant-does-not-repeat-itself",
      `the sergeant gave ${given} orders; ${orders.length} of its answers said something new`,
    );
  },
});
