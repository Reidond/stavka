// Pass 1. Two saves of the mapping that overlap (`services/inference/README.md`,
// "Saving the mapping"): the owner changes the heavy tier's model, which is
// probed before it is saved, and while that probe is out saves a cap from a
// second tab or the CLI. Both saves were built from the mapping the owner saw
// before either.
//
// - A save replaces the whole mapping, so of two overlapping saves one stands.
//   The one that finished while the other was probing stays: the other is
//   refused (400) and saves nothing, instead of landing last and putting back
//   the caps it was built from.
import { assert, type Choice, expect, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import {
  type Call,
  inferenceHost,
  type Reply,
  type SavedTier,
  type Tier,
} from "../support/inference.ts";

/** The heavy tier's model in the stack's mapping, and the one the first save changes it to. */
const HEAVY_OTHER = "anthropic/claude-opus-5.5";
/** The second save is sent this long after the first. */
const GAP_MS = 300;
/** A probe answered after the second save has been sent and answered. */
const SLOW_PROBE_MS = 900;

type Setting = { readonly model: string; readonly daily_spend_cap_usd: number } | null;
type Mapping = Record<Tier, Setting>;

interface Act {
  readonly op: "saves";
  /** The tier whose cap the second save sets, and the cap. */
  readonly tier: "stavka/sergeant" | "stavka/commander";
  readonly cap: number;
  /** Whether the first save's probe is still out when the second save arrives. */
  readonly probe: "fast" | "slow";
}

interface State {
  step: number;
  /** What the second save of the step asked for. */
  second: Mapping | null;
}

const settingOf = (saved: SavedTier | null): Setting =>
  saved === null
    ? null
    : { model: saved.model, daily_spend_cap_usd: saved.daily_spend_cap_usd as number };

const mappingOf = (tiers: Readonly<Record<Tier, SavedTier | null>>): Mapping => ({
  "stavka/sergeant": settingOf(tiers["stavka/sergeant"]),
  "stavka/commander": settingOf(tiers["stavka/commander"]),
  "stavka/heavy": settingOf(tiers["stavka/heavy"]),
});

const inference = inferenceHost({ caps: true });

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-save-order",
  maxSteps: 6,
  hosts: { inference },
  state: () => ({ step: -1, second: null }),
  choices(): Choice<Act>[] {
    return [
      generated(
        "saves",
        g.object({
          op: "saves" as const,
          tier: g.element(["stavka/sergeant", "stavka/commander"] as const),
          cap: g.element([0, 1, 20]),
          probe: g.frequency<"fast" | "slow">([1, g.constant("fast")], [2, g.constant("slow")]),
        }),
      ),
    ];
  },
  act(w, action) {
    const start = mappingOf(w.snapshots.inference.tiers);
    const heavy = start["stavka/heavy"];
    const setting = start[action.tier];
    if (heavy === null || setting === null) return;
    const first: Mapping = { ...start, "stavka/heavy": { ...heavy, model: HEAVY_OTHER } };
    const second: Mapping = {
      ...start,
      [action.tier]: { ...setting, daily_spend_cap_usd: action.cap },
    };
    w.state.step = w.step;
    w.state.second = second;
    w.hosts.inference.send({
      as: "saves",
      first,
      second,
      gapMs: GAP_MS,
      // A probe carries no marker: this entry answers a call without the trial's.
      upstream: [
        {
          lacks: "{trial}",
          model: HEAVY_OTHER,
          answer: {
            status: 200,
            wellFormed: true,
            delayMs: action.probe === "slow" ? SLOW_PROBE_MS : 0,
          },
        },
      ],
    } satisfies Call);
  },
  reply(_w, sent, raw) {
    const call = sent.action as Call;
    const reply = raw as Reply;
    if (call.as !== "saves") return;
    const [first, second] = reply.body as [number, number];
    expect(second, "second-save-accepted").toEqual(200);
    assert(
      first === 200 || first === 400,
      "first-save-saved-or-refused",
      `the save that was probing answered ${first}`,
    );
  },
  check(w) {
    if (w.state.step !== w.step || w.state.second === null) return;
    const now = mappingOf(w.snapshots.inference.tiers);
    // Only the first save names this model: it was saved over the second.
    if (now["stavka/heavy"]?.model === HEAVY_OTHER) {
      knownBug("overtaken-save-lands", { issue: "#134" });
    }
    // The second save was accepted, and nothing may be saved over it afterwards.
    expect(now, "last-save-stands").toEqual(w.state.second);
  },
});
