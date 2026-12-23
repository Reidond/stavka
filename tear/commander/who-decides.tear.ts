// Pass 1. Somebody always decides, and the war room says who (`PRODUCT.md`
// section 5.3, "AI is opt-in per mission"): the general while the owner's
// grant stands, has requests left and has not expired, and the owner did not
// switch it off; in every other case the rule commander, which orders the
// squads at once. The owner can switch the general on only when a grant pays
// for it, and no switch gives back a request already used.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, type Group, group, sequence } from "../support/wire.ts";
import { full, newestOrder } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, grantShown, type OpenCall } from "./llm.ts";
import { decision, grant, isGrantCall, tierOf } from "./provider.ts";

type Act =
  /** Two squads the Commander never saw are reported. */
  | { readonly op: "tick" }
  /** `short`: the next step lets it expire. */
  | { readonly op: "grant"; readonly budget: number; readonly short: boolean }
  | { readonly op: "expire" }
  | { readonly op: "owner"; readonly does: "revoke" | "rule" | "llm" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  squads: Group[];
  born: number;
  grant: "none" | "live" | "expiring" | "expired";
  /** The owner switched to the rule commander. */
  off: boolean;
  /** Whether a grant paid for the general just before this step; `null`: its last request was open. */
  paid: boolean | null;
  /** The requests used when the owner switched the general on or off in this step; else 0. */
  used: number;
  /** The newest model call when this step began. */
  top: number;
}

const SHORT_MS = 400;

const stack = stavkaHost({ ...GENERAL_ALWAYS_CALLS, RULE_INTERVAL_SECONDS: "0.1" });

/** Without the debrief that the session of an earlier trial may still ask for. */
const generalCalls = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) !== "heavy");

/** Whether a grant pays for the general now; `null` while the last request it paid for is open. */
const pays = (w: {
  readonly state: { readonly grant: State["grant"] };
  readonly snapshots: { readonly stavka: { readonly detail: unknown } };
  readonly calls: ReadonlyArray<OpenCall>;
}): boolean | null => {
  if (w.state.grant === "none" || w.state.grant === "expired") return false;
  const shown = grantShown(w.snapshots.stavka.detail);
  if (shown === null) return false;
  if (shown.requests_used < shown.request_budget) return true;
  return generalCalls(w.calls).length > 0 ? null : false;
};

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-who-decides",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    squads: [],
    born: 0,
    grant: "none",
    off: false,
    paid: false,
    used: 0,
    top: 0,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (state.grant === "expiring") return [choice<Act>({ op: "expire" })];
    const out: Choice<Act>[] = [
      choice<Act>({ op: "tick" }, 3),
      choice<Act>({ op: "owner", does: "llm" }, 3),
      ...generalCalls(w.calls).map((call) => choice<Act>({ op: "answer", call: call.id }, 5)),
    ];
    const weight = state.grant === "live" ? 1 : 3;
    out.push(
      choice<Act>({ op: "grant", budget: 1, short: false }, weight),
      choice<Act>({ op: "grant", budget: 4, short: false }, weight),
      choice<Act>({ op: "grant", budget: 4, short: true }, weight),
    );
    if (state.grant !== "none") {
      out.push(
        choice<Act>({ op: "owner", does: "revoke" }, 3),
        choice<Act>({ op: "owner", does: "rule" }, 3),
      );
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    state.paid = pays(w);
    state.used = 0;
    state.top = Math.max(state.top, ...w.calls.map((call) => sequence(call.id)));
    switch (action.op) {
      case "tick":
        state.squads = [group(`g-${state.born}`), group(`g-${state.born + 1}`, 1)];
        state.born += 2;
        return send(full(state.game, { groups: state.squads }));
      case "grant":
        return send(grant(state.game.epoch, action.budget, action.short ? SHORT_MS : 600_000));
      case "expire":
        state.grant = "expired";
        return send({ as: "wait", ms: SHORT_MS + 100 });
      case "answer":
        w.services["llm"]?.reply(action.call, decision([]));
        return;
      case "owner": {
        if (action.does === "revoke") {
          state.grant = "none";
          return send({ as: "operator", method: "DELETE", path: "{session}/grant" });
        }
        state.used = grantShown(w.snapshots.stavka.detail)?.requests_used ?? 0;
        const body = { mode: action.does };
        return send({ as: "operator", method: "PUT", path: "{session}/mode", body });
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(state.game, call, answer);
    if (call.as !== "operator") return;
    if (isGrantCall(call)) {
      const short = call.body?.["expires_in_ms"] === SHORT_MS;
      assert(
        answer.status === 200 || short,
        "a-grant-with-time-left-is-taken",
        `a grant for ten minutes was answered ${JSON.stringify(answer)}`,
      );
      // On a machine that stands still a short one is over before it arrives:
      // it is refused and changes nothing.
      if (answer.status !== 200) return;
      state.grant = short ? "expiring" : "live";
      state.off = false;
      return;
    }
    if (!call.path.endsWith("/mode")) return;
    if (call.body?.["mode"] === "rule") {
      state.off = true;
      return;
    }
    if (answer.status === 200) state.off = false;
    assert(
      state.paid === null || (answer.status === 200) === state.paid,
      "the-general-is-switched-on-only-when-a-grant-pays",
      `the owner switched the general on and was answered ${answer.status}; a grant ${state.paid === true ? "pays" : "does not pay"} for it`,
    );
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null || state.grant === "expiring") return;
    const paid = pays(w);
    if (paid === null) return;
    const { mode, grant: shown } = detail.summary;
    const decider = paid && !state.off ? "llm" : "rule";
    assert(
      mode === decider && (shown === null) === (state.grant === "none"),
      "the-war-room-says-who-decides",
      `the session is ${mode} and shows ${shown === null ? "no grant" : `${shown.requests_used} of ${shown.request_budget} requests used`}; the grant is ${state.grant} and the owner ${state.off ? "switched the general off" : "left the general on"}`,
    );
    assert(
      shown === null || shown.requests_used >= state.used,
      "a-switch-gives-no-request-back",
      `the owner switched the general on or off and requests_used went from ${state.used} to ${shown?.requests_used}`,
    );
    const asked = w.calls.filter(
      (call) => sequence(call.id) > state.top && tierOf(call) === "general",
    );
    assert(
      paid || state.paid !== false || asked.length === 0,
      "nobody-asks-a-general-no-grant-pays-for",
      `${asked.map((call) => call.id).join(", ")} asked the general; the grant is ${state.grant}`,
    );
    if (decider === "llm") return;
    for (const squad of state.squads) {
      assert(
        newestOrder(detail, squad.id) > 0,
        "the-rules-order-when-the-general-does-not",
        `${squad.id} is idle in ${mode} and has no order`,
      );
    }
  },
});
