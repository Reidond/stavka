// Pass 1. What the general is told is what is true (`PRODUCT.md` section
// 5.2). The test reads the situation document of every call the general makes
// and answers it with one of two plans: a reinforcement at the headquarters,
// or an attack on a base the game says cannot be taken. Three facts of the
// document are held against what the Commander then does:
// - a reinforcement ordered when the document said `can_reinforce` is not
//   refused for the reserve or the cap;
// - a refused order is read back with the squad it was for, so that one of
//   several can be told from another;
// - the decisions it is shown are this mission's: after the game restarts,
//   none of the earlier process, whose squads are gone.
// The game has manpower for one squad above the reserve and never reports the
// squad it was asked to spawn, as while a spawn is still on its way.
import { choice, type Choice, knownBug, reply, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { fullTick, sequence } from "../support/wire.ts";
import { restart, squads } from "./game.ts";
import {
  anthropic,
  type Base,
  begin,
  drive,
  GENERAL_ALWAYS_CALLS,
  type Granted,
  heard,
  newGranted,
  type OpenCall,
} from "./llm.ts";

/** One squad above the default reserve of 12: a second reinforcement is refused. */
const MANPOWER = 18;

type Plan = "reinforce" | "attack";

type Act =
  | Base
  | { readonly op: "restart" }
  | { readonly op: "plan"; readonly call: string; readonly plan: Plan };

interface State extends Granted {
  /** The epoch of the last grant. */
  grantEpoch: number;
  /** Plans answered so far. */
  answered: number;
  /** For each call answered with a reinforcement, by its number: what `can_reinforce` said. */
  told: Record<string, boolean>;
}

/** What the test reads of the situation document. */
interface Situation {
  readonly resources: { readonly can_reinforce: boolean } | null;
  readonly groups: ReadonlyArray<{ readonly id: string }>;
  readonly recent_decisions: ReadonlyArray<{
    readonly intent: string;
    readonly rejected: ReadonlyArray<string>;
  }>;
}

/** The squads of epoch `epoch`: their ids say which game process they belong to. */
const squadsOf = (epoch: number) => squads(`g-e${epoch}-a`, `g-e${epoch}-b`);

/** The situation document of a general's call; `null` for any other call. */
const situationOf = (call: OpenCall): Situation | null => {
  const messages =
    (call.body as { inputs?: { messages?: { role?: string; content?: unknown }[] } } | null)?.inputs
      ?.messages ?? [];
  if (messages.length !== 1 || typeof messages[0]?.content !== "string") return null;
  try {
    const parsed = JSON.parse(messages[0].content) as Partial<Situation> | null;
    return Array.isArray(parsed?.groups) && Array.isArray(parsed.recent_decisions)
      ? (parsed as Situation)
      : null;
  } catch {
    return null;
  }
};

/** The game epoch a situation was written in, from its squads; `null` before any is reported. */
const epochOf = (situation: Situation): number | null => {
  const match = /^g-e(\d+)-/.exec(situation.groups[0]?.id ?? "");
  return match === null ? null : Number(match[1]);
};

const ISSUE = "https://github.com/Reidond/stavka/issues/125";

/** The situation document is not held to these yet: issue #125. */
const holds = (condition: boolean, name: string, what: string): void => {
  if (!condition) knownBug(`${name}: ${what}`, { issue: ISSUE });
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-told",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ ...newGranted(), grantEpoch: 0, answered: 0, told: {} }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const out: Choice<Act>[] = [choice<Act>({ op: "tick" }, 3)];
    if (state.game.acked !== null && state.grantEpoch !== state.game.epoch) {
      out.push(choice<Act>({ op: "grant", budget: 6, short: false }, 4));
    }
    if (state.game.epoch === 1 && state.answered > 0) out.push(choice<Act>({ op: "restart" }, 2));
    for (const call of w.calls) {
      if (situationOf(call) === null) continue;
      // Two reinforcements in a row are what shows a spawn still on its way.
      out.push(choice<Act>({ op: "plan", call: call.id, plan: "reinforce" }, 5));
      out.push(choice<Act>({ op: "plan", call: call.id, plan: "attack" }, 2));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "plan") {
      if (!begin(w, { op: "answer" })) return;
      const call = w.calls.find((open) => open.id === action.call);
      const situation = call === undefined ? null : situationOf(call);
      if (situation === null) return;
      const number = sequence(action.call);
      const squad = situation.groups[0]?.id ?? "g-nobody";
      state.answered += 1;
      if (action.plan === "reinforce")
        state.told[number] = situation.resources?.can_reinforce === true;
      const decision = {
        // The epoch the plan was written in, and the call it answers.
        intent: `E${epochOf(situation) ?? 0}: ${action.plan} #${number}`,
        orders: [
          action.plan === "reinforce"
            ? { action: "reinforce", objective_id: "base-HQWest", intent: "Reinforce." }
            : { action: "attack", group_id: squad, objective_id: "base-Farm", intent: "Attack." },
        ],
        standing_orders: [],
      };
      w.services["llm"]?.reply(action.call, reply.json(200, anthropic(JSON.stringify(decision))));
      return;
    }
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "restart") return send(restart(state.game));
    if (action.op === "tick") {
      const tickId = state.game.next;
      state.game.next += 1;
      const { epoch } = state.game;
      const body = fullTick({ epoch, tickId, groups: squadsOf(epoch), manpower: MANPOWER });
      return send({ as: "game", call: "tick", body });
    }
    if (action.op === "grant") state.grantEpoch = state.game.epoch;
    drive(w, action, send, () => undefined);
  },
  reply(w, sent, answer) {
    const { state } = w;
    heard(w, sent.action as Call, answer as { status: number; body: unknown });
    for (const call of w.calls) {
      const situation = situationOf(call);
      if (situation === null) continue;
      const epoch = epochOf(situation);
      for (const decision of situation.recent_decisions) {
        for (const line of decision.rejected) {
          holds(
            line.startsWith("spawn_group") || / by g-e\d+-[ab]\b/.test(line),
            "refused-order-names-its-squad",
            `the general reads back "${line}", which does not say which squad the order was for`,
          );
        }
        const written = /^E(\d+): /.exec(decision.intent);
        holds(
          epoch === null || written === null || Number(written[1]) === epoch,
          "general-reads-this-mission-only",
          `in epoch ${epoch} the general is shown "${decision.intent}", a decision of an earlier game process`,
        );
      }
    }
    const detail = w.snapshots.stavka.detail as {
      readonly decisions?: ReadonlyArray<{
        readonly intent: string;
        readonly orders: ReadonlyArray<{
          readonly outcome: string;
          readonly reason: string | null;
        }>;
      }>;
    } | null;
    for (const decision of detail?.decisions ?? []) {
      const number = /: reinforce #(\d+)$/.exec(decision.intent)?.[1];
      if (number === undefined || state.told[number] !== true) continue;
      const refused = decision.orders.find(
        (order) =>
          order.outcome === "rejected" &&
          (order.reason === "manpower_reserve" || order.reason === "group_cap"),
      );
      holds(
        refused === undefined,
        "can-reinforce-is-true",
        `the general was told can_reinforce: true and its reinforcement was refused: ${refused?.reason}`,
      );
    }
  },
});
