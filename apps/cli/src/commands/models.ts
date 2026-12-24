import { ago, count, latency, serverNow, usd, utcDay } from "@stavka/app/view/format";
import {
  capText,
  type Drafts,
  draftsFrom,
  lostCallsText,
  notStartedText,
  probeLabel,
  probesTodayText,
  providerStates,
  saveFailureTitle,
  saveStep,
  saveStepText,
  saveSummary,
  settingsFrom,
  TIERS,
  usageLines,
} from "@stavka/app/view/models";
import {
  Day,
  ModelId,
  type ProbeResult,
  type Tier,
  TIER_OPERATION,
  type TierMapping,
  type UsageReport,
} from "@stavka/inference-api";
import { Effect, Option } from "effect";
import { Argument, Flag } from "effect/cli";

import { Operator } from "../client";
import { define } from "../command";
import { CliFailure, failure } from "../failure";
import { emit, explain } from "../output";
import { blocks, facts, indent, section, table } from "../text";

const about: Record<Tier, string> = {
  "stavka/sergeant": "Classifies each group's situation every few seconds.",
  "stavka/commander": "The general: writes the faction's orders.",
  "stavka/heavy": "Writes the debrief after the mission.",
};

/** A tier by its short name, as the flags and arguments take it. */
const SHORT = {
  sergeant: "stavka/sergeant",
  commander: "stavka/commander",
  heavy: "stavka/heavy",
} as const;
type Short = keyof typeof SHORT;
const SHORTS: ReadonlyArray<Short> = ["sergeant", "commander", "heavy"];

const probeText = (probe: ProbeResult | null, now: number): string => {
  if (probe === null) return "Never probed";
  const said = probe.status === "ok" || probe.message === "" ? "" : ` ${probe.message}`;
  return `${probeLabel(probe)}: ${probe.model}, ${latency(probe.latency_ms)}, ${ago(probe.probed_at_ms, now)}.${said}`;
};

const providersText = (mapping: TierMapping, now: number): string => {
  const notStarted = notStartedText(mapping, now);
  return [
    ...providerStates(mapping, now).map((state) =>
      [`${state.label}.`, state.detail, state.message].filter((part) => part !== null).join(" "),
    ),
    ...(notStarted === null ? [] : [`Timer: ${notStarted}`]),
  ].join("\n");
};

const spentToday = (usage: UsageReport, today: string): Record<Tier, number> => {
  const spent: Record<Tier, number> = {
    "stavka/sergeant": 0,
    "stavka/commander": 0,
    "stavka/heavy": 0,
  };
  for (const row of usage.rows) if (row.day === today) spent[row.tier] += row.spend_usd;
  return spent;
};

/** `usage`: `null` when it was not read; unknown is not zero. */
const tiersText = (mapping: TierMapping, usage: UsageReport | null, now: number): string => {
  const spent = usage === null ? null : spentToday(usage, utcDay(now));
  return blocks(
    ...TIERS.map((tier) => {
      const state = mapping.tiers[tier];
      const cap = state?.daily_spend_cap_usd ?? 0;
      return section(
        `${tier} · ${TIER_OPERATION[tier]}`,
        facts([
          ["Does", about[tier]],
          ["Exact model", state === null ? "Unmapped" : state.model],
          ["Daily cap, USD", String(cap)],
          ["Spend", `${spent === null ? "unknown" : usd(spent[tier])} of ${usd(cap)} today (UTC)`],
          ["Calls", state === null ? null : capText(cap, spent?.[tier] ?? 0)],
          ["Last probe", probeText(state?.last_probe ?? null, now)],
        ]),
      );
    }),
    usage === null ? null : probesTodayText(usage, utcDay(now)),
    usage === null ? null : lostCallsText(usage),
    mapping.updated_at_ms === null
      ? "Nothing is saved yet: these are the proposals. `stavka models save` saves them."
      : `Mapping saved ${ago(mapping.updated_at_ms, now)}.`,
    section("Providers", providersText(mapping, now)),
  );
};

export const modelsTiers = define({
  path: ["models", "tiers"],
  page: "Models",
  control: "the Tiers panel",
  summary: "Tier mapping, daily caps, spend today, last probe and provider state",
  details: [
    "With --json, { mapping, usage }: the tier mapping and today's usage rows the spend is summed from.",
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const now = serverNow();
      const today = utcDay(now);
      const [mapping, usage] = yield* Effect.all(
        [
          operator.call((api) => api.models.tiers()),
          operator.call((api) => api.models.usage({ query: { from: today, to: today } })),
        ],
        { concurrency: 2 },
      );
      yield* emit({ mapping, usage }, (value) =>
        tiersText(value.mapping, value.usage, serverNow()),
      );
    }),
});

export const modelsProviders = define({
  path: ["models", "providers"],
  page: "Models",
  control: "the provider badges at the top of the Tiers panel",
  summary: "What the last call or probe showed of each provider, and calls the timer dropped",
  details: [
    "The key itself is never returned: only whether it is stated present, and what a call showed.",
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const mapping = yield* operator.call((api) => api.models.tiers());
      yield* emit(
        { credentials: mapping.credentials, detached_calls: mapping.detached_calls ?? null },
        () => providersText(mapping, serverNow()),
      );
    }),
});

const tierArgument = Argument.Literals("tier", SHORTS).pipe(
  Argument.withDescription("sergeant, commander or heavy: the tier stavka/<name>"),
);

export const modelsProbe = define({
  path: ["models", "probe"],
  page: "Models",
  control: "the Probe button of a tier",
  summary: "Probe an exact model for a tier: one minimal live call",
  details: [
    "Without --model it probes the model the tier is mapped to, as the button probes the field's text.",
    "A probe is a live model call. Exit 0 when the probe answered ok, 1 otherwise.",
  ],
  config: {
    tier: tierArgument,
    model: Flag.String("model").pipe(
      Flag.withSchema(ModelId),
      Flag.withDescription("The exact model id to probe, e.g. the one you are about to save"),
      Flag.optional,
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const tier = SHORT[input.tier];
      const stated = Option.getOrUndefined(input.model);
      const model =
        stated ?? (yield* operator.call((api) => api.models.tiers())).tiers[tier]?.model;
      if (model === undefined) {
        return yield* failure(
          "refused",
          "TIER_UNMAPPED",
          `${tier} is unmapped, so there is no model to probe.`,
          "Name one with --model.",
        );
      }
      const result = yield* operator.call((api) =>
        api.models.probe({ payload: { operation: TIER_OPERATION[tier], model } }),
      );
      yield* emit(
        result,
        (value) => `${tier} · ${value.operation}: ${probeText(value, serverNow())}`,
      );
      if (result.status !== "ok") {
        return yield* failure(
          "failure",
          "PROBE_FAILED",
          `The probe of ${model} answered ${probeLabel(result)}.`,
        );
      }
    }),
});

const tierFlags = (short: Short) => ({
  model: Flag.String(`${short}-model`).pipe(
    Flag.withSchema(ModelId),
    Flag.withDescription(`Exact model for stavka/${short}`),
    Flag.optional,
  ),
  cap: Flag.Finite(`${short}-cap`).pipe(
    Flag.withDescription(`Daily cap in USD for stavka/${short}: a number, 0 or more`),
    Flag.filter(
      (value) => Number.isFinite(value) && value >= 0,
      (value) => `--${short}-cap must be a number, 0 or more, not ${value}`,
    ),
    Flag.optional,
  ),
  unmap: Flag.Boolean(`unmap-${short}`).pipe(
    Flag.withDescription(`Leave stavka/${short} unmapped (the field left empty)`),
    Flag.withDefault(false),
  ),
});

export const modelsSave = define({
  path: ["models", "save"],
  page: "Models",
  control: "the Exact model and Daily cap fields and the Save mapping button",
  summary: "Save the tier mapping and spend caps",
  details: [
    "Starts from the saved mapping, as the form does, and changes only what the flags name.",
    "If the mapping is saved from somewhere else between this command's read and its save, nothing is saved (MAPPING_CHANGED, exit 5): the save would have put the older models and caps back.",
    "Prints what the save will do before sending it: a tier whose model changed is probed first (a live model call), and if a probe fails nothing is saved (PROBE_REJECTED, exit 5).",
    "--dry-run prints that and sends nothing.",
    "With --json, { mapping, usage }: the saved mapping and today's usage, null when it could not be read after the save.",
  ],
  config: {
    sergeant: tierFlags("sergeant"),
    commander: tierFlags("commander"),
    heavy: tierFlags("heavy"),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print what the save would do and send nothing"),
      Flag.withDefault(false),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const mapping = yield* operator.call((api) => api.models.tiers());
      const saved = draftsFrom(mapping);
      const draft = (short: Short) => {
        const flags = input[short];
        const before = saved[SHORT[short]];
        if (flags.unmap) return { model: "", cap: before.cap };
        return {
          model: Option.getOrElse(flags.model, () => before.model),
          cap: Option.match(flags.cap, { onNone: () => before.cap, onSome: String }),
        };
      };
      const drafts: Drafts = {
        "stavka/sergeant": draft("sergeant"),
        "stavka/commander": draft("commander"),
        "stavka/heavy": draft("heavy"),
      };
      const settings = settingsFrom(drafts);
      if (settings === undefined) {
        return yield* failure("usage", "BAD_CAP", "A daily cap is not a number, 0 or more.");
      }
      yield* explain(
        "Save mapping",
        ...TIERS.flatMap((tier) => {
          const step = saveStepText[saveStep(mapping, tier, drafts[tier])];
          const model = drafts[tier].model.trim();
          return [
            `${tier}: ${model === "" ? "Unmapped" : `${model}, daily cap ${drafts[tier].cap} USD`}${step === null ? "" : `. ${step}`}`,
          ];
        }),
        saveSummary(mapping, drafts),
      );
      if (input.dryRun) {
        return yield* emit({ dry_run: true, settings }, () => "Dry run: nothing was sent.");
      }
      const next = yield* operator
        .call((api) =>
          api.models.putTiers({
            payload: { ...settings, expected_updated_at_ms: mapping.updated_at_ms },
          }),
        )
        .pipe(
          Effect.mapError((error) =>
            error.code === "PROBE_REJECTED" || error.code === "MAPPING_CHANGED"
              ? new CliFailure({
                  kind: error.kind,
                  code: error.code,
                  message: `${saveFailureTitle(error.code)}. ${error.message}`,
                  ...(error.hint === undefined ? {} : { hint: error.hint }),
                  ...(error.detail === undefined ? {} : { detail: error.detail }),
                })
              : error,
          ),
        );
      // The save is done: a usage that cannot be read is unknown, and no failure of it.
      const usage = yield* operator
        .call((api) => {
          const today = utcDay(serverNow());
          return api.models.usage({ query: { from: today, to: today } });
        })
        .pipe(Effect.catch(() => Effect.succeed(null)));
      yield* emit({ mapping: next, usage }, (value) =>
        blocks("The mapping was saved.", tiersText(value.mapping, value.usage, serverNow())),
      );
    }),
});

const dayFlag = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withSchema(Day), Flag.withDescription(description), Flag.optional);

export const modelsUsage = define({
  path: ["models", "usage"],
  page: "Models",
  control: "the Usage panel (last 7 days) and its spend-by-day bars",
  summary: "Model calls, tokens and spend by day, tier and model",
  details: [
    "Default: the last seven UTC days, as the panel shows.",
    "What probes used has lines of its own, because a probe belongs to no tier.",
  ],
  config: {
    from: dayFlag("from", "First UTC day, YYYY-MM-DD. Default: six days before --to"),
    to: dayFlag("to", "Last UTC day, YYYY-MM-DD. Default: today"),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const now = serverNow();
      const to = Option.getOrElse(input.to, () => utcDay(now));
      const from = Option.getOrElse(input.from, () => utcDay(Date.parse(`${to}T00:00:00Z`), 6));
      const usage = yield* operator.call((api) => api.models.usage({ query: { from, to } }));
      yield* emit(usage, (report) => {
        const rows = usageLines(report);
        if (rows.length === 0) {
          return `No usage from ${from} to ${to} (UTC). Model calls appear here by day, tier and model.`;
        }
        const byDay = new Map<string, number>();
        for (const row of rows) byDay.set(row.day, (byDay.get(row.day) ?? 0) + row.spend_usd);
        const total = rows.reduce((sum, row) => sum + row.spend_usd, 0);
        return blocks(
          `Usage, ${from} to ${to} (UTC): ${usd(total)} in total.`,
          lostCallsText(report),
          section(
            "Spend by day",
            indent(
              [...byDay.entries()]
                .sort(([left], [right]) => (left < right ? -1 : 1))
                .map(([day, spend]) => `${day}  ${usd(spend)}`)
                .join("\n"),
              "",
            ),
          ),
          table(
            ["Day", "Tier", "Model", "Calls", "Input tokens", "Output tokens", "Spend"],
            rows.map((row) => [
              row.day,
              row.tier,
              row.model,
              count(row.calls),
              count(row.input_tokens),
              count(row.output_tokens),
              usd(row.spend_usd),
            ]),
          ),
        );
      });
    }),
});
