// Pass 1. When a worn squad can make room (`PRODUCT.md` section 5.3, "The
// general is called only when there is something new"): beside the squads
// themselves, the general is asked again when a squad can be raised, "also in
// the place of a spent one", or no longer can. The cap is one squad, which the
// rules raised before the grant; it is strong or worn, and the game's cooldown
// runs or is over. The general never orders anything here. The cooldown is news
// only while the squad is worn: with a strong one the cap leaves no room.
//
// - asked-again-when-a-squad-can-come: without that call a side fights on with
//   its worn squad for up to five minutes, and one call more is the owner's
//   money.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Command, type Detail, group, OBJECTIVES, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import type { OpenCall } from "./llm.ts";
import { decision, grant, tierOf } from "./provider.ts";
import { report } from "./standing.ts";

const [, , FARM] = OBJECTIVES;

type Act =
  | { readonly op: "grant" }
  /** The game reports; `worn` and `cooldown` say what it reports of the squad and the reinforcements. */
  | { readonly op: "tick"; readonly worn: boolean; readonly cooldown: boolean }
  | { readonly op: "decide"; readonly call: string };

interface State {
  game: Game;
  /** The squad the rules raised, once the game has it. */
  squad: string | null;
  ordered: Command | null;
  worn: boolean;
  cooldown: boolean;
  /** The newest call before the grant: it is of an earlier trial. */
  foreign: number | null;
  /** What the general last decided on. */
  decided: string | null;
}

/** What there is to decide on: the squad, and whether another can come in its place. */
const newsOf = ({ worn, cooldown }: Pick<State, "worn" | "cooldown">): string =>
  worn
    ? `a worn squad, ${cooldown ? "none can come for it yet" : "a new one can come for it"}`
    : "a strong squad";

const generals = (
  calls: ReadonlyArray<OpenCall>,
  { foreign }: Pick<State, "foreign">,
): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general" && sequence(call.id) > (foreign ?? 0));

// The general looks ten times a second and calls only when something is new.
const stack = stavkaHost({ GENERAL_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-room-again",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    squad: null,
    ordered: null,
    worn: false,
    cooldown: false,
    foreign: null,
    decided: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const tick = (worn: boolean, cooldown: boolean, weight = 1) =>
      choice<Act>({ op: "tick", worn, cooldown }, weight);
    if (state.squad === null) return [tick(false, false)];
    if (state.foreign === null) return [choice<Act>({ op: "grant" })];
    const [call] = generals(w.calls, state);
    if (call !== undefined) return [choice<Act>({ op: "decide", call: call.id })];
    const { worn, cooldown } = state;
    return [tick(!worn, cooldown), tick(worn, !cooldown, 3)];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "grant") {
      state.foreign = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "decide") {
      state.decided = newsOf(state);
      w.services["llm"]?.reply(action.call, decision([]));
      return;
    }
    const { ordered } = state;
    if (ordered !== null) state.squad ??= `g-${ordered.command_id}`;
    state.ordered = null;
    state.worn = action.worn;
    state.cooldown = action.cooldown;
    const { squad, worn, cooldown } = state;
    const groups =
      squad === null
        ? []
        : [
            {
              ...group(squad),
              position: FARM.position,
              strength: { current: worn ? 2 : 6, max: 6 },
              status: "defending" as const,
            },
          ];
    const receipts =
      ordered === null ? [] : [{ command_id: ordered.command_id, status: "completed" as const }];
    const resources = { max_active_units: 1, reinforcement_cooldown_seconds: cooldown ? 60 : 0 };
    w.hosts.stavka.send(
      report(state.game, { groups, receipts, resources }, { [FARM.id]: { status: "friendly" } }),
    );
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { readonly status: number; readonly body: unknown };
    const answered = acknowledged(state.game, sent.action as Call, answer);
    state.ordered ??= answered?.commands.find(({ type }) => type === "spawn_group") ?? null;
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.foreign === null) return;
    const news = newsOf(state);
    const asked = generals(w.calls, state).length > 0;
    assert(
      asked === (news !== state.decided),
      "asked-again-when-a-squad-can-come",
      `the general decided on: ${state.decided ?? "nothing yet"}; now there is ${news}, and it was ${asked ? "" : "not "}asked`,
    );
  },
});
