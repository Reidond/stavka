// Pass 1. A long fight fills the log: every squad near an enemy is a decision
// of its sergeant, about one a minute. The session's page holds the newest
// 100 decisions of the sergeants and says from where the older ones read on
// (`packages/commander-api/README.md`), however many there are. Every tick
// here asks about every squad; it comes 10 s after the one before, on a clock
// the model moves, so that the grant's pace allows it.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, sequence } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grant } from "./provider.ts";
import { CARRY_ON, script } from "./scripted.ts";

type Act =
  /** How many squads fight: sixty fill the page with the second round. */
  { readonly op: "start"; readonly squads: 20 | 60 } | { readonly op: "grant" | "tick" };

interface State {
  game: Game;
  squads: number;
}

type Shown = Detail & {
  readonly older: { readonly decisions: Readonly<Record<string, string | null>> };
};

/** The most decisions of the sergeants the page holds. */
const LISTED = 100;

const [HQ] = OBJECTIVES;
const [x, y, z] = HQ.position;
const fighting = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...group(`g-${index}`),
    position: [x + index * 3, y, z] as const,
  }));
const enemy = contact("e-1", "g-0", [x + 100, y, z + 200]);

const stack = stavkaHost(
  {
    GENERAL_INTERVAL_SECONDS: "3600",
    GENERAL_UNDER_FIRE_SECONDS: "3600",
    SERGEANT_HEARTBEAT_SECONDS: "0.1",
    SERGEANT_ROUND_SECONDS: "0",
  },
  undefined,
  true,
);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-long-fight",
  maxSteps: 5,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), squads: 0 }),
  choices: (w): Choice<Act>[] => {
    if (w.state.squads === 0) {
      return ([20, 60] as const).map((squads) => choice<Act>({ op: "start", squads }, squads));
    }
    if (w.state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const { grant: shown } = (w.snapshots.stavka.detail as Shown).summary;
    return [choice<Act>({ op: shown === null ? "grant" : "tick" })];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "start") {
      state.squads = action.squads;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(CARRY_ON, "hold") });
      return;
    }
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    w.hosts.stavka.send({ as: "clock", seconds: 10 });
    const loss = {
      id: `e-${state.game.next}`,
      type: "casualty",
      timestamp: 5,
      significance: "urgent",
      group_id: "g-0",
      position: HQ.position,
    } as const;
    const news = { groups: fighting(state.squads), contacts: [enemy], events: [loss] };
    w.hosts.stavka.send(full(state.game, news));
    // The sergeants are asked a second after the news.
    w.hosts.stavka.send({ as: "wait", ms: 1_050 });
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(
      ["wait", "clock"].includes(call.as) || answer.status === 200,
      "accepted",
      JSON.stringify(answer),
    );
    acknowledged(w.state.game, call, answer);
  },
  check(w) {
    if (w.state.game.acked === null) return;
    const { status } = w.snapshots.stavka;
    expect(status, "the-page-opens-however-long-the-log").toEqual(200);
    const { decisions, older } = w.snapshots.stavka.detail as Shown;
    const theirs = decisions.filter((entry) => entry.actor === "sergeant");
    const made = Math.max(0, ...decisions.map((entry) => sequence(entry.id)));
    // Every number up to the newest is a decision; the other deciders' all fit.
    const left = made - decisions.length;
    expect(
      { shown: theirs.length <= LISTED, older: older.decisions },
      "the-page-says-where-the-older-ones-read-on",
    ).toEqual({
      shown: true,
      older: { general: null, rule: null, sergeant: left > 0 ? (theirs.at(-1)?.id ?? null) : null },
    });
  },
});
