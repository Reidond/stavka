// Pass 1. The last request of a grant's budget (`PRODUCT.md` section 5.3, "AI
// is opt-in per mission"): the request is paid when it is sent, so its answer
// is the owner's to have. Nothing here ends the mission, revokes the grant or
// changes the mode, and no grant expires, so no decision of the general may
// end as discarded.
import { type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail } from "../support/wire.ts";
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

// A squad session turns to rule while the budget's last request is deciding.
const ISSUE = "https://github.com/Reidond/stavka/issues/128";

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Base, Granted, { stavka: typeof stack }>({
  id: "commander-grant-last-request",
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
    heard(w, sent.action as Call, reply as { status: number; body: unknown });
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    const discarded = (detail?.decisions ?? []).filter(
      (decision) => decision.actor === "general" && decision.status === "discarded",
    );
    if (discarded.length > 0) {
      knownBug(
        `paid-answer-is-not-discarded: ${discarded.map((decision) => decision.id).join(", ")}`,
        { issue: ISSUE },
      );
    }
  },
});
