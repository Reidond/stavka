// Pass 1. What a game may report of the native seat
// (`packages/protocol/README.md`, "Fail closed, both ways"): the Commander
// refuses (400) "a tick of an `hq_mode` epoch without `hq`" and "a tick with
// `hq` in any other epoch", and `revision` "grows whenever the seat or the
// options change", so the same revision with another seat or other options is
// refused too. A refused report changes nothing the owner sees, and a good
// one after it is taken.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { type Seat, seatConnect, seatTick, SEIZE_AIRPORT, SEIZE_FARM } from "./seat.ts";

/** What changes in a report; `revision`: whether the revision grows with it. */
interface Change {
  readonly what: "nothing" | "seat" | "options";
  readonly revision: boolean;
}

type Act =
  | { readonly op: "connect"; readonly native: boolean }
  | {
      readonly op: "tick";
      /** `null`: the report has no `hq`. */
      readonly change: Change | null;
      readonly whole: boolean;
    };

interface State {
  game: Game;
  native: boolean;
  /** The seat of the last report the Commander must have taken in this epoch. */
  taken: Seat | null;
  /** The last report: what it said, whether it is one to refuse. */
  told: { readonly seat: Seat | null; readonly bad: boolean } | null;
}

const FIRST: Seat = { revision: 1, seat: "vacant", options: [SEIZE_AIRPORT] };

const changed = (seat: Seat, change: Change): Seat => ({
  revision: seat.revision + (change.revision ? 1 : 0),
  seat: change.what === "seat" ? (seat.seat === "vacant" ? "player" : "vacant") : seat.seat,
  options:
    change.what === "options"
      ? seat.options.length === 1
        ? [SEIZE_AIRPORT, SEIZE_FARM]
        : [SEIZE_AIRPORT]
      : seat.options,
});

interface SeatDetail extends Detail {
  readonly hq?: Seat | null;
}

const said = (seat: Seat | null | undefined): string =>
  seat == null
    ? "no seat"
    : `revision ${seat.revision}, ${seat.seat}, ${seat.options.map((option) => option.option_id).join(" ")}`;

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-report",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: { ...newGame(), epoch: 0 }, native: false, taken: null, told: null }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.epoch === 0) return [choice<Act>({ op: "connect", native: true })];
    const ticks = [true, false].flatMap((whole) => [
      choice<Act>({ op: "tick", change: null, whole }, 2),
      choice<Act>({ op: "tick", change: { what: "nothing", revision: false }, whole }, 1),
      ...(["seat", "options"] as const).flatMap((what) =>
        [true, false].map((revision) =>
          choice<Act>({ op: "tick", change: { what, revision }, whole }, 1),
        ),
      ),
    ]);
    return [
      ...ticks,
      choice<Act>({ op: "connect", native: true }, 1),
      choice<Act>({ op: "connect", native: false }, 1),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    if (action.op === "connect") {
      Object.assign(game, { epoch: game.epoch + 1, next: 0, acked: null });
      state.native = action.native;
      state.taken = null;
      state.told = null;
      w.hosts.stavka.send(
        action.native
          ? seatConnect(game.epoch)
          : { as: "game", call: "connect", body: connect(game.epoch) },
      );
      return;
    }
    const seat =
      action.change === null
        ? null
        : state.taken === null
          ? FIRST
          : changed(state.taken, action.change);
    const bad =
      state.native !== (seat !== null) ||
      (state.taken !== null &&
        action.change !== null &&
        action.change.what !== "nothing" &&
        !action.change.revision);
    state.told = { seat, bad };
    w.hosts.stavka.send(seatTick(game, seat, { whole: action.whole }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const { told } = state;
    const got = reply as { status: number; body: unknown };
    const wanted = told?.bad === true ? 400 : 200;
    assert(
      got.status === wanted,
      "a-report-that-breaks-the-rules-is-refused",
      `a report with ${said(told?.seat)} was answered ${got.status}; the last one taken had ${said(state.taken)} in ${state.native ? "a native-seat" : "an ordinary"} epoch`,
    );
    acknowledged(state.game, sent.action as Call, got);
    if (got.status === 200) state.taken = told?.seat ?? null;
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as SeatDetail | null;
    if (detail === null || state.told === null) return;
    assert(
      said(detail.hq) === said(state.taken),
      "the-owner-sees-the-last-good-report",
      `the war room shows ${said(detail.hq)}; the last report taken had ${said(state.taken)}`,
    );
  },
});
