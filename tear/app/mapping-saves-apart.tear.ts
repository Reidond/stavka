// Pass 1. The tier mapping when the owner saves it from two places
// (`PRODUCT.md` section 5.3; `apps/cli/README.md`: `models save` "changes only
// what the flags name"). The Models page and `stavka models save` both send
// the whole mapping as they last read it, so a save can carry tiers its owner
// never touched. A daily cap of 0 is how the owner stops a tier
// (`apps/stavka/README.md`, "Actions on a mission": Stop all AI), so a cap
// that comes back by itself is a model that calls again.
//
// The tab is the built client over the built Workers
// (`../support/owner-pages.ts`); the other place is the built `stavka`.
//
// - untouched-tiers-stay: a save from the page that was not refused leaves
//   every tier the owner did not type into as it was saved just before it.
// - a-refused-save-says-so: a save that was refused saved nothing, and its
//   message and code are on the page.
// - behind-is-refused: a save from a page that has not read the mapping since
//   it was saved elsewhere is refused as `MAPPING_CHANGED`, and no other is.
import { type Choice, choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import {
  type Answered,
  type Call,
  type Mapping,
  ownerPages,
  type Snap,
  type Tier,
} from "../support/owner-pages.ts";

/** The tiers in the order of the page's fields, with the name `stavka models save` has for each. */
const TIERS: ReadonlyArray<Tier> = ["stavka/sergeant", "stavka/commander", "stavka/heavy"];
const SHORT: Readonly<Record<Tier, string>> = {
  "stavka/sergeant": "sergeant",
  "stavka/commander": "commander",
  "stavka/heavy": "heavy",
};
const CAPS = ["0", "12.5", "40"] as const;

type Act =
  /** The owner opens the Models page in the tab: it reads the mapping. */
  | { readonly op: "open" }
  /** The owner types a cap into the page as it stands and saves. */
  | { readonly op: "save"; readonly tier: Tier; readonly cap: (typeof CAPS)[number] }
  /** The owner saves a cap from somewhere else, with `stavka models save`. */
  | { readonly op: "elsewhere"; readonly tier: Tier; readonly cap: (typeof CAPS)[number] };

interface State {
  /** Whether the tab is on the Models page. */
  opened: boolean;
  /** Whether a save was made elsewhere since the tab opened the page or saved. */
  behind: boolean;
  /** The page's last save: its tier, the writes and the mapping before it, and whether the page was behind. */
  saved: {
    readonly tier: Tier;
    readonly sent: number;
    readonly tiers: Mapping;
    readonly behind: boolean;
  } | null;
}

const caps = (tiers: Mapping) =>
  Object.fromEntries(TIERS.map((tier) => [tier, tiers[tier]?.daily_spend_cap_usd ?? null]));

const page = ownerPages();

export default test<Act, State, { page: typeof page }>({
  id: "app-mapping-saves-apart",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ opened: false, behind: false, saved: null }),
  choices: (): Choice<Act>[] => [
    choice<Act>({ op: "open" }),
    generated<Act>(
      "save",
      g.object({ op: "save" as const, tier: g.element(TIERS), cap: g.element(CAPS) }) as never,
      3,
    ),
    generated<Act>(
      "elsewhere",
      g.object({ op: "elsewhere" as const, tier: g.element(TIERS), cap: g.element(CAPS) }) as never,
      3,
    ),
  ],
  act(w, action) {
    const send = (call: Call) => w.hosts.page.send(call);
    w.state.saved = null;
    switch (action.op) {
      case "open":
        send({ as: "open", page: "models" });
        w.state.opened = true;
        w.state.behind = false;
        return;
      case "elsewhere":
        send({ as: "stavka", args: ["models", "save", `--${SHORT[action.tier]}-cap`, action.cap] });
        w.state.behind = true;
        return;
      case "save": {
        const { sent, tiers } = w.snapshots.page as Snap;
        if (!w.state.opened) {
          send({ as: "open", page: "models" });
          w.state.opened = true;
          w.state.behind = false;
        }
        w.state.saved = { tier: action.tier, sent: sent.length, tiers, behind: w.state.behind };
        // A save is answered with the mapping as it then is, which the page shows.
        w.state.behind = false;
        send({
          as: "fill",
          name: "Daily cap, USD",
          nth: TIERS.indexOf(action.tier),
          value: action.cap,
        });
        send({ as: "press", name: "Save mapping" });
      }
    }
  },
  reply(_w, sent, raw) {
    if (sent.action.as !== "stavka") return;
    const { status, said } = raw as Answered;
    expect({ status, said: status === 0 ? "" : said }, "saved-elsewhere").toEqual({
      status: 0,
      said: "",
    });
  },
  check(w) {
    const { saved } = w.state;
    if (saved === null) return;
    const { look, sent, tiers } = w.snapshots.page;
    const made = sent.slice(saved.sent);
    expect(
      made.map(({ method, path }) => `${method} ${path}`),
      "one-save-sent",
    ).toEqual(["PUT /api/operator/models/tiers"]);
    const refusal = made[0]?.refusal ?? null;
    // The page reads the mapping every 30 s, so one that was behind may have caught up.
    if (!saved.behind || refusal !== null) {
      expect(refusal?.code ?? null, "behind-is-refused").toEqual(
        saved.behind ? "MAPPING_CHANGED" : null,
      );
    }
    const before = caps(saved.tiers);
    const after = caps(tiers);
    if (refusal !== null) {
      expect(
        { after, shown: look.text.includes(`${refusal.message} (${refusal.code})`) },
        "a-refused-save-says-so",
      ).toEqual({ after: before, shown: true });
      return;
    }
    const untouched = (mapping: Record<string, number | null>) =>
      Object.fromEntries(
        TIERS.filter((tier) => tier !== saved.tier).map((tier) => [tier, mapping[tier]]),
      );
    expect(untouched(after), "untouched-tiers-stay").toEqual(untouched(before));
  },
});
