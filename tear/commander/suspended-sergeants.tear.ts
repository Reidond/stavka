// Pass 1. "A failing sergeant tier takes only the sergeants out" (`PRODUCT.md`
// section 5.3): after a rejected key at once, after other failures the fifth
// time in a row, they are not asked for two minutes, then for twice as long
// after a retry that fails; one answer, or the owner's new grant, ends it. The
// Commander asks its sergeants when it wakes for the general, so each decision
// of the general brings a round of a squad in contact. The model moves the
// clock past the pauses.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { chosen, decision, grant, outage, refusal, type Tier, tierOf } from "./provider.ts";

const SQUAD = "g-alpha";
const LIMIT = 5;
const PAUSE_SECONDS = 120;

type Act =
  | { readonly op: "report" }
  | { readonly op: "grant" }
  /** Time passes, the game reports, and the general decides. */
  | { readonly op: "general"; readonly call: string; readonly seconds: number }
  | {
      readonly op: "sergeant";
      readonly call: string;
      readonly how: "answers" | "fails" | "rejected";
    };

interface State {
  game: Game;
  /** Seconds the clock was moved. */
  clock: number;
  failures: number;
  /** How long the sergeants are out, and until when; it stands until one of them answers. */
  pause: { readonly seconds: number; readonly until: number } | null;
  /** The general decided in this step. */
  decided: boolean;
}

const stack = stavkaHost(
  {
    ...GENERAL_ALWAYS_CALLS,
    GENERAL_UNDER_FIRE_SECONDS: "0",
    SERGEANT_HEARTBEAT_SECONDS: "0.1",
    SERGEANT_ROUND_SECONDS: "0",
  },
  undefined,
  true,
);

const open = (calls: ReadonlyArray<OpenCall>, tier: Tier): OpenCall | undefined =>
  calls.find((call) => tierOf(call) === tier);

const granted = grant(1, 1000, 3_500_000);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-suspended-sergeants",
  maxSteps: 14,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    clock: 0,
    failures: 0,
    pause: null,
    decided: false,
  }),
  choices(w): Choice<Act>[] {
    const { game, pause, clock } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "report" })];
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    // A sergeant's call is given up after 2 s: an open one is answered next.
    const sergeant = open(w.calls, "sergeant")?.id;
    if (sergeant !== undefined) {
      return [
        choice<Act>({ op: "sergeant", call: sergeant, how: "answers" }),
        choice<Act>({ op: "sergeant", call: sergeant, how: "fails" }, 12),
        choice<Act>({ op: "sergeant", call: sergeant, how: "rejected" }, 3),
      ];
    }
    const call = open(w.calls, "general")?.id;
    if (call === undefined) return [choice<Act>({ op: "report" })];
    // The pace of the grant lets three requests out in this time.
    const soon = choice<Act>({ op: "general", call, seconds: 10 });
    if (pause === null || clock >= pause.until) return [soon];
    const again = choice<Act>({ op: "grant" });
    // A fifth pause in a row would outlast the grant.
    if (pause.seconds > 8 * PAUSE_SECONDS) return [again];
    return [soon, choice<Act>({ op: "general", call, seconds: pause.until - clock + 5 }, 2), again];
  },
  act(w, action) {
    const { state } = w;
    state.decided = action.op === "general";
    if (action.op === "grant") {
      state.failures = 0;
      state.pause = null;
      w.hosts.stavka.send(granted);
    } else if (action.op === "sergeant") {
      const call = open(w.calls, "sergeant");
      if (call === undefined) return;
      const { how } = action;
      state.failures = how === "fails" ? state.failures + 1 : 0;
      if (how === "answers") state.pause = null;
      else if (how === "rejected" || state.pause !== null || state.failures === LIMIT) {
        const seconds = state.pause === null ? PAUSE_SECONDS : state.pause.seconds * 2;
        state.pause = { seconds, until: state.clock + seconds };
        state.failures = 0;
      }
      w.services["llm"]?.reply(
        call.id,
        how === "answers" ? chosen(call, "hold", 0.3) : how === "fails" ? outage() : refusal(),
      );
    } else {
      if (action.op === "general") {
        w.hosts.stavka.send({ as: "clock", seconds: action.seconds });
        state.clock += action.seconds;
      }
      const squad = group(SQUAD);
      const [x, y, z] = squad.position;
      const contacts = [contact("e-1", SQUAD, [x + 100, y, z])];
      w.hosts.stavka.send(full(state.game, { groups: [squad], contacts }));
      if (action.op === "general") w.services["llm"]?.reply(action.call, decision([]));
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { pause, clock, decided } = w.state;
    const detail = w.snapshots.stavka.detail as {
      readonly summary: { readonly sergeants_suspended: unknown };
    } | null;
    if (detail === null) return;
    const { summary } = detail;
    assert(
      (summary.sergeants_suspended !== null) === (pause !== null),
      "the-war-room-says-whether-the-sergeants-are-out",
      `${clock} s in, the sergeants are shown ${summary.sergeants_suspended === null ? "" : "sus"}pended; they are ${pause === null ? "not" : `until ${pause.until} s`}`,
    );
    if (!decided) return;
    const out = pause !== null && clock < pause.until;
    assert(
      (open(w.calls, "sergeant") === undefined) === out,
      "suspended-sergeants-are-not-asked",
      `${clock} s in, a sergeant was ${out ? "" : "not "}asked; they are out until ${String(pause?.until)} s`,
    );
  },
});
