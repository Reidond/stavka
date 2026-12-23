// Pass 1. What the owner is told when a log is longer than the part of it the
// host searches (`host/agent/README.md`, "`logs` searches the newest 40 000
// lines"): that nothing matched there does not say that nothing does, so the
// Host page and `stavka host logs` say that older lines may match too. Of a log
// that was searched to its start they do not say so. The tab and the CLI lead
// through the built app to the built agent.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Answered, type Call, ownerPages, type Pressed } from "../support/owner-pages.ts";

const ERROR = "SCRIPT    (E): Depot Alpha did not load";
const NOISE = "SCRIPT       : [Stavka] Order: spawn_group";
/** The most the agent searches. */
const SEARCHED = 40_000;

type Act =
  /** The server logs an error, or goes on without one for a while or for some hours. */
  | { readonly op: "error" }
  | { readonly op: "go-on"; readonly lines: 10 | 41_000 }
  | { readonly op: "read"; readonly by: "page" | "stavka" };

const READ: Record<"page" | "stavka", Call> = {
  page: { as: "open", page: "host" },
  stavka: { as: "stavka", args: ["host", "logs"] },
};

const page = ownerPages();

interface Log {
  /** How many lines the server wrote after its last error; `null` with none yet. */
  since: number | null;
  /** Whether the log is longer than what is searched. */
  long: boolean;
  /** The step's calls read the log, and write nothing to it. */
  read: boolean;
}

export default test<Act, Log, { page: typeof page }>({
  id: "app-log-cut",
  maxSteps: 4,
  hosts: { page },
  state: () => ({ since: null, long: false, read: false }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "read", by: "page" }),
    choice<Act>({ op: "read", by: "stavka" }),
    choice<Act>({ op: "error" }),
    choice<Act>({ op: "go-on", lines: 10 }),
    ...(w.state.long ? [] : [choice<Act>({ op: "go-on", lines: 41_000 })]),
  ],
  act(w, action) {
    // The Host page starts the game server.
    w.hosts.page.send({ as: "open", page: "host" });
    w.state.read = action.op === "read";
    if (action.op === "read") {
      w.hosts.page.send(READ[action.by]);
      return;
    }
    const { since } = w.state;
    if (action.op === "error") w.state.since = 0;
    else {
      w.state.since = since === null ? null : since + action.lines;
      w.state.long ||= action.lines > SEARCHED;
    }
    const lines =
      action.op === "error" ? [ERROR] : Array.from({ length: action.lines }, () => NOISE);
    w.hosts.page.send({ as: "server-writes", lines });
  },
  reply(w, sent, raw) {
    const call = sent.action as Call;
    const text =
      call.as === "stavka"
        ? (raw as Answered).said
        : call.as === "open"
          ? (raw as Pressed).after
          : null;
    const { since, long, read } = w.state;
    if (text === null || !read) return;
    expect(
      {
        // The page shows runs of spaces as one.
        error: text.includes("Depot Alpha did not load"),
        nothing: text.includes("No matching lines"),
        cut: text.includes("older lines may match too"),
      },
      "a-cut-search-is-told",
    ).toEqual(
      since !== null && since < SEARCHED
        ? { error: true, nothing: false, cut: long }
        : { error: false, nothing: true, cut: long },
    );
  },
});
