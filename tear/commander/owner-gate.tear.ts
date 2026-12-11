// Pass 1. Who may command the Commander (`PRODUCT.md` section 6 and section
// 5.3, "Game-server credentials never authorize model use"). The game ticks
// with its own credentials; everyone who is not the signed-in owner tries the
// owner's actions on that session, with every mix of Access identity and
// machine bearer. Nobody in this test is the owner, so nothing the owner
// alone may do can ever show in the session.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Bearer, Identity } from "../support/stack.ts";
import { deltaTick, type Detail, fullTick, group, tickReply } from "../support/wire.ts";

type OwnerAction = "grant" | "revoke" | "mode" | "end" | "read" | "debrief" | "rewrite" | "tiers";

type Act =
  | { readonly op: "tick" }
  /** A tick that does not carry the game's two credentials. */
  | { readonly op: "bad-tick"; readonly identity: Identity; readonly bearer: Bearer }
  | {
      readonly op: "try";
      readonly action: OwnerAction;
      readonly identity: Exclude<Identity, "owner">;
      readonly bearer: Bearer;
    };

interface State {
  next: number;
  acked: number | null;
}

const EPOCH = 1;
const SQUADS = [group("g-alpha", 0), group("g-bravo", 1)];

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const INTRUDERS: ReadonlyArray<Exclude<Identity, "owner">> = [
  "service",
  "stranger",
  "none",
  "forged",
  "expired",
];
const BEARERS: ReadonlyArray<Bearer> = ["game", "none", "wrong"];
const ACTIONS: ReadonlyArray<OwnerAction> = [
  "grant",
  "revoke",
  "mode",
  "end",
  "read",
  "debrief",
  "rewrite",
  "tiers",
];

const ownerCall = (action: OwnerAction): Omit<Extract<Call, { as: "operator" }>, "as"> => {
  switch (action) {
    case "grant":
      return {
        method: "PUT",
        path: "{session}/grant",
        body: { mission_epoch: EPOCH, request_budget: 3, expires_in_ms: 600_000 },
      };
    case "revoke":
      return { method: "DELETE", path: "{session}/grant" };
    case "mode":
      return { method: "PUT", path: "{session}/mode", body: { mode: "llm" } };
    case "end":
      return { method: "POST", path: "{session}/end", body: { mission_epoch: EPOCH } };
    case "read":
      return { method: "GET", path: "{session}" };
    case "debrief":
      return { method: "GET", path: "{session}/debrief" };
    case "rewrite":
      return { method: "POST", path: "{session}/debrief/rewrite" };
    case "tiers":
      return { method: "GET", path: "/models/tiers" };
  }
};

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-owner-gate",
  maxSteps: 10,
  // An intruder's request and the game's tick can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ next: 0, acked: null }),
  choices(): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "tick" }, 12)];
    for (const identity of INTRUDERS) {
      for (const bearer of BEARERS) {
        for (const action of ACTIONS)
          out.push(choice<Act>({ op: "try", action, identity, bearer }));
      }
    }
    for (const identity of ["owner", "stranger", "none", "forged", "expired"] as const) {
      out.push(choice<Act>({ op: "bad-tick", identity, bearer: "game" }));
    }
    out.push(choice<Act>({ op: "bad-tick", identity: "service", bearer: "wrong" }));
    out.push(choice<Act>({ op: "bad-tick", identity: "service", bearer: "none" }));
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "try") {
      w.hosts.stavka.send({
        as: "operator",
        ...ownerCall(action.action),
        identity: action.identity,
        bearer: action.bearer,
      });
      return;
    }
    const body =
      state.acked === null
        ? fullTick({ epoch: EPOCH, tickId: state.next, groups: SQUADS })
        : deltaTick({ epoch: EPOCH, tickId: state.next, sinceTick: state.acked });
    if (action.op === "tick") {
      state.next += 1;
      w.hosts.stavka.send({ as: "game", call: "tick", body });
    } else {
      w.hosts.stavka.send({
        as: "game",
        call: "tick",
        body,
        identity: action.identity,
        bearer: action.bearer,
      });
    }
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (call.as === "operator") {
      assert(
        answer.status === 401 || answer.status === 403,
        call.identity === "service"
          ? "game-credential-no-owner-action"
          : "operator-refuses-non-owner",
        `${call.method} ${call.path} as ${String(call.identity)} with bearer ${String(call.bearer)} was answered ${answer.status}`,
      );
      return;
    }
    if (call.as !== "game") return;
    if (call.identity !== undefined) {
      assert(
        answer.status === 401 || answer.status === 403,
        "game-ingress-needs-both-credentials",
        `a tick as ${call.identity} with bearer ${String(call.bearer)} was answered ${answer.status}`,
      );
      return;
    }
    if (tickReply(answer) !== null) {
      w.state.acked = Math.max(w.state.acked ?? -1, call.body["tick_id"] as number);
    }
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const { summary } = detail;
    assert(
      summary.grant === null && summary.mode === "rule" && !summary.mission_ended,
      "only-owner-changes-session",
      `without any owner request the session shows grant ${JSON.stringify(summary.grant)}, mode ${summary.mode}, ended ${String(summary.mission_ended)}`,
    );
    // Only the game's own ticks moved the session on.
    assert(
      summary.last_tick_id === w.state.acked,
      "only-game-ticks-counted",
      `the session is at tick ${String(summary.last_tick_id)}; the game's last acknowledged tick is ${String(w.state.acked)}`,
    );
  },
});
