import {
  type ProbeResult,
  type Tier,
  TIER_OPERATION,
  type TierMapping,
  type TierSave,
  type TierSettings,
} from "@stavka/inference-api";
import { Effect } from "effect";
import { useState } from "react";

import { ago, count, latency, usd, utcDay } from "../format";
import { useAction, useNow, usePolled } from "../hooks";
import { Button } from "../kit/button";
import { label } from "../kit/cn";
import { Badge, Banner, Bar, Empty, FailureBanner, LoadingPane } from "../kit/feedback";
import { TextField } from "../kit/form";
import { PageHeader, Panel, Table } from "../kit/layout";
import {
  capText,
  type Draft,
  draftsFrom,
  lostCallsText,
  MAPPING_REPLACED,
  notStartedText,
  parseCap,
  probeLabel,
  probesTodayText,
  probeTone,
  providerStates,
  saveChanges,
  sameDrafts,
  saveFailureTitle,
  saveStep,
  saveStepText,
  saveSummary,
  settingsFrom,
  TIERS,
  usageLines,
} from "../models-view";

/** Above the service's own limit for one probe (60 s); a save probes up to three tiers. */
const PROBE_TIMEOUT_MS = 75_000;
const SAVE_TIMEOUT_MS = 3 * PROBE_TIMEOUT_MS;

const about: Record<Tier, string> = {
  "stavka/sergeant": "Classifies each group's situation every few seconds.",
  "stavka/commander": "The general: writes the faction's orders.",
  "stavka/heavy": "Writes the debrief after the mission.",
};

function Probe(props: { readonly probe: ProbeResult | null; readonly now: number }) {
  if (props.probe === null) return <span className="text-xs text-fg-subtle">Never probed</span>;
  const { probe } = props;
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
      <Badge tone={probeTone[probe.status]}>{probeLabel(probe)}</Badge>
      <span>
        <span className="font-mono">{probe.model}</span>, {latency(probe.latency_ms)},{" "}
        {ago(probe.probed_at_ms, props.now)}
      </span>
      {probe.status === "ok" || probe.message === "" ? null : <span>{probe.message}</span>}
    </span>
  );
}

function TierEditor(props: {
  readonly mapping: TierMapping;
  /** `undefined` while usage has not been read: unknown is not zero. */
  readonly spentToday: Record<Tier, number> | undefined;
  readonly now: number;
  /** After a save or a probe, also one that failed: its probes were made and counted. */
  readonly onChanged: () => void;
}) {
  const [drafts, setDrafts] = useState(() => draftsFrom(props.mapping));
  const [probes, setProbes] = useState<Partial<Record<Tier, ProbeResult>>>({});
  const [probing, setProbing] = useState<Tier | null>(null);
  /** The mapping the form was filled in for: a save names it, and is refused once another is saved. */
  const [base, setBase] = useState(props.mapping);
  /** When this form's own last save was saved. */
  const [own, setOwn] = useState<number | null>(null);
  /** What was typed went for a mapping saved somewhere else. */
  const [replaced, setReplaced] = useState(false);
  const save = useAction(
    (api, payload: TierSave) => api.models.putTiers({ payload }),
    (mapping) => setOwn(mapping.updated_at_ms),
    SAVE_TIMEOUT_MS,
  );
  const probe = useAction(
    (api, tier: Tier) =>
      api.models
        .probe({ payload: { operation: TIER_OPERATION[tier], model: drafts[tier].model.trim() } })
        .pipe(Effect.map((result) => ({ tier, result }))),
    ({ tier, result }) => setProbes((current) => ({ ...current, [tier]: result })),
    PROBE_TIMEOUT_MS,
  );
  // A saved mapping replaces what was typed, probed and refused here before it.
  if (base.updated_at_ms !== props.mapping.updated_at_ms) {
    // The refusal of a save made from the older mapping says so itself, and stays.
    const refused = save.error?.code === "MAPPING_CHANGED";
    // This form's own save can be read before its answer is here.
    const elsewhere = own !== props.mapping.updated_at_ms && !save.pending;
    const next = draftsFrom(props.mapping);
    const typed = !sameDrafts(drafts, draftsFrom(base)) && !sameDrafts(drafts, next);
    setReplaced(elsewhere && !refused && typed);
    setBase(props.mapping);
    setDrafts(next);
    setProbes({});
    if (!refused) save.clear();
    probe.clear();
  }
  const settings = settingsFrom(drafts);
  const edit = (tier: Tier, change: Partial<Draft>) => {
    setReplaced(false);
    // What is typed from here on is typed into the mapping that the refusal brought.
    if (save.error?.code === "MAPPING_CHANGED") save.clear();
    setDrafts({ ...drafts, [tier]: { ...drafts[tier], ...change } });
  };
  const runSave = async (payload: TierSettings) => {
    setReplaced(false);
    await save.run({ ...payload, expected_updated_at_ms: base.updated_at_ms });
    props.onChanged();
  };
  const runProbe = async (tier: Tier) => {
    setProbing(tier);
    await probe.run(tier);
    setProbing(null);
    props.onChanged();
  };

  return (
    <div className="flex flex-col">
      {save.error === undefined && probe.error === undefined && !replaced ? null : (
        <div className="flex flex-col gap-2 border-b border-line p-3">
          {replaced ? (
            <Banner
              tone="warn"
              title={MAPPING_REPLACED.title}
              description={MAPPING_REPLACED.text}
            />
          ) : null}
          {save.error === undefined ? null : (
            <FailureBanner title={saveFailureTitle(save.error.code)} error={save.error} />
          )}
          {probe.error === undefined ? null : (
            <FailureBanner title="The probe was not run" error={probe.error} />
          )}
        </div>
      )}
      <ul className="m-0 flex list-none flex-col p-0">
        {TIERS.map((tier) => {
          const state = props.mapping.tiers[tier];
          const cap = state?.daily_spend_cap_usd ?? 0;
          const spent = props.spentToday?.[tier];
          const refused = state === null || spent === undefined ? null : capText(cap, spent);
          const share =
            refused !== null ? 1 : cap > 0 && spent !== undefined ? Math.min(1, spent / cap) : 0;
          const step = saveStepText[saveStep(props.mapping, tier, drafts[tier])];
          return (
            <li key={tier} className="flex flex-col gap-2.5 border-b border-line p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-mono text-sm font-semibold text-fg">
                  {tier}{" "}
                  <span className="font-normal text-fg-subtle">· {TIER_OPERATION[tier]}</span>
                </span>
                <span className="text-xs text-fg-muted">{about[tier]}</span>
              </div>
              <div className="flex flex-wrap items-start gap-2.5">
                <TextField
                  className="min-w-64 flex-1"
                  label="Exact model"
                  placeholder="Unmapped"
                  value={drafts[tier].model}
                  onChange={(model) => edit(tier, { model })}
                />
                <TextField
                  className="w-36"
                  label="Daily cap, USD"
                  inputMode="decimal"
                  value={drafts[tier].cap}
                  onChange={(next) => edit(tier, { cap: next })}
                  error={
                    parseCap(drafts[tier].cap) === undefined ? "A number, 0 or more" : undefined
                  }
                />
                <Button
                  className="mt-4.5"
                  disabled={drafts[tier].model.trim() === "" || probe.pending}
                  loading={probing === tier}
                  onClick={() => void runProbe(tier)}
                >
                  Probe
                </Button>
              </div>
              <Probe probe={probes[tier] ?? state?.last_probe ?? null} now={props.now} />
              {step === null ? null : <span className="text-xs text-fg-muted">{step}</span>}
              {spent === undefined ? (
                <span className="text-xs text-fg-muted">
                  Cap {usd(cap)} a day; what was spent today is not known.
                </span>
              ) : (
                <div
                  className="flex items-center gap-3 text-xs text-fg-muted"
                  role="meter"
                  aria-label={`${tier} spend today`}
                  aria-valuemin={0}
                  aria-valuemax={cap}
                  aria-valuenow={spent}
                  aria-valuetext={`${usd(spent)} of ${usd(cap)}`}
                >
                  <span className="w-48">
                    <Bar share={share} tone={refused === null ? "accent" : "red"} />
                  </span>
                  <span className={refused === null ? undefined : "text-bad"}>
                    {usd(spent)} of {usd(cap)} today (UTC)
                  </span>
                </div>
              )}
              {refused === null ? null : <span className="text-xs text-bad">{refused}</span>}
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-4 p-3">
        <span className="text-xs text-fg-muted">
          {saveChanges(props.mapping, drafts) ? saveSummary(props.mapping, drafts) : null}
        </span>
        <Button
          variant="primary"
          disabled={settings === undefined}
          loading={save.pending}
          onClick={() => (settings === undefined ? undefined : void runSave(settings))}
        >
          Save mapping
        </Button>
      </div>
    </div>
  );
}

/** What the last call or probe showed of each provider, and calls the timer dropped. */
function Providers(props: { readonly mapping: TierMapping; readonly now: number }) {
  const states = providerStates(props.mapping, props.now);
  const notStarted = notStartedText(props.mapping, props.now);
  return (
    <ul className="m-0 flex list-none flex-col gap-2 border-b border-line bg-sunken p-3">
      {states.map((state) => (
        <li
          key={state.provider}
          className="flex flex-wrap items-center gap-2 text-xs text-fg-muted"
        >
          <Badge tone={state.tone}>{state.label}</Badge>
          {state.detail === null ? null : <span>{state.detail}</span>}
          {state.message === null ? null : <span>{state.message}</span>}
        </li>
      ))}
      {notStarted === null ? null : (
        <li className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <Badge tone="orange">Timer</Badge>
          <span>{notStarted}</span>
        </li>
      )}
    </ul>
  );
}

/** Spend per UTC day over the last seven, oldest first: the shape of the week at a glance. */
function SpendByDay(props: {
  readonly days: ReadonlyArray<{ readonly day: string; readonly spend: number }>;
}) {
  const peak = Math.max(...props.days.map((entry) => entry.spend), 0);
  return (
    <ol
      aria-label="Spend by day"
      className="m-0 grid shrink-0 list-none grid-cols-7 gap-2 border-b border-line p-3"
    >
      {props.days.map((entry) => (
        <li key={entry.day} className="flex min-w-0 flex-col gap-1">
          <span className="flex h-12 items-end rounded-xs bg-sunken">
            <span
              aria-hidden
              className="block w-full rounded-xs bg-info"
              style={{
                height: `${entry.spend > 0 && peak > 0 ? Math.max(2, (entry.spend / peak) * 100) : 0}%`,
              }}
            />
          </span>
          <span className="truncate font-mono text-xs text-fg">{usd(entry.spend)}</span>
          <span className={label}>{entry.day.slice(5)}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * Tier mapping and spend caps, what each provider was last seen doing, the
 * last probe of each tier, and seven days of usage. A probe makes one minimal
 * live call; a save probes only the tiers whose model changed.
 */
export function ModelsPage() {
  const now = useNow(5000);
  const today = utcDay(now);
  const from = utcDay(now, 6);
  const tiers = usePolled("tiers", (api) => api.models.tiers(), 30_000);
  const usage = usePolled(
    `usage/${from}/${today}`,
    (api) => api.models.usage({ query: { from, to: today } }),
    30_000,
  );
  if (tiers.loading) {
    return (
      <>
        <PageHeader title="Models" />
        <LoadingPane />
      </>
    );
  }
  const unread = usage.data === undefined;
  const report = usage.data ?? { rows: [] };
  const lines = usageLines(report);
  const probesToday = probesTodayText(report, today);
  const lostCalls = lostCallsText(report);
  const spentToday: Record<Tier, number> = {
    "stavka/sergeant": 0,
    "stavka/commander": 0,
    "stavka/heavy": 0,
  };
  for (const row of report.rows) if (row.day === today) spentToday[row.tier] += row.spend_usd;
  const total = lines.reduce((sum, row) => sum + row.spend_usd, 0);
  const days = [6, 5, 4, 3, 2, 1, 0].map((back) => {
    const day = utcDay(now, back);
    return {
      day,
      spend: lines.reduce((sum, row) => (row.day === day ? sum + row.spend_usd : sum), 0),
    };
  });
  const refresh = () => {
    tiers.refresh();
    usage.refresh();
  };

  return (
    <>
      <PageHeader
        title="Models"
        aside={
          tiers.data === undefined ? undefined : (
            <span>Mapping saved {ago(tiers.data.updated_at_ms, now)}</span>
          )
        }
      />
      <div className="relative grid min-h-0 min-w-0 flex-1 grid-cols-1 content-start gap-2.5 overflow-auto overscroll-contain p-2.5 xl:grid-cols-[minmax(0,1fr)_minmax(0,40rem)] xl:overflow-hidden">
        <div className="relative flex min-w-0 flex-col gap-2.5 xl:min-h-0 xl:overflow-auto xl:overscroll-contain">
          {tiers.error === undefined ? null : (
            <FailureBanner title="The tier mapping could not be read" error={tiers.error} />
          )}
          {tiers.data === undefined ? null : (
            <Panel title="Tiers" className="shrink-0">
              <Providers mapping={tiers.data} now={now} />
              <TierEditor
                mapping={tiers.data}
                spentToday={unread ? undefined : spentToday}
                now={now}
                onChanged={refresh}
              />
              {probesToday === null ? null : (
                <p className="m-0 border-t border-line p-3 text-xs text-fg-muted">{probesToday}</p>
              )}
            </Panel>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2.5 xl:min-h-0">
          {usage.error === undefined ? null : (
            <FailureBanner title="Usage could not be read" error={usage.error} />
          )}
          <Panel
            title="Usage, last 7 days (UTC)"
            className="shrink-0 xl:shrink"
            aside={<span>Total {unread ? "—" : usd(total)}</span>}
          >
            {unread ? (
              <p className="m-0 p-3 text-sm text-fg-muted">
                {usage.error === undefined
                  ? "Reading the usage…"
                  : "Not known: usage was not read."}
              </p>
            ) : lines.length === 0 ? (
              <Empty
                title="No usage"
                description="Model calls appear here by day, tier and model."
              />
            ) : (
              <>
                <SpendByDay days={days} />
                {lostCalls === null ? null : (
                  <p className="m-0 border-b border-line p-3 text-xs text-fg-muted">{lostCalls}</p>
                )}
                <div className="min-h-0 min-w-0 overflow-auto overscroll-contain">
                  <Table>
                    <thead>
                      <tr>
                        <th>Day</th>
                        <th>Tier and model</th>
                        <th className="cell-end">Calls</th>
                        <th className="cell-end">Tokens in</th>
                        <th className="cell-end">Tokens out</th>
                        <th className="cell-end">Spend</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((row) => (
                        <tr key={`${row.day}/${row.tier}/${row.model}`}>
                          <th scope="row" className="font-mono whitespace-nowrap">
                            {row.day}
                          </th>
                          <th scope="row" className="font-mono">
                            <span className="text-fg">{row.tier}</span>
                            <span className="block text-xs wrap-anywhere text-fg-subtle">
                              {row.model}
                            </span>
                          </th>
                          <td className="cell-end font-mono">{count(row.calls)}</td>
                          <td className="cell-end font-mono">{count(row.input_tokens)}</td>
                          <td className="cell-end font-mono">{count(row.output_tokens)}</td>
                          <td className="cell-end font-mono">{usd(row.spend_usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              </>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
