// Pass 1. What is left of an evening (`PRODUCT.md` section 5.4). One
// permission covers its matches (section 5.3), and each match starts a new
// epoch of the same session. After any of them the owner opens every one that
// was played: how the game ended it, what the game reported meanwhile, and its
// debrief, the model's when the model wrote one, also when its answer came
// after the next match had begun.
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, type Snap, stavkaHost } from "../support/host.ts";
import { connect, disconnect, group } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { documentOf, type OpenCall } from "./llm.ts";
import { debrief, refusal, tierOf } from "./provider.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/328";

type Act =
  /** The world loads: `connect` with the next epoch, whether the match before was ended or not. */
  | { readonly op: "load" }
  | { readonly op: "tick" }
  /** A squad with a name of its own joins, which the game reports of this match only. */
  | { readonly op: "join" }
  /** One permission for this match and the later ones. */
  | { readonly op: "grant" }
  | { readonly op: "end"; readonly result: "won" | "lost" }
  | { readonly op: "write"; readonly call: string; readonly well: boolean };

/** A match the game has reported on. */
interface Match {
  readonly epoch: number;
  joined: boolean;
  result: "won" | "lost" | null;
  /** The text the model wrote. */
  written: string | null;
}

interface State {
  game: Game;
  granted: boolean;
  matches: Match[];
}

interface Debrief {
  readonly status: "unavailable" | "writing" | "ready" | "failed";
  readonly markdown: string | null;
  readonly model: string | null;
  readonly earlier_mission_epoch?: number;
}

/** A match as the owner opens it. */
interface Opened {
  readonly mission_epoch: number;
  readonly outcome?: { readonly own_result: string };
  readonly timeline?: ReadonlyArray<{ readonly text: string }>;
  readonly debrief: Debrief;
}

const missionOf = (epoch: number): string => `tear-mission-${epoch}`;
const joinerOf = (epoch: number): string => `g-joined-${epoch}`;

const WINNERS = { won: ["OPFOR"], lost: ["BLUFOR"] } as const;

/** The mission a debrief call was given the log of. */
const askedAbout = (call: OpenCall): string =>
  (documentOf(call) as { mission: { id: string } }).mission.id;

const heavy = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "heavy");

/**
 * What the owner can read of the match of `epoch`: the match itself, or the
 * session's one debrief while that is this match's.
 */
const openedOf = (snap: Snap, epoch: number, current: number): Opened | null => {
  const answer = snap.matches[epoch];
  if (answer?.status === 200) return answer.body as Opened;
  const last = snap.debrief as Debrief | null;
  return last !== null && (last.earlier_mission_epoch ?? current) === epoch
    ? { mission_epoch: epoch, debrief: last }
    : null;
};

// The general and the rules keep their default 45 s and stay out of the way.
const stack = stavkaHost({}, undefined, false, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-evening-record",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: { ...newGame(), epoch: 0 }, granted: false, matches: [] }),
  choices(w): Choice<Act>[] {
    const { game, granted, matches } = w.state;
    const writing = heavy(w.calls).flatMap((call) => [
      choice<Act>({ op: "write", call: call.id, well: true }, 2),
      choice<Act>({ op: "write", call: call.id, well: false }),
    ]);
    const match = matches.at(-1);
    if (match?.epoch !== game.epoch) {
      return [...writing, choice<Act>(game.epoch === 0 ? { op: "load" } : { op: "tick" }, 3)];
    }
    if (match.result !== null) return [...writing, choice<Act>({ op: "load" }, 4)];
    return [
      ...writing,
      choice<Act>({ op: "load" }),
      ...(match.joined ? [] : [choice<Act>({ op: "join" }, 2)]),
      ...(granted ? [] : [choice<Act>({ op: "grant" }, 3)]),
      choice<Act>({ op: "end", result: "won" }, 2),
      choice<Act>({ op: "end", result: "lost" }, 2),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const match = state.matches.at(-1);
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "load":
        state.game = { ...newGame(), epoch: game.epoch + 1 };
        return send({
          as: "game",
          call: "connect",
          body: { ...connect(state.game.epoch), mission_id: missionOf(state.game.epoch) },
        });
      case "tick":
        state.matches.push({ epoch: game.epoch, joined: false, result: null, written: null });
        return send(tick(game, { groups: SQUADS }));
      case "join":
        if (match !== undefined) match.joined = true;
        return send(tick(game, { groups: [...SQUADS, group(joinerOf(game.epoch), 2)] }));
      case "grant":
        state.granted = true;
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: game.epoch,
            request_budget: 20,
            expires_in_ms: 600_000,
            later_missions: true,
          },
        });
      case "end": {
        if (match !== undefined) match.result = action.result;
        const outcome = {
          winner_factions: WINNERS[action.result],
          end_reason: "FACTION_VICTORY_SCORE",
          own_result: action.result,
        };
        const body = { ...disconnect(game.epoch, "mission_ended"), outcome };
        return send({ as: "game", call: "disconnect", body });
      }
      case "write": {
        const call = w.calls.find((open) => open.id === action.call);
        if (call === undefined) return;
        const mission = askedAbout(call);
        const about = state.matches.find(({ epoch }) => missionOf(epoch) === mission);
        const text = `# The model on ${mission}`;
        if (action.well && about !== undefined) about.written = text;
        w.services["llm"]?.reply(call.id, action.well ? debrief(text) : refusal());
      }
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { game, matches } = w.state;
    const snap = w.snapshots.stavka;
    const asked = heavy(w.calls).map(askedAbout);
    for (const match of matches.filter((one) => one.epoch !== game.epoch)) {
      const { epoch, joined, result, written } = match;
      const opened = openedOf(snap, epoch, game.epoch);
      if (opened === null) knownBug("the-next-debrief-takes-its-place", { issue: ISSUE });
      if (opened?.timeline === undefined) {
        knownBug("the-next-match-empties-the-timeline", { issue: ISSUE });
      }
      const mission = missionOf(epoch);
      const { status, markdown, model } = opened?.debrief ?? {};
      expect(
        {
          epoch: opened?.mission_epoch,
          result: opened?.outcome?.own_result ?? null,
          joined: (opened?.timeline ?? []).flatMap(
            ({ text }) => /squad (g-joined-\d+) joined/.exec(text)?.[1] ?? [],
          ),
        },
        "every-match-is-shown-as-it-went",
      ).toEqual({ epoch, result, joined: joined ? [joinerOf(epoch)] : [] });
      expect(
        {
          writing: status === "writing",
          text: written ?? markdown?.includes(mission),
          model: model !== null,
        },
        "every-match-has-its-own-debrief",
      ).toEqual({
        writing: asked.includes(mission),
        text: written ?? true,
        model: written !== null,
      });
      if (written !== null) {
        assert(markdown === written, "the-model-wrote-of-its-own-match", `${epoch}: ${markdown}`);
      }
    }
  },
});
