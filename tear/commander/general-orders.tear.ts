// Pass 1. The general's orders pass the same planner as the rule commander's
// (`PRODUCT.md` section 5.1): whatever the model answers, no command names a
// squad the game never reported. The valid answer of this test orders one
// squad that exists and one that does not.
import { assert, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { SQUADS } from "./game.ts";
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

const REPORTED = new Set(SQUADS.map((squad) => squad.id));

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Base, Granted, { stavka: typeof stack }>({
  id: "commander-general-orders",
  maxSteps: 10,
  // A tick and the owner's click can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  services: ["llm"],
  state: newGranted,
  choices: (w): Choice<Base>[] => baseChoices(w, { hows: ["valid", "invalid"] }),
  act(w, action) {
    if (!begin(w, action)) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    drive(w, action, send, (id, part) => {
      w.services["llm"]?.reply(id, part);
    });
  },
  reply(w, sent, reply) {
    const answered = heard(w, sent.action as Call, reply as { status: number; body: unknown });
    for (const command of answered?.commands ?? []) {
      const target = command.params["group_id"];
      assert(
        typeof target !== "string" || REPORTED.has(target),
        "general-orders-only-reported-groups",
        `${command.command_id} orders ${String(target)}, which the game never reported`,
      );
    }
  },
});
