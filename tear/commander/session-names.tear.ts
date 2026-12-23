// Pass 1. The owner's pages and commands name a session in a URL path, by its
// `session_id` and `faction`. A session starts only under names such a path
// can hold (`packages/protocol/README.md`, "The session a game names"): at
// most 100 characters, not `.` or `..`, no half of a surrogate pair.
//
// - named-as-the-rule-says: a connect that would start a session is accepted
//   or refused (400) as the rule says.
// - started-means-openable: the owner can open every session a connect started.
// - existing-kept: a session that exists under another name keeps working.
import { type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";

import { FACTION, type Stack, stavka } from "../support/stack.ts";
import { connect, errorCode, fullTick, group } from "../support/wire.ts";

/** A name, made from the trial's own so that trials stay apart where the name allows it. */
const NAMES = {
  "a dot inside": { ok: true, of: (own: string) => `${own}.b` },
  "three dots": { ok: true, of: () => "..." },
  "a slash and an encoded dot": { ok: true, of: (own: string) => `${own}/%2e%2e` },
  "a question mark and a hash": { ok: true, of: (own: string) => `${own}?a#b` },
  "100 characters": { ok: true, of: (own: string) => own.padEnd(100, "s") },
  "100 Cyrillic characters": { ok: true, of: (own: string) => own.padEnd(100, "б") },
  "a surrogate pair": { ok: true, of: (own: string) => `${own}\ud83d\ude00` },
  "a dot": { ok: false, of: () => "." },
  "two dots": { ok: false, of: () => ".." },
  "101 characters": { ok: false, of: (own: string) => own.padEnd(101, "s") },
  "half a surrogate pair": { ok: false, of: (own: string) => `${own}\ud83d` },
} as const;
type Name = keyof typeof NAMES;
const ALL = Object.keys(NAMES) as ReadonlyArray<Name>;

type Send =
  /** A connect that would start a session with this name as its id or as its faction. */
  | { readonly op: "connect"; readonly name: Name; readonly where: "session" | "faction" }
  /** A tick starts a session of 101 characters, as before the rule; then its game connects. */
  | { readonly op: "existing" };

interface Answer {
  readonly status: number;
  readonly code: string | null;
  /** What the owner's read of the session answers; `null` when no URL can be written for it. */
  readonly read: number | null;
}

interface Trial {
  readonly stack: Stack;
  readonly own: string;
}

const encoded = (text: string): string | null => {
  try {
    return encodeURIComponent(text);
  } catch {
    return null;
  }
};

const game = host<Trial, Send, Answer, Record<string, never>>({
  async open() {
    const stack = await stavka();
    return { stack, own: stack.nextSession() };
  },
  async act(trial, sent) {
    const { stack, own } = trial;
    if (sent.op === "existing") {
      const session = `${own}-kept`.padEnd(101, "k");
      await stack.game("tick", {
        ...fullTick({ epoch: 1, tickId: 0, groups: [group("g-alpha")] }),
        session_id: session,
      });
      const reply = await stack.game("connect", { ...connect(1), session_id: session });
      return { status: reply.status, code: errorCode(reply), read: null };
    }
    const name = NAMES[sent.name].of(sent.where === "session" ? own : `${own}-f`);
    const session = sent.where === "session" ? name : `${own}-${ALL.indexOf(sent.name)}`;
    const faction = sent.where === "faction" ? name : FACTION;
    const reply = await stack.game("connect", { ...connect(1), session_id: session, faction });
    const [inSession, inFaction] = [encoded(session), encoded(faction)];
    const read =
      inSession === null || inFaction === null
        ? null
        : (await stack.operator("GET", `/sessions/${inSession}/factions/${inFaction}`)).status;
    if (reply.status === 200) {
      // A disconnect stops the session's alarms; the next trial has its own session.
      await stack.game("disconnect", {
        protocol_version: 1,
        session_id: session,
        faction,
        mission_epoch: 1,
        reason: "trial_over",
      });
    }
    return { status: reply.status, code: errorCode(reply), read };
  },
  observe: () => Promise.resolve({}),
});

export default test<Send, { done: string[] }, { game: typeof game }>({
  id: "commander-session-names",
  maxSteps: 8,
  hosts: { game },
  state: () => ({ done: [] }),
  choices: (w): Choice<Send>[] =>
    [
      ...ALL.flatMap((name) =>
        (["session", "faction"] as const).map((where): Send => ({ op: "connect", name, where })),
      ),
      { op: "existing" } as const,
    ]
      .filter((send) => !w.state.done.includes(JSON.stringify(send)))
      .map((send) => choice<Send>(send)),
  act(w, action) {
    w.state.done.push(JSON.stringify(action));
    w.hosts.game.send(action);
  },
  reply(_w, sent, raw) {
    const action = sent.action as Send;
    const answer = raw as Answer;
    if (action.op === "existing") {
      expect({ status: answer.status, code: answer.code }, "existing-kept").toEqual({
        status: 200,
        code: null,
      });
      return;
    }
    expect({ status: answer.status, code: answer.code }, "named-as-the-rule-says").toEqual(
      NAMES[action.name].ok ? { status: 200, code: null } : { status: 400, code: "BAD_REQUEST" },
    );
    if (answer.status === 200) expect(answer.read, "started-means-openable").toEqual(200);
  },
  check() {},
});
