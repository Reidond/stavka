// Pass 1. What a site for a new base opens reaches the general
// (`packages/protocol/README.md`, "The native commander seat"): the label of an
// `establish` option may say that the new base brings its control point into
// radio reach. The model reads every label as the addon wrote it, and its
// instructions say what those words mean.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { tickReply } from "../support/wire.ts";
import { type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { seatConnect, seatTick, SEIZE_FARM } from "./seat.ts";

type Act =
  /** A tick whose sites carry these notes, by their place in `NOTES`. */
  | { readonly op: "tick"; readonly notes: ReadonlyArray<number> }
  | { readonly op: "answer"; readonly call: string };

interface State {
  /** Marks this trial's options: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  connected: boolean;
  grantSent: boolean;
  game: Game;
  sites: ReadonlyArray<number>;
  revision: number;
  /** The labels of each revision, in the order the game listed them. */
  reported: Record<number, ReadonlyArray<string>>;
  seen: string[];
  round: { step: number; answers: boolean };
}

interface Shown {
  readonly revision: number;
  readonly options: ReadonlyArray<{ readonly label: string }>;
}

const REACH = "brings it into radio reach";
const NOTES = [
  "",
  `; ${REACH}`,
  `; ${REACH}; only players can take it`,
  `; ${REACH}; 2 builds toward it failed`,
  "; 1 build toward it failed",
] as const;

const shownIn = (call: OpenCall, nonce: string): Shown | null => {
  const shown = documentOf(call) as Shown | null;
  return shown?.options?.some((option) => option.label.includes(nonce)) === true ? shown : null;
};

const labelsOf = (nonce: string, notes: ReadonlyArray<number>) =>
  notes.map(
    (note, site) => `Establish base at grid 0${site}0 054 toward ${nonce} (990 m)${NOTES[note]}`,
  );

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-site-label",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    connected: false,
    grantSent: false,
    game: newGame(),
    sites: [],
    revision: 0,
    reported: {},
    seen: [],
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => [
    ...NOTES.map((_, note) => choice<Act>({ op: "tick", notes: [note] })),
    choice<Act>({ op: "tick", notes: [1, 0] }, 2),
    choice<Act>({ op: "tick", notes: [4, 2, 3] }, 2),
    ...w.calls
      .filter((call) => shownIn(call, w.state.nonce) !== null)
      .map((call) => choice<Act>({ op: "answer", call: call.id }, 5)),
  ],
  act(w, action) {
    const { state } = w;
    for (const call of w.calls) {
      const shown = shownIn(call, state.nonce);
      if (shown === null || state.seen.includes(call.id)) continue;
      state.seen.push(call.id);
      const told = state.reported[shown.revision] ?? [];
      assert(
        shown.options.map((option) => option.label).join("\n") === told.join("\n"),
        "labels-word-for-word",
        `the model was shown ${JSON.stringify(shown.options)}; revision ${shown.revision} had ${JSON.stringify(told)}`,
      );
      const inputs = (call.body as { inputs?: { messages?: unknown } }).inputs;
      const instructions = JSON.stringify({ ...inputs, messages: undefined });
      assert(
        instructions.includes("into radio reach"),
        "the-instructions-explain-it",
        `the instructions do not say what "${REACH}" means: ${instructions.slice(0, 4000)}`,
      );
    }
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, answered({ intent: "Hold." }));
      return;
    }
    if (!state.connected) {
      state.connected = true;
      const connect = seatConnect(state.game.epoch) as Extract<Call, { as: "game" }>;
      return void send({
        ...connect,
        body: { ...connect.body, hq_squads: true, hq_construction: true },
      });
    }
    if (state.game.acked !== null && !state.grantSent) {
      state.grantSent = true;
      return void send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: {
          mission_epoch: state.game.epoch,
          request_budget: 20,
          expires_in_ms: 600_000,
          hq_squads: true,
          hq_construction: true,
        },
      });
    }
    // Other options are another revision.
    if (state.revision === 0 || state.sites.join() !== action.notes.join()) {
      state.sites = action.notes;
      state.revision += 1;
      state.reported[state.revision] = labelsOf(state.nonce, state.sites);
    }
    send(
      seatTick(state.game, {
        revision: state.revision,
        seat: "vacant",
        options: labelsOf(state.nonce, state.sites).map((label, site) => ({
          option_id: `establish:${state.revision}-${site}`,
          kind: "establish",
          target_id: SEIZE_FARM.target_id,
          label,
          position: [1200 + 500 * site, 40, 3400],
        })),
      }),
    );
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    if (call.as !== "game" || call.call !== "tick") return;
    if (tickReply(answer) !== null) w.state.game.acked = call.body["tick_id"] as number;
  },
});
