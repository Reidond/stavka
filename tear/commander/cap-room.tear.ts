// Pass 1. Two generals under one spend cap (`PRODUCT.md` 4.4 and 4.5,
// `packages/inference-api/README.md`): both sides of a game are Stavka's and
// ask the same tier. While one general decides, the most its call can cost
// counts against the cap, so the other can be refused with the cap not
// reached. That room comes back when the call ends.
//
// - only-a-reached-cap-stops-a-general: the refused one is not given up for
//   minutes, as it is when the cap itself is reached.
// - asked-again: its next look, within a minute, is a call.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { TIERS } from "../support/stack.ts";
import { type Detail, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";
import { decision, grant, tierOf } from "./provider.ts";

const SIDES = ["BLUFOR", "OPFOR"] as const;
type Side = (typeof SIDES)[number];

type Act =
  /** The owner reads what the generals' tier has spent. */
  | { readonly op: "usage" }
  /** And leaves it less than two calls side by side can cost. */
  | { readonly op: "cap" }
  | { readonly op: "tick" | "grant"; readonly side: Side }
  /** Time passes, and both sides report again. */
  | { readonly op: "later" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  spent: number | null;
  capped: boolean;
  games: Record<Side, Game>;
  /** The newest call of each side that was refused before this step's time passed. */
  refused: Partial<Record<Side, number>>;
}

/** Far more than the calls of a trial cost, and less than the most one can. */
const ROOM_USD = 0.1;
/** Past the general's interval of 45 s, and less than the minute after which a game counts as gone. */
const STEP_SECONDS = 50;

const stack = stavkaHost({}, SIDES, true);

/** The general's last decision of a side: its number, and whether it failed. */
const lastOf = (detail: unknown): { readonly number: number; readonly failed: boolean } | null => {
  const own = ((detail as Detail | null)?.decisions ?? [])
    .filter(({ actor }) => actor === "general")
    .map(({ id, status }) => ({ number: sequence(id), failed: status === "failed" }));
  return own.sort((a, b) => b.number - a.number)[0] ?? null;
};

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-cap-room",
  maxSteps: 11,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    spent: null,
    capped: false,
    games: { BLUFOR: newGame(), OPFOR: newGame() },
    refused: {},
  }),
  choices(w): Choice<Act>[] {
    const { spent, capped, games } = w.state;
    if (spent === null) return [choice<Act>({ op: "usage" })];
    if (!capped) return [choice<Act>({ op: "cap" })];
    const silent = SIDES.find((side) => games[side].acked === null);
    if (silent !== undefined) return [choice<Act>({ op: "tick", side: silent })];
    return [
      ...SIDES.map((side) => choice<Act>({ op: "grant", side }, 2)),
      choice<Act>({ op: "later" }, 3),
      ...w.calls
        .filter((call) => tierOf(call) === "general")
        .map((call) => choice<Act>({ op: "answer", call: call.id }, 2)),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.refused = {};
    if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, decision([]));
      return;
    }
    if (action.op === "usage") {
      w.hosts.stavka.send({ as: "operator", method: "GET", path: "/models/usage" });
      return;
    }
    if (action.op === "cap") {
      state.capped = true;
      const general = {
        ...TIERS["stavka/commander"],
        daily_spend_cap_usd: (state.spent ?? 0) + ROOM_USD,
      };
      w.hosts.stavka.send({
        as: "operator",
        method: "PUT",
        path: "/models/tiers",
        body: { ...TIERS, "stavka/commander": general },
      });
      return;
    }
    const report = (side: Side): void => {
      w.hosts.stavka.send({ ...tick(state.games[side], {}), faction: side } as Call);
    };
    if (action.op === "tick") return report(action.side);
    if (action.op === "grant") {
      const { epoch } = state.games[action.side];
      w.hosts.stavka.send({ ...grant(epoch, 1000, 3_500_000), faction: action.side } as Call);
      return;
    }
    for (const side of SIDES) {
      const last = lastOf(w.snapshots.stavka.sides[side]?.detail);
      if (last?.failed === true) state.refused[side] = last.number;
    }
    w.hosts.stavka.send({ as: "clock", seconds: STEP_SECONDS });
    for (const side of SIDES) report(side);
    // The Commander looks a quarter second after the report, and nothing shows before.
    w.hosts.stavka.send({ as: "wait", ms: 500 });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const { status, body } = reply as { status: number; body: unknown };
    if (call.as !== "game" && call.as !== "operator") return;
    assert(status === 200, "accepted", `answered ${status}: ${JSON.stringify(body)}`);
    if (call.as === "operator" && call.path === "/models/usage") {
      const { rows } = body as { rows: ReadonlyArray<{ tier: string; spend_usd: number }> };
      state.spent = rows
        .filter((row) => row.tier === "stavka/commander")
        .reduce((sum, row) => sum + row.spend_usd, 0);
    }
    const side = call.faction as Side | undefined;
    if (side !== undefined) acknowledged(state.games[side], call, { status, body });
  },
  check(w) {
    for (const side of SIDES) {
      const detail = w.snapshots.stavka.sides[side]?.detail as Detail | null | undefined;
      const stopped = detail?.summary.mode === "degraded";
      if (stopped) {
        knownBug("only-a-reached-cap-stops-a-general", {
          issue: "https://github.com/Reidond/stavka/issues/296",
        });
      }
      assert(
        !stopped,
        "only-a-reached-cap-stops-a-general",
        `${side}'s general is given up for minutes: ${JSON.stringify(detail?.summary)}`,
      );
      const refused = w.state.refused[side];
      if (refused === undefined) continue;
      assert(
        (lastOf(detail)?.number ?? 0) > refused,
        "asked-again",
        `${side}'s general was refused, and ${STEP_SECONDS} s later it is not asked again`,
      );
    }
  },
});
