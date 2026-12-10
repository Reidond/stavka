import { Badge } from "@cloudflare/kumo/components/badge";
import { Button } from "@cloudflare/kumo/components/button";
import { Empty } from "@cloudflare/kumo/components/empty";
import { Input } from "@cloudflare/kumo/components/input";
import { Table } from "@cloudflare/kumo/components/table";
import {
  type ProbeResult,
  type Tier,
  TIER_OPERATION,
  type TierMapping,
  type TierSettings,
} from "@stavka/inference-api";
import { Effect } from "effect";
import { useState } from "react";

import { FailureBanner, LoadingPane, Pane, Panel } from "../components/page-state";
import { ago, count, duration, usd, utcDay } from "../format";
import { useAction, useNow, usePolled } from "../hooks";
import {
  type Draft,
  draftsFrom,
  notStartedText,
  parseCap,
  probeLabel,
  probeTone,
  providerStates,
  saveStep,
  saveStepText,
  saveSummary,
  settingsFrom,
  TIERS,
} from "../models-view";

const about: Record<Tier, string> = {
  "stavka/sergeant": "Classifies each group's situation every few seconds.",
  "stavka/commander": "The general: writes the faction's orders.",
  "stavka/heavy": "Writes the debrief after the mission.",
};

function Probe(props: { readonly probe: ProbeResult | null; readonly now: number }) {
  if (props.probe === null) return <span className="text-xs text-kumo-subtle">Never probed</span>;
  const { probe } = props;
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs text-kumo-subtle">
      <Badge variant={probeTone[probe.status]}>{probeLabel(probe)}</Badge>
      <span>
        {probe.model}, {duration(probe.latency_ms)}, {ago(probe.probed_at_ms, props.now)}
      </span>
      {probe.status === "ok" || probe.message === "" ? null : <span>{probe.message}</span>}
    </span>
  );
}

function TierEditor(props: {
  readonly mapping: TierMapping;
  readonly spentToday: Record<Tier, number>;
  readonly now: number;
  /** After a save or a probe: both change what the service reports. */
  readonly onChanged: () => void;
}) {
  const [drafts, setDrafts] = useState(() => draftsFrom(props.mapping));
  const [probes, setProbes] = useState<Partial<Record<Tier, ProbeResult>>>({});
  const [probing, setProbing] = useState<Tier | null>(null);
  const save = useAction(
    (api, payload: TierSettings) => api.models.putTiers({ payload }),
    props.onChanged,
  );
  const probe = useAction(
    (api, tier: Tier) =>
      api.models
        .probe({ payload: { operation: TIER_OPERATION[tier], model: drafts[tier].model.trim() } })
        .pipe(Effect.map((result) => ({ tier, result }))),
    ({ tier, result }) => {
      setProbes((current) => ({ ...current, [tier]: result }));
      props.onChanged();
    },
  );
  const settings = settingsFrom(drafts);
  const edit = (tier: Tier, change: Partial<Draft>) =>
    setDrafts({ ...drafts, [tier]: { ...drafts[tier], ...change } });
  const runProbe = async (tier: Tier) => {
    setProbing(tier);
    await probe.run(tier);
    setProbing(null);
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      {save.error === undefined ? null : (
        <FailureBanner
          title={
            save.error.code === "PROBE_REJECTED"
              ? "Nothing was saved: a changed model failed its probe"
              : "The mapping was not saved"
          }
          error={save.error}
        />
      )}
      {probe.error === undefined ? null : (
        <FailureBanner title="The probe was not run" error={probe.error} />
      )}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {TIERS.map((tier) => {
          const state = props.mapping.tiers[tier];
          const cap = state?.daily_spend_cap_usd ?? 0;
          const spent = props.spentToday[tier];
          const share = cap > 0 ? Math.min(1, spent / cap) : 0;
          const step = saveStepText[saveStep(props.mapping, tier, drafts[tier])];
          return (
            <li
              key={tier}
              className="flex flex-col gap-3 rounded-md border border-kumo-hairline p-3"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium">
                  {tier}{" "}
                  <span className="font-normal text-kumo-subtle">· {TIER_OPERATION[tier]}</span>
                </span>
                <span className="text-xs text-kumo-subtle">{about[tier]}</span>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-64 flex-1">
                  <Input
                    label="Exact model"
                    placeholder="Unmapped"
                    value={drafts[tier].model}
                    onChange={(event) => edit(tier, { model: event.target.value })}
                  />
                </div>
                <div className="w-40">
                  <Input
                    label="Daily cap, USD"
                    inputMode="decimal"
                    value={drafts[tier].cap}
                    onChange={(event) => edit(tier, { cap: event.target.value })}
                    {...(parseCap(drafts[tier].cap) === undefined
                      ? { error: "A number, 0 or more" }
                      : {})}
                  />
                </div>
                <Button
                  disabled={drafts[tier].model.trim() === "" || probe.pending}
                  loading={probing === tier}
                  onClick={() => void runProbe(tier)}
                >
                  Probe
                </Button>
              </div>
              <Probe probe={probes[tier] ?? state?.last_probe ?? null} now={props.now} />
              {step === null ? null : <span className="text-xs text-kumo-subtle">{step}</span>}
              <div className="flex items-center gap-3 text-xs text-kumo-subtle">
                <div
                  className="h-1.5 w-48 overflow-hidden rounded-full bg-kumo-recessed"
                  role="meter"
                  aria-label={`${tier} spend today`}
                  aria-valuemin={0}
                  aria-valuemax={cap}
                  aria-valuenow={spent}
                >
                  <div
                    className={share >= 1 ? "h-full bg-kumo-danger" : "h-full bg-kumo-brand"}
                    style={{ width: `${share * 100}%` }}
                  />
                </div>
                <span>
                  {usd(spent)} of {usd(cap)} today (UTC)
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-4">
        <span className="text-xs text-kumo-subtle">{saveSummary(props.mapping, drafts)}</span>
        <Button
          variant="primary"
          disabled={settings === undefined}
          loading={save.pending}
          onClick={() => (settings === undefined ? undefined : void save.run(settings))}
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
    <ul className="m-0 flex list-none flex-col gap-2 border-b border-kumo-hairline p-4">
      {states.map((state) => (
        <li
          key={state.provider}
          className="flex flex-wrap items-center gap-2 text-xs text-kumo-subtle"
        >
          <Badge variant={state.tone}>{state.label}</Badge>
          {state.detail === null ? null : <span>{state.detail}</span>}
          {state.message === null ? null : <span>{state.message}</span>}
        </li>
      ))}
      {notStarted === null ? null : (
        <li className="flex flex-wrap items-center gap-2 text-xs text-kumo-subtle">
          <Badge variant="orange">Timer</Badge>
          <span>{notStarted}</span>
        </li>
      )}
    </ul>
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
  if (tiers.loading) return <LoadingPane />;
  const rows = usage.data?.rows ?? [];
  const spentToday: Record<Tier, number> = {
    "stavka/sergeant": 0,
    "stavka/commander": 0,
    "stavka/heavy": 0,
  };
  for (const row of rows) if (row.day === today) spentToday[row.tier] += row.spend_usd;
  const sorted = [...rows].sort((left, right) =>
    left.day === right.day ? left.tier.localeCompare(right.tier) : left.day < right.day ? 1 : -1,
  );
  const total = rows.reduce((sum, row) => sum + row.spend_usd, 0);
  const refresh = () => {
    tiers.refresh();
    usage.refresh();
  };

  return (
    <Pane className="flex flex-col gap-4">
      {tiers.error === undefined ? null : (
        <FailureBanner title="The tier mapping could not be read" error={tiers.error} />
      )}
      {tiers.data === undefined ? null : (
        <Panel
          title="Tiers"
          className="shrink-0"
          aside={<span>Mapping saved {ago(tiers.data.updated_at_ms, now)}</span>}
        >
          <Providers mapping={tiers.data} now={now} />
          <TierEditor
            key={String(tiers.data.updated_at_ms)}
            mapping={tiers.data}
            spentToday={spentToday}
            now={now}
            onChanged={refresh}
          />
        </Panel>
      )}
      {usage.error === undefined ? null : (
        <FailureBanner title="Usage could not be read" error={usage.error} />
      )}
      <Panel
        title="Usage, last 7 days (UTC)"
        className="shrink-0"
        aside={<span>Total {usd(total)}</span>}
      >
        {sorted.length === 0 ? (
          <Empty title="No usage" description="Model calls appear here by day, tier and model." />
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Day</Table.Head>
                  <Table.Head>Tier</Table.Head>
                  <Table.Head>Model</Table.Head>
                  <Table.Head>Calls</Table.Head>
                  <Table.Head>Input tokens</Table.Head>
                  <Table.Head>Output tokens</Table.Head>
                  <Table.Head>Spend</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {sorted.map((row) => (
                  <Table.Row key={`${row.day}/${row.tier}/${row.model}`}>
                    <Table.Cell>{row.day}</Table.Cell>
                    <Table.Cell>{row.tier}</Table.Cell>
                    <Table.Cell>{row.model}</Table.Cell>
                    <Table.Cell>{count(row.calls)}</Table.Cell>
                    <Table.Cell>{count(row.input_tokens)}</Table.Cell>
                    <Table.Cell>{count(row.output_tokens)}</Table.Cell>
                    <Table.Cell>{usd(row.spend_usd)}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        )}
      </Panel>
    </Pane>
  );
}
