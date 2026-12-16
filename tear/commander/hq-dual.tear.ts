// Pass 1. Two commanders in one game (`packages/protocol/README.md`, "The
// native commander seat"): one game process connects both sides of one
// session, with the same `session_id`, `mission_epoch` and mission, as
// BLUFOR and OPFOR, each with `hq_mode`. Each side is its own session to the
// owner: a grant, a player in the seat or an empty option list on one side
// changes nothing on the other, and no model call made for one side shows
// anything of the other.
import { assert, choice, type Choice, reply, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, type Detail, fullTick, tickReply } from "../support/wire.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";

const SIDES = ["BLUFOR", "OPFOR"] as const;
type Side = (typeof SIDES)[number];

/** Each side's options carry ids that name the side, so a call shows whose they are. */
const OPTION: Record<Side, { option_id: string; target_id: string; label: string }> = {
  BLUFOR: { option_id: "seize:blufor-farm", target_id: "base-Farm", label: "Farm" },
  OPFOR: { option_id: "seize:opfor-airport", target_id: "base-AirportNorth", label: "Airport" },
};

type Seat = "vacant" | "player";

type Act =
  | { readonly op: "tick"; readonly side: Side; readonly seat: Seat; readonly options: boolean }
  | { readonly op: "grant"; readonly side: Side }
  | { readonly op: "answer"; readonly call: string };

interface SideState {
  connected: boolean;
  granted: boolean;
  next: number;
  acked: number | null;
  revision: number;
  seat: Seat;
  options: boolean;
}

interface State {
  sides: Record<Side, SideState>;
  round: { step: number; answers: boolean };
}

const EPOCH = 1;

/** The side whose options a model call shows, or `null` when it shows none. */
const sidesOf = (body: unknown): Side[] => {
  const text = JSON.stringify(body);
  return SIDES.filter((side) => text.includes(OPTION[side].option_id));
};

/** Model calls of a native seat: their input carries `pending_selections`. */
const hqCalls = <C extends { readonly body: unknown }>(calls: ReadonlyArray<C>): C[] =>
  calls.filter((call) => /pending_selections/.test(JSON.stringify(call.body)));

const stack = stavkaHost(GENERAL_ALWAYS_CALLS, SIDES);

const fresh = (): SideState => ({
  connected: false,
  granted: false,
  next: 0,
  acked: null,
  revision: 0,
  seat: "vacant",
  options: true,
});

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-dual",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    sides: { BLUFOR: fresh(), OPFOR: fresh() },
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => {
    const out: Choice<Act>[] = [];
    for (const side of SIDES) {
      out.push(choice<Act>({ op: "tick", side, seat: "vacant", options: true }, 3));
      out.push(choice<Act>({ op: "tick", side, seat: "player", options: true }, 1));
      out.push(choice<Act>({ op: "tick", side, seat: "vacant", options: false }, 1));
      out.push(choice<Act>({ op: "grant", side }, 2));
    }
    for (const call of hqCalls(w.calls)) out.push(choice<Act>({ op: "answer", call: call.id }, 3));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "answer") {
      const open = w.calls.find((call) => call.id === action.call);
      const side = open === undefined ? undefined : sidesOf(open.body)[0];
      w.services["llm"]?.reply(
        action.call,
        reply.json(200, {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                intent: "Give the faction a base to take.",
                ...(side === undefined ? {} : { option_id: OPTION[side].option_id }),
                reason: "The only option.",
              }),
            },
          ],
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 10 },
        }),
      );
      return;
    }
    const own = state.sides[action.side];
    if (!own.connected) {
      own.connected = true;
      send({
        as: "game",
        call: "connect",
        faction: action.side,
        body: { ...connect(EPOCH), faction: action.side, hq_mode: true },
      });
      return;
    }
    if (action.op === "grant") {
      send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        faction: action.side,
        body: { mission_epoch: EPOCH, request_budget: 3, expires_in_ms: 600_000 },
      });
      return;
    }
    const changed = action.seat !== own.seat || action.options !== own.options;
    own.revision += changed ? 1 : 0;
    own.seat = action.seat;
    own.options = action.options;
    const hq = {
      revision: own.revision,
      seat: own.seat,
      options: own.options ? [{ ...OPTION[action.side], kind: "seize" }] : [],
    };
    const tickId = own.next;
    own.next += 1;
    const body =
      own.acked === null
        ? (() => {
            const full = fullTick({ epoch: EPOCH, tickId, groups: [] });
            return { ...full, faction: action.side, snapshot: { ...full.snapshot, hq } };
          })()
        : (() => {
            const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: own.acked });
            return { ...delta, faction: action.side, changes: { ...delta.changes, hq } };
          })();
    send({ as: "game", call: "tick", faction: action.side, body });
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    const side = (call.as === "wait" ? undefined : call.faction) as Side | undefined;
    if (side === undefined) return;
    const own = state.sides[side];
    if (call.as === "operator") {
      assert(got.status === 200, "grant-accepted", `${side}'s grant was answered ${got.status}`);
      own.granted = true;
    } else if (call.as === "game" && call.call === "tick") {
      assert(got.status === 200, "hq-tick-accepted", `${side}'s tick was answered ${got.status}`);
      const tick = tickReply(got);
      if (tick !== null) {
        own.acked = Math.max(own.acked ?? -1, call.body["tick_id"] as number);
        for (const command of tick.commands) {
          assert(
            own.granted,
            "no-selection-without-own-grant",
            `${side} has no grant and was sent ${JSON.stringify(command)}`,
          );
          assert(
            command.params["option_id"] === OPTION[side].option_id,
            "selection-is-own-option",
            `${side} was sent ${JSON.stringify(command)}`,
          );
        }
        assert(
          own.seat === "vacant" || tick.commands.length === 0,
          "player-seat-selects-nothing",
          `${side}'s seat is a player's and its reply carried ${JSON.stringify(tick.commands)}`,
        );
      }
    }
    for (const open of hqCalls(w.calls)) {
      const shown = sidesOf(open.body);
      assert(
        shown.length === 1,
        "model-sees-one-side",
        `a model call showed the options of ${shown.length === 0 ? "no side" : shown.join(" and ")}`,
      );
      for (const named of shown) {
        assert(
          state.sides[named].granted,
          "model-called-only-for-granted-side",
          `a model call was made for ${named}, which has no grant`,
        );
      }
    }
    // Each side's own view: its faction, its own grant and nothing of the other.
    for (const named of SIDES) {
      const detail = w.snapshots.stavka.sides[named]?.detail as
        | (Detail & { summary: { faction?: string } })
        | null
        | undefined;
      if (detail == null) continue;
      assert(
        detail.summary.faction === named,
        "side-sees-its-own-session",
        `${named}'s view shows faction ${String(detail.summary.faction)}`,
      );
      assert(
        (detail.summary.grant !== null) === state.sides[named].granted,
        "grants-are-independent",
        `${named} shows a grant ${JSON.stringify(detail.summary.grant)}; granted: ${String(state.sides[named].granted)}`,
      );
      const other = SIDES.find((candidate) => candidate !== named)!;
      assert(
        !JSON.stringify(detail).includes(OPTION[other].option_id),
        "no-cross-faction-leak",
        `${named}'s view shows ${other}'s option ${OPTION[other].option_id}`,
      );
    }
  },
});
