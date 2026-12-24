import {
  PROBE_DAILY_SPEND_CAP_USD,
  type ProbeResult,
  type ProviderObservation,
  type Tier,
  type TierMapping,
  type TierSettings,
  type UsageReport,
} from "@stavka/inference-api";

import { ago, count, usd } from "./format";

type Tone = "green" | "red" | "orange" | "neutral";

export const TIERS: ReadonlyArray<Tier> = ["stavka/sergeant", "stavka/commander", "stavka/heavy"];

// --- the editor's drafts ------------------------------------------------------

export interface Draft {
  readonly model: string;
  readonly cap: string;
}

export type Drafts = Record<Tier, Draft>;

export const draftsFrom = (mapping: TierMapping): Drafts => {
  const draft = (tier: Tier): Draft => {
    const state = mapping.tiers[tier];
    return state === null
      ? { model: "", cap: "0" }
      : { model: state.model, cap: String(state.daily_spend_cap_usd) };
  };
  return {
    "stavka/sergeant": draft("stavka/sergeant"),
    "stavka/commander": draft("stavka/commander"),
    "stavka/heavy": draft("stavka/heavy"),
  };
};

export const parseCap = (text: string): number | undefined => {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) && value >= 0 ? value : undefined;
};

/** What a save would send, or `undefined` while a cap is not a number. */
export const settingsFrom = (drafts: Drafts): TierSettings | undefined => {
  const setting = (tier: Tier) => {
    const model = drafts[tier].model.trim();
    const cap = parseCap(drafts[tier].cap);
    if (model === "") return null;
    return cap === undefined ? undefined : { model, daily_spend_cap_usd: cap };
  };
  const sergeant = setting("stavka/sergeant");
  const commander = setting("stavka/commander");
  const heavy = setting("stavka/heavy");
  if (sergeant === undefined || commander === undefined || heavy === undefined) return undefined;
  return { "stavka/sergeant": sergeant, "stavka/commander": commander, "stavka/heavy": heavy };
};

/**
 * Why a mapped tier refuses every call now, or `null` while it has budget
 * left. The service refuses a call once the day's spend has reached the cap,
 * so a cap of 0 refuses always.
 */
export const capText = (cap: number, spent: number): string | null =>
  cap <= 0
    ? "The cap is $0: every call to this tier is refused until a higher cap is saved."
    : spent >= cap
      ? "Cap reached: calls to this tier are refused until 00:00 UTC or until a higher cap is saved."
      : null;

// --- what a save does -----------------------------------------------------------

/**
 * What saving does to one tier. Only `probe` makes a model call: the service
 * probes a tier whose model differs from the saved one and saves everything
 * else as it is. Nothing saved yet means every mapped tier is probed.
 */
export type SaveStep = "probe" | "cap" | "unmap" | "none";

export const saveStep = (mapping: TierMapping, tier: Tier, draft: Draft): SaveStep => {
  // Proposals are shown before the first save; none of them is saved.
  const saved = mapping.updated_at_ms === null ? null : mapping.tiers[tier];
  const model = draft.model.trim();
  if (model === "") return saved === null ? "none" : "unmap";
  if (saved === null || saved.model !== model) return "probe";
  return parseCap(draft.cap) === saved.daily_spend_cap_usd ? "none" : "cap";
};

export const saveStepText: Record<SaveStep, string | null> = {
  probe: "Saving probes this model first.",
  cap: "The new cap saves at once, without a probe.",
  unmap: "Saving unmaps this tier at once, without a probe.",
  none: null,
};

/** Whether a save would change anything: a model, a cap, or a tier that is unmapped. */
export const saveChanges = (mapping: TierMapping, drafts: Drafts): boolean =>
  TIERS.some((tier) => saveStep(mapping, tier, drafts[tier]) !== "none");

/** One sentence under the form: what the next save will do as a whole. */
export const saveSummary = (mapping: TierMapping, drafts: Drafts): string => {
  const probed = TIERS.filter((tier) => saveStep(mapping, tier, drafts[tier]) === "probe").map(
    (tier) => drafts[tier].model.trim(),
  );
  if (probed.length === 0) {
    return "No model changed: saving makes no model call, so caps and unmapping apply at once.";
  }
  return `Saving probes ${probed.join(", ")} first. If a probe fails, nothing is saved.`;
};

/** Whether two forms hold the same text. */
export const sameDrafts = (one: Drafts, other: Drafts): boolean =>
  TIERS.every((tier) => one[tier].model === other[tier].model && one[tier].cap === other[tier].cap);

/**
 * The title over a save that saved nothing. A save sends every tier, so one
 * made from a mapping that was saved over meanwhile is refused: it would put
 * the older models and caps back.
 */
export const saveFailureTitle = (code: string): string =>
  code === "PROBE_REJECTED"
    ? "Nothing was saved: a changed model failed its probe"
    : code === "MAPPING_CHANGED"
      ? "Nothing was saved: the mapping was saved somewhere else first"
      : "The mapping was not saved";

/** The form was filled in for a mapping that was saved over from somewhere else. */
export const MAPPING_REPLACED = {
  title: "The mapping was saved somewhere else",
  text: "The form shows that mapping now. What was typed here and not saved is gone: type it again and save.",
} as const;

// --- probes -------------------------------------------------------------------

export const probeTone: Record<ProbeResult["status"], Tone> = {
  ok: "green",
  invalid: "red",
  limited: "orange",
  unauthenticated: "red",
  timeout: "orange",
  failed: "red",
};

const failureText: Record<NonNullable<ProbeResult["failure"]>, string> = {
  region_refused: "refused by region",
  location_refused: "refused by location",
  not_started: "not started",
};

/** The badge of a probe: its status, or the known cause of a failure. */
export const probeLabel = (probe: ProbeResult): string =>
  probe.failure === undefined ? probe.status : failureText[probe.failure];

// --- usage --------------------------------------------------------------------

/** The lines of a usage table, the newest day first. A probe belongs to no tier. */
export const usageLines = ({ rows, probes = [] }: UsageReport) =>
  [...rows, ...probes.map((row) => ({ ...row, tier: "Probes" as const }))].sort((left, right) =>
    left.day === right.day ? left.tier.localeCompare(right.tier) : left.day < right.day ? 1 : -1,
  );

/** What the day's probes used of their cap, or `null` from a service that does not count them. */
export const probesTodayText = (usage: UsageReport, today: string): string | null => {
  if (usage.probes === undefined) return null;
  const rows = usage.probes.filter((row) => row.day === today);
  const calls = rows.reduce((sum, row) => sum + row.calls, 0);
  const spent = rows.reduce((sum, row) => sum + row.spend_usd, 0);
  return (
    `Probes today (UTC): ${count(calls)} ${calls === 1 ? "call" : "calls"}, ${usd(spent)} of the ` +
    `${usd(PROBE_DAILY_SPEND_CAP_USD)} that all probes of a day may cost.` +
    (spent >= PROBE_DAILY_SPEND_CAP_USD
      ? " Cap reached: until 00:00 UTC probes are refused, and with them a save that changes a model."
      : "")
  );
};

/** The line about calls whose cost was never learned, or `null` when there were none. */
export const lostCallsText = ({ lost }: UsageReport): string | null => {
  if (lost === undefined || lost.calls === 0) return null;
  const [calls, they, their, were] =
    lost.calls === 1
      ? ["1 call", "it", "its", "was"]
      : [`${count(lost.calls)} calls`, "they", "their", "were"];
  return (
    `The cost of ${calls} was never learned: ${they} timed out, lost ${their} connection, or ` +
    `${were} open when the service restarted. The most it can be is counted: ${usd(lost.spend_usd)}.`
  );
};

// --- providers ------------------------------------------------------------------

export interface ProviderState {
  readonly provider: string;
  readonly label: string;
  readonly tone: Tone;
  /** When and on what it was seen; `null` when nothing was observed yet. */
  readonly detail: string | null;
  /** What the provider or the service said, when it was not an answer. */
  readonly message: string | null;
}

const providerName = (provider: string): string =>
  provider === "anthropic"
    ? "Anthropic"
    : provider === "typesafe"
      ? "TypeSafe"
      : provider.slice(0, 1).toUpperCase() + provider.slice(1);

const outcomeText: Record<ProviderObservation["outcome"], string> = {
  ok: "answering",
  unauthenticated: "key rejected",
  limited: "limited",
  region_refused: "refused by region",
  failed: "failing",
};

const outcomeTone: Record<ProviderObservation["outcome"], Tone> = {
  ok: "green",
  unauthenticated: "red",
  limited: "orange",
  region_refused: "red",
  failed: "red",
};

const observed = (entry: ProviderObservation, now: number): ProviderState => {
  const seen = `Last ${entry.source} of ${entry.model}, ${ago(entry.observed_at_ms, now)}`;
  const lastOk =
    entry.outcome === "ok"
      ? ""
      : entry.last_ok_at_ms === null
        ? "; it has never answered"
        : `; it last answered ${ago(entry.last_ok_at_ms, now)}`;
  return {
    provider: entry.provider,
    label: `${providerName(entry.provider)}: ${outcomeText[entry.outcome]}`,
    tone: outcomeTone[entry.outcome],
    detail: `${seen}${lastOk}.`,
    message: entry.message === "" || entry.message === "ok" ? null : entry.message,
  };
};

/**
 * What is known about each provider, Anthropic first. A provider that has
 * been called shows what the last call or probe showed. Before any Anthropic
 * call there is only the deployment's own statement about the key, which is
 * shown as a statement and never as green.
 */
export const providerStates = (mapping: TierMapping, now: number): ReadonlyArray<ProviderState> => {
  const entries = mapping.credentials.providers ?? [];
  const anthropic = entries.find((entry) => entry.provider === "anthropic");
  const stated: ProviderState = mapping.credentials.anthropic_key_present
    ? {
        provider: "anthropic",
        label: "Anthropic: key stated present, not yet called",
        tone: "neutral",
        detail: null,
        message: "The deployment states that the key is stored. No call or probe has checked it.",
      }
    : {
        provider: "anthropic",
        label: "Anthropic: key not stated, not yet called",
        tone: "orange",
        detail: null,
        message:
          "The deployment does not state that a key is stored, and no call or probe has checked.",
      };
  return [
    anthropic === undefined ? stated : observed(anthropic, now),
    ...entries
      .filter((entry) => entry.provider !== "anthropic")
      .map((entry) => observed(entry, now)),
  ];
};

/**
 * The line about calls the service's timer did not send in time, or `null` when
 * there were none. A repair counts as well: its first attempt was sent.
 */
export const notStartedText = (mapping: TierMapping, now: number): string | null => {
  const counts = mapping.detached_calls;
  if (counts === undefined || counts.not_started === 0) return null;
  const one = counts.not_started === 1;
  return (
    `${one ? "1 call" : `${counts.not_started} calls`} ran out of time before the service's timer had sent ` +
    `${one ? "it or the repair of its answer" : "them or the repair of their answer"}; ` +
    `the last one ${ago(counts.last_not_started_at_ms, now)}.`
  );
};
