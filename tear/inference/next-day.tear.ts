// Pass 1. A daily cap is for one day (`services/inference/README.md`, "Spend
// cap"): a tier that has reached it is refused until the next UTC midnight,
// the `reset_at_ms` it names, and from then on is asked again with nothing
// spent. The same goes for the cap of 1 dollar a day on the owner's probes. The
// usage of that one day is what the tier spent on it: a call that is out at
// midnight is on the day whose cap let it start. The clock of the stack is moved
// from outside (`support/clock.ts`).
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { type Stack, stavka, TIERS } from "../support/stack.ts";

const SERGEANT = "stavka/sergeant";
const CAP_USD = 0.002;
/** Nano-dollars per input token of `typesafe/jev-1.13.0`. */
const NANO_PER_TOKEN = 42;
const DAY_MS = 86_400_000;
/** One probe that costs more than all of a day's may, with what the provider says it used. */
const PROBE = { model: "anthropic/claude-opus-5.6", output: 60_000, nano: 60_000 * 20_000 };
const PROBES_CAP_NANO = 1_000_000_000;

type Act =
  /** `over`: the day ends while the provider has the call. */
  | { readonly op: "classify"; readonly tokens: number; readonly over: boolean }
  | { readonly op: "probe" }
  /** A minute before the day ends, or a second into the next one. */
  | { readonly op: "clock"; readonly to: "the last minute" | "the next day" };

interface Reply {
  readonly status: string | null;
  readonly reason: string | null;
  readonly opens: "next midnight" | "another time" | null;
  /** What the Models page shows for the tier and the day it was asked on, in nano-dollars. */
  readonly shown?: number;
}

interface State {
  /** Nano-dollars spent on the day it is. */
  spent: number;
  /** The same for probes. */
  probed: number;
  late: boolean;
}

const midnight = (stack: Stack): number => (Math.floor(stack.now() / DAY_MS) + 1) * DAY_MS;

const move = (stack: Stack, to: "the last minute" | "the next day"): void => {
  const at = midnight(stack) + (to === "the next day" ? 1_000 : -60_000);
  stack.clock?.forward(Math.max(0, Math.ceil((at - stack.now()) / 1000)));
};

/** Moves the clock over midnight once the provider has the call, if the cap lets it have one. */
const passMidnight = async (stack: Stack, id: string, asked: Promise<unknown>): Promise<void> => {
  let answered = false;
  void asked.finally(() => {
    answered = true;
  });
  while (!answered && (await stack.modelCallsWith(id)).calls.length === 0) {
    await new Promise((done) => setTimeout(done, 5));
  }
  move(stack, "the next day");
};

const classify = async (stack: Stack, tokens: number, over: boolean): Promise<Reply> => {
  const id = stack.nextSession();
  const day = new Date(stack.now()).toISOString().slice(0, 10);
  const opens = midnight(stack);
  const answer = {
    status: 200,
    // Longer than the clock needs to be over midnight.
    ...(over ? { delayMs: 400 } : {}),
    json: {
      model: "jev-1.13.0",
      answers: { clear: { type: "noul", noul: 0.4 } },
      usage: { input_tokens: tokens, output_tokens: 0 },
    },
  };
  const script = await stack.scriptModelCalls([{ contains: id, answer }]);
  const asked = stack.inference("POST", "/v1/classify", {
    request_id: id,
    tier: SERGEANT,
    state: { marker: id },
    questions: { clear: { type: "noul", text: "Is the objective clear?" } },
    deadline_ms: 5000,
  });
  if (over) await passMidnight(stack, id, asked);
  const reply = await asked;
  await stack.clearScript(script);
  const usage = await stack.operator("GET", `/models/usage?from=${day}&to=${day}`);
  const { rows } = usage.body as {
    readonly rows: ReadonlyArray<{ readonly tier: string; readonly spend_usd: number }>;
  };
  const shown = rows.filter((row) => row.tier === SERGEANT).map((row) => row.spend_usd * 1e9);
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
        : body.reset_at_ms === opens
          ? "next midnight"
          : "another time",
    shown: Math.round(shown.reduce((sum, spend) => sum + spend, 0)),
  };
};

const probe = async (stack: Stack): Promise<Reply> => {
  const answer = {
    status: 200,
    json: {
      content: [{ type: "text", text: '{"ok": true}' }],
      stop_reason: "end_turn",
      usage: { input_tokens: 0, output_tokens: PROBE.output },
    },
  };
  const script = await stack.scriptModelCalls([{ model: PROBE.model, answer }]);
  const reply = await stack.operator("POST", "/models/probe", {
    operation: "decide",
    model: PROBE.model,
  });
  await stack.clearScript(script);
  const { status = null } = reply.body as { readonly status?: string };
  return { status, reason: null, opens: null };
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
    if (action.op === "classify") return classify(stack, action.tokens, action.over);
    if (action.op === "probe") return probe(stack);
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
  state: () => ({ spent: 0, probed: 0, late: false }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "classify", tokens: 20_000, over: false }, 2),
    choice<Act>({ op: "classify", tokens: 60_000, over: false }, 2),
    choice<Act>({ op: "classify", tokens: 60_000, over: true }),
    choice<Act>({ op: "probe" }, 2),
    choice<Act>({ op: "clock", to: "the next day" }, 2),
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
      if (!state.late) state.spent = state.probed = 0;
      return;
    }
    const reply = raw as Reply;
    if (action.op === "probe") {
      const closed = state.probed >= PROBES_CAP_NANO;
      expect(reply.status, "a-cap-is-for-one-day").toEqual(closed ? "limited" : "ok");
      if (!closed) state.probed += PROBE.nano;
      return;
    }
    const reached = state.spent >= CAP_USD * 1e9;
    const { shown, ...answer } = reply;
    expect(answer, "a-cap-is-for-one-day").toEqual(
      reached
        ? { status: "limited", reason: "spend_cap", opens: "next midnight" }
        : { status: "ok", reason: null, opens: null },
    );
    if (!reached) state.spent += action.tokens * NANO_PER_TOKEN;
    expect(shown, "usage-of-one-day").toEqual(state.spent);
    if (action.over) Object.assign(state, { spent: 0, probed: 0, late: false });
  },
});
