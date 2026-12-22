// Pass 1. What the web client's Models and Host pages say about money and
// installs (`PRODUCT.md` section 6, `apps/stavka/README.md`), from what the
// operator API reports.
//
// - spend-of-the-day: a tier's spend against its cap is the sum of today's
//   rows of that tier (UTC), and the header's the sum of today's rows,
//   whatever the days before cost; the usage panel's total is the whole week.
// - install-as-recorded: once the host has recorded how an install ended, the
//   page that started it says so and no longer says it is running.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { BUILD, type Told } from "../support/operator-origin.ts";
import { ONE_BUILD, ownerPages, type Visited } from "../support/owner-page.ts";

const O = "/api/operator";
const H = `${O}/host`;

/** Rows of usage: how many days back, which tier, how many cents. */
interface Row {
  readonly back: number;
  readonly tier: "sergeant" | "commander";
  readonly cents: number;
}

type End = "connected" | "bridge stopped" | "no bridge" | "failed";
/** How the page says each end (the stand-in's message is "a reason"). */
const ENDS: Readonly<Record<End, { readonly status: string; readonly says: string }>> = {
  connected: { status: "connected", says: `Build ${BUILD} is installed and the bridge connected` },
  "bridge stopped": {
    status: "installed",
    says: `Build ${BUILD} is installed, but the bridge stopped`,
  },
  "no bridge": {
    status: "installed",
    says: `Build ${BUILD} is installed, but the bridge has not connected`,
  },
  failed: { status: "failed", says: `Build ${BUILD} was not installed` },
};

type Act =
  | { readonly op: "spend"; readonly rows: ReadonlyArray<Row> }
  | { readonly op: "install"; readonly end: End };

const day = (back: number): string =>
  new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const usd = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
const total = (rows: ReadonlyArray<Row>): number => rows.reduce((sum, row) => sum + row.cents, 0);

const usage = (rows: ReadonlyArray<Row>): Told => ({
  route: `GET ${O}/models/usage`,
  answers: [
    {
      but: {
        rows: rows.map(({ back, tier, cents }, at) => ({
          day: day(back),
          tier: `stavka/${tier}`,
          model: `model-${at}`,
          calls: 1,
          input_tokens: 10,
          output_tokens: 5,
          spend_usd: cents / 100,
        })),
      },
    },
  ],
});

/** The host has a build to install; once asked to, it reports the install running, then its end. */
const installing = (end: End, at: number): ReadonlyArray<Told> => {
  const message = end === "failed" || end === "bridge stopped" ? "a reason" : null;
  const record = { started_at_ms: at, message };
  return [
    ONE_BUILD,
    {
      route: `POST ${H}/server/addon/start`,
      answers: [
        {
          but: {
            ...record,
            status: "running",
            finished_at_ms: null,
            waited_ms: null,
            message: null,
          },
        },
      ],
    },
    {
      route: `GET ${H}/server/addon`,
      answers: [
        { but: { install: null } },
        { but: { install: { ...record, status: ENDS[end].status } } },
      ],
    },
  ];
};

const page = ownerPages();

export default test<Act, { last: Act | null }, { page: typeof page }>({
  id: "app-page-facts",
  maxSteps: 6,
  hosts: { page },
  state: () => ({ last: null }),
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "spend",
      g.object({
        op: "spend" as const,
        rows: g.array(
          g.object({
            back: g.element([0, 0, 1, 6]),
            tier: g.element(["sergeant", "commander"] as const),
            cents: g.int(1, 1_500),
          }),
          { minLen: 1, maxLen: 4 },
        ),
      }) as never,
    ),
    generated<Act>(
      "install",
      g.object({ op: "install" as const, end: g.element(Object.keys(ENDS) as End[]) }) as never,
    ),
  ],
  act(w, action) {
    w.state.last = action;
    if (action.op === "spend") {
      w.hosts.page.send({
        page: "models",
        told: [usage(action.rows)],
        open: [],
        fill: [],
        press: [],
        until: {
          texts: [
            `Total ${usd(total(action.rows))}`,
            `Spend today${usd(total(action.rows.filter((row) => row.back === 0)))}`,
          ],
          control: "Save mapping",
        },
      });
    } else {
      w.hosts.page.send({
        page: "host",
        told: installing(action.end, Date.now()),
        open: ["Install"],
        fill: [],
        press: ["Install and restart"],
        until: { texts: [ENDS[action.end].says], control: "Install" },
      });
    }
  },
  reply(w, _sent, raw) {
    const { text } = raw as Visited;
    const action = w.state.last;
    if (action === null) return;
    if (action.op === "spend") {
      const today = action.rows.filter((row) => row.back === 0);
      const of = (tier: Row["tier"]) => usd(total(today.filter((row) => row.tier === tier)));
      expect(
        {
          header: /Spend today(\$[\d.]+)/.exec(text)?.[1],
          week: /Total (\$[\d.]+)/.exec(text)?.[1],
          tiers: [...text.matchAll(/(\$[\d.]+) of \$[\d.]+ today/g)].map((match) => match[1]),
        },
        "spend-of-the-day",
      ).toEqual({
        header: usd(total(today)),
        week: usd(total(action.rows)),
        tiers: [of("sergeant"), of("commander"), "$0.00"],
      });
      return;
    }
    expect(
      { says: text.includes(ENDS[action.end].says), running: text.includes("Installing build") },
      "install-as-recorded",
    ).toEqual({ says: true, running: false });
  },
  check() {},
});
