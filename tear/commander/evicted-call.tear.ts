// Pass 1. A model call lost to an eviction (`services/commander/README.md`,
// "When the general is called"): the Commander stops while the general's answer
// is awaited, as in a deployment, and starts again from its storage. Nobody
// waits for that answer any more, so its decision is closed as failed,
// whether the mission goes on, ends or restarts in the next epoch, and what
// the log said before the eviction it says afterwards.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail } from "../support/wire.ts";
import { restart } from "./game.ts";
import {
  type Base,
  baseChoices,
  begin,
  drive,
  GENERAL_ALWAYS_CALLS,
  type Granted,
  heard,
  newGranted,
} from "./llm.ts";
import { end } from "./mission.ts";

type Act = Base | { readonly op: "evict" } | { readonly op: "end" } | { readonly op: "restart" };

type Decision = Detail["decisions"][number];

interface State extends Granted {
  /** The owner's log when an eviction was asked for, and as of the last one that happened. */
  asked: ReadonlyArray<Decision>;
  before: ReadonlyArray<Decision>;
}

const ISSUE = "https://github.com/Reidond/stavka/issues/114";

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

const decisionsOf = (detail: unknown): ReadonlyArray<Decision> =>
  (detail as Detail | null)?.decisions ?? [];

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-evicted-call",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ ...newGranted(), asked: [], before: [] }),
  choices: (w): Choice<Act>[] => [
    ...baseChoices(w, { hows: ["valid"] }),
    choice<Act>({ op: "evict" }, 2),
    choice<Act>({ op: "end" }),
    choice<Act>({ op: "restart" }),
  ],
  act(w, action) {
    if (!begin(w, action)) return;
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "evict":
        state.asked = decisionsOf(w.snapshots.stavka.detail);
        return send({ as: "evict" });
      case "end":
        return send(end(state.game.epoch));
      case "restart":
        return send(restart(state.game));
      default:
        drive(w, action, send, (id, part) => {
          w.services["llm"]?.reply(id, part);
        });
    }
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as === "evict") w.state.before = w.state.asked;
    heard(w, call, reply as { status: number; body: unknown });
  },
  check(w) {
    const now = new Map(decisionsOf(w.snapshots.stavka.detail).map((entry) => [entry.id, entry]));
    for (const was of w.state.before) {
      const is = now.get(was.id);
      if (was.status === "pending") {
        if (is === undefined || is.status === "pending") {
          knownBug(
            `lost-call-is-closed: the model call of ${was.id} was lost with the evicted Commander, and the decision shows as ${JSON.stringify(is ?? null)}`,
            { issue: ISSUE },
          );
        }
      } else {
        assert(
          is?.status === was.status && is.orders.length === was.orders.length,
          "log-survives-eviction",
          `${was.id} was ${was.status} with ${was.orders.length} order(s) before the eviction and is ${JSON.stringify(is ?? null)}`,
        );
      }
    }
  },
});
