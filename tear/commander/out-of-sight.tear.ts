// Pass 1. A base the faction no longer sees. The addon reports a base out of
// the faction's radio range, its own bases included, as `neutral` with
// `capturable: false` (`mods/Stavka/README.md`: "So `neutral` can mean 'not
// known'"). That is no loss: the session's log says "held objective lost" once
// the base is seen in other hands, and only then. The native seat's model is
// told `bases_held`, the bases its map shows as its own, so not that one.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, fullTick, OBJECTIVES, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { grant, seatDecision } from "./provider.ts";
import { seatCalls, SEIZE_FARM } from "./seat.ts";

/** What the faction's map shows of the airport. */
type Sight = "ours" | "theirs" | "nobody's" | "unseen";

type Act =
  | { readonly op: "connect"; readonly seat: boolean }
  | { readonly op: "tick"; readonly airport: Sight }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  seat: boolean | null;
  airport: Sight;
  /** The faction had the airport when it last knew. */
  held: boolean;
  /** How often it learnt that it no longer has it. */
  lost: number;
  granted: boolean;
  /** The newest model call before this step. */
  newest: number;
}

const [HQ, AIRPORT, FARM] = OBJECTIVES;

const SHOWN = {
  ours: { status: "friendly", capture_progress: 1 },
  theirs: { status: "enemy", capture_progress: 0, capturable: true },
  "nobody's": { status: "neutral", capture_progress: 0, capturable: true },
  unseen: { status: "neutral", capture_progress: 0, capturable: false },
} as const;

/** The native seat's Commander never asks for `capturable`, so its addon never says it. */
const airportRow = (sight: Sight, seat: boolean) => {
  const { capturable: _known, ...place } = AIRPORT;
  const { capturable, ...shown } = { capturable: undefined, ...SHOWN[sight] };
  return { ...place, ...shown, ...(seat || capturable === undefined ? {} : { capturable }) };
};

const SEAT = { hq: { revision: 1, seat: "vacant", options: [SEIZE_FARM] } };

const report = (game: Game, sight: Sight, seat: boolean): Call => {
  const tickId = game.next;
  game.next += 1;
  const hq = seat ? SEAT : {};
  const airport = airportRow(sight, seat);
  if (game.acked === null) {
    const body = fullTick({ epoch: game.epoch, tickId, groups: seat ? [] : SQUADS });
    const snapshot = { ...body.snapshot, objectives: [HQ, airport, FARM], ...hq };
    return { as: "game", call: "tick", body: { ...body, snapshot } };
  }
  const body = deltaTick({ epoch: game.epoch, tickId, sinceTick: game.acked });
  const changes = { ...body.changes, objectives_upserted: [airport], ...hq };
  return { as: "game", call: "tick", body: { ...body, changes } };
};

const newCalls = (calls: ReadonlyArray<OpenCall>, since: number) =>
  seatCalls(calls).filter(({ call }) => sequence(call.id) > since);

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-out-of-sight",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    seat: null,
    airport: "theirs",
    held: false,
    lost: 0,
    granted: false,
    newest: 0,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.seat === null) {
      return [true, false].map((seat) => choice<Act>({ op: "connect", seat }));
    }
    const ticks = (["ours", "theirs", "nobody's", "unseen"] as const)
      // Without `capturable` a base of nobody's cannot be told from one unseen.
      .filter((airport) => airport !== "nobody's" || state.seat === false)
      .filter((airport) => airport !== state.airport)
      .map((airport) =>
        choice<Act>({ op: "tick", airport }, airport === "ours" || state.held ? 2 : 1),
      );
    if (state.game.acked === null || state.seat === false) return ticks;
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    const asked = seatCalls(w.calls).map(({ call }) =>
      choice<Act>({ op: "answer", call: call.id }, 4),
    );
    return [...ticks, ...asked];
  },
  act(w, action) {
    const { state } = w;
    state.newest = Math.max(state.newest, ...w.calls.map((call) => sequence(call.id)));
    switch (action.op) {
      case "connect": {
        state.seat = action.seat;
        const body = { ...connect(state.game.epoch), ...(action.seat ? { hq_mode: true } : {}) };
        w.hosts.stavka.send({ as: "game", call: "connect", body });
        return;
      }
      case "tick":
        state.airport = action.airport;
        if (action.airport === "ours") state.held = true;
        else if (action.airport !== "unseen" && state.held) {
          state.held = false;
          state.lost += 1;
        }
        w.hosts.stavka.send(report(state.game, action.airport, state.seat === true));
        return;
      case "grant":
        state.granted = true;
        w.hosts.stavka.send(grant(state.game.epoch, 20));
        return;
      case "answer":
        w.services["llm"]?.reply(action.call, seatDecision("Wait.", null));
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as { notes?: { text: string }[] } | null;
    const notes = (detail?.notes ?? []).filter(({ text }) =>
      text.startsWith("held objective lost"),
    );
    if (notes.length > state.lost)
      knownBug("out-of-sight-is-not-lost", {
        issue: "https://github.com/Reidond/stavka/issues/178",
      });
    assert(
      notes.length === state.lost,
      "lost-only-when-seen-in-other-hands",
      `the airport was seen to change hands ${state.lost} time(s) and the log says so ${notes.length} time(s); now it is ${state.airport}`,
    );
    for (const { shown } of newCalls(w.calls, state.newest)) {
      const told = (shown as unknown as { bases_held: number }).bases_held;
      const own = state.airport === "ours" ? 2 : 1;
      assert(
        told === own,
        "bases-held-are-those-the-map-shows",
        `the model is told of ${told} base(s) held; the map shows ${own}, the airport ${state.airport}`,
      );
    }
  },
});
