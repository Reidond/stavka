// Pass 1. A squad a player has (`packages/protocol/README.md`, "A squad a
// player has"): from the tick that says `controllable: false`, or from a
// receipt that says the squad is not controllable, no command names it until
// the game says the player let it go; then it is ordered again. The game
// says who has a squad only when every reply asks it to, and it repeats its
// events until a reply comes. A Commander that stopped and started again from
// its storage still knows what a receipt told it.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, type Receipt } from "../support/wire.ts";
import { full, type GameEvent, newestOrder, ordered } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";

const SQUADS = ["g-alpha", "g-bravo", "g-charlie"] as const;
type Squad = (typeof SQUADS)[number];

type Act =
  /** `again`: the last reply was lost, so the tick repeats what the last one said. */
  | { readonly op: "tick"; readonly again: boolean }
  /** A player takes the squad: its row says so, and unless they are late an event and a receipt. */
  | { readonly op: "take"; readonly squad: Squad; readonly late: boolean }
  /** An order meets a player who has just taken the squad: only the receipt says so yet. */
  | { readonly op: "refuse"; readonly squad: Squad }
  | { readonly op: "release"; readonly squad: Squad }
  | { readonly op: "evict" };

interface State {
  game: Game;
  /** The squads a player has, and whether the game's rows say so yet. */
  held: Partial<Record<Squad, "reported" | "refused">>;
  /** Per squad let go, the newest order it had then: only a later one is new. */
  released: Partial<Record<Squad, number>>;
  events: number;
  /** The events of the last tick. */
  last: GameEvent[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-player-squads",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), held: {}, released: {}, events: 0, last: [] }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const out: Choice<Act>[] = [choice<Act>({ op: "tick", again: false }, 2)];
    if (state.game.acked === null) return out;
    if (state.last.length > 0) out.push(choice<Act>({ op: "tick", again: true }, 2));
    if (Object.values(state.held).includes("refused")) out.push(choice<Act>({ op: "evict" }, 3));
    for (const squad of SQUADS) {
      if (state.held[squad] === undefined) {
        out.push(
          choice<Act>({ op: "take", squad, late: false }),
          choice<Act>({ op: "take", squad, late: true }),
          choice<Act>({ op: "refuse", squad }),
        );
      } else out.push(choice<Act>({ op: "release", squad }));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "evict") {
      w.hosts.stavka.send({ as: "evict" });
      return;
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    const events: GameEvent[] = [];
    const receipts: Receipt[] = [];
    if (action.op !== "tick" && detail !== null) {
      const { squad } = action;
      const at = group(squad).position;
      const happened = (type: GameEvent["type"], significance: GameEvent["significance"]) => {
        state.events += 1;
        const id = `ev-${state.events}`;
        events.push({ id, type, timestamp: 5, significance, group_id: squad, position: at });
      };
      // The game answers every order it holds for the squad.
      const open = ordered(detail).filter(
        (row) => row.order.group_id === squad && ["sent", "accepted"].includes(row.order.state),
      );
      const failed = (reason: string) =>
        open.map(({ command_id }): Receipt => ({ command_id, status: "failed", reason }));
      if (action.op === "take") {
        state.held[squad] = "reported";
        delete state.released[squad];
        if (!action.late) happened("group_control_lost", "urgent");
        if (!action.late) receipts.push(...failed("control_lost"));
      } else if (action.op === "refuse") {
        if (open.length > 0) {
          state.held[squad] = "refused";
          delete state.released[squad];
          receipts.push(...failed("group_not_controllable"));
        }
      } else {
        delete state.held[squad];
        state.released[squad] = newestOrder(detail, squad);
        happened("group_control_returned", "notable");
      }
    }
    if (action.op === "tick" && action.again) events.push(...state.last);
    state.last = [...events];
    const groups = SQUADS.map((id, index) => ({
      ...group(id, index),
      ...(state.held[id] === "reported" ? { controllable: false as const } : {}),
    }));
    w.hosts.stavka.send(full(state.game, { groups, events, receipts }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    if (call.as === "evict") return;
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(state.game, call, answer);
    const asks = (answer.body as { config_updates?: Record<string, unknown> } | null)
      ?.config_updates;
    assert(
      answered !== null &&
        asks?.["report_player_control"] === true &&
        asks["report_capturable"] === true,
      "every-reply-asks-who-has-a-squad",
      `a tick was answered ${answer.status} with ${JSON.stringify(asks ?? answer.body)}`,
    );
    for (const command of answered?.commands ?? []) {
      const target = command.params["group_id"] as Squad | undefined;
      assert(
        target === undefined || state.held[target] === undefined,
        "no-order-to-a-squad-a-player-has",
        `${command.command_id} (${command.type}) orders ${String(target)}, which a player has`,
      );
    }
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    for (const [squad, last] of Object.entries(w.state.released)) {
      assert(
        newestOrder(detail, squad) > last,
        "a-squad-let-go-is-ordered-again",
        `${squad} was let go and has had no order since number ${last}`,
      );
    }
  },
});
