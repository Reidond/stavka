// Pass 1. What the native seat's model is told of its own bases
// (`packages/protocol/README.md`, "The native commander seat"): the bases the
// faction holds with an enemy near (`contested`) or an enemy capture running
// (`capture_progress` below 1), and how many of its players are in the game.
// Another owner's base reads the same while the faction's own soldiers stand
// at it or capture it, and must never be listed: only what the ticks said
// before tells the two apart.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, fullTick, OBJECTIVES, tickReply } from "../support/wire.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";

/** Nobody of the other side at the base, some near it, or their capture running. */
type Foes = "none" | "near" | "capturing";

interface Base {
  readonly ours: boolean;
  readonly foes: Foes;
}

type Act =
  | { readonly op: "headquarters"; readonly foes: Foes }
  | { readonly op: "airport"; readonly foes: Foes }
  /** The airport changes hands; whoever took it stands there alone. */
  | { readonly op: "airport-taken" }
  | { readonly op: "players"; readonly count: number }
  | { readonly op: "answer"; readonly call: string };

interface Told {
  readonly threatened: ReadonlyArray<string>;
  readonly players: number | null;
}

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  connected: boolean;
  grantSent: boolean;
  next: number;
  acked: number | null;
  headquarters: Base;
  airport: Base;
  players: number;
  /** What each tick reported, by the mission time it carried. */
  reported: Record<number, Told>;
  seen: string[];
  round: { step: number; answers: boolean };
}

interface Situation {
  readonly mission: { readonly elapsed_seconds: number };
  readonly options: ReadonlyArray<{ readonly label: string }>;
  readonly bases_under_threat?: ReadonlyArray<{
    readonly target_id: string;
    readonly status: string;
    readonly capture_progress: number;
  }>;
  readonly players_online?: number;
}

const EPOCH = 1;
const [HEADQUARTERS, AIRPORT, FARM] = OBJECTIVES;

const situationOf = (call: OpenCall, nonce: string): Situation | null => {
  const shown = documentOf(call) as Situation | null;
  return shown?.options?.some((option) => option.label.includes(nonce)) === true ? shown : null;
};

/** The base as its tick row says it: a capture of either side reads the same. */
const rowOf = (objective: typeof HEADQUARTERS | typeof AIRPORT, base: Base) => ({
  id: objective.id,
  name: objective.name,
  position: objective.position,
  status: base.foes === "none" ? (base.ours ? "friendly" : "enemy") : "contested",
  capture_progress: base.foes === "capturing" ? 0.4 : base.ours ? 1 : 0,
});

const threatOf = (id: string, base: Base): string[] =>
  !base.ours || base.foes === "none"
    ? []
    : [`${id} contested ${base.foes === "capturing" ? "0.4" : "1"}`];

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-threat",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    connected: false,
    grantSent: false,
    next: 0,
    acked: null,
    headquarters: { ours: true, foes: "none" },
    airport: { ours: false, foes: "none" },
    players: 0,
    reported: {},
    seen: [],
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "headquarters", foes: "none" }, 1),
    choice<Act>({ op: "headquarters", foes: "near" }, 1),
    choice<Act>({ op: "headquarters", foes: "capturing" }, 1),
    choice<Act>({ op: "airport", foes: "near" }, 1),
    choice<Act>({ op: "airport", foes: "capturing" }, 1),
    choice<Act>({ op: "airport-taken" }, 1),
    choice<Act>({ op: "players", count: 0 }, 1),
    choice<Act>({ op: "players", count: 3 }, 1),
    ...w.calls
      .filter((call) => situationOf(call, w.state.nonce) !== null)
      .map((call) => choice<Act>({ op: "answer", call: call.id }, 8)),
  ],
  act(w, action) {
    const { state } = w;
    for (const call of w.calls) {
      const shown = situationOf(call, state.nonce);
      if (shown === null || state.seen.includes(call.id)) continue;
      state.seen.push(call.id);
      const told = state.reported[shown.mission.elapsed_seconds];
      const threatened = shown.bases_under_threat?.map(
        (base) => `${base.target_id} ${base.status} ${base.capture_progress}`,
      );
      assert(
        JSON.stringify(threatened?.sort()) === JSON.stringify(told?.threatened),
        "held-bases-under-threat-are-shown",
        `the model was shown ${JSON.stringify(threatened)} under threat; the tick reported ${JSON.stringify(told?.threatened)}`,
      );
      assert(
        shown.players_online === told?.players,
        "players-online-as-counted",
        `the model was shown ${String(shown.players_online)} players online; the tick counted ${String(told?.players)}`,
      );
    }
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, answered({ intent: "Hold." }));
      return;
    }
    if (!state.connected) {
      state.connected = true;
      send({ as: "game", call: "connect", body: { ...connect(EPOCH), hq_mode: true } });
      return;
    }
    if (state.acked !== null && !state.grantSent) {
      state.grantSent = true;
      send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: { mission_epoch: EPOCH, request_budget: 20, expires_in_ms: 600_000 },
      });
      return;
    }
    const tickId = state.next;
    // A game starts with nobody at the bases. A first report of a base in the
    // middle of a capture would not say whose capture it is.
    if (tickId > 0) {
      if (action.op === "headquarters") state.headquarters = { ours: true, foes: action.foes };
      if (action.op === "airport") state.airport = { ...state.airport, foes: action.foes };
      if (action.op === "airport-taken") {
        state.airport = { ours: !state.airport.ours, foes: "none" };
      }
    }
    if (action.op === "players") state.players = action.count;
    state.next += 1;
    const hq = {
      revision: 1,
      seat: "vacant",
      options: [
        {
          option_id: "seize:1",
          kind: "seize",
          target_id: FARM.id,
          label: `Seize Farm ${state.nonce}`,
        },
      ],
    };
    const rows = [rowOf(HEADQUARTERS, state.headquarters), rowOf(AIRPORT, state.airport)];
    const full = fullTick({ epoch: EPOCH, tickId, groups: [] });
    const mission = {
      ...full.snapshot.mission,
      player_count: { friendly: state.players, enemy: 0 },
    };
    state.reported[mission.time_elapsed_seconds] = {
      threatened: [
        ...threatOf(AIRPORT.id, state.airport),
        ...threatOf(HEADQUARTERS.id, state.headquarters),
      ],
      players: state.players,
    };
    if (state.acked === null) {
      const snapshot = { ...full.snapshot, mission, objectives: [...rows, FARM], hq };
      send({ as: "game", call: "tick", body: { ...full, snapshot } });
      return;
    }
    const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked });
    const changes = { ...delta.changes, mission, objectives_upserted: rows, hq };
    send({ as: "game", call: "tick", body: { ...delta, changes } });
  },
  reply(w, sent, answer) {
    const call = sent.action as Call;
    if (call.as !== "game" || call.call !== "tick") return;
    const got = answer as { status: number; body: unknown };
    assert(got.status === 200, "hq-tick-accepted", `an hq tick was answered ${got.status}`);
    if (tickReply(got) !== null) w.state.acked = call.body["tick_id"] as number;
  },
});
