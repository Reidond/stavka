// Pass 1. The rule commander plays a match to its end: it is to "garrison what
// is held", attack what can be taken and reinforce inside the caps
// (`PRODUCT.md` section 5.3), with squads that lose soldiers and never get one
// back. Here a match goes by (`campaign.ts`) and the clock of the stack with
// it, an hour in a trial: while a base can be taken and manpower is at its cap,
// the faction does not stand still. A server with a small cap on squads gets
// there soonest: with four squads mostly within 40 minutes, with twelve in one
// to five hours.
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";

import { type Stack, stavka } from "../support/stack.ts";
import { connect, disconnect, fullTick, tickReply } from "../support/wire.ts";
import { Campaign } from "./campaign.ts";

/** Between two decisions: the rules' 45 s and a little, and less than the minute after which a session without a tick counts as gone. */
const DECISION_SECONDS = 52;
/** The Commander decides on an alarm, at the soonest 250 ms after the tick that finds it due. */
const DECISION_MS = 300;
/** How many decisions a step lasts. */
const DECISIONS = 8;
/** Well above the ten minutes the rules remember a base's defenders and gather for it. */
const STANDSTILL_MINUTES = 15;

type Act =
  | {
      readonly op: "start";
      readonly squads: number;
      readonly garrison: number;
      readonly match: number;
    }
  /** The match goes on, and the fights in it cost this many soldiers per rifle in ten minutes. */
  | { readonly op: "play"; readonly toll: number };

interface Match {
  readonly stack: Stack;
  readonly session: string;
  game: Campaign | null;
  tick: number;
  /** The longest the faction stood still, and for how long it does now, in decisions. */
  still: number;
  longest: number;
  refused: string | null;
}

interface View {
  readonly still: number;
  readonly squads: string;
  readonly refused: string | null;
}

/** One tick: the game says how it stands and obeys the reply. How many commands that brought. */
const tick = async (match: Match, game: Campaign): Promise<number> => {
  const { groups, receipts, contacts, events, resources, objectives } = game.report();
  const body = fullTick({ epoch: 1, tickId: match.tick, groups, receipts: receipts ?? [] });
  match.tick += 1;
  const answer = await match.stack.game("tick", {
    ...body,
    session_id: match.session,
    events,
    snapshot: {
      ...body.snapshot,
      objectives,
      known_enemies: contacts,
      resources: { ...body.snapshot.resources, ...resources },
    },
  });
  const reply = tickReply(answer);
  if (reply === null) {
    match.refused = JSON.stringify(answer);
    return 0;
  }
  game.obey(reply.commands);
  return reply.commands.length;
};

/** The match goes on until the next decision, and its orders are fetched. */
const beat = async (match: Match, game: Campaign): Promise<void> => {
  match.stack.clock?.forward(DECISION_SECONDS);
  game.pass(DECISION_SECONDS);
  const before = await tick(match, game);
  await new Promise((done) => setTimeout(done, DECISION_MS));
  const orders = before + (await tick(match, game));
  const busy = orders > 0 || game.squads.some((squad) => squad.order?.attack);
  match.still = busy || !game.idle ? 0 : match.still + 1;
  match.longest = Math.max(match.longest, match.still);
};

const long = host<Match, Act, null, View>({
  async open() {
    const stack = await stavka({}, true);
    const session = stack.nextSession();
    return { stack, session, game: null, tick: 0, still: 0, longest: 0, refused: null };
  },
  async act(match, action) {
    if (action.op === "start") {
      const { squads, garrison } = action;
      match.game = new Campaign({ squads, garrison, toll: 0, raids: 0 }, action.match);
      await match.stack.game("connect", { ...connect(1), session_id: match.session });
      return null;
    }
    const { game } = match;
    if (game === null) return null;
    game.conditions = { ...game.conditions, toll: action.toll };
    for (let decision = 0; decision < DECISIONS; decision += 1) await beat(match, game);
    return null;
  },
  observe: (match) => ({
    still: match.longest,
    squads: (match.game?.squads ?? [])
      .map(({ strength, status }) => `${strength} ${status}`)
      .join(", "),
    refused: match.refused,
  }),
  async close(match) {
    await match.stack.game("disconnect", {
      ...disconnect(1, "trial_over"),
      session_id: match.session,
    });
  },
});

export default test<Act, { started: boolean }, { stavka: typeof long }>({
  id: "commander-keeps-playing",
  maxSteps: 10,
  hosts: { stavka: long },
  state: () => ({ started: false }),
  choices(w): Choice<Act>[] {
    if (w.state.started) {
      return [
        choice<Act>({ op: "play", toll: 1 }),
        choice<Act>({ op: "play", toll: 2 }, 2),
        choice<Act>({ op: "play", toll: 3 }, 2),
      ];
    }
    return [4, 6].flatMap((squads) =>
      [8, 12].flatMap((garrison) =>
        [1, 2, 3, 4].map((match) =>
          choice<Act>({ op: "start", squads, garrison, match }, squads === 4 ? 3 : 1),
        ),
      ),
    );
  },
  act(w, action) {
    w.state.started = true;
    w.hosts.stavka.send(action);
  },
  check(w) {
    const { still, squads, refused } = w.snapshots.stavka;
    assert(refused === null, "the-game-is-answered", `a tick was answered ${refused}`);
    const minutes = Math.round((still * DECISION_SECONDS) / 60);
    assert(
      minutes < STANDSTILL_MINUTES,
      "the-commander-keeps-playing",
      `for ${minutes} minutes a base could be taken, manpower was at its cap, and nobody was ordered anywhere or attacked; the squads now: ${squads}`,
    );
  },
});
