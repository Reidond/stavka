// Pass 1. A daily cap is for one day (`services/inference/README.md`, "Spend
// cap"): a tier that has reached it is refused until the next UTC midnight,
// the `reset_at_ms` it names, and from then on is asked again with nothing
// spent. The clock of the stack is moved from outside (`support/clock.ts`).
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { type Stack, stavka, TIERS } from "../support/stack.ts";

const SERGEANT = "stavka/sergeant";
const CAP_USD = 0.002;
/** Nano-dollars per input token of `typesafe/jev-1.13.0`. */
const NANO_PER_TOKEN = 42;
const DAY_MS = 86_400_000;

type Act =
  | { readonly op: "classify"; readonly tokens: number }
  /** A minute before the day ends, or a second into the next one. */
  | { readonly op: "clock"; readonly to: "the last minute" | "the next day" };

interface Reply {
  readonly status: string | null;
  readonly reason: string | null;
  readonly opens: "next midnight" | "another time" | null;
}

interface State {
  /** Nano-dollars spent on the day it is. */
  spent: number;
  late: boolean;
}

const midnight = (stack: Stack): number => (Math.floor(stack.now() / DAY_MS) + 1) * DAY_MS;

const move = (stack: Stack, to: "the last minute" | "the next day"): void => {
  const at = midnight(stack) + (to === "the next day" ? 1_000 : -60_000);
  stack.clock?.forward(Math.max(0, Math.ceil((at - stack.now()) / 1000)));
};

const classify = async (stack: Stack, tokens: number): Promise<Reply> => {
  const id = stack.nextSession();
  const answer = {
    status: 200,
    json: {
      model: "jev-1.13.0",
      answers: { clear: { type: "noul", noul: 0.4 } },
      usage: { input_tokens: tokens, output_tokens: 0 },
    },
  };
  const script = await stack.scriptModelCalls([{ contains: id, answer }]);
  const reply = await stack.inference("POST", "/v1/classify", {
    request_id: id,
    tier: SERGEANT,
    state: { marker: id },
    questions: { clear: { type: "noul", text: "Is the objective clear?" } },
    deadline_ms: 5000,
  });
  await stack.clearScript(script);
  const body = reply.body as {
    readonly status?: string;
    readonly reason?: string;
    readonly reset_at_ms?: number;
  } | null;
  return {
    status: body?.status ?? null,
    reason: body?.reason ?? null,
    opens:
      body?.reset_at_ms === undefined
        ? null
        : body.reset_at_ms === midnight(stack)
          ? "next midnight"
          : "another time",
  };
};

const inference = host<Stack, Act, Reply | null, null>({
  async open() {
    const stack = await stavka({}, true);
    const tier = { ...TIERS[SERGEANT], daily_spend_cap_usd: CAP_USD };
    const saved = await stack.operator("PUT", "/models/tiers", { ...TIERS, [SERGEANT]: tier });
    if (saved.status !== 200) throw new Error(`saving the cap answered ${saved.status}`);
    // Every trial starts on a day nothing was spent on.
    move(stack, "the next day");
    return stack;
  },
  async act(stack, action) {
    if (action.op === "classify") return classify(stack, action.tokens);
    move(stack, action.to);
    return null;
  },
  observe: () => Promise.resolve(null),
  close: () => Promise.resolve(),
});

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-next-day",
  maxSteps: 10,
  hosts: { inference },
  state: () => ({ spent: 0, late: false }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "classify", tokens: 20_000 }, 2),
    choice<Act>({ op: "classify", tokens: 60_000 }, 2),
    choice<Act>({ op: "clock", to: "the next day" }),
    ...(w.state.late ? [] : [choice<Act>({ op: "clock", to: "the last minute" })]),
  ],
  act(w, action) {
    w.hosts.inference.send(action);
  },
  reply(w, sent, raw) {
    const { state } = w;
    const action = sent.action as Act;
    if (action.op === "clock") {
      state.late = action.to === "the last minute";
      if (!state.late) state.spent = 0;
      return;
    }
    const reply = raw as Reply;
    const reached = state.spent >= CAP_USD * 1e9;
    expect(reply, "a-cap-is-for-one-day").toEqual(
      reached
        ? { status: "limited", reason: "spend_cap", opens: "next midnight" }
        : { status: "ok", reason: null, opens: null },
    );
    if (!reached) state.spent += action.tokens * NANO_PER_TOKEN;
  },
});
