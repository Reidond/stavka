// Pass 1. How the game ended (`packages/protocol/README.md`, "How the game
// ended"): both sides of one game report the game's own outcome on their
// ticks after the end and on the `mission_ended` disconnect. The first
// outcome the Commander applies ends that side's mission at once, whether or
// not the disconnect ever comes, and is the one the owner sees from then on;
// an outcome on a delta the Commander could not apply is not taken, one that
// does not fit the side that sent it is refused, and nothing of it reaches
// the other side.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  deltaTick,
  type Detail,
  disconnect,
  fullTick,
  tickReply,
} from "../support/wire.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";

const SIDES = ["BLUFOR", "OPFOR"] as const;
type Side = (typeof SIDES)[number];

interface Outcome {
  readonly winner_factions: ReadonlyArray<string>;
  readonly end_reason: string;
  readonly own_result: "won" | "lost" | "none";
}

/** BLUFOR wins this game; a second, different report names no winner. */
const ending = (side: Side, which: "first" | "other" | "wrong"): Outcome =>
  which === "other"
    ? { winner_factions: [], end_reason: "TIME_OUT", own_result: "none" }
    : {
        winner_factions: ["BLUFOR"],
        end_reason: "FACTION_VICTORY_SCORE",
        // `wrong` claims the opposite of what the winners say for this side.
        own_result: (side === "BLUFOR") === (which === "first") ? "won" : "lost",
      };

type Act =
  | { readonly op: "tick"; readonly side: Side; readonly outcome: "none" | "first" | "other" }
  | { readonly op: "stale-end"; readonly side: Side }
  | { readonly op: "wrong-end"; readonly side: Side }
  | { readonly op: "disconnect"; readonly side: Side; readonly outcome: boolean }
  | { readonly op: "grant"; readonly side: Side };

interface SideState {
  connected: boolean;
  next: number;
  acked: number | null;
  needFull: boolean;
  /** The game stopped this side's bridge: no more ticks. */
  gone: boolean;
  /** The first outcome the Commander applied, as sent. */
  kept: Outcome | null;
  /** The mission ended for the Commander (an applied outcome or a `mission_ended` disconnect). */
  ended: boolean;
}

interface State {
  sides: Record<Side, SideState>;
}

const EPOCH = 1;

const HQ = {
  revision: 0,
  seat: "vacant",
  options: [{ option_id: "seize:1", kind: "seize", target_id: "base-Farm", label: "Farm" }],
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS, SIDES);

const fresh = (): SideState => ({
  connected: false,
  next: 0,
  acked: null,
  needFull: true,
  gone: false,
  kept: null,
  ended: false,
});

const withOutcome = <B extends { readonly snapshot?: unknown; readonly changes?: unknown }>(
  body: B,
  key: "snapshot" | "changes",
  outcome: Outcome | null,
) => {
  const part = body[key] as { mission: Record<string, unknown> };
  return {
    ...body,
    [key]: {
      ...part,
      hq: HQ,
      mission: outcome === null ? part.mission : { ...part.mission, outcome },
    },
  };
};

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-outcome",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ sides: { BLUFOR: fresh(), OPFOR: fresh() } }),
  choices: (): Choice<Act>[] =>
    SIDES.flatMap((side) => [
      choice<Act>({ op: "tick", side, outcome: "none" }, 3),
      choice<Act>({ op: "tick", side, outcome: "first" }, 2),
      choice<Act>({ op: "tick", side, outcome: "other" }, 1),
      choice<Act>({ op: "stale-end", side }, 1),
      choice<Act>({ op: "wrong-end", side }, 1),
      choice<Act>({ op: "disconnect", side, outcome: true }, 1),
      choice<Act>({ op: "disconnect", side, outcome: false }, 1),
      choice<Act>({ op: "grant", side }, 1),
    ]),
  act(w, action) {
    const own = w.state.sides[action.side];
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    const faction = action.side;
    if (!own.connected) {
      own.connected = true;
      send({
        as: "game",
        call: "connect",
        faction,
        body: { ...connect(EPOCH), faction, hq_mode: true },
      });
      return;
    }
    if (action.op === "grant") {
      send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        faction,
        // An ended mission alone is granted nothing (`grant-evening`).
        body: {
          mission_epoch: EPOCH,
          request_budget: 2,
          expires_in_ms: 600_000,
          later_missions: true,
        },
      });
      return;
    }
    if (own.gone) return;
    if (action.op === "disconnect") {
      send({
        as: "game",
        call: "disconnect",
        faction,
        body: {
          ...disconnect(EPOCH, "mission_ended"),
          faction,
          ...(action.outcome ? { outcome: ending(faction, "first") } : {}),
        },
      });
      return;
    }
    const outcome =
      action.op === "stale-end"
        ? ending(faction, "first")
        : action.op === "wrong-end"
          ? ending(faction, "wrong")
          : action.outcome === "none"
            ? null
            : ending(faction, action.outcome);
    if (action.op === "stale-end") {
      // A delta that skips a tick the Commander never saw: it cannot be applied.
      const tickId = own.next + 1;
      own.next = tickId + 1;
      const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: tickId - 1 });
      send({
        as: "game",
        call: "tick",
        faction,
        body: { ...withOutcome(delta, "changes", outcome), faction },
      });
      return;
    }
    const tickId = own.next;
    own.next += 1;
    const body =
      own.needFull || own.acked === null
        ? { ...withOutcome(fullTick({ epoch: EPOCH, tickId, groups: [] }), "snapshot", outcome) }
        : {
            ...withOutcome(
              deltaTick({ epoch: EPOCH, tickId, sinceTick: own.acked }),
              "changes",
              outcome,
            ),
          };
    send({ as: "game", call: "tick", faction, body: { ...body, faction } });
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    if (call.as === "wait" || call.faction === undefined) return;
    const side = call.faction as Side;
    const own = state.sides[side];
    if (call.as === "game" && call.call === "tick") {
      const mission = (
        (call.body["snapshot"] ?? call.body["changes"]) as {
          mission: { outcome?: Outcome };
        }
      ).mission;
      const wrong =
        mission.outcome !== undefined &&
        mission.outcome.own_result !== ending(side, "first").own_result &&
        mission.outcome.winner_factions.length > 0;
      if (wrong) {
        assert(
          got.status === 400,
          "outcome-that-does-not-fit-the-side-is-refused",
          `${side}'s tick with ${JSON.stringify(mission.outcome)} was answered ${got.status}`,
        );
        return;
      }
      assert(got.status === 200, "tick-accepted", `${side}'s tick was answered ${got.status}`);
      const tick = tickReply(got);
      if (tick === null) return;
      own.needFull = tick.request_full_snapshot;
      if (!tick.request_full_snapshot) {
        own.acked = call.body["tick_id"] as number;
        if (mission.outcome !== undefined && own.kept === null) {
          own.kept = mission.outcome;
          own.ended = true;
        }
      }
      if (own.ended) {
        assert(
          tick.commands.length === 0 && tick.commander_status.mode !== "llm",
          "ended-by-the-game-at-once",
          `${side}'s reply after the game's end was ${tick.commander_status.mode} with ${JSON.stringify(tick.commands)}`,
        );
      }
    } else if (call.as === "game" && call.call === "disconnect") {
      assert(got.status === 200, "end-accepted", `${side}'s disconnect was answered ${got.status}`);
      own.gone = true;
      own.ended = true;
      const outcome = call.body["outcome"] as Outcome | undefined;
      if (outcome !== undefined && own.kept === null) own.kept = outcome;
    } else if (call.as === "operator") {
      assert(got.status === 200, "grant-accepted", `${side}'s grant was answered ${got.status}`);
    }
    for (const named of SIDES) {
      const view = w.snapshots.stavka.sides[named];
      const detail = view?.detail as Detail | null | undefined;
      if (detail == null) continue;
      const mine = state.sides[named];
      const shown = detail.summary.outcome;
      const same =
        mine.kept === null
          ? shown === undefined
          : shown !== undefined &&
            shown.own_result === mine.kept.own_result &&
            shown.end_reason === mine.kept.end_reason &&
            shown.winner_factions.join() === mine.kept.winner_factions.join();
      assert(
        same,
        "first-applied-outcome-is-shown",
        `${named} shows ${JSON.stringify(shown ?? null)}; the first applied was ${JSON.stringify(mine.kept)}`,
      );
      assert(
        detail.summary.mission_ended === mine.ended,
        "only-the-game-or-owner-ends-a-side",
        `${named} shows mission_ended ${String(detail.summary.mission_ended)}; expected ${String(mine.ended)}`,
      );
      if (mine.ended) {
        assert(
          detail.summary.mode !== "llm",
          "ended-side-is-not-llm",
          `${named} reads llm after its mission ended`,
        );
        const debrief = view?.debrief as { status?: string; cause?: string } | null | undefined;
        assert(
          debrief != null && debrief.status !== "unavailable" && debrief.cause === "mission_ended",
          "game-end-writes-the-final-debrief",
          `${named}'s debrief after the end is ${JSON.stringify(debrief ?? null)}`,
        );
      }
    }
  },
});
