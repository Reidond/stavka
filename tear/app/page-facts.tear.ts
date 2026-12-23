// Pass 1. What the operator's Models and Host pages say about money and
// installs (`PRODUCT.md` section 6, `apps/stavka/README.md`), against what the
// operator API has when the page is opened. The tab is the built client over
// the built Workers and the built host agent (`../support/owner-pages.ts`):
// the money is spent by model calls whose tokens the provider reports, and
// the installs are the page's own. Days pass on the tab's clock alone, which
// is how a page is opened the day after the spending.
//
// - spend-of-the-day: a tier's spend against its cap is the sum of the day's
//   rows of that tier (UTC), and the header's the sum of the day's rows,
//   whatever the days before cost; the usage panel's total is the seven days,
//   probes included.
// - probes-of-the-day: the page says how many probes the day had and what they
//   cost of the 1 dollar they may cost together, and says that there was no
//   usage only when there were no probes either, also right after a probe that
//   failed and after a save that was refused for one. Every trial begins with a
//   probe, so the first one sees a day on which nothing else was called.
// - lost-calls-are-told: the page says how many calls were open when the service
//   restarted and what is counted for them, and nothing while there were none.
// - install-as-recorded: once the host has recorded how an install ended, the
//   page that started it says so and no longer says it is running.
// - a-crash-is-no-bridge-stop: a server that crashed on the build is not told
//   as a bridge that stopped.
import { type Choice, choice, expect, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import type { Game } from "../host-agent/support/fake-podman.ts";
import { type Call, ownerPages, type Snap, type Tier } from "../support/owner-pages.ts";

const OPUS = "anthropic/claude-opus-5.6";
const TIERS: ReadonlyArray<Tier> = ["stavka/sergeant", "stavka/commander", "stavka/heavy"];

type Act =
  | { readonly op: "spend"; readonly tier: Tier; readonly tokens: number }
  | { readonly op: "probe"; readonly tokens: number; readonly restart: boolean }
  /** The owner saves another model for the general, which the provider refuses. */
  | { readonly op: "refused-save" }
  /** The page is opened this many days after a call of the Commander's. */
  | { readonly op: "days"; readonly days: number }
  /** An install that waits for no bridge that is not there at once. */
  | { readonly op: "install"; readonly game: Game };

/** Whether the game server crashed on the installed build, which the host says in its message. */
const crashed = ({ message }: NonNullable<Snap["install"]>): boolean =>
  message?.includes("did not stay up") === true;

/** How the page says that an install ended (`packages/host-api/README.md`, `installAddon`). */
const ending = ({ build, status, message }: NonNullable<Snap["install"]>): string =>
  status === "connected"
    ? `Build ${build} is installed and the bridge connected`
    : message === null
      ? `Build ${build} is installed, but the bridge has not connected`
      : `Build ${build} is installed, but the bridge stopped`;

/** Dollars as the page writes them, in its smallest unit: a hundredth of a cent. */
const units = (dollars: string | undefined): number | undefined =>
  dollars === undefined ? undefined : Math.round(Number(dollars.replaceAll(",", "")) * 10_000);
const USD = String.raw`\$([\d,.]*\d)`;

const page = ownerPages({ speed: 3, noon: true });

const PROBE = generated<Act>(
  "probe",
  g.object({
    op: "probe" as const,
    tokens: g.element([100_000, 300_000]),
    restart: g.bool(),
  }) as never,
);

const OTHERS: ReadonlyArray<Choice<Act>> = [
  generated<Act>(
    "spend",
    g.object({
      op: "spend" as const,
      tier: g.element(TIERS),
      tokens: g.element([100_000, 300_000, 700_000]),
    }) as never,
    3,
  ),
  choice<Act>({ op: "refused-save" }),
  choice<Act>({ op: "days", days: 1 }),
  choice<Act>({ op: "days", days: 6 }),
  generated<Act>(
    "install",
    g.object({
      op: "install" as const,
      game: g.element(["connects", "refused", "no-addon", "crashes"] as const),
    }) as never,
    2,
  ),
];

export default test<Act, { last: Act | null }, { page: typeof page }>({
  id: "app-page-facts",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ last: null }),
  choices: (w): Choice<Act>[] => [PROBE, ...(w.state.last === null ? [] : OTHERS)],
  act(w, action) {
    w.state.last = action;
    const calls: ReadonlyArray<Call> =
      action.op === "install"
        ? [
            { as: "open", page: "host" },
            { as: "game", game: action.game },
            { as: "fill", name: "Wait for the bridge, seconds", nth: 0, value: "0" },
            { as: "press", name: "Install" },
            { as: "press", name: "Install and restart" },
            { as: "install-ends" },
          ]
        : action.op === "probe"
          ? [
              { as: "open", page: "models" },
              { as: "probe", tokens: action.tokens, restart: action.restart },
            ]
          : action.op === "refused-save"
            ? [
                { as: "open", page: "models" },
                { as: "refuse", model: OPUS },
                { as: "fill", name: "Exact model", nth: 1, value: OPUS },
                { as: "press", name: "Save mapping" },
                { as: "refuse", model: null },
              ]
            : [
                ...(action.op === "spend"
                  ? [{ as: "spend", tier: action.tier, tokens: action.tokens } as const]
                  : [
                      { as: "spend", tier: "stavka/commander", tokens: 100_000 } as const,
                      { as: "days", days: action.days } as const,
                    ]),
                { as: "open", page: "models" },
              ];
    for (const call of calls) w.hosts.page.send(call);
  },
  check(w) {
    const { look, today, usage, probes, lost, tiers, install } = w.snapshots.page;
    if (look.path === "/models") {
      const spent = (rows: ReadonlyArray<{ readonly spend_usd: number }>) =>
        Math.round(rows.reduce((sum, row) => sum + row.spend_usd, 0) * 10_000);
      const ofToday = usage.filter(({ day }) => day === today);
      const shown = (pattern: string) =>
        [...look.text.matchAll(new RegExp(pattern, "g"))].map((match) => units(match[1]));
      const probed = probes.filter(({ day }) => day === today);
      const told = /Probes today \(UTC\): ([\d,]+) calls?, \$([\d,.]*\d) of the \$1\.00/.exec(
        look.text,
      );
      const calls = Number(told?.[1]?.replaceAll(",", ""));
      const made = probed.reduce((sum, row) => sum + row.calls, 0);
      const { last } = w.state;
      const failed = last?.op === "refused-save" || (last?.op === "probe" && last.restart);
      if (failed && calls < made) {
        knownBug("probes-of-the-day", { issue: "https://github.com/Reidond/stavka/issues/236" });
      }
      expect(
        {
          header: shown(`Spend today${USD}`),
          tiers: shown(`${USD} of \\$[\\d,.]+ today`),
          week: shown(`Total ${USD}`),
        },
        "spend-of-the-day",
      ).toEqual({
        header: [spent(ofToday)],
        tiers: TIERS.filter((tier) => tiers[tier] !== null).map((tier) =>
          spent(ofToday.filter((row) => row.tier === tier)),
        ),
        week: [spent([...usage, ...probes])],
      });
      expect(
        {
          calls,
          spent: units(told?.[2]),
          noUsage: look.text.includes("No usage"),
        },
        "probes-of-the-day",
      ).toEqual({
        calls: made,
        spent: spent(probed),
        noUsage: usage.length + probes.length === 0,
      });
      const said = `${lost.calls} ${lost.calls === 1 ? "call was" : "calls were"} open when`;
      const counted = /open when the service restarted\..*?: \$([\d,.]*\d)/.exec(look.text);
      expect(
        { said: look.text.includes(said), spent: units(counted?.[1]) },
        "lost-calls-are-told",
      ).toEqual(
        lost.calls === 0 ? { said: false, spent: undefined } : { said: true, spent: spent([lost]) },
      );
    }
    if (look.path !== "/host" || install === null) return;
    const running = look.text.includes("Installing");
    if (crashed(install)) {
      expect(
        { told: look.text.includes(install.message ?? ""), running },
        "install-as-recorded",
      ).toEqual({ told: true, running: false });
      if (look.text.includes("but the bridge stopped")) {
        knownBug("a-crash-is-no-bridge-stop", {
          issue: "https://github.com/Reidond/stavka/issues/168",
        });
      }
      return;
    }
    expect({ told: look.text.includes(ending(install)), running }, "install-as-recorded").toEqual({
      told: true,
      running: false,
    });
  },
});
