import type { ProviderObservation, TierMapping } from "@stavka/inference-api";
import { describe, expect, it } from "vitest";

import {
  draftsFrom,
  notStartedText,
  probeLabel,
  providerStates,
  saveStep,
  saveSummary,
  settingsFrom,
} from "../src/ui/models-view";
import { probe, tiers } from "./harness";

const NOW = 1_788_645_600_000;
const SONNET = "anthropic/claude-test-1";

/** A saved mapping: the sergeant and the commander mapped, heavy unmapped. */
const saved: TierMapping = {
  ...tiers,
  tiers: {
    "stavka/sergeant": {
      model: "anthropic/claude-small-1",
      daily_spend_cap_usd: 1,
      last_probe: { ...probe, operation: "classify", model: "anthropic/claude-small-1" },
    },
    "stavka/commander": { model: SONNET, daily_spend_cap_usd: 5, last_probe: probe },
    "stavka/heavy": null,
  },
};

const observation = (change: Partial<ProviderObservation> = {}): ProviderObservation => ({
  provider: "anthropic",
  outcome: "ok",
  observed_at_ms: NOW - 120_000,
  source: "call",
  model: SONNET,
  message: "ok",
  last_ok_at_ms: NOW - 120_000,
  ...change,
});

const withProviders = (providers: ReadonlyArray<ProviderObservation>): TierMapping => ({
  ...saved,
  credentials: { anthropic_key_present: true, providers },
});

describe("Models page: what a save does", () => {
  it("makes no model call when only caps change or a tier is unmapped", () => {
    const drafts = {
      ...draftsFrom(saved),
      "stavka/sergeant": { model: "", cap: "1" },
      "stavka/commander": { model: SONNET, cap: "0.5" },
    };
    expect(saveStep(saved, "stavka/sergeant", drafts["stavka/sergeant"])).toBe("unmap");
    expect(saveStep(saved, "stavka/commander", drafts["stavka/commander"])).toBe("cap");
    expect(saveStep(saved, "stavka/heavy", drafts["stavka/heavy"])).toBe("none");
    expect(saveSummary(saved, drafts)).toBe(
      "No model changed: saving makes no model call, so caps and unmapping apply at once.",
    );
    expect(settingsFrom(drafts)).toEqual({
      "stavka/sergeant": null,
      "stavka/commander": { model: SONNET, daily_spend_cap_usd: 0.5 },
      "stavka/heavy": null,
    });
  });

  it("probes only a tier whose model changed, and a tier that is newly mapped", () => {
    const drafts = {
      ...draftsFrom(saved),
      "stavka/commander": { model: " anthropic/claude-other-2 ", cap: "5" },
      "stavka/heavy": { model: "anthropic/claude-big-1", cap: "5" },
    };
    expect(saveStep(saved, "stavka/sergeant", drafts["stavka/sergeant"])).toBe("none");
    expect(saveStep(saved, "stavka/commander", drafts["stavka/commander"])).toBe("probe");
    expect(saveStep(saved, "stavka/heavy", drafts["stavka/heavy"])).toBe("probe");
    expect(saveSummary(saved, drafts)).toBe(
      "Saving probes anthropic/claude-other-2, anthropic/claude-big-1 first. " +
        "If a probe fails, nothing is saved.",
    );
  });

  it("probes every proposed model on the first save, because none is saved yet", () => {
    const proposed: TierMapping = {
      ...saved,
      tiers: {
        "stavka/sergeant": null,
        "stavka/commander": { model: SONNET, daily_spend_cap_usd: 5, last_probe: null },
        "stavka/heavy": null,
      },
      updated_at_ms: null,
    };
    expect(saveStep(proposed, "stavka/commander", draftsFrom(proposed)["stavka/commander"])).toBe(
      "probe",
    );
  });

  it("does not offer a save while a cap is not a number", () => {
    expect(
      settingsFrom({ ...draftsFrom(saved), "stavka/commander": { model: SONNET, cap: "five" } }),
    ).toBeUndefined();
  });
});

describe("Models page: what is known of each provider", () => {
  it("shows the deployment's statement as a statement while nothing was called", () => {
    expect(providerStates(saved, NOW)).toEqual([
      {
        provider: "anthropic",
        label: "Anthropic: key stated present, not yet called",
        tone: "neutral",
        detail: null,
        message: "The deployment states that the key is stored. No call or probe has checked it.",
      },
    ]);
    const unstated = providerStates(
      { ...saved, credentials: { anthropic_key_present: false, providers: [] } },
      NOW,
    );
    expect(unstated).toMatchObject([
      { label: "Anthropic: key not stated, not yet called", tone: "orange" },
    ]);
  });

  it("shows the last call instead of the statement once there is one", () => {
    expect(providerStates(withProviders([observation()]), NOW)).toEqual([
      {
        provider: "anthropic",
        label: "Anthropic: answering",
        tone: "green",
        detail: `Last call of ${SONNET}, 2 min ago.`,
        message: null,
      },
    ]);
  });

  it("is never green on the statement when the last call was refused", () => {
    const [state] = providerStates(
      withProviders([
        observation({
          outcome: "unauthenticated",
          source: "probe",
          message: "AiGatewayError: 2009: Unauthorized",
          observed_at_ms: NOW - 5_000,
          last_ok_at_ms: NOW - 3_600_000,
        }),
      ]),
      NOW,
    );
    expect(state).toEqual({
      provider: "anthropic",
      label: "Anthropic: key rejected",
      tone: "red",
      detail: `Last probe of ${SONNET}, 5 s ago; it last answered 1 h ago.`,
      message: "AiGatewayError: 2009: Unauthorized",
    });
  });

  it.each([
    ["limited", "Anthropic: limited", "orange"],
    ["region_refused", "Anthropic: refused by region", "red"],
    ["failed", "Anthropic: failing", "red"],
  ] as const)("shows %s as %s", (outcome, label, tone) => {
    const [state] = providerStates(
      withProviders([observation({ outcome, message: "why", last_ok_at_ms: null })]),
      NOW,
    );
    expect(state).toMatchObject({
      label,
      tone,
      detail: `Last call of ${SONNET}, 2 min ago; it has never answered.`,
      message: "why",
    });
  });

  it("lists other providers after Anthropic, each with its own state", () => {
    const states = providerStates(
      withProviders([
        observation(),
        observation({
          provider: "typesafe",
          outcome: "region_refused",
          source: "probe",
          model: "typesafe/jev-1.13.0",
          message: "The provider does not serve this region (HTTP 451).",
          last_ok_at_ms: null,
        }),
      ]),
      NOW,
    );
    expect(states.map((state) => state.label)).toEqual([
      "Anthropic: answering",
      "TypeSafe: refused by region",
    ]);
    // TypeSafe alone does not hide the missing Anthropic observation.
    const typesafeOnly = providerStates(
      withProviders([observation({ provider: "typesafe", model: "typesafe/jev-1.13.0" })]),
      NOW,
    );
    expect(typesafeOnly.map((state) => state.label)).toEqual([
      "Anthropic: key stated present, not yet called",
      "TypeSafe: answering",
    ]);
  });

  it("reads a mapping from a service that reports no observations at all", () => {
    // `tiers` is the answer of the service before it observed anything.
    expect(providerStates(tiers, NOW)).toHaveLength(1);
    expect(notStartedText(tiers, NOW)).toBeNull();
  });
});

describe("Models page: probes and the timer", () => {
  it("labels a probe by the known cause of its failure, else by its status", () => {
    expect(probeLabel(probe)).toBe("ok");
    expect(probeLabel({ ...probe, status: "failed" })).toBe("failed");
    expect(probeLabel({ ...probe, status: "failed", failure: "region_refused" })).toBe(
      "refused by region",
    );
    expect(probeLabel({ ...probe, status: "failed", failure: "location_refused" })).toBe(
      "refused by location",
    );
    expect(probeLabel({ ...probe, status: "failed", failure: "not_started" })).toBe("not started");
  });

  it("says how many calls the timer did not start, and nothing when there were none", () => {
    const counts = (not_started: number): TierMapping => ({
      ...saved,
      detached_calls: {
        not_started,
        last_not_started_at_ms: not_started === 0 ? null : NOW - 60_000,
      },
    });
    expect(notStartedText(counts(0), NOW)).toBeNull();
    expect(notStartedText(counts(1), NOW)).toBe(
      "1 call was not started by the service's timer and failed without reaching a provider; " +
        "the last one 1 min ago.",
    );
    expect(notStartedText(counts(3), NOW)).toContain("3 calls were not started");
  });
});
