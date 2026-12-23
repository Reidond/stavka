// Pass 1. "The general is called only when there is something new"
// (`PRODUCT.md` section 5.3). Its own orders are not: it gave them. The game
// of this test carries out every order at once and reports an order that a
// newer one replaced as `superseded`, as the addon does. The only news is a
// base that comes into radio range or falls out of it. After its first call
// the general is asked once for each such change, whatever it ordered itself.
// Every call is paid for. What it is told of its own decisions then calls none
// of these orders failed: a general that reads so would take back a good plan.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, fullTick, OBJECTIVES, type Receipt, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS } from "./game.ts";
import { documentOf } from "./llm.ts";
import { decision, grant, type Order, tierOf } from "./provider.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;

/** `wait` orders nothing; the other two swap which squad attacks and which one holds. */
type Plan = "wait" | "alpha attacks" | "bravo attacks";

type Act =
  | { readonly op: "tick"; readonly news: boolean }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly plan: Plan };

interface State {
  game: Game;
  /** The farm can be taken now. */
  farm: boolean;
  /** The farm as the general's last call was told of it; `null` before the first. */
  told: boolean | null;
  /** The orders now in force; the rule commander gives the first ones, before the grant. */
  plan: Plan;
  /** The general's last orders have not left yet. */
  waiting: boolean;
  /** The order each squad carries out in the game. */
  running: Record<string, string>;
  receipts: Receipt[];
  /** The highest number of a call of the general seen so far. */
  top: number;
}

const orders = (plan: Plan): Order[] => {
  if (plan === "wait") return [];
  const [attacks, holds] =
    plan === "alpha attacks" ? ["g-alpha", "g-bravo"] : ["g-bravo", "g-alpha"];
  return [
    { action: "attack", group_id: attacks, objective_id: AIRPORT.id },
    { action: "defend", group_id: holds, objective_id: HQ.id },
  ];
};

const stack = stavkaHost({ GENERAL_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-own-orders",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    farm: false,
    told: null,
    plan: "wait",
    waiting: false,
    running: {},
    receipts: [],
    top: 0,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const out: Choice<Act>[] = [choice<Act>({ op: "tick", news: false }, 3)];
    if (state.plan === "wait") return out;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    out.push(choice<Act>({ op: "tick", news: true }, 2));
    if (w.calls.some((call) => tierOf(call) === "general")) {
      for (const plan of ["wait", "alpha attacks", "bravo attacks"] as const) {
        // An order a squad already carries out would be refused, and a refusal is news.
        if (plan === "wait" || (plan !== state.plan && !state.waiting)) {
          out.push(choice<Act>({ op: "answer", plan }, plan === "wait" ? 1 : 3));
        }
      }
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    // A call that opened in the step before was told of the farm as it was then.
    const latest = Math.max(
      0,
      ...w.calls.filter((call) => tierOf(call) === "general").map((call) => sequence(call.id)),
    );
    if (latest > state.top) {
      state.top = latest;
      state.told = state.farm;
    }
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 20));
      return;
    }
    if (action.op === "answer") {
      const call = w.calls.find((open) => tierOf(open) === "general");
      if (call === undefined) return;
      if (action.plan !== "wait") {
        state.plan = action.plan;
        state.waiting = true;
      }
      w.services["llm"]?.reply(call.id, decision(orders(action.plan)));
      return;
    }
    if (action.news) state.farm = !state.farm;
    const tickId = state.game.next;
    state.game.next += 1;
    const { receipts } = state;
    state.receipts = [];
    const body = fullTick({ epoch: state.game.epoch, tickId, groups: SQUADS, receipts });
    const objectives = [HQ, AIRPORT, { ...FARM, capturable: state.farm }];
    w.hosts.stavka.send({
      as: "game",
      call: "tick",
      body: { ...body, snapshot: { ...body.snapshot, objectives } },
    });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { readonly status: number; readonly body: unknown };
    for (const command of acknowledged(state.game, sent.action as Call, answer)?.commands ?? []) {
      const squad = command.params["group_id"];
      if (typeof squad !== "string") continue;
      const before = state.running[squad];
      if (before !== undefined) {
        state.receipts.push({ command_id: before, status: "failed", reason: "superseded" });
      }
      state.receipts.push({ command_id: command.command_id, status: "accepted" });
      state.running[squad] = command.command_id;
      state.waiting = false;
      if (command.type === "attack_group") {
        state.plan = squad === "g-alpha" ? "alpha attacks" : "bravo attacks";
      }
    }
  },
  check(w) {
    const { state } = w;
    if ((w.snapshots.stavka.detail as Detail | null)?.summary.grant == null) return;
    const open = w.calls.filter((call) => tierOf(call) === "general");
    for (const call of open) {
      const { recent_decisions: recent } = documentOf(call) as { recent_decisions: unknown };
      assert(
        !JSON.stringify(recent).includes("failed"),
        "a-replaced-order-is-not-called-failed",
        `the game only ended orders that newer ones replaced, and ${call.id} is told ${JSON.stringify(recent)}`,
      );
    }
    const newer = open.filter((call) => sequence(call.id) > state.top);
    const news = state.told !== state.farm;
    if (newer.length === 0) {
      // A change that came while the general was deciding is answered by the next call.
      assert(
        !news || open.length > 0,
        "asked-about-every-change",
        "something happened since the general's last call, and it was not asked again",
      );
      return;
    }
    assert(
      news,
      "asked-only-about-news",
      `${newer[0]?.id} asks the general again, and nothing has happened since its last call but its own orders (${state.plan})`,
    );
  },
});
